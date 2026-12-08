/**
 * Ingest-completion row writes (issue #454): the reviews row refresh
 * (branch / PR number / current version / display title), the versions
 * row, and the per-version files row for version 1.
 *
 * Extracted from the open-review route so the title rule is unit
 * testable: a title passed at create is kept; otherwise the ingested
 * title (PR title or branch name) is stored.
 */
import type { ReviewSnapshot } from "@unvibe/shared";
import { deriveReviewSummary, writeReviewSummary } from "../reviews/summary.js";
import { transaction, type DatabaseSync } from "../store/index.js";
import { saveVersionFiles } from "../versions/files.js";

/** Stored `reviews.data` shape: display title + whether it was passed at create. */
export interface StoredReviewData {
  title: string;
  /** True when the title was passed explicitly at create (never overwritten). */
  titlePassed?: boolean;
  author?: string;
}

export function readStoredReviewData(db: DatabaseSync, reviewId: string): StoredReviewData {
  try {
    const row = db.prepare("SELECT data FROM reviews WHERE id = ?").get(reviewId) as
      | { data: string }
      | undefined;
    if (!row) return { title: "" };
    const data = JSON.parse(row.data) as Partial<StoredReviewData>;
    return {
      title: typeof data.title === "string" ? data.title : "",
      ...(data.titlePassed === true ? { titlePassed: true as const } : {}),
      ...(typeof data.author === "string" ? { author: data.author } : {}),
    };
  } catch {
    return { title: "" };
  }
}

/**
 * Display title for the completed ingest: the stored title when it was
 * passed at create, else the ingested title (PR title or branch name).
 */
export function completedTitle(stored: StoredReviewData, ingestedTitle: string): string {
  if (stored.titlePassed === true && stored.title.trim() !== "") return stored.title;
  return ingestedTitle;
}

/**
 * Refresh the stored title (issue #454): a retitled PR updates the
 * display title on Refresh — unless the title was passed at create,
 * which always wins. Returns true when the stored title changed (the
 * caller re-derives the summary columns).
 */
export function refreshStoredTitle(db: DatabaseSync, reviewId: string, title: string): boolean {
  const stored = readStoredReviewData(db, reviewId);
  if (stored.titlePassed === true) return false;
  if (title.trim() === "" || stored.title === title) return false;
  try {
    db.prepare("UPDATE reviews SET data = ? WHERE id = ?").run(
      JSON.stringify({ ...stored, title }),
      reviewId,
    );
    return true;
  } catch {
    return false;
  }
}

export function writeIngestCompletedRows(
  db: DatabaseSync,
  reviewId: string,
  snapshot: ReviewSnapshot,
  ingestedTitle: string,
): void {
  const stored = readStoredReviewData(db, reviewId);
  const title = completedTitle(stored, ingestedTitle);
  transaction(db, () => {
    db.prepare("UPDATE reviews SET branch = ?, pr_number = ?, current_version = ?, data = ? WHERE id = ?").run(
      snapshot.review.branch,
      snapshot.review.prNumber ?? null,
      snapshot.review.currentVersion,
      JSON.stringify({ ...stored, title }),
      reviewId,
    );
    db.prepare(
      "INSERT INTO versions (review_id, n, head_sha, merge_base_sha, base_ref, fetched_at, id_mapping) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(review_id, n) DO NOTHING",
    ).run(
      reviewId,
      snapshot.version!.n,
      snapshot.version!.headSha,
      snapshot.version!.mergeBaseSha,
      snapshot.version!.baseRef,
      snapshot.version!.fetchedAt,
      JSON.stringify(snapshot.version!.idMapping),
    );
    saveVersionFiles(db, reviewId, snapshot.version!.n, snapshot.files!);
    // The completion mutate re-derives this, but the row is correct
    // even if that mutate never runs.
    writeReviewSummary(db, reviewId, deriveReviewSummary(snapshot, title));
  });
}
