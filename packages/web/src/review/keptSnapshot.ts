/**
 * Kept review snapshots (issue #450).
 *
 * Web-only cache: the last snapshot served per review lives in IndexedDB
 * (via `idb-keyval`, one key per review plus a small index entry), with
 * an in-memory copy in front. A reopen paints the kept guide and title
 * at once while the fresh snapshot loads in the background; a failed
 * fetch keeps what's shown. The store's rev gating (`incoming.rev < rev`
 * is ignored) keeps a stale kept copy from clobbering newer WS state.
 *
 * Storage keys, shape and limits:
 * - keys `unvibe.review.keptSnapshot.v1:<reviewId>` holding
 *   `{ version: 1, openedAt, snapshot }`, plus index key
 *   `unvibe.review.keptIndex.v1` holding `{ version: 1, entries }`
 *   (versioned: a version mismatch or a malformed entry is dropped,
 *   never thrown on; there are no older shapes to read);
 * - at most the last 20 opened reviews (least recently opened evicted
 *   first);
 * - IndexedDB unavailable: carry on with the in-memory copy.
 */
import { del, get, keys, set } from "idb-keyval";
import type { ReviewSnapshot } from "@unvibe/shared";

/** Versioned key prefix: bump to drop every kept snapshot at once. */
export const KEPT_SNAPSHOT_PREFIX = "unvibe.review.keptSnapshot.v1:";

/** Versioned index key: bump alongside the prefix. */
export const KEPT_SNAPSHOT_INDEX_KEY = "unvibe.review.keptIndex.v1";

/** How many reviews are kept at most (least recently opened evicted first). */
export const MAX_KEPT_SNAPSHOTS = 20;

const STORE_VERSION = 1;

interface StoredEntry {
  version: unknown;
  openedAt: unknown;
  snapshot: unknown;
}

interface StoredIndex {
  version: unknown;
  entries: unknown;
}

/** Storage key for one review (pure: unit-tested). */
export function keptSnapshotKey(reviewId: string): string {
  return `${KEPT_SNAPSHOT_PREFIX}${reviewId}`;
}

/** Minimal shape check: the kept snapshot must belong to this review and carry a rev (pure: unit-tested). */
export function isUsableKeptSnapshot(value: unknown, reviewId: string): value is ReviewSnapshot {
  if (typeof value !== "object" || value === null) return false;
  const snap = value as Record<string, unknown>;
  const review = snap.review as Record<string, unknown> | undefined;
  if (typeof review !== "object" || review === null || review.id !== reviewId) return false;
  if (typeof snap.rev !== "number" || !Number.isFinite(snap.rev)) return false;
  if (!Array.isArray(snap.pages) || !Array.isArray(snap.files) || !Array.isArray(snap.jobs)) return false;
  return true;
}

function toStoredEntry(value: unknown, reviewId: string): { openedAt: number; snapshot: ReviewSnapshot } | null {
  if (typeof value !== "object" || value === null) return null;
  const e = value as StoredEntry;
  if (e.version !== STORE_VERSION) return null;
  if (typeof e.openedAt !== "number" || !Number.isFinite(e.openedAt) || e.openedAt <= 0) return null;
  if (!isUsableKeptSnapshot(e.snapshot, reviewId)) return null;
  return { openedAt: e.openedAt, snapshot: e.snapshot };
}

interface IndexEntry {
  id: string;
  openedAt: number;
}

function toIndex(value: unknown): IndexEntry[] | null {
  if (typeof value !== "object" || value === null) return null;
  const d = value as StoredIndex;
  if (d.version !== STORE_VERSION) return null;
  if (!Array.isArray(d.entries)) return null;
  const out: IndexEntry[] = [];
  for (const e of d.entries) {
    if (typeof e !== "object" || e === null) return null;
    const { id, openedAt } = e as { id: unknown; openedAt: unknown };
    if (typeof id !== "string" || id === "") return null;
    if (typeof openedAt !== "number" || !Number.isFinite(openedAt) || openedAt <= 0) return null;
    out.push({ id, openedAt });
  }
  return out;
}

/**
 * Index after recording an open: the review stamped with `now`, oldest
 * `openedAt` evicted beyond the cap. Returns the surviving entries and
 * the evicted ids (pure: unit-tested).
 */
export function recordOpen(
  entries: IndexEntry[],
  reviewId: string,
  now: number,
  max: number = MAX_KEPT_SNAPSHOTS,
): { entries: IndexEntry[]; evicted: string[] } {
  const next = entries.filter((e) => e.id !== reviewId);
  next.push({ id: reviewId, openedAt: now });
  next.sort((a, b) => a.openedAt - b.openedAt);
  const evicted: string[] = [];
  while (next.length > max) {
    const first = next.shift();
    if (first) evicted.push(first.id);
  }
  return { entries: next, evicted };
}

// In-memory copy in front of IndexedDB. `null` values mean "not loaded
// yet" (IDB read pending or unavailable); a loaded miss stays absent.
const mem = new Map<string, { openedAt: number; snapshot: ReviewSnapshot }>();
let memIndex: IndexEntry[] | null = null;
let indexLoaded = false;

function memGet(reviewId: string): ReviewSnapshot | null {
  return mem.get(reviewId)?.snapshot ?? null;
}

/**
 * Whether a kept snapshot may paint (issue #450): only when the store
 * holds no snapshot for this review yet. The store's rev gate accepts
 * equal revs (live job lists merge without a rev bump), so a kept copy
 * resolving after the fresh fetch would downgrade the jobs list — the
 * guard keeps the fresher fetch. WS patches queued before any snapshot
 * still drain against whichever snapshot lands first.
 * (pure: unit-tested).
 */
export function shouldApplyKept(current: ReviewSnapshot | null, reviewId: string): boolean {
  return current === null || current.review.id !== reviewId;
}

/** Kept snapshot from the in-memory copy only (synchronous, may miss before the IDB read lands). */
export function getKeptSnapshotSync(reviewId: string): ReviewSnapshot | null {
  if (!reviewId) return null;
  try {
    return memGet(reviewId);
  } catch {
    return null;
  }
}

/**
 * Kept snapshot for a review, or null when nothing usable is kept.
 * Never throws: IndexedDB may be unavailable and the entry may be
 * missing or malformed (dropped, never surfaced).
 */
export async function loadKeptSnapshot(reviewId: string): Promise<ReviewSnapshot | null> {
  if (!reviewId) return null;
  const sync = getKeptSnapshotSync(reviewId);
  if (sync) return sync;
  try {
    const stored = await get(keptSnapshotKey(reviewId));
    const entry = toStoredEntry(stored, reviewId);
    if (!entry) {
      if (stored !== undefined) await del(keptSnapshotKey(reviewId)).catch(() => {});
      return null;
    }
    mem.set(reviewId, entry);
    return entry.snapshot;
  } catch {
    return null;
  }
}

/**
 * Remember a successfully fetched snapshot, stamped with the open time.
 * Evicts the least recently opened reviews beyond the cap (memory and
 * IndexedDB). Never throws.
 */
export async function setKeptSnapshot(reviewId: string, snapshot: ReviewSnapshot): Promise<void> {
  if (!reviewId || !isUsableKeptSnapshot(snapshot, reviewId)) return;
  const now = Date.now();
  try {
    mem.set(reviewId, { openedAt: now, snapshot });
    const index = await readIndex();
    const { entries, evicted } = recordOpen(index, reviewId, now);
    memIndex = entries;
    indexLoaded = true;
    await set(keptSnapshotKey(reviewId), { version: STORE_VERSION, openedAt: now, snapshot });
    await set(KEPT_SNAPSHOT_INDEX_KEY, { version: STORE_VERSION, entries });
    for (const id of evicted) {
      if (id === reviewId) continue;
      mem.delete(id);
      await del(keptSnapshotKey(id)).catch(() => {});
    }
    // Entries evicted by a concurrent writer while this set was in
    // flight: drop them from memory so a stale copy can't serve.
    const live = new Set(entries.map((e) => e.id));
    for (const id of [...mem.keys()]) {
      if (!live.has(id)) mem.delete(id);
    }
  } catch {
    // Carry on with the in-memory copy (or without any cache at all).
  }
}

async function readIndex(): Promise<IndexEntry[]> {
  if (indexLoaded && memIndex !== null) return memIndex;
  try {
    // Reconcile with whatever keys actually exist: an index lost to a
    // cleared store rebuilds from the surviving keys (stamped now, so a
    // fresh eviction order starts here rather than dropping everything).
    const all = await keys();
    const known = new Set(
      all
        .filter((k): k is string => typeof k === "string" && k.startsWith(KEPT_SNAPSHOT_PREFIX))
        .map((k) => k.slice(KEPT_SNAPSHOT_PREFIX.length)),
    );
    const stored = await get(KEPT_SNAPSHOT_INDEX_KEY);
    const parsed = toIndex(stored);
    const now = Date.now();
    const entries = (parsed ?? [...known].map((id) => ({ id, openedAt: now }))).filter((e) => known.has(e.id));
    memIndex = entries;
    indexLoaded = true;
    return entries;
  } catch {
    return memIndex ?? [];
  }
}

/** Forget one review (test teardown). Never throws. */
export async function clearKeptSnapshot(reviewId: string): Promise<void> {
  try {
    mem.delete(reviewId);
    await del(keptSnapshotKey(reviewId)).catch(() => {});
    const index = (await readIndex()).filter((e) => e.id !== reviewId);
    memIndex = index;
    await set(KEPT_SNAPSHOT_INDEX_KEY, { version: STORE_VERSION, entries: index }).catch(() => {});
  } catch {
    // Ignore: caching is best effort.
  }
}

/** Reset the in-memory copy (tests only: forces a re-read from storage). */
export function __resetKeptSnapshotsForTests(): void {
  mem.clear();
  memIndex = null;
  indexLoaded = false;
}
