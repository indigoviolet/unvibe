/**
 * Issue #445: the shared base pack must stay within the prompt cap on
 * large reviews.
 *
 * On a ~150-file review with a big guide, `buildBasePack` threw "Review
 * too large for a guide prompt" because L1 was budgeted against the full
 * cap on its own while L1b (pins) and L2 (guide) were added unbudgeted.
 * Every action that builds the base pack failed the same way (Ask,
 * Explain, go-deeper, examples, diagram, slower/terms, persona, the
 * explain pass, plus the Debug shared-context view).
 *
 * The fix budgets the whole pack: L1b + L2 are measured first, L1 gets
 * what's left (stepping down its existing rungs), and L1b/L2 trim by
 * their own rules when they alone exceed the cap. The pack never throws
 * for size except the genuinely impossible case.
 *
 * Fake `AgentRunner` throughout; no real agents, no real GitHub.
 */
import { describe, expect, it } from "vitest";
import type { AgentEvent, ReviewSnapshot } from "@unvibe/shared";
import { FakeAgentRunner } from "../src/agent/fake.js";
import {
  buildBasePack,
  buildL1bPinned,
  buildL2Guide,
  charTokenEstimator,
  DEFAULT_BASE_PROMPT_CAP_TOKENS,
  DEFAULT_LEFTOVER_FLOOR_TOKENS,
  type GuideCardInput,
  type PromptReviewSnapshot,
} from "../src/context/index.js";
import { toPromptSnapshot } from "../src/routes/prompts.js";
import { createApp } from "../src/server.js";

const CAP = DEFAULT_BASE_PROMPT_CAP_TOKENS;

// --- 150+ file review with a big guide (store shape) -------------------------

const FILE_COUNT = 156;
const HUNKS_PER_FILE = 2;
/**
 * Padding per hunk so the whole diff is ~0.6x the cap: too big for what the
 * trimmed guide leaves, so L1 has to step down from the full rung (#446).
 */
const HUNK_PAD = "x ".repeat(Math.ceil((CAP * 0.6 * 4) / (FILE_COUNT * HUNKS_PER_FILE) / 2)).trim();
/** ~3KB of prose per card (~780 tokens at 4 chars/token). */
const CARD_BODY = "word ".repeat(625).trim();
/**
 * Enough cards that the guide alone is ~1.5x the cap, derived from the cap
 * so the fixture keeps tripping the trim path when the cap moves (#446).
 */
const CARD_COUNT = Math.ceil((CAP * 1.5) / 780);
const FINDING_COUNT = 6;
const FINDING_BODY = "finding words ".repeat(75).trim();

function bigReviewSnapshot(): ReviewSnapshot {
  const files: ReviewSnapshot["files"] = [];
  const hunkStates: ReviewSnapshot["hunkStates"] = [];
  for (let f = 0; f < FILE_COUNT; f++) {
    const fileKey = `src-mod${f}-py`;
    const hunks: ReviewSnapshot["files"][number]["hunks"] = [];
    for (let h = 0; h < HUNKS_PER_FILE; h++) {
      const hash = `big-${f}-${h}`;
      hunks.push({
        contentHash: hash,
        header: `@@ -${h * 10 + 1},6 +${h * 10 + 1},7 @@ func${h}`,
        newStart: h * 10 + 1,
        newEnd: h * 10 + 7,
        oldStart: h * 10 + 1,
        oldEnd: h * 10 + 6,
        added: 2,
        removed: 1,
        lines: [
          { kind: "ctx", oldLine: h * 10 + 1, newLine: h * 10 + 1, text: `before ${f} ${h} ${HUNK_PAD}` },
          { kind: "del", oldLine: h * 10 + 2, text: `old ${f} ${h}` },
          { kind: "add", newLine: h * 10 + 2, text: `new ${f} ${h}` },
          { kind: "add", newLine: h * 10 + 3, text: `extra ${f} ${h}` },
          { kind: "ctx", oldLine: h * 10 + 3, newLine: h * 10 + 4, text: `after ${f} ${h}` },
        ],
      });
      hunkStates.push({
        contentHash: hash,
        folded: false,
        reviewed: false,
        summary: `Summary of mod${f} hunk ${h}.`,
      });
    }
    files.push({ fileKey, path: `src/mod${f}.py`, category: "source", hunks });
  }

  const cards = Array.from({ length: CARD_COUNT }, (_, i) => ({
    id: `c-big-${i}`,
    pageId: "root",
    title: `Big card ${i}`,
    collapsed: false,
    revision: 1,
    blocks: [
      {
        type: "paragraph" as const,
        id: i === 0 ? "b1" : `bb${i}`,
        text: i === 0 ? `The retry helper. ${CARD_BODY}` : `${CARD_BODY} (${i})`,
        citations: [],
      },
    ],
    undoStack: [],
  }));

  const pages: ReviewSnapshot["pages"] = [{ id: "root", kind: "root", title: "Guide", cards }];
  for (let i = 0; i < FINDING_COUNT; i++) {
    pages.push({
      id: `pg-f${i}`,
      kind: "finding",
      title: `Finding ${i}`,
      confidence: "high",
      summary: `Summary of finding ${i}.`,
      cards: [
        {
          id: `cf${i}`,
          pageId: `pg-f${i}`,
          title: `Finding ${i}`,
          collapsed: false,
          revision: 1,
          blocks: [{ type: "paragraph" as const, id: `fb${i}`, text: `${FINDING_BODY} (${i})`, citations: [] }],
          undoStack: [],
        },
      ],
    });
  }
  for (let i = 0; i < 8; i++) {
    pages.push({
      id: `c-concept-${i}`,
      kind: "concept",
      title: `Concept ${i}`,
      cards: [
        {
          id: `cc${i}`,
          pageId: `c-concept-${i}`,
          title: `Concept ${i}`,
          collapsed: false,
          revision: 1,
          blocks: [{ type: "paragraph" as const, id: `cb${i}`, text: `One line about concept ${i}.`, citations: [] }],
          undoStack: [],
        },
      ],
    });
  }

  return {
    review: {
      id: "rv-445",
      repoId: "demo",
      branch: "big",
      prNumber: 4456,
      versions: [],
      currentVersion: 1,
      guidePersonaId: "guide",
      createdAt: Date.now(),
    },
    version: {
      n: 1,
      headSha: "abc1234def5678abc1234def5678abc1234def5",
      mergeBaseSha: "0000000",
      baseRef: "main",
      fetchedAt: Date.now(),
      idMapping: {},
    },
    guideHead: { version: 1, sha: "abc1234def5678abc1234def5678abc1234def5" },
    files,
    ingest: { status: "ready" },
    pages,
    annotations: [],
    hunkStates,
    fileStates: [],
    viewPrefs: { showExistingComments: true, existingCommentsCollapsed: false, hideLevel: "uninteresting" },
    jobs: [],
    contributions: [],
    logTail: [],
    rev: 1,
    glossary: Array.from({ length: 5 }, (_, i) => ({
      name: `term${i}`,
      definition: `Definition of term ${i}.`,
      citation: `glossary:term${i}`,
    })),
    pinnedCode: Array.from({ length: 5 }, (_, i) => ({
      path: `src/mod${i}.py`,
      start: 1,
      end: 10,
      sha: "abc1234def5678abc1234def5678abc1234def5",
      text: `pinned excerpt ${i}\n${"code ".repeat(200)}`,
      language: "python",
    })),
    pipeline: {
      stages: {
        reader: "done",
        base: "done",
        critic: "done",
        "hunk-pass": "done",
        "go-deeper": "done",
      },
    },
  };
}

function promptSnap(): PromptReviewSnapshot {
  return toPromptSnapshot(bigReviewSnapshot(), { model: "main-model" });
}

function textEvents(text: string): AgentEvent[] {
  return [
    { type: "text", delta: text },
    { type: "usage", inputTokens: 10, cachedReadTokens: 5, cachedWriteTokens: 0, outputTokens: 10 },
    { type: "done", stopReason: "end_turn" },
  ];
}

async function waitFor(check: () => boolean, timeoutMs = 60000): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (check()) return;
    if (Date.now() - start > timeoutMs) throw new Error("waitFor: timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function putBigReview(ctx: Awaited<ReturnType<typeof createApp>>["ctx"]): Promise<string> {
  const snap = bigReviewSnapshot();
  const id = snap.review.id;
  ctx.db
    .prepare(
      "INSERT INTO repos (id, owner, name, local_path, last_opened) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING",
    )
    .run("demo", "demo", "urllib3-5020", "/tmp", Date.now());
  ctx.db
    .prepare(
      "INSERT INTO reviews (id, repo_id, branch, pr_number, current_version, created_at, data) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING",
    )
    .run(id, "demo", "big", 4456, 1, Date.now(), JSON.stringify({}));
  ctx.db
    .prepare(
      "INSERT INTO versions (review_id, n, head_sha, merge_base_sha, base_ref, fetched_at, id_mapping) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(review_id, n) DO NOTHING",
    )
    .run(id, 1, "abc1234def5678abc1234def5678abc1234def5", "0000000", "main", Date.now(), JSON.stringify({}));
  ctx.reviews.putSnapshot(id, snap);
  return id;
}

// --- the fixture trips the old budget ----------------------------------------

describe("large-review base pack (#445)", () => {
  it("builds within the cap: L1 steps down, L2 trims to titles, pins stay", () => {
    const snap = promptSnap();
    const pack = buildBasePack(snap, "L0 instructions");
    const userTokens = charTokenEstimator.estimateTokens(pack.user);
    const totalTokens =
      userTokens + charTokenEstimator.estimateTokens(pack.hunkSummaries);
    expect(userTokens).toBeLessThanOrEqual(CAP);
    expect(totalTokens).toBeLessThanOrEqual(CAP + DEFAULT_LEFTOVER_FLOOR_TOKENS);
    expect(pack.tokens).toBe(userTokens);
    // L1 stepped down from full: the pack carries the rung's notice.
    expect(pack.overBudget).toBe(true);
    expect(pack.l1).not.toContain("## Diff\n\n");
    expect(pack.user).toContain("left out to fit");
    // L2 trimmed the tail cards to titles: first card full, last card title-only.
    expect(pack.l2).toContain(CARD_BODY.slice(0, 100));
    expect(pack.l2).not.toContain(`(${CARD_COUNT - 1})`);
    expect(pack.l2).toContain(`Big card ${CARD_COUNT - 1}`);
    expect(pack.l2).toContain("summarised to titles");
    // Pins are explicit user intent: all five stay.
    for (let i = 0; i < 5; i++) expect(pack.l1b).toContain(`pinned excerpt ${i}`);
    expect(pack.l1b).not.toContain("left out to fit");
    // Deterministic: same bytes twice.
    const again = buildBasePack(snap, "L0 instructions");
    expect(again.user).toBe(pack.user);
  });

  it("keeps small reviews byte-identical: full rung, no notices", () => {
    const snap = promptSnap();
    // A handful of files and cards fits comfortably: nothing trims.
    snap.files = snap.files.slice(0, 2);
    snap.cards = snap.cards.slice(0, 1).map((c) => ({ ...c, markdown: "Short body." }));
    snap.findings = [];
    snap.concepts = [];
    snap.glossary = [];
    snap.pinnedCode = [];
    for (const f of snap.files) for (const h of f.hunks) delete h.summary;
    const pack = buildBasePack(snap, "L0 instructions");
    expect(pack.overBudget).toBe(false);
    expect(pack.user).toContain("## Diff\n\n");
    expect(pack.user).not.toContain("left out to fit");
    expect(pack.hunkSummaries).not.toContain("left out to fit");
    expect(buildBasePack(snap, "L0 instructions").user).toBe(pack.user);
  });

  it("still throws for the genuinely impossible case (no room for even the cheapest tier)", () => {
    expect(() => buildBasePack(promptSnap(), "L0 instructions", { baseCapTokens: 100 })).toThrow(
      /Review too large for a guide prompt/,
    );
  });
});

// --- L2 / L1b trim units ------------------------------------------------------

function smallGuide(): PromptReviewSnapshot {
  const cards: GuideCardInput[] = [0, 1, 2].map((i) => ({
    id: `c${i}`,
    title: `Card ${i}`,
    revision: 1,
    markdown: `${"body words ".repeat(280)}(${i})`,
  }));
  return {
    reviewId: "r-small",
    title: "Small",
    repo: "o/r",
    branch: "b",
    version: 1,
    headSha: "abc",
    baseRef: "main",
    guideRevision: "g1",
    model: "m",
    sourceKind: "pr",
    description: "hi",
    files: [],
    pinnedCode: [],
    cards,
    findings: [0, 1].map((i) => ({
      pageId: `pg${i}`,
      title: `Finding ${i}`,
      confidence: "high",
      summary: `Summary ${i}.`,
      markdown: `${"finding body ".repeat(150)}(${i})`,
    })),
    concepts: [{ slug: "s", title: "T", oneLine: "one line" }],
    glossary: [{ name: "g", definition: "d", citation: "glossary:g" }],
    existingComments: [],
    log: [],
  };
}

describe("L2 trim ladder (#445)", () => {
  it("is byte-identical to the unbudgeted guide when it fits", () => {
    const snap = smallGuide();
    const full = buildL2Guide(snap);
    expect(buildL2Guide(snap, { baseCapTokens: CAP })).toBe(full);
    expect(full).not.toContain("left out to fit");
  });

  it("summarises finding bodies first, then cuts later cards to titles", () => {
    const snap = smallGuide();
    const fullTokens = charTokenEstimator.estimateTokens(buildL2Guide(snap));
    const summarized = buildL2Guide(snap, { baseCapTokens: fullTokens - 1 });
    expect(charTokenEstimator.estimateTokens(summarized)).toBeLessThanOrEqual(fullTokens - 1);
    // Finding bodies are gone but their summaries stay; cards stay full.
    expect(summarized).not.toContain("finding body");
    expect(summarized).toContain("Summary 0.");
    expect(summarized).toContain("body words");
    expect(summarized).toContain("finding bodies were left out to fit");

    const trimmed = buildL2Guide(snap, { baseCapTokens: 1500 });
    expect(charTokenEstimator.estimateTokens(trimmed)).toBeLessThanOrEqual(1500);
    // First card full, later cards title-only.
    expect(trimmed).toContain("body words");
    expect(trimmed).not.toContain("(2)");
    expect(trimmed).toContain("### Card 2 [[card:c2]]");
    expect(trimmed).toContain("summarised to titles");

    // Degenerate budget: minimal rung keeps titles + counts + notices.
    const minimal = buildL2Guide(snap, { baseCapTokens: 100 });
    expect(minimal).toContain("### Card 0 [[card:c0]]");
    expect(minimal).not.toContain("body words");
    expect(minimal).toContain("left out to fit");
  });
});

describe("L1b recency trim (#445)", () => {
  const pins = [0, 1, 2].map((i) => ({
    path: `src/a${i}.py`,
    start: 1,
    end: 10,
    sha: "abc",
    text: `${"pinned code ".repeat(40)}(${i})`,
    language: "python",
  }));

  it("is byte-identical to the unbudgeted pins when they fit", () => {
    const full = buildL1bPinned(pins);
    expect(buildL1bPinned(pins, { baseCapTokens: CAP })).toBe(full);
    expect(full).not.toContain("left out to fit");
  });

  it("drops the oldest pins first and names get_code", () => {
    const fullTokens = charTokenEstimator.estimateTokens(buildL1bPinned(pins));
    const trimmed = buildL1bPinned(pins, { baseCapTokens: fullTokens - 1 });
    expect(charTokenEstimator.estimateTokens(trimmed)).toBeLessThanOrEqual(fullTokens - 1);
    // Newest stays, oldest goes, with a notice.
    expect(trimmed).toContain("(2)");
    expect(trimmed).not.toContain("(0)");
    expect(trimmed).toContain("pinned excerpts were left out to fit");
    expect(trimmed).toContain("get_code");
  });

  it("drops everything when even the newest pin cannot fit", () => {
    const trimmed = buildL1bPinned(pins, { baseCapTokens: 50 });
    expect(trimmed).not.toContain("pinned code");
    expect(trimmed).toContain("pinned excerpts were left out to fit");
    expect(charTokenEstimator.estimateTokens(trimmed)).toBeLessThanOrEqual(50);
  });
});

// --- service: shared context + Explain on the large review --------------------

describe("large-review service actions (#445)", () => {
  it("Debug shared-context view loads within the cap", async () => {
    const agents = new FakeAgentRunner([]);
    const { app, ctx } = await createApp("tok", { agents });
    try {
      const id = await putBigReview(ctx);
      const res = await app.inject({
        method: "GET",
        url: `/api/reviews/${id}/shared-context`,
        headers: { authorization: "Bearer tok" },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { base: string };
      expect(body.base).toContain("left out to fit");
    } finally {
      await app.close();
    }
  });

  it("Explain on a large review completes, and its base prompt stays within the cap", async () => {
    const agents = new FakeAgentRunner([
      { match: "reply with exactly", events: textEvents("ready") },
      {
        match: "## The question",
        events: textEvents(`The helper retries with backoff.\n\n\`\`\`json\n{}\n\`\`\`\n`),
      },
    ]);
    const { app, ctx } = await createApp("tok", { agents });
    try {
      const id = await putBigReview(ctx);
      const acted = await app.inject({
        method: "POST",
        url: `/api/reviews/${id}/actions`,
        headers: { authorization: "Bearer tok" },
        payload: { kind: "explain", quote: "retry", anchor: { where: "block", blockId: "b1" } },
      } as never);
      expect(acted.statusCode).toBe(200);
      const { annotationId, jobId } = (acted.json() ?? {}) as { annotationId?: string; jobId?: string };
      expect(jobId).toBeTruthy();
      await waitFor(
        () => ["done", "error", "cancelled"].includes(ctx.jobs.get(jobId!)?.state ?? ""),
        60000,
      );
      expect(ctx.jobs.get(jobId!)?.state).toBe("done");
      await waitFor(() => {
        const s = ctx.reviews.getSnapshot(id);
        const a = s?.annotations.find((x) => x.id === annotationId) as unknown as
          | { working: string | null; replies?: { working: string | null }[] }
          | undefined;
        return a?.working == null && (a?.replies ?? []).every((t) => t.working == null);
      }, 60000);
      // The base prompt the action forked from stays within the cap, with notices.
      const basePrompt = agents.prompts.find((p) => p.text.startsWith("Read the base context"));
      expect(basePrompt).toBeTruthy();
      expect(charTokenEstimator.estimateTokens(basePrompt!.text)).toBeLessThanOrEqual(CAP);
      expect(basePrompt!.text).toContain("left out to fit");
    } finally {
      await app.close();
    }
  }, 90000);
});
