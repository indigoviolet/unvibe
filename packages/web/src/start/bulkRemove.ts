/**
 * Issue #485: "remove all merged + closed" on the start page's Reviews
 * heading. Pure matching + label logic over the selected repo's visible
 * reviews (`visibleSessions`); the page wires the matches through the
 * per-row async removal path.
 *
 * `isSettledPr` is the single definition of "this review's PR is done":
 * the session rows fade on it, and the heading action counts and
 * removes by it — never by a copy of the condition.
 */
import type { PrState } from "@unvibe/shared";

/** True when the review's PR is merged or closed (the faded-row state). */
export function isSettledPr(prState: PrState | undefined): boolean {
  return prState === "merged" || prState === "closed";
}

/** The reviews whose PR is merged or closed, in list order. */
export function settledPrReviews<T extends { prState?: PrState }>(sessions: readonly T[]): T[] {
  return sessions.filter((s) => isSettledPr(s.prState));
}

export interface BulkRemovePlan<T> {
  /** Every matching review, in list order. */
  reviews: T[];
  /** How many of the matches are merged PRs. */
  merged: number;
  /** How many of the matches are closed (unmerged) PRs. */
  closed: number;
  /** The heading button's label, or null when nothing matches. */
  label: string | null;
}

/**
 * Count the merged/closed matches and name the heading action:
 * "Remove merged (N)", "Remove closed (N)" or
 * "Remove merged & closed (N)" — null (never "(0)") when none match.
 */
export function bulkRemovePlan<T extends { prState?: PrState }>(sessions: readonly T[]): BulkRemovePlan<T> {
  const reviews = settledPrReviews(sessions);
  let merged = 0;
  let closed = 0;
  for (const s of reviews) {
    if (s.prState === "merged") merged++;
    else closed++;
  }
  const label =
    reviews.length === 0
      ? null
      : merged > 0 && closed > 0
        ? `Remove merged & closed (${reviews.length})`
        : merged > 0
          ? `Remove merged (${merged})`
          : `Remove closed (${closed})`;
  return { reviews, merged, closed, label };
}
