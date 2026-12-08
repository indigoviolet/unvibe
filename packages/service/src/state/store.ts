/**
 * ReviewStore: durable per-review snapshots with revisioned patches.
 *
 * The piece every later milestone builds on. Contract for other agents:
 *
 * ```ts
 * const store = new ReviewStore(db, bus);
 * store.putSnapshot(reviewId, snapshot);          // create (rev 1) / replace
 * store.getSnapshot(reviewId);                    // ReviewSnapshot | null
 * await store.mutate(reviewId, (draft) => {       // edit a draft; atomic
 *   draft.hunkStates.push({ contentHash, folded: false, reviewed: true });
 * });
 * // → { baseRev, headRev, ops, snapshot }; publishes
 * //   { type: "patch", baseRev, headRev, ops } on the review's bus.
 * ```
 *
 * Guarantees:
 * - `mutate` bumps `rev` by exactly 1 per non-empty change, computes the
 *   RFC 6902 ops for exactly what changed (immer patches → JSON Pointer),
 *   persists the new snapshot + rev in SQLite inside one transaction, and
 *   publishes the patch event only after the commit.
 * - Mutations are serialised per review (a promise chain): concurrent
 *   `mutate` calls apply in order, each seeing the previous one's result.
 *   No-op recipes (zero patches) skip the write, the bump, and the publish.
 * - A service restart loses nothing: snapshots + revs live in the
 *   `review_snapshots` table; reopening the DB restores them verbatim.
 * - Parsed snapshots are cached in memory (#453): `getSnapshot` parses
 *   once per commit, `mutate` produces from the cached object and the DB
 *   stays durable (every commit still writes). The cache is dropped on
 *   review delete (`drop`) and data reset (`clear`); callers must never
 *   mutate the returned object in place (recipes edit the immer draft).
 */
import { enablePatches, produceWithPatches, type WritableDraft } from "immer";
import type { ReviewFile, ReviewSnapshot, StatePatchOp } from "@unvibe/shared";
import type { EventBus } from "../events.js";
import { transaction, type DatabaseSync } from "../store/index.js";
import { immerPatchesToOps } from "./patch.js";
import { benchEnabled, noteSlowOp, noteSnapshotRead, noteSnapshotWrite } from "../bench.js";
import { readStoredReviewData } from "../ingest/complete.js";
import { deriveReviewSummary, writeReviewSummary } from "../reviews/summary.js";
import { loadVersionFiles, saveVersionFiles } from "../versions/files.js";
import { listVersions } from "../versions/rows.js";

// Immer's patch plugin is opt-in; every mutate below needs it.
enablePatches();

/** Recipe editing a draft of the snapshot (immer draft; return void). */
export type SnapshotRecipe = (draft: WritableDraft<ReviewSnapshot>) => void;

/**
 * Issue #453: the change log keeps only the last N entries. Consumers
 * (prompts, change lists) read recent entries; cursors that point below
 * the retained window simply see fewer old entries. Enforced inside the
 * mutate draft so every writer is covered with no recipe changes.
 */
export const LOG_TAIL_CAP = 200;

export interface MutateResult {
  baseRev: number;
  headRev: number;
  ops: StatePatchOp[];
  snapshot: ReviewSnapshot;
}

export class ReviewStore {
  /** Per-review serialisation chains (reviewId → tail promise). */
  private tails = new Map<string, Promise<void>>();
  /**
   * Parsed-snapshot cache (#453): last committed snapshot per review.
   * Written on every commit (`putSnapshot`, `applyMutateInner`), read by
   * `getSnapshot`; entries die on `drop` / `clear`. Mutations stay
   * serialised per review, so the cache always holds the latest commit.
   */
  private cache = new Map<string, ReviewSnapshot>();

  constructor(
    private readonly db: DatabaseSync,
    private readonly bus: EventBus,
  ) {}

  /**
   * Latest durable snapshot, or null when the review is unknown. The
   * stored row carries no `files` (#454); they are joined from
   * `review_version_files` for the snapshot's version on load, so the
   * returned object always has the current version's files. Returns
   * the cached object — callers must treat it as read-only.
   */
  getSnapshot(reviewId: string): ReviewSnapshot | null {
    const t0 = performance.now();
    try {
      const hit = this.cache.get(reviewId);
      if (hit !== undefined) return hit;
      const snapshot = this.loadJoined(reviewId);
      if (snapshot) this.cache.set(reviewId, snapshot);
      return snapshot;
    } finally {
      noteSlowOp("snapshot-get", performance.now() - t0);
    }
  }

  /**
   * Read the stored (files-stripped) snapshot and join the current
   * version's files. Null when the review is unknown. Never touches the
   * cache — callers populate it.
   */
  private loadJoined(reviewId: string): ReviewSnapshot | null {
    const row = this.db
      .prepare("SELECT rev, snapshot FROM review_snapshots WHERE review_id = ?")
      .get(reviewId) as { rev: number; snapshot: string } | undefined;
    if (!row) return null;
    if (benchEnabled) noteSnapshotRead(row.snapshot.length);
    const snapshot = JSON.parse(row.snapshot) as ReviewSnapshot;
    snapshot.rev = row.rev;
    snapshot.files = this.filesFor(reviewId, snapshot.version.n);
    // Issue #454: idMapping lives only in the versions table; join it
    // back so in-memory snapshots (and every reader) keep working.
    try {
      const versions = listVersions(this.db, reviewId);
      if (versions.length > 0) {
        snapshot.review.versions = versions;
        const cur = versions.find((v) => v.n === snapshot.version.n);
        snapshot.version = { ...snapshot.version, idMapping: cur?.idMapping ?? {} };
      }
    } catch {
      // Table missing (bare test DB): the stored snapshot stands alone.
    }
    return snapshot;
  }

  /** Current version's files (never stored on the snapshot row). */
  private filesFor(reviewId: string, version: number): ReviewFile[] {
    if (version < 1) return [];
    try {
      return loadVersionFiles(this.db, reviewId, version) ?? [];
    } catch {
      return [];
    }
  }

  /**
   * Serialise a snapshot with its files and idMappings stripped (#454:
   * the per-tick write holds neither the diff nor the remap table —
   * both join back at load). Empty placeholders keep the stored JSON
   * parseable as the snapshot type.
   */
  private strippedBody(snapshot: ReviewSnapshot): string {
    const { files: _strippedFiles, version, review, ...rest } = snapshot;
    void _strippedFiles;
    return JSON.stringify({
      ...rest,
      files: [] as ReviewFile[],
      version: { ...version, idMapping: {} },
      review: {
        ...review,
        versions: (review.versions ?? []).map((v) => ({ ...v, idMapping: {} })),
      },
    });
  }

  /** Refresh the summary columns from a full snapshot (same transaction). */
  private writeSummary(reviewId: string, snapshot: ReviewSnapshot): void {
    try {
      const stored = readStoredReviewData(this.db, reviewId);
      writeReviewSummary(this.db, reviewId, deriveReviewSummary(snapshot, stored.title));
    } catch {
      // Standalone ReviewStore without a reviews row (unit tests):
      // summaries only exist for real reviews.
    }
  }

  /**
   * Whether the review has a snapshot row, without parsing it (#453:
   * the hot `isReviewGone` check — never a full read). A cache entry
   * means the row exists; otherwise a PK existence probe decides.
   */
  exists(reviewId: string): boolean {
    if (this.cache.has(reviewId)) return true;
    try {
      const row = this.db
        .prepare("SELECT 1 AS one FROM review_snapshots WHERE review_id = ?")
        .get(reviewId) as { one: number } | undefined;
      return row !== undefined;
    } catch {
      return false;
    }
  }

  /** Forget one review's cached snapshot (review delete). */
  drop(reviewId: string): void {
    this.cache.delete(reviewId);
  }

  /** Forget every cached snapshot (data reset). */
  clear(): void {
    this.cache.clear();
  }

  /**
   * Create (or wholesale replace) a review's snapshot. The snapshot's own
   * `rev` is used (normalised to ≥ 1). Prefer `mutate` for updates so
   * subscribers get patches.
   */
  putSnapshot(reviewId: string, snapshot: ReviewSnapshot): void {
    const rev = snapshot.rev >= 1 ? Math.floor(snapshot.rev) : 1;
    // Clone on the way in: the cache must never alias the caller's
    // object (a later mutate freezes shared subtrees through immer's
    // structural sharing, which would freeze the caller's object too).
    // Puts are cold-path (ingest/create), so the clone is never hot.
    const full: ReviewSnapshot = { ...structuredClone(snapshot), rev };
    transaction(this.db, () => {
      this.db
        .prepare(
          "INSERT INTO review_snapshots (review_id, rev, snapshot, updated_at) VALUES (?, ?, ?, ?) " +
            "ON CONFLICT(review_id) DO UPDATE SET rev = excluded.rev, snapshot = excluded.snapshot, updated_at = excluded.updated_at",
        )
        .run(reviewId, rev, this.strippedBody(full), Date.now());
      if (full.version.n >= 1 && (full.files ?? []).length > 0) {
        saveVersionFiles(this.db, reviewId, full.version.n, full.files ?? []);
      }
      this.writeSummary(reviewId, full);
    });
    this.cache.set(reviewId, full);
  }

  /**
   * Atomically apply a recipe to the snapshot. Serialised per review;
   * resolves with the new snapshot + the exact patch ops published.
   * Rejects with `unknown review <id>` when no snapshot exists.
   * `why` names the mutate site for bench write attribution (#453).
   */
  mutate(reviewId: string, recipe: SnapshotRecipe, why = "unknown"): Promise<MutateResult> {
    const prev = this.tails.get(reviewId) ?? Promise.resolve();
    const cur = prev.then(() => this.applyMutate(reviewId, recipe, why));
    const tail = cur.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(reviewId, tail);
    void tail.then(() => {
      if (this.tails.get(reviewId) === tail) this.tails.delete(reviewId);
    });
    return cur;
  }

  private applyMutate(reviewId: string, recipe: SnapshotRecipe, why: string): MutateResult {
    const t0 = performance.now();
    try {
      return this.applyMutateInner(reviewId, recipe, why);
    } finally {
      noteSlowOp(`mutate:${why}`, performance.now() - t0);
    }
  }

  private applyMutateInner(reviewId: string, recipe: SnapshotRecipe, why: string): MutateResult {
    // #453: produce from the cached object; a miss reads + parses once
    // and populates the cache. Immer never mutates the base. The recipe
    // runs inside the per-review tail chain, so the cache always holds
    // the latest committed snapshot here.
    let before = this.cache.get(reviewId);
    if (before === undefined) {
      const loaded = this.loadJoined(reviewId);
      if (!loaded) throw new Error(`unknown review ${reviewId}`);
      this.cache.set(reviewId, loaded);
      before = loaded;
    }
    const baseRev = before.rev;

    const [next, patches] = produceWithPatches(before, (draft) => {
      recipe(draft);
      if (draft.logTail.length > LOG_TAIL_CAP) {
        draft.logTail.splice(0, draft.logTail.length - LOG_TAIL_CAP);
      }
    });
    if (patches.length === 0) {
      return { baseRev, headRev: baseRev, ops: [], snapshot: before };
    }
    const headRev = baseRev + 1;
    const snapshot: ReviewSnapshot = { ...next, rev: headRev };
    const ops = immerPatchesToOps(patches);
    const stripped = this.strippedBody(snapshot);
    if (benchEnabled) noteSnapshotWrite(stripped.length, why);

    transaction(this.db, () => {
      this.db
        .prepare("UPDATE review_snapshots SET rev = ?, snapshot = ? WHERE review_id = ?")
        .run(headRev, stripped, reviewId);
      if (ops.some((o) => o.path === "/files" || o.path.startsWith("/files/"))) {
        if (snapshot.version.n >= 1) saveVersionFiles(this.db, reviewId, snapshot.version.n, snapshot.files ?? []);
      }
      this.writeSummary(reviewId, snapshot);
    });
    this.cache.set(reviewId, snapshot);

    // Publish only after the durable commit.
    this.bus.publish(reviewId, { type: "patch", baseRev, headRev, ops });
    return { baseRev, headRev, ops, snapshot };
  }
}
