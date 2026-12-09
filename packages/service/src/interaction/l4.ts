/**
 * L4 conversation variables (M4, PRD §9.1).
 *
 * Pure builders over a `ReviewSnapshot`: anchor quote, full host block,
 * its card, nearby annotations in full, thread so far, change list, user
 * message. The action modules render these into the `explain` / `ask`
 * templates through `runInFork`.
 */
import type { Thread, Block, ReviewSnapshot } from "@unvibe/shared";
import { formatGlossaryForPrompt, isLiveReply, parseId, replyRef } from "@unvibe/shared";
import { currentDescriptionHtml, descriptionParagraphText } from "../ingest/description.js";

/** Plain text of one block (citations dropped; diagrams keep source). */
export function blockPlainText(block: Block): string {
  switch (block.type) {
    case "paragraph":
      return block.text;
    case "heading":
      return block.html.replace(/<[^>]+>/g, " ");
    case "list":
      return block.items.map((it) => it.html.replace(/<[^>]+>/g, " ")).join("\n");
    case "table":
      return block.html.replace(/<[^>]+>/g, " ");
    case "code":
      return block.code;
    case "diagram":
      return [block.source, block.caption ?? ""].join("\n");
    case "finding-link":
      return `(finding: ${block.pageId})`;
    case "comment-link":
      return `(comment on ${block.diffRef})`;
    case "follow-up":
      return block.items.map((it) => `- ${it.label}`).join("\n");
    case "aside":
      return `[${block.kind}] ${block.inner.map(blockPlainText).join("\n")}`;
  }
}

/** One-line excerpt of a quote for labels and headings. */
export function excerptQuote(q: string, max = 240): string {
  return q.length > max ? `${q.slice(0, max)}…` : q;
}

/**
 * The quote as inlined in a prompt. Selections can run to 10,000
 * characters; past 2,000 the prompt gets the head and tail plus the
 * selection's size and (for diff lines) its line range — the full
 * selection always travels in the host block below it.
 */
export function quoteForPrompt(anchor: Thread["anchor"]): string {
  const q = anchor.quotedText ?? "";
  if (q.length <= 2000) return q;
  const host = anchor.host;
  const where =
    host.kind === "diff-line"
      ? `lines ${host.line}–${host.endLine ?? host.line} of ${host.fileKey}`
      : host.kind === "code"
        ? `lines ${host.line}–${host.endLine ?? host.line} of ${host.path}`
        : "the host block below";
  return `${q.slice(0, 900)}\n\n[… ${q.length} characters selected (${where}); the full selection is in the host block below …]\n\n${q.slice(-300)}`;
}

function shortBlockId(raw: string): string {
  if (raw.includes("#")) return raw.split("#").pop()!;
  if (raw.includes(":")) return raw.split(":").pop()!;
  return raw;
}

/**
 * Card part of a `<card>#<block>` / `card:<card>#<block>` block id, or
 * null for a bare id.
 */
function cardOfBlockId(raw: string): string | null {
  const hash = raw.lastIndexOf("#");
  if (hash < 0) return null;
  const card = raw.slice(0, hash);
  return card.startsWith("card:") ? card.slice("card:".length) : card;
}

/**
 * Locate a block by id; returns card + block. Block ids restart at `b1`
 * in every card, so a `<card>#<block>` id is looked up in that card (or
 * answer) only. A bare id, or a card that no longer exists, falls back
 * to the first block with that id on any page.
 */
export function findBlock(
  snapshot: ReviewSnapshot,
  blockId: string,
): { cardId: string; pageId: string; cardTitle: string | null; block: Block } | null {
  const cardId = cardOfBlockId(blockId);
  return (cardId !== null ? findBlockIn(snapshot, blockId, cardId) : null) ?? findBlockIn(snapshot, blockId, null);
}

/** Locate one thread reply by id (page cards are not replies). */
export function findAnswer(
  snapshot: ReviewSnapshot,
  answerId: string,
): { annotation: Thread; turn: import("@unvibe/shared").Reply } | null {
  for (const annotation of snapshot.annotations ?? []) {
    const turn = (annotation.replies ?? []).find((t) => t.id === answerId);
    if (turn) return { annotation, turn };
  }
  return null;
}

/** Locate one thread reply by id, returning the reply. */
export function findReply(
  snapshot: ReviewSnapshot,
  replyId: string,
): { thread: Thread; reply: import("@unvibe/shared").Reply } | null {
  const hit = findAnswer(snapshot, replyId);
  return hit ? { thread: hit.annotation, reply: hit.turn } : null;
}

function findBlockIn(
  snapshot: ReviewSnapshot,
  blockId: string,
  onlyCard: string | null,
): { cardId: string; pageId: string; cardTitle: string | null; block: Block } | null {
  const short = shortBlockId(blockId);
  // Issue #222: the document is a card (`document#pN`) holding its blocks.
  if (snapshot.document && (onlyCard === null || onlyCard === "document")) {
    const found = snapshot.document.blocks.find((b) => b.id === short || b.id === blockId);
    if (found) {
      return { cardId: "document", pageId: "root", cardTitle: snapshot.document.title, block: found.block };
    }
    if (onlyCard === "document") return null;
  }
  for (const page of snapshot.pages ?? []) {
    for (const card of page.cards ?? []) {
      if (onlyCard !== null && card.id !== onlyCard) continue;
      for (const block of card.blocks ?? []) {
        if (block.id === blockId || block.id === short) {
          return { cardId: card.id, pageId: page.id, cardTitle: card.title, block };
        }
        if (block.type === "aside") {
          for (const inner of block.inner) {
            if (inner.id === blockId || inner.id === short) {
              return { cardId: card.id, pageId: page.id, cardTitle: card.title, block: inner };
            }
          }
        }
      }
    }
  }
  // Thread replies hold blocks too (#273): replies are addressable for
  // citations and the slower control, but never as new-thread anchors (in-thread
  // Explain/Ask travels as threadId/sourceReplyId instead of `ans_…` hosts).
  for (const ann of snapshot.annotations ?? []) {
    for (const turn of ann.replies ?? []) {
      if (onlyCard !== null && turn.id !== onlyCard) continue;
      for (const block of turn.blocks) {
        if (block.id === blockId || block.id === short) {
          return { cardId: turn.id, pageId: "", cardTitle: turn.question ?? ann.anchor.quotedText, block };
        }
        // Aside inner blocks, like page cards above (#116: citations and
        // anchors address them the same way in both hosts).
        if (block.type === "aside") {
          for (const inner of block.inner) {
            if (inner.id === blockId || inner.id === short) {
              return { cardId: turn.id, pageId: "", cardTitle: turn.question ?? ann.anchor.quotedText, block: inner };
            }
          }
        }
      }
    }
  }
  return null;
}

/** Thread behind a comment host (issue #214), or null. */
export function findComment(snapshot: ReviewSnapshot, commentId: string): Thread | null {
  return (snapshot.annotations ?? []).find((a) => a.id === commentId) ?? null;
}

/** Plain text of a thread's comment replies joined, in order. */
export function commentPlainText(comment: Thread): string {
  const toText = (r: { blocks?: Array<{ type: string }> }): string => {
    const parts: string[] = [];
    for (const b of ((r.blocks ?? []) as Array<Record<string, unknown>>)) {
      if (b["type"] === "paragraph") {
        const t = b["text"];
        const s = typeof t === "string" ? t : "";
        const plain = s.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
        if (plain) parts.push(plain);
      }
    }
    return parts.join("\n\n");
  };
  return (comment.replies ?? [])
    .filter((r) => r.kind === "comment")
    .map(toText)
    .filter((t) => t !== "")
    .join("\n\n");
}

/**
 * Host text for a comment host: the reply containing the quote when one
 * does, else the whole comment text. Null when the thread is unknown.
 */
export function commentHostText(snapshot: ReviewSnapshot, commentId: string, quote?: string): string | null {
  const comment = findComment(snapshot, commentId);
  if (!comment) return null;
  const toText = (r: { blocks?: Array<{ type: string }> }): string => {
    const parts: string[] = [];
    for (const b of ((r.blocks ?? []) as Array<Record<string, unknown>>)) {
      if (b["type"] === "paragraph") {
        const t = b["text"];
        const s = typeof t === "string" ? t : "";
        const plain = s.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
        if (plain) parts.push(plain);
      }
    }
    return parts.join("\n\n");
  };
  if (quote) {
    const hit = (comment.replies ?? []).find((r) => r.kind === "comment" && toText(r).includes(quote));
    if (hit) {
      const t = toText(hit);
      if (t) return t;
    }
  }
  return commentPlainText(comment);
}

/** Full host block text for an anchor (paragraph / description / diff). */
export function hostBlockText(snapshot: ReviewSnapshot, anchor: Thread["anchor"]): string {
  const host = anchor.host;
  if (host.kind === "block") {
    const found = findBlock(snapshot, host.blockId);
    if (found) return blockPlainText(found.block);
    return `(unknown block ${host.blockId})`;
  }
  if (host.kind === "description") {
    const text = descriptionParagraphText(currentDescriptionHtml(snapshot.description), host.paragraphId);
    if (text !== null) return text;
    return `(unknown description paragraph ${host.paragraphId})`;
  }
  if (host.kind === "comment") {
    // Issue #214: the host block is the comment's own text.
    return commentHostText(snapshot, host.commentId, anchor.quotedText) ?? "(unknown comment)";
  }
  if (host.kind === "code") {
    // #81: the file lives outside the snapshot. The quoted selection is
    // the host text the snapshot can offer; the pipeline replaces it
    // with the real lines at the cited commit before prompting.
    return anchor.quotedText;
  }
  if (host.kind === "hunk") {
    // Issue #138 (threads): a hunk thread's text is its summary (the first
    // reply's blocks). In-thread Explain/Ask appends replies, so this is
    // normally unreachable — a backstop, not a context source.
    const card = (snapshot.annotations ?? []).find(
      (a) =>
        a.anchor.host.kind === "hunk" &&
        a.anchor.host.fileKey === host.fileKey &&
        a.anchor.host.contentHash === host.contentHash,
    );
    const first = card?.replies?.[0];
    if (first) return first.blocks.map((b) => blockPlainText(b)).join("\n\n");
    return `(unknown hunk ${host.fileKey}:${host.contentHash})`;
  }
  const file = (snapshot.files ?? []).find((f) => f.fileKey === host.fileKey);
  if (!file) return `(unknown file ${host.fileKey})`;
  // A multi-line selection's host block is the whole selected range,
  // so a prompt excerpt of the quote still leaves the agent the full
  // text it was asked about.
  const end = host.endLine ?? host.line;
  const rows: string[] = [];
  for (const hunk of file.hunks ?? []) {
    for (const row of hunk.lines) {
      const num = row.newLine ?? row.oldLine;
      if (num === undefined) continue;
      const inRange =
        host.endLine !== undefined
          ? row.newLine !== undefined && row.newLine >= host.line && row.newLine <= end
          : num === host.line;
      if (inRange) rows.push(`${row.kind === "add" ? "+" : row.kind === "del" ? "-" : " "}${row.text}`);
    }
  }
  return rows.length > 0 ? rows.join("\n") : `(line ${host.line} not in diff)`;
}

/** The card the anchor belongs to, rendered for the prompt. */
export function cardTextFor(snapshot: ReviewSnapshot, anchor: Thread["anchor"]): string {
  if (anchor.host.kind === "block") {
    const found = findBlock(snapshot, anchor.host.blockId);
    if (!found) return "(none)";
    // Issue #222: a document anchor's card is the document section around it.
    if (found.cardId === "document" && snapshot.document) {
      const body = snapshot.document.blocks.map((b) => blockPlainText(b.block)).join("\n\n");
      return `### ${snapshot.document.title} [[doc:${found.block.id}]]\n\n${body}`;
    }
    // Render the whole host card so the agent sees structure, not just one block.
    for (const page of snapshot.pages ?? []) {
      for (const card of page.cards ?? []) {
        if (card.id === found.cardId) {
          const head = card.title ?? "(untitled)";
          const body = card.blocks.map((b) => blockPlainText(b)).join("\n\n");
          return `### ${head} [[card:${card.id}]]\n\n${body}`;
        }
      }
    }
    // Answers are cards too (#136): render the whole host answer so a
    // nested turn sees structure, not just one block.
    const hostAns = findAnswer(snapshot, found.cardId);
    if (hostAns) {
      const body = hostAns.turn.blocks.map((b) => blockPlainText(b)).join("\n\n");
      return `### ${hostAns.turn.question ?? hostAns.annotation.anchor.quotedText} [[ann:${hostAns.annotation.id}]]\n\n${body}`;
    }
    return blockPlainText(found.block);
  }
  if (anchor.host.kind === "description") {
    return `(PR description paragraph ${anchor.host.paragraphId})`;
  }
  if (anchor.host.kind === "comment") {
    // The comment sits on some other host; show that host's card context
    // (never recursing into another comment host).
    const comment = findComment(snapshot, anchor.host.commentId);
    if (!comment || comment.anchor.host.kind === "comment") return "(none)";
    return cardTextFor(snapshot, comment.anchor);
  }
  const host = anchor.host;
  if (host.kind === "code") {
    return `(code ${host.path}:${host.line} at ${host.commit})`;
  }
  if (host.kind !== "diff-line") return "(none)";
  const file = (snapshot.files ?? []).find((f) => f.fileKey === host.fileKey);
  return file ? `(diff ${file.path}:${host.line})` : "(none)";
}

/** Nearby threads on the same host, rendered in full. */
export function nearbyAnnotationsText(
  snapshot: ReviewSnapshot,
  anchor: Thread["anchor"],
  excludeId?: string,
): string {
  const same = (snapshot.annotations ?? []).filter((a) => {
    if (a.id === excludeId) return false;
    const h = a.anchor.host;
    if (h.kind !== anchor.host.kind) return false;
    if (h.kind === "block" && anchor.host.kind === "block") return shortBlockId(h.blockId) === shortBlockId(anchor.host.blockId);
    if (h.kind === "description" && anchor.host.kind === "description") return h.paragraphId === anchor.host.paragraphId;
    if (h.kind === "diff-line" && anchor.host.kind === "diff-line") {
      return h.fileKey === anchor.host.fileKey && h.line === anchor.host.line;
    }
    if (h.kind === "code" && anchor.host.kind === "code") {
      return h.path === anchor.host.path && h.commit === anchor.host.commit && h.line === anchor.host.line;
    }
    if (h.kind === "comment" && anchor.host.kind === "comment") return h.commentId === anchor.host.commentId;
    return false;
  });
  if (same.length === 0) return "(none)";
  return same
    .slice(0, 5)
    .map((a) => {
      // Issue #365: the transcript the model walks — live replies only,
      // each headed with its stable reply ID.
      const body = threadTextFor(a);
      return `Thread [[ann:${a.id}]] on "${excerptQuote(a.anchor.quotedText ?? "")}":\n${body || "(empty)"}`;
    })
    .join("\n\n");
}

/**
 * Issue #365: one reply rendered for the agent transcript. The heading
 * carries the stable reply ID (`[[ann:<thread>#r<seq>]]`) so the model
 * can fetch the turn with `get_item` and cite it exactly. Tombstoned
 * replies (#364) are never in the transcript: null when hidden.
 */
export function replyTextFor(thread: Thread, index: number): string | null {
  const r = (thread.replies ?? [])[index];
  if (!r || !isLiveReply(r)) return null;
  const ref = `[[${replyRef(thread.id, thread, index)}]]`;
  if (r.kind === "comment") {
    return `${r.who === "you" ? "Reader" : "Agent"} ${ref}: ${r.blocks.map(blockPlainText).join("\n\n")}`;
  }
  const q = r.question === null ? "Explain this." : r.question;
  return `Reader ${ref}: ${q}\nAgent: ${r.blocks.map(blockPlainText).join("\n\n")}`;
}

/**
 * Issue #365: thread replies so far, rendered for the prompt — live
 * replies only, each headed with its stable reply ID.
 */
export function threadTextFor(thread: Thread): string {
  if ((thread.replies ?? []).length === 0) return "(none)";
  const lines = (thread.replies ?? []).map((_, i) => replyTextFor(thread, i)).filter((t) => t !== null);
  return lines.length > 0 ? (lines as string[]).join("\n\n") : "(none)";
}

/**
 * Issue #273: stored replies so far, rendered for the rebuild prompt.
 * A rebuilt session (restart, idle close) never saw the earlier replies,
 * so the full first-turn prompt carries them as "conversation so far".
 */
export function turnsTextFor(card: Thread): string {
  return threadTextFor(card);
}

/**
 * Full L4 variable set for the explain/ask templates. `anchor.*` is
 * nested (`{{anchor.quote}}` resolves `values.anchor.quote`); the rest
 * are flat names. `change_list` is deliberately absent: the pipeline's
 * shared-context wire injects the filtered change list (global entries
 * plus local ones for the conversation's card/hunk) at render time.
 */
export function l4Variables(
  snapshot: ReviewSnapshot,
  anchor: Thread["anchor"],
  opts: { thread?: Thread; message: string; excludeId?: string },
): Record<string, unknown> {
  const formatted = formatGlossaryForPrompt(snapshot.glossary ?? []);
  return {
    anchor: {
      quote: quoteForPrompt(anchor),
      block: hostBlockText(snapshot, anchor),
    },
    card: cardTextFor(snapshot, anchor),
    thread: opts.thread ? threadTextFor(opts.thread) : "(none)",
    message: opts.message,
    // Issue #252: Ask turns receive the glossary in their context.
    glossary: formatted === "" ? "(no glossary yet)" : formatted,
  };
}

/**
 * Issue #365: the exact item ID a turn is about — what the model
 * passes to `get_item` (or the code tools) to fetch more. Block hosts
 * qualify to `card:<card>#<block>`; comment hosts resolve to the
 * comment's thread (`ann:<commentId>`); everything else maps to its
 * citation ID in short form.
 */
export function itemIdForAnchor(snapshot: ReviewSnapshot, anchor: Thread["anchor"]): string {
  const host = anchor.host;
  switch (host.kind) {
    case "block": {
      const found = findBlock(snapshot, host.blockId);
      if (found) return `card:${found.cardId}#${found.block.id}`;
      return `card:${host.blockId}`;
    }
    case "description":
      return `desc:${host.paragraphId}`;
    case "diff-line":
      return host.endLine !== undefined && host.endLine !== host.line
        ? `diff:${host.fileKey}:${host.line}-${host.endLine}`
        : `diff:${host.fileKey}:${host.line}`;
    case "hunk":
      return `h:${host.fileKey}:${host.contentHash}`;
    case "comment":
      return `ann:${host.commentId}`;
    case "code":
      return host.endLine !== undefined && host.endLine !== host.line
        ? `code:${host.path}:${host.line}-${host.endLine}@${host.commit}`
        : `code:${host.path}:${host.line}@${host.commit}`;
  }
}

/**
 * Issue #365: the stable reply ID inside a thread for a stored reply
 * id (`ann:<thread>#r<seq>`), or null when the reply is unknown there.
 * Tombstoned replies resolve like live ones — callers decide visibility.
 */
export function replyRefForId(thread: Thread, replyId: string): string | null {
  const idx = (thread.replies ?? []).findIndex((r) => r.id === replyId);
  return idx < 0 ? null : replyRef(thread.id, thread, idx);
}

/**
 * Issue #365: recorded selection offsets rendered for a turn
 * (`12–18`), or the explicit placeholder when the selection was never
 * recorded. An override (the chip's offsets) wins over the anchor's.
 */
export function offsetsTextFor(
  anchor: Thread["anchor"],
  override?: { start: number; end: number },
): string {
  const start = override?.start ?? anchor.startOffset;
  const end = override?.end ?? anchor.endOffset;
  if (typeof start !== "number" || typeof end !== "number") return "(no offsets recorded)";
  return `${start}–${end}`;
}

/**
 * Issue #365: hunk IDs changed since the turn's version — the stored
 * since-baseline delta, shown only when the review moved past the
 * version the anchor was created against. Empty (same version, or no
 * recorded delta) means the turn carries no hunk list.
 */
export function changedHunksForTurn(snapshot: ReviewSnapshot, anchor: Thread["anchor"]): string[] {
  if (snapshot.version.n <= anchor.version) return [];
  const since = snapshot.sinceHunks;
  if (!since) return [];
  return [...since.added, ...since.changed];
}

/**
 * Issue #458: hunk IDs the anchor itself is about — a hunk anchor's own
 * ID, or the hunk holding a diff-line anchor's line. Anything else (code,
 * block, description, comment hosts) names no hunk.
 */
export function anchorHunkIds(snapshot: ReviewSnapshot, anchor: Thread["anchor"]): string[] {
  const host = anchor.host;
  if (host.kind === "hunk") return [`h:${host.fileKey}:${host.contentHash}`];
  if (host.kind !== "diff-line") return [];
  const file = (snapshot.files ?? []).find((f) => f.fileKey === host.fileKey);
  if (!file) return [];
  for (const hunk of file.hunks ?? []) {
    const hit = (hunk.lines ?? []).some((row) => row.newLine === host.line || row.oldLine === host.line);
    if (hit) return [`h:${host.fileKey}:${hunk.contentHash}`];
  }
  return [];
}

/**
 * Issue #458: hunk IDs cited anywhere in the thread's turns (every reply's
 * blocks, aside inners included). Tombstoned replies cite nothing live —
 * their text is withheld, so their citations stay out too.
 */
export function threadCitedHunkIds(thread: Thread): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const pushTarget = (target: string): void => {
    const parsed = parseId(target);
    if (parsed?.kind !== "h") return;
    const id = `h:${parsed.fileKey}:${parsed.contentHash}`;
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  };
  for (const reply of thread.replies ?? []) {
    if (!isLiveReply(reply)) continue;
    const blocks = (reply as { blocks?: Block[] }).blocks ?? [];
    for (const block of blocks) {
      for (const c of (block as { citations?: { target: string }[] }).citations ?? []) {
        if (typeof c?.target === "string") pushTarget(c.target);
      }
      if (block.type === "aside") {
        for (const inner of block.inner) {
          for (const c of (inner as { citations?: { target: string }[] }).citations ?? []) {
            if (typeof c?.target === "string") pushTarget(c.target);
          }
        }
      }
    }
  }
  return out;
}

/**
 * Issue #458: the "changed hunks" block for Ask turns. Only hunks this
 * thread is about ride along (the anchor's hunk + hunks cited in the
 * thread's turns); the rest collapse to one count line naming the fetch
 * tools. Nothing changed at all keeps "(no changes)".
 */
export function changedHunksSection(
  snapshot: ReviewSnapshot,
  anchor: Thread["anchor"],
  thread?: Thread,
): string {
  const all = changedHunksForTurn(snapshot, anchor);
  if (all.length === 0) return "(no changes)";
  const relevant = new Set([...anchorHunkIds(snapshot, anchor), ...(thread ? threadCitedHunkIds(thread) : [])]);
  const listed = all.filter((id) => relevant.has(id));
  const rest = all.length - listed.length;
  const lines = [...listed];
  if (rest > 0) {
    lines.push(
      `${rest} other hunk${rest === 1 ? "" : "s"} changed since this turn's version — fetch current code with get_hunk/get_code before relying on what you saw earlier.`,
    );
  }
  return lines.length > 0 ? lines.join("\n") : "(no changes)";
}

/**
 * Card rendering for the slower/examples/diagram templates. `cardId` is a
 * page-card id or one answer's `ans_…` id; an answer renders with its
 * question in front (per the owner's rule the controls apply to the
 * answer, so the agent rewrites that answer about that question).
 */
export function cardPromptText(snapshot: ReviewSnapshot, cardId: string): string {
  for (const page of snapshot.pages ?? []) {
    for (const card of page.cards ?? []) {
      if (card.id === cardId) {
        const head = card.title ?? "(untitled)";
        const body = card.blocks.map((b) => blockPlainText(b)).join("\n\n");
        return `### ${head} [[card:${card.id}]] (revision ${card.revision})\n\n${body}`;
      }
    }
  }
  const ans = findAnswer(snapshot, cardId);
  if (ans) {
    const body = ans.turn.blocks.map((b) => blockPlainText(b)).join("\n\n");
    const head = ans.turn.question ?? excerptQuote(ans.annotation.anchor.quotedText ?? "");
    return `### ${head} [[ann:${ans.annotation.id}]] (revision ${ans.turn.revision})\n\n${body}`;
  }
  throw new Error(`unknown card ${cardId}`);
}

/**
 * Issue #388 (? mode): the whole guide as one prompt section, so each
 * card's rewrite sees every card and terms are introduced once and used
 * consistently across cards. Guide version only, pending cards skipped
 * (nothing to rewrite); page order, card order, titles and revisions kept.
 */
export function guidePromptText(snapshot: ReviewSnapshot): string {
  const pages = (snapshot.pages ?? []).map((page) => {
    const cards = (page.cards ?? [])
      .filter((c) => !c.pending)
      .map((c) => {
        const head = c.title ?? "(untitled)";
        const body = c.blocks.map((b) => blockPlainText(b)).join("\n\n");
        return `### ${head} [[card:${c.id}]] (revision ${c.revision})\n\n${body}`;
      })
      .join("\n\n");
    return `## Page: ${page.title}\n\n${cards}`;
  });
  return pages.join("\n\n");
}
