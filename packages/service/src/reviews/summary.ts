/**
 * Review summary columns (issue #454): the front-screen list, the repo
 * change marks, the extension's web-review lookup and the startup resume
 * read these `reviews` columns — never the snapshot JSON.
 *
 * Derived from the full snapshot on every snapshot write (same SQLite
 * transaction, via `writeReviewSummary`), so the columns never drift.
 * `last_opened` is the one exception: only `markReviewOpened` writes it
 * (an explicit open), never a background mutate.
 */
import {
  hasNewCommits,
  isDefaultGuideTitle,
  isDocumentReview,
  isWebReview,
  prStateFromGh,
  type PrReviewDecision,
  type PrState,
  type ReviewSnapshot,
} from "@unvibe/shared";
import type { DatabaseSync } from "../store/index.js";

export type SummaryKind = "change" | "document" | "web";

/** Derived summary values, minus `last_opened` (written only on open). */
export interface DerivedSummary {
  kind: SummaryKind;
  title: string;
  ingestStatus: string;
  ingestStep: string | null;
  ingestError: string | null;
  stale: boolean;
  totalHunks: number;
  reviewedHunks: number;
  pendingComments: number;
  guideReady: boolean;
  pipelineError?: string | undefined;
  prState?: PrState | undefined;
  reviewDecision?: PrReviewDecision | undefined;
  webPageKey?: string | undefined;
  webHost?: string | undefined;
  webQuestions: number;
}

export function titleFor(dataTitle: string, snapshot: ReviewSnapshot | null, branch: string): string {
  if (dataTitle.trim() !== "") return dataTitle;
  const root = snapshot?.pages?.find((p) => p.id === "root")?.title;
  if (root && root.trim() !== "" && !isDefaultGuideTitle(root)) return root;
  return branch;
}

const CORE_STAGES = ["reader", "base", "critic", "hunk-pass"] as const;

export function deriveReviewSummary(
  snapshot: ReviewSnapshot,
  storedTitle: string,
): DerivedSummary {
  const kind: SummaryKind = isWebReview(snapshot) ? "web" : isDocumentReview(snapshot) ? "document" : "change";
  const files = snapshot.files ?? [];
  const totalHunks = files.reduce((n, f) => n + (f.hunks?.length ?? 0), 0);
  const reviewedHunks = (snapshot.hunkStates ?? []).filter((s) => s.reviewed).length;
  const pendingComments = (snapshot.annotations ?? []).filter(
    (a) => (a as { post?: boolean }).post && !(a as { postedAt?: number }).postedAt && a.replies.some((r) => r.kind === "comment"),
  ).length;
  // #298: the start page's batched status check only sets the tag
  // (`pendingHeadSha`); a real refresh's `versionStatus` also counts.
  // Issue #413: unreviewed new commits (hunk changes), never a flag.
  const stale =
    hasNewCommits(snapshot.versionStatus) ||
    (snapshot.pendingHeadSha !== undefined && snapshot.pendingHeadSha !== snapshot.version.headSha);
  // #224: PR badges from the gh data stored on the description at
  // ingest/refresh time (no gh call here, per this module's contract).
  const prNumber = snapshot.review.prNumber ?? null;
  const prState = prNumber !== null ? prStateFromGh(snapshot.description?.state, snapshot.description?.isDraft) : undefined;
  const reviewDecision = prNumber !== null ? snapshot.description?.reviewDecision : undefined;
  // Guide readiness for the list (no snapshot parse at read time):
  // all core stages done, or cards with no core error behind them.
  const stages = snapshot.pipeline?.stages as
    | Record<string, "pending" | "running" | "done" | "error">
    | undefined;
  const core = CORE_STAGES.map((s) => stages?.[s] ?? "pending");
  const coreError = core.some((v) => v === "error");
  const hasCards = (snapshot.pages ?? []).some((p) => (p.cards ?? []).length > 0);
  const guideReady = core.every((v) => v === "done") || (hasCards && !coreError);
  const pipelineErrors = snapshot.pipeline?.errors;
  const pipelineError =
    pipelineErrors !== undefined ? Object.values(pipelineErrors).find((e) => typeof e === "string") : undefined;
  const web = isWebReview(snapshot) ? snapshot.web : undefined;
  let webHost: string | undefined;
  if (web) {
    try {
      webHost = new URL(web.url).host;
    } catch {
      webHost = web.url;
    }
  }
  return {
    kind,
    title: titleFor(storedTitle, snapshot, snapshot.review.branch),
    ingestStatus: snapshot.ingest?.status ?? "ready",
    ingestStep: snapshot.ingest?.step ?? null,
    ingestError: snapshot.ingest?.error ?? null,
    stale,
    totalHunks,
    reviewedHunks,
    pendingComments,
    guideReady,
    ...(typeof pipelineError === "string" ? { pipelineError } : {}),
    ...(prState !== undefined ? { prState } : {}),
    ...(reviewDecision !== undefined ? { reviewDecision } : {}),
    ...(web ? { webPageKey: web.pageKey } : {}),
    ...(webHost !== undefined ? { webHost } : {}),
    webQuestions: web ? web.messages.filter((m) => m.role === "user").length : 0,
  };
}

/** Write the derived summary for a snapshot (same transaction as the snapshot write). */
export function writeReviewSummary(
  db: DatabaseSync,
  reviewId: string,
  summary: DerivedSummary,
): void {
  db.prepare(
    `UPDATE reviews SET kind = ?, title = ?, ingest_status = ?, ingest_step = ?, ingest_error = ?,
       stale = ?, total_hunks = ?, reviewed_hunks = ?, pending_comments = ?,
       guide_ready = ?, pipeline_error = ?,
       pr_state = ?, pr_review_decision = ?, web_page_key = ?, web_host = ?, web_questions = ?
     WHERE id = ?`,
  ).run(
    summary.kind,
    summary.title,
    summary.ingestStatus,
    summary.ingestStep,
    summary.ingestError,
    summary.stale ? 1 : 0,
    summary.totalHunks,
    summary.reviewedHunks,
    summary.pendingComments,
    summary.guideReady ? 1 : 0,
    summary.pipelineError ?? null,
    summary.prState ?? null,
    summary.reviewDecision ?? null,
    summary.webPageKey ?? null,
    summary.webHost ?? null,
    summary.webQuestions,
    reviewId,
  );
}

/**
 * Stamp an explicit open (issue #454): the review-page open
 * (`GET /api/reviews/:id`, once per page load) and the create /
 * retry / resume flows. Background reads, job writes, WS traffic and
 * historical (`?version=n`) reads never touch it, so they never reorder
 * the front-screen list. Best effort; never throws.
 */
export function markReviewOpened(db: DatabaseSync, reviewId: string, now: number = Date.now()): void {
  try {
    db.prepare("UPDATE reviews SET last_opened = ? WHERE id = ?").run(now, reviewId);
  } catch {
    // Reviews row missing (snapshot-only test DB): ignore.
  }
}
