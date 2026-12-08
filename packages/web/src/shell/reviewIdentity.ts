/**
 * Review identity shared by the review top bar, the review bar and the
 * debug page: the short `owner/name#N` (or branch) label, the full title,
 * and the GitHub PR URL when the review has a PR.
 *
 * Issue #254: document reviews show the document's short name (its
 * `DocumentContent.title`, the H1 or first heading) with the document
 * icon, instead of the first context repo.
 *
 * Issue #450: the identity rides the snapshot itself (served by
 * `GET /api/reviews/:id`, kept in the browser across reopens), so the
 * review page never fetches the reviews list. The snapshot and summaries
 * carry no PR URL field, so the URL is the canonical `github.com` pull
 * URL built from the owner/name/number the service already reports.
 * Branch reviews have no link; the demo links the real
 * urllib3/urllib3#5020 (issue #341).
 */
import type { PrReviewDecision, PrState } from "@unvibe/shared";
import { isDefaultGuideTitle, isDocumentReview, prStateFromGh } from "@unvibe/shared";
import { useReview } from "../state/store.js";

export interface ReviewIdentity {
  /** `owner/name#N`, `owner/name`, the branch, the review id, or the document title. */
  short: string;
  /** Full title with the same fallbacks the top bar always used. */
  title: string;
  prUrl: string | null;
  /** #224: PR state/decision from the snapshot (branch reviews: undefined). */
  prState?: PrState;
  reviewDecision?: PrReviewDecision;
}

export function useReviewIdentity(reviewId: string): ReviewIdentity {
  // #450: snapshot only — no reviews-list fetch. On reopen this is the
  // kept snapshot, so the title arrives with the first paint instead of
  // flashing the branch name while the list loads.
  const snapshot = useReview((s) => s.snapshot);
  const identity = snapshot?.identity;

  const repoId = snapshot?.review.repoId;
  const prNumber = identity?.prNumber ?? snapshot?.review.prNumber;
  const branch = identity?.branch ?? snapshot?.review.branch ?? "";
  const owner = identity?.repoOwner ?? (repoId === "demo" ? "demo" : null);
  const name = identity?.repoName ?? (repoId === "demo" ? "urllib3-5020" : null);
  // #254: a document review is named by its document, never by one of its
  // context repos. No filename is stored, so the short name is the
  // document's own title (the H1/first heading `DocumentContent.title`
  // already holds), falling back to the stored review title the served
  // identity carries. Change reviews never take this branch.
  const docTitle =
    snapshot && isDocumentReview(snapshot)
      ? (snapshot.document.title?.trim() !== "" ? snapshot.document.title : (identity?.title ?? null))
      : null;
  const short =
    docTitle && docTitle.trim() !== ""
      ? docTitle
      : owner && name
        ? prNumber !== undefined
          ? `${owner}/${name}#${prNumber}`
          : `${owner}/${name}`
        : branch || reviewId;
  const rootTitle = snapshot?.pages.find((p) => p.kind === "root")?.title;
  const identityTitle = identity?.title;
  const title =
    identityTitle && !isDefaultGuideTitle(identityTitle)
      ? identityTitle
      : rootTitle && !isDefaultGuideTitle(rootTitle)
        ? rootTitle
        : branch || reviewId;
  // The served identity already carries the PR URL (built with the same
  // rule the top bar always used); absent only before the first snapshot.
  const prUrl = identity?.prUrl ?? null;
  // #230: badges read the live snapshot first (refresh updates it via the
  // WS patch even when the head is steady), falling back to the served
  // identity where the reviews-list summary used to be.
  const snapPrState =
    snapshot?.description?.source === "pr"
      ? prStateFromGh(snapshot.description.state, snapshot.description.isDraft)
      : undefined;
  const snapDecision =
    snapshot?.description?.source === "pr" ? snapshot.description.reviewDecision : undefined;
  const prState = snapPrState ?? identity?.prState;
  const reviewDecision = snapDecision ?? identity?.reviewDecision;
  return {
    short,
    title,
    prUrl,
    ...(prState !== undefined ? { prState } : {}),
    ...(reviewDecision !== undefined ? { reviewDecision } : {}),
  };
}
