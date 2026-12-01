/**
 * Walk every live `Block[]` list in a review snapshot (issue #71).
 *
 * Diagram blocks can be stored anywhere the data model holds blocks, not
 * only in page cards: conversation answers live in
 * `annotations[].turns[].blocks`. The diagrams route searches through
 * this module so a new container cannot be missed silently — add its
 * list here. (Issue #349 step 2 adds per-persona card variant lists here.)
 *
 * Live containers (rendered by the web, addressable by hash):
 * - `pages[].cards[].blocks` (root / concept / finding / opened-expansion
 *   pages; go-deeper fills land here as ordinary cards)
 * - `annotations[].replies[].blocks` (issue #273: every reply, so a
 *   diagram in a follow-up answer renders like any other)
 * - `aside.inner`, recursively, inside any of the above
 *
 * Deliberately excluded:
 * - `CardSnapshot` undo stacks (stale revisions, never rendered; restoring
 *   one makes it live again and therefore findable)
 * - paragraph `text` (an HTML string, not blocks)
 *
 * Pure helpers only (no Node/DOM).
 */
import type { Thread, Block, DiagramBlock, Page } from "../entities.js";
import { canonicalizeD2Source } from "./d2.js";

/** The snapshot slice the walker needs (structural, not the full type). */
export interface BlockSnapshot {
  pages: Page[];
  annotations: Thread[];
}

/**
 * Every live `Block[]` list in the snapshot, in a fixed order (card
 * blocks, then turn blocks). Recursion into asides happens in
 * {@link walkBlocks}, not here.
 */
export function liveBlockLists(snapshot: BlockSnapshot): Block[][] {
  const lists: Block[][] = [];
  for (const page of snapshot.pages ?? []) {
    for (const card of page.cards ?? []) {
      if (card.blocks) lists.push(card.blocks);
    }
  }
  for (const ann of snapshot.annotations ?? []) {
    for (const reply of ann.replies ?? []) {
      if (reply.blocks) lists.push(reply.blocks);
    }
  }
  return lists;
}

/** Collect every diagram block in a block list, descending into asides. */
function walkBlocks(blocks: Block[], out: DiagramBlock[]): void {
  for (const b of blocks ?? []) {
    if (!b) continue;
    if (b.type === "diagram") {
      out.push(b);
    } else if (b.type === "aside") {
      walkBlocks(b.inner ?? [], out);
    }
  }
}

/** Every live diagram block in the snapshot. */
export function allDiagramBlocks(snapshot: BlockSnapshot): DiagramBlock[] {
  const out: DiagramBlock[] = [];
  for (const list of liveBlockLists(snapshot)) walkBlocks(list, out);
  return out;
}

/** First live diagram block with this render hash, or null. */
export function findDiagramByHash(snapshot: BlockSnapshot, hash: string): DiagramBlock | null {
  return allDiagramBlocks(snapshot).find((d) => d.render?.hash === hash) ?? null;
}

/** First live diagram block with this (canonicalised) source, or null. */
export function findDiagramBySource(snapshot: BlockSnapshot, source: string): DiagramBlock | null {
  const canon = canonicalizeD2Source(source);
  for (const d of allDiagramBlocks(snapshot)) {
    if (canonicalizeD2Source(d.source) === canon) return d;
  }
  return null;
}

/**
 * Suffix for the second, third, … occurrence of a repeated block ID.
 * First occurrence keeps its ID, so anchors made before a duplicate
 * existed keep pointing at the same block.
 */
function nextSuffixedId(used: Set<string>, base: string): string {
  let n = 2;
  let id = `${base}-c${n}`;
  while (used.has(id)) {
    n += 1;
    id = `${base}-c${n}`;
  }
  return id;
}

/**
 * An ID based on `base` that no top-level block in `blocks` uses (#116).
 * Returns `base` itself when it is free, else `base-c2`, `base-c3`, ….
 */
export function freshBlockId(blocks: Block[], base: string): string {
  const used = new Set(blocks.map((b) => b.id));
  if (!used.has(base)) return base;
  return nextSuffixedId(used, base);
}

/**
 * Flatten parsed cards into one stored body with unique block IDs
 * (issue #435).
 *
 * `parseCards` numbers blocks `b1, b2, …` per card, so flattening a
 * multi-card reply (concept and go-deeper fills, slower rewrites) into
 * one card repeats IDs — and one anchor then matches several blocks.
 * The first occurrence keeps its ID, later ones take the next free ID
 * (`-c2`, `-c3`, … via {@link dedupeBlockIds}), deterministically, so
 * re-parsing the same reply yields the same IDs. Single-card replies
 * pass through untouched (dedupe is a no-op without repeats).
 */
export function flattenCardBlocks(cards: { blocks: Block[] }[]): Block[] {
  return dedupeBlockIds(cards.flatMap((c) => c.blocks));
}

/**
 * Make top-level block IDs unique within one stored body (#116).
 *
 * `parseCards` numbers blocks `b1, b2, …` per card, so flattening a
 * multi-card reply (`cards.flatMap((c) => c.blocks)`) into one body — an
 * explanation, a follow-up answer, second-opinion reasoning — repeats
 * IDs. Two blocks sharing an ID match one anchor, and the annotation
 * renders under both. Run once when the body is first stored: the first
 * occurrence keeps its ID, later ones take `-c2`, `-c3`, … (aside inner
 * IDs, `<parent>-bN`, move with their renamed parent). Rewrites preserve
 * IDs, so anchors hosted on a block still find it afterwards; a rewrite
 * that removes the block takes the existing stale-anchor footnote path.
 */
export function dedupeBlockIds(blocks: Block[]): Block[] {
  const used = new Set<string>();
  return blocks.map((b) => {
    if (!used.has(b.id)) {
      used.add(b.id);
      return b;
    }
    const id = nextSuffixedId(used, b.id);
    used.add(id);
    if (b.type === "aside") {
      const prefix = `${b.id}-`;
      return {
        ...b,
        id,
        inner: b.inner.map((ib) =>
          ib.id.startsWith(prefix) ? { ...ib, id: `${id}-${ib.id.slice(prefix.length)}` } : ib,
        ),
      };
    }
    return { ...b, id };
  });
}
