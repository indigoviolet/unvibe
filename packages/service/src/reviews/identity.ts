/**
 * Review identity for the review page (issue #450).
 *
 * Serve-time derivation from already-stored data: the reviews row (title,
 * branch, PR number), the repos row (owner, name) and the snapshot's own
 * PR data (root page title, description state/decision). Nothing stored
 * changes shape, so there is no DATA_FORMAT bump: the route attaches the
 * identity to the snapshot it serves, and WS patches never touch it. PR
 * state and decision stay live through the description patches exactly
 * as before — the client keeps its description-first priority, with the
 * identity as the fallback where the reviews-list summary used to be.
 */
import {
  githubPrUrl,
  prStateFromGh,
  type ReviewPageIdentity,
  type ReviewSnapshot,
} from "@unvibe/shared";
import { titleFor } from "./summary.js";

export interface IdentityInputs {
  /** Stored review title (`reviews.data.title`), if any. */
  dataTitle: string;
  branch: string;
  prNumber: number | null;
  /** Repos row owner/name (null when the repo row is gone). */
  owner: string | null;
  name: string | null;
  repoId: string;
  snapshot: ReviewSnapshot | null;
}

/**
 * Identity for one review. The title, owner/name fallbacks and PR badge
 * rules are exactly the front-screen list's (`listReviewSummaries`), so
 * the review page shows what the list would show — without fetching it.
 */
export function buildReviewIdentity(input: IdentityInputs): ReviewPageIdentity {
  const { snapshot } = input;
  const owner = input.owner ?? "local";
  const name = input.name ?? input.repoId;
  const prNumber = input.prNumber ?? undefined;
  // Same link rule the review page always used: PR reviews link out,
  // branch reviews and the demo never do (issue #341 links the real
  // demo PR through its repos row instead).
  const prUrl = prNumber !== undefined && owner !== "demo" ? githubPrUrl(owner, name, prNumber) : null;
  const identity: ReviewPageIdentity = {
    repoOwner: owner,
    repoName: name,
    title: titleFor(input.dataTitle, snapshot, input.branch),
    branch: input.branch,
    prUrl,
  };
  if (prNumber !== undefined) identity.prNumber = prNumber;
  // #224: PR badges from the gh data stored on the description at
  // ingest/refresh time (no gh call here, same as the list).
  const prState = input.prNumber !== null ? prStateFromGh(snapshot?.description?.state, snapshot?.description?.isDraft) : undefined;
  if (prState !== undefined) identity.prState = prState;
  const reviewDecision = input.prNumber !== null ? snapshot?.description?.reviewDecision : undefined;
  if (reviewDecision !== undefined) identity.reviewDecision = reviewDecision;
  return identity;
}
