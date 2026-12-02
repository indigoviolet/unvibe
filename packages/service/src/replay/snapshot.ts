/**
 * Snapshot builder: runs every `fixtures/urllib3-5020/` recording through
 * the parser + validator and assembles a complete `ReviewSnapshot`
 * (files, pages, cards, annotations seeded as in the prototype's `seed()`,
 * hunk states). Every citation must validate — the build throws otherwise.
 *
 * Files and hunks come from the canonical ingest code
 * (`parseUnifiedDiff`, `hashHunkLines`, `classifyFile`,
 * `uninterestingReason`, `renderMarkdownBlocks`), so the fixture snapshot
 * is exactly what a real ingest of that diff + PR body would produce. The
 * recordings keep the prototype's short file keys (`conn`, `tconn`,
 * `tsock`, `log`; see `meta.json` `keyAliases` for the mapping) as
 * aliases, resolved through one mapping at build time; the snapshot itself
 * contains only real IDs.
 */
import fs from "node:fs";
import path from "node:path";
import type {
  Thread,
  Block,
  Card,
  Hunk,
  Page,
  ReviewFile,
  ReviewSnapshot,
} from "@unvibe/shared";
import { GUIDE_PERSONA_ID, canonicalizeTarget, cleanCardTitle, normalizeGlossary, parseId, parseReply, collectTargets, diagramHash, D2_MIN_VERSION, DEFAULT_REVIEW_VIEW_PREFS, stripLeadingNarration } from "@unvibe/shared";
import { dropReaderPreamble, isNarrationCard, readerCardId } from "../pipeline/apply.js";
import { classifyFile, fileKeyForPath } from "../ingest/classify.js";
import { renderMarkdownBlocks } from "../ingest/description.js";
import { parseUnifiedDiff } from "../ingest/diff.js";
import { hashHunkLines } from "../ingest/hash.js";
import { uninterestingReason } from "../ingest/uninteresting.js";
import type { ManifestEntry } from "./runner.js";
import { createSnapshotLookup, validateReply, validateTarget } from "../validate/index.js";

export interface FixtureMeta {
  repo: string;
  pr: number;
  title: string;
  headSha: string;
  mergeBaseSha: string;
  baseRef: string;
  fileKeys: Record<string, string>;
  /** Prototype short key → canonical file key (alias mapping). */
  keyAliases: Record<string, string>;
  descParagraphs: string[];
  concepts: string[];
}

export interface BuildFailure {
  file: string;
  detail: string;
}

function mkCard(id: string, pageId: string, title: string | null, blocks: Block[]): Card {
  return {
    id,
    pageId,
    title,
    collapsed: false,
    revision: 1,
    blocks,
    undoStack: [],
  };
}

export interface BuiltSnapshot {
  snapshot: ReviewSnapshot;
  /** Per-recording citation counts (for the build log). */
  counts: { file: string; citations: number; links: number }[];
}

/**
 * Build the urllib3#5020 snapshot from a fixtures dir. Throws an `Error`
 * listing every unverified citation / bad anchor / malformed trailer.
 */
export function buildSnapshot(fixturesDir: string): BuiltSnapshot {
  const read = (p: string): string => fs.readFileSync(path.join(fixturesDir, p), "utf8");
  const meta = JSON.parse(read("meta.json")) as FixtureMeta;
  const diffEntries = JSON.parse(read("diff.json")) as {
    key: string;
    path: string;
    gen: boolean;
    diff: string;
  }[];
  const manifest = JSON.parse(read("manifest.json")) as { recordings: ManifestEntry[] };

  // --- files: canonical ingest ------------------------------------------
  // diff.json holds one `git diff` section per file; concatenated they are
  // exactly the diff text a real ingest would parse.
  const diffText = diffEntries.map((e) => e.diff).join("\n");
  const files: ReviewFile[] = parseUnifiedDiff(diffText).map((f) => {
    const category = classifyFile(f.path);
    const hunks: Hunk[] = f.hunks.map((h) => ({
      contentHash: hashHunkLines(h.lines),
      header: h.header,
      ...(h.context !== undefined ? { context: h.context } : {}),
      newStart: h.newStart,
      newEnd: h.newEnd,
      oldStart: h.oldStart,
      oldEnd: h.oldEnd,
      added: h.added,
      removed: h.removed,
      lines: h.lines.map((l) => ({ ...l })),
      ...(h.noNewline ? { noNewline: true as const } : {}),
      ...(() => {
        const reason = uninterestingReason(h, { category });
        return reason !== undefined ? { hiddenReason: reason } : {};
      })(),
    }));
    return {
      fileKey: fileKeyForPath(f.path),
      path: f.path,
      category,
      hunks,
      ...(f.oldPath !== undefined ? { oldPath: f.oldPath } : {}),
      ...(f.isNew ? { isNew: true as const } : {}),
      ...(f.isDeleted ? { isDeleted: true as const } : {}),
      ...(f.isRename ? { isRename: true as const } : {}),
      ...(f.isBinary ? { isBinary: true as const } : {}),
    };
  });
  const hunksOf = (fileKey: string): Hunk[] => files.find((f) => f.fileKey === fileKey)!.hunks;

  // --- description: canonical ingest -------------------------------------
  const rendered = renderMarkdownBlocks(read("description.md"));
  const descTexts: Record<string, string> = Object.fromEntries(
    rendered.paragraphs.map((p) => [p.id, p.text]),
  );

  const textOf = (file: string): string => read(path.join("recordings", file));
  // A model that narrates first sometimes runs its opening status line
  // straight into the first card heading on the same line ("…breaks.##
  // Evidence", "…ground.## The problem"), which hides the card
  // boundary from the section splitter. The live run clears pre-heading
  // narration when the first tool call lands, so the demo fixture drops
  // a fused first paragraph the same way: a mid-line `## ` in the first
  // paragraph (never a line-start one, which the splitter already saw)
  // starts a new section there and the narration paragraph goes.
  // Re-parsing re-sequences block ids densely, exactly as if the model
  // had written the heading on its own line. No-op when clean.
  const unfuseFirstHeading = (body: string): string => {
    const end = body.indexOf("\n\n");
    const head = end < 0 ? body : body.slice(0, end);
    const m = /[^\n]## /.exec(head);
    if (!m || m.index === undefined) return body;
    const cut = head.indexOf("## ", m.index);
    return `${head.slice(0, cut).replace(/\s+$/, "")}\n\n${head.slice(cut)}${end < 0 ? "" : body.slice(end)}`;
  };
  // Issue #441: page-building parses run the recording text through
  // the unfuse + strip the live pipeline's fallback uses, so a
  // repaired-but-still-narrating reply lands in the fixture already
  // stripped and the static demo agrees with a stripped live review.
  // No-op when clean.
  const strippedOf = (file: string): string => stripLeadingNarration(unfuseFirstHeading(textOf(file)));
  // Issue #441: drop the critic's untitled working-narration cards before
  // grouping, exactly like criticApplyAll in pipeline/apply.ts.
  const dropNarrationCards = <C extends { title: string | null; blocks: Block[] }>(cards: C[]): C[] => {
    let out = cards;
    while (out.length > 0 && isNarrationCard(out[0])) out = out.slice(1);
    return out;
  };

  // --- canonical targets -----------------------------------------------
  // Stored citations use canonical file keys (like the live pipeline);
  // the alias-form recordings resolve through this one mapping.
  const keyAliases = (meta.keyAliases ?? {}) as Record<string, string>;
  const resolveKey = (key: string): string | null => {
    if (files.some((f) => f.fileKey === key)) return key;
    const aliased = keyAliases[key];
    return aliased && files.some((f) => f.fileKey === aliased) ? aliased : null;
  };
  const canonCites = (cites: { target: string }[]): { target: string }[] =>
    cites.map((c) => ({ target: canonicalizeTarget(c.target, resolveKey) }));
  const canonBlocks = (blocks: Block[]): Block[] =>
    blocks.map((b) => {
      switch (b.type) {
        case "paragraph":
          return { ...b, citations: canonCites(b.citations) };
        case "list":
          return {
            ...b,
            items: b.items.map((it) => ({ ...it, citations: canonCites(it.citations) })),
            citations: canonCites(b.citations),
          };
        case "comment-link":
          return {
            ...b,
            diffRef: canonicalizeTarget(b.diffRef, resolveKey),
            citations: canonCites(b.citations),
          };
        case "aside":
          return { ...b, inner: canonBlocks(b.inner), citations: canonCites(b.citations) };
        case "diagram": {
          // D2 fixture diagrams: hash with the gated version (== the real
          // binary in dev/CI) and status ok. Pre-rendered light+dark SVGs
          // ship in fixtures/urllib3-5020/diagrams/<hash>.<theme>.svg; the
          // endpoint serves them (seeded cache) without needing `d2`.
          const hash = diagramHash(b.source, D2_MIN_VERSION);
          return { ...b, citations: canonCites(b.citations), render: { hash, status: "ok" as const } };
        }
        default:
          return { ...b, citations: canonCites((b as { citations: { target: string }[] }).citations) };
      }
    });

  // --- pages -----------------------------------------------------------
  // The live run clears pre-heading narration when the first tool call
  // lands, so a fused heading ("…breaks.## Evidence") starts its own
  // section here exactly as it effectively did live (`unfuseFirstHeading`
  // runs before the strip). An untitled first section left over is the
  // pipeline's own preamble drop (`dropReaderPreamble` below).
  const reader = parseReply(strippedOf("reader.md"));
  const readerCardIds = (reader.data?.cardIds as string[] | undefined) ?? [];
  // Card ids mirror the live pipeline exactly (`readerCardId` in
  // `pipeline/apply.ts`: explicit ids, then title match, then the index
  // fallback). The current prompts emit no card ids, so titles then
  // position decide.
  const readerCards = dropReaderPreamble(reader.cards);
  const rootCards: Card[] = readerCards.map((c, i) =>
    mkCard(readerCardId(i, readerCardIds, c.title), "root", cleanCardTitle(c.title), canonBlocks(c.blocks)),
  );

  // Issue #252: the reader's glossary rides the snapshot (shared term list).
  const glossaryNormalized = normalizeGlossary(
    (reader.data?.glossary as { name?: string; definition?: string; citation?: string }[] | undefined) ?? [],
  );
  const glossary = glossaryNormalized.terms.map((t) => ({
    ...t,
    citation: canonicalizeTarget(t.citation, resolveKey),
  }));

  // Go-deeper fills follow the reader's own pending-card order (#341:
  // current prompts emit no fixed key set). Manifest keys are the
  // pending-card ids without the `g-` prefix.
  const pendingGoDeeper = (
    (reader.data?.pendingCards as { id?: string }[] | undefined) ?? []
  )
    .map((p) => (typeof p.id === "string" ? p.id.replace(/^g-/, "") : ""))
    .filter((k) => k !== "");
  const goDeeperKeys =
    pendingGoDeeper.length > 0
      ? pendingGoDeeper
      : manifest.recordings.filter((e) => e.kind === "go-deeper").map((e) => e.key as string);
  for (const key of goDeeperKeys) {
    const entry = manifest.recordings.find((e) => e.kind === "go-deeper" && e.key === key);
    if (!entry) throw new Error(`go-deeper recording missing for pending direction "${key}" (manifest)`);
    const parsed = parseReply(strippedOf(entry.file));
    const cardId = (parsed.data?.cardId as string | undefined) ?? `g-${key}`;
    const title = (parsed.data?.title as string | undefined) ?? null;
    rootCards.push(mkCard(cardId, "root", title, canonBlocks(parsed.blocks)));
  }

  // Issue #341: no slower rewrites are pre-seeded. The re-recorded reader
  // carries the base text only, so the fixture is the post-ingest state
  // before any on-demand rewrite — exactly what the live pipeline builds.
  // Slower rewrites run on demand from the `slower` recordings.

  const pages: Page[] = [
    {
      id: "root",
      kind: "root",
      title: meta.title,
      cards: rootCards,
    },
  ];

  for (const entry of manifest.recordings.filter((e) => e.kind === "critic")) {
    const parsed = parseReply(strippedOf(entry.file));
    const cards = dropNarrationCards(parsed.cards);
    // #215: one critic recording carries 1-3 findings (findings array).
    const findings = (parsed.data?.findings as { id?: string; title?: string; confidence?: string; summary?: string; cardIds?: string[] }[] | undefined) ?? null;
    if (findings) {
      let cursor = 0;
      // Page ids mirror the live pipeline (`criticApplyAll` in
      // `pipeline/apply.ts`): first finding takes the fallback, later
      // ones take suffixed ids — the current prompts emit no finding ids.
      const usedIds = new Set<string>();
      for (const [idx, f] of findings.entries()) {
        const pageId =
          (typeof f.id === "string" && /^[\w-]+$/.test(f.id) && !usedIds.has(f.id) && f.id) ||
          (entry.key && !usedIds.has(entry.key) && entry.key) ||
          (idx === 0 ? "f-critic" : `f-critic-${idx + 1}`);
        usedIds.add(pageId);
        const cardIds = f.cardIds ?? [];
        const take = cardIds.length > 0 ? cardIds.length : 2;
        const slice = cards.slice(cursor, cursor + take);
        cursor += take;
        pages.push({
          id: pageId,
          kind: "finding",
          title: f.title ?? "Finding",
          parent: "root",
          ...(f.confidence ? { confidence: f.confidence } : {}),
          ...(f.summary ? { summary: f.summary } : {}),
          cards: slice.map((c, i) => mkCard(cardIds[i] ?? `${pageId}-${i}`, pageId, cleanCardTitle(c.title), canonBlocks(c.blocks))),
        });
      }
      continue;
    }
    const finding = (parsed.data?.finding ?? {}) as {
      confidence?: string;
      summary?: string;
    };
    const cardIds = (parsed.data?.cardIds as string[] | undefined) ?? [];
    const title = (parsed.data?.title as string | undefined) ?? entry.key ?? "Finding";
    pages.push({
      id: entry.key!,
      kind: "finding",
      title,
      parent: "root",
      ...(finding.confidence ? { confidence: finding.confidence } : {}),
      ...(finding.summary ? { summary: finding.summary } : {}),
      cards: cards.map((c, i) =>
        mkCard(cardIds[i] ?? `${entry.key}-${i}`, entry.key!, cleanCardTitle(c.title), canonBlocks(c.blocks)),
      ),
    });
  }

  // Finding → suggested-comment links (PRD §4.9): the seed threads below
  // exist with fixed ids, so the finding pages link them directly.
  // Issue #432: each re-recorded finding page links its own finding's
  // suggested thread (bare-LF → t-sglf, resync → t-resync).
  const findingComment: Record<string, { thread: string; diff: string }> = {
    "f-critic": { thread: "t-sglf", diff: `diff:${keyAliases["conn"]}:86` },
    "f-critic-2": { thread: "t-resync", diff: `diff:${keyAliases["conn"]}:105` },
  };
  for (const page of pages) {
    if (page.kind !== "finding") continue;
    const link = findingComment[page.id];
    const last = link ? page.cards[page.cards.length - 1] : undefined;
    if (link && last) {
      last.blocks.push({
        type: "comment-link",
        id: "b-comment",
        diffRef: link.diff,
        threadId: link.thread,
        citations: [{ target: link.diff }],
      });
    }
  }

  // #216: no concept pages are seeded; a concept page is written when
  // its link is opened (concept-page recordings stay for that on-demand fill).

  // --- annotations (prototype seed()) ----------------------------------
  // Thread anchors use real file keys; card anchors use card#block IDs.
  // Issue #136: the seed conversation carries its turns (`Thread.turns`)
  // so it renders like any explain result — each answer is a unit in its
  // own right (revision, undo stack). Content comes from the
  // recorded `explain-obsfold` reply, canonicalized like the live
  // pipeline stores it.
  const connKey = meta.keyAliases["conn"];
  const tconnKey = meta.keyAliases["tconn"];
  const explainSeed = parseReply(textOf("explain-obs-fold.md"));
  const mkCommentReply = (who: "you" | "agent", text: string, suggested = false): import("@unvibe/shared").Reply => {
    const esc = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    return {
      id: `ans_${who}_${Math.random().toString(36).slice(2, 8)}`,
      // Issue #365: every seed thread holds exactly one reply.
      seq: 1,
      kind: "comment",
      who,
      question: null,
      blocks: [{ type: "paragraph", id: "b1", text: esc, citations: [] }],
      revision: 1,
      undoStack: [],
      ...(suggested ? { suggested: true } : {}),
    };
  };
  // Issue #341: seeds mirror the re-recorded run. The two suggested
  // threads carry the critic's own suggested comments (plus the demo
  // marker); x-seed replays the recorded explain-obsfold answer. Seed
  // text is parsed from the critic recording (like x-seed), so the seeds
  // can never drift from what the critic actually suggested.
  const demoMarker = "\n\n(Example comment for the demo)";
  const criticFindings = (
    (parseReply(textOf("critic.md")).data as { findings?: { suggestedComment?: { text?: string } }[] } | null)
      ?.findings ?? []
  );
  const suggestedText = (i: number): string => {
    const t = criticFindings[i]?.suggestedComment?.text;
    if (!t) throw new Error(`critic.md recording is missing suggestedComment for finding ${i}`);
    return `${t}${demoMarker}`;
  };
  const annotations: Thread[] = [
    {
      id: "x-seed",
      type: "thread",
      anchor: {
        // Re-anchored to the re-recorded guide (#432): problem#b1
        // names HTTPMessage verbatim exactly once.
        host: { kind: "block", blockId: "problem#b1" },
        quotedText: "HTTPMessage",
        prefix: "into a mapping called ",
        suffix: ", and urllib3's connection then copies that mapping",
        position: 0,
        version: 1,
      },
      open: true,
      pinned: true,
      post: false,
      replies: [
        {
          id: "ans_seed1",
          // Issue #365: the seed thread holds exactly one reply.
          seq: 1,
          kind: "explain",
          who: "agent",
          question: null,
          blocks: canonBlocks(explainSeed.blocks),
          revision: 1,
          undoStack: [],
        },
      ],
    },
    {
      id: "t-seed",
      type: "thread",
      anchor: {
        // Re-anchored to the re-recorded guide (#432): central#b2 no
        // longer mentions the original message; the rewrite sentence does.
        host: { kind: "block", blockId: "central#b2" },
        quotedText: "the message rewrite only runs when at least one value actually changed",
        prefix: "pass through untouched, and ",
        suffix: "",
        position: 0,
        version: 1,
      },
      open: true,
      pinned: false,
      replies: [
        mkCommentReply(
          "you",
          "Is the rewritten message the same object downstream code already holds, or a copy?",
        ),
      ],
      post: false,
    },
    {
      id: "t-sglf",
      type: "thread",
      anchor: {
        host: { kind: "diff-line", fileKey: connKey, line: 86 },
        quotedText: '"\\r\\n" not in value',
        prefix: "",
        suffix: "",
        position: 0,
        version: 1,
      },
      open: true,
      pinned: false,
      // First finding's suggestion (#432: bare-LF is findings[0] now).
      replies: [mkCommentReply("agent", suggestedText(0), true)],
      post: false,
    },
    {
      // Second finding's suggestion (#432: the re-recorded critic finds
      // bare-LF plus resync, no adjacent-folds; t-sgperf is gone).
      id: "t-resync",
      type: "thread",
      anchor: {
        host: { kind: "diff-line", fileKey: connKey, line: 105 },
        quotedText: "for name, _ in header_items:",
        prefix: "",
        suffix: "",
        position: 0,
        version: 1,
      },
      open: true,
      pinned: false,
      replies: [mkCommentReply("agent", suggestedText(1), true)],
      post: false,
    },
    {
      id: "t-diff",
      type: "thread",
      anchor: {
        host: { kind: "diff-line", fileKey: tconnKey, line: 220 },
        quotedText: "one  three",
        prefix: "",
        suffix: "",
        position: 0,
        version: 1,
      },
      open: true,
      pinned: false,
      replies: [mkCommentReply("you", "Is the double space here intended?")],
      post: false,
    },
  ];

  // --- hunk states ------------------------------------------------------
  const hunkStates = files.flatMap((f) =>
    f.hunks.map((h) => ({ contentHash: h.contentHash, folded: false, reviewed: false })),
  );
  const setState = (fileKey: string, index: number, patch: Record<string, unknown>): void => {
    const hash = hunksOf(fileKey)[index].contentHash;
    const s = hunkStates.find((x) => x.contentHash === hash)!;
    Object.assign(s, patch);
  };
  setState(meta.keyAliases["tconn"], 2, { reviewed: true, folded: true });

  const version = {
    n: 1,
    headSha: meta.headSha,
    mergeBaseSha: meta.mergeBaseSha,
    baseRef: meta.baseRef,
    fetchedAt: 1760000000000,
    idMapping: {} as Record<string, string>,
  };
  const snapshot: ReviewSnapshot = {
    review: {
      id: "urllib3-5020",
      repoId: meta.repo,
      branch: meta.baseRef,
      prNumber: meta.pr,
      // Issue #393: the replayed demo runs the built-in Guide.
      guidePersonaId: GUIDE_PERSONA_ID,
      versions: [version],
      currentVersion: 1,
      createdAt: 1760000000000,
    },
    version,
    // Issue #421: the replayed guide describes this head.
    guideHead: { version: 1, sha: version.headSha },
    ...(glossary.length > 0 ? { glossary } : {}),
    files,
    description: {
      html: rendered.html,
      rev: "1",
      source: "pr",
      editable: false,
    },
    ingest: { status: "ready" },
    pages,
    annotations,
    hunkStates,
    fileStates: [],
    viewPrefs: { ...DEFAULT_REVIEW_VIEW_PREFS },
    jobs: [
      { id: "job-reader", kind: "reader", model: "fixture", effort: "", priority: 1, state: "done" },
      { id: "job-critic", kind: "critic", model: "fixture", effort: "", priority: 2, state: "done" },
      { id: "job-hunk-pass", kind: "hunk-pass", model: "fixture", effort: "", priority: 3, state: "done" },
    ],
    contributions: [],
    logTail: [],
    rev: 1,
  };

  // --- validate every recording -----------------------------------------
  const lookup = createSnapshotLookup(snapshot, {
    aliases: meta.keyAliases,
    descTexts,
    concepts: meta.concepts,
  });
  const failures: BuildFailure[] = [];
  const counts: { file: string; citations: number; links: number }[] = [];
  for (const entry of manifest.recordings) {
    // Journey-only fixtures share the replay manifest but are not demo
    // content: the explain-pass reply (issue #413) and every keyed
    // reader reply (the #417 scratch-app reply, the #430 shape-repair
    // replies) are hand-made for scratch repos, so they are neither
    // validated nor counted here. Their journeys cover them.
    if (entry.kind === "explain-pass" || (entry.kind === "reader" && entry.key !== undefined)) continue;
    const text = textOf(entry.file);
    const parsed = parseReply(text);
    if (parsed.splitError && parsed.splitError.kind !== "missing") {
      failures.push({ file: entry.file, detail: `trailing JSON ${parsed.splitError.kind}: ${parsed.splitError.message}` });
      continue;
    }
    // Slower replies apply without a trailing JSON block (the live jobs
    // finished without one), so the fixture does not require it — but
    // their citations and links are still validated below like the
    // pipeline's own citation pass. Every other kind refuses here.
    if (parsed.splitError?.kind === "missing" && entry.kind !== "slower") {
      failures.push({ file: entry.file, detail: `missing trailing JSON block` });
      continue;
    }
    const anchor = parsed.data?.anchor as { quote?: string; host?: string } | undefined;
    const report = validateReply(parsed.blocks, lookup, {
      ...(anchor?.quote && anchor?.host ? { anchor: { quote: anchor.quote, host: anchor.host } } : {}),
    });
    const collected = collectTargets(parsed.blocks);
    counts.push({ file: entry.file, citations: collected.citations.length, links: collected.links.length });
    for (const t of report.tokens) {
      if (t.status === "unverified") {
        failures.push({ file: entry.file, detail: `unverified ${t.target}: ${t.reason}` });
      } else if (t.status === "repaired") {
        failures.push({ file: entry.file, detail: `needs repair ${t.target} → ${t.repairedTo}: ${t.reason}` });
      }
    }
    if (report.anchor && !report.anchor.ok) {
      failures.push({ file: entry.file, detail: `bad anchor on ${report.anchor.host}: ${report.anchor.reason}` });
    }
  }

  // Issue #252: the reader's glossary citations validate like any other
  // citation (the stored snapshot carries the canonical targets above).
  if (glossaryNormalized.dropped.empty > 0 || glossaryNormalized.dropped.invalidCitation > 0) {
    failures.push({
      file: "reader.md",
      detail: `glossary dropped ${glossaryNormalized.dropped.empty} empty, ${glossaryNormalized.dropped.invalidCitation} invalid citations`,
    });
  }
  for (const term of glossary) {
    const parsed = parseId(term.citation);
    if (!parsed) {
      failures.push({ file: "reader.md", detail: `glossary citation does not parse: ${term.citation}` });
      continue;
    }
    const rep = validateTarget(term.citation, lookup);
    if (rep.status === "unverified") {
      failures.push({ file: "reader.md", detail: `glossary unverified ${term.citation}: ${rep.reason}` });
    } else if (rep.status === "repaired") {
      failures.push({ file: "reader.md", detail: `glossary needs repair ${term.citation} → ${rep.repairedTo}` });
    }
  }

  if (failures.length > 0) {
    throw new Error(
      `snapshot build failed: ${failures.length} problem(s):\n` +
        failures.map((f) => `  ${f.file}: ${f.detail}`).join("\n"),
    );
  }
  return { snapshot, counts };
}

/** Default fixtures dir from a `dist/replay/` runtime location. */
export function defaultFixturesDir(distFileUrl: string): string {
  const here = path.dirname(new URL(distFileUrl).pathname);
  return path.resolve(here, "..", "..", "..", "..", "fixtures", "urllib3-5020");
}
