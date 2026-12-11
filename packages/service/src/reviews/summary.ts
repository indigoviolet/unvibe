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
  isBriefReview,
  isDefaultGuideTitle,
  isDocumentReview,
  isWebReview,
  prStateFromGh,
  type PrReviewDecision,
  type PrState,
  type ReviewSnapshot,
} from "@unvibe/shared";
import type { DatabaseSync } from "../store/index.js";

export type SummaryKind = "change" | "document" | "web" | "brief";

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
  /** All core stages done. */
  guideReady: boolean;
  /** Set only when a core stage errored. */
  pipelineError?: string | undefined;
  hasCards: boolean;
  prState?: PrState | undefined;
  reviewDecision?: PrReviewDecision | undefined;
  /** Issue #468: the review's Guide persona id (stored from the snapshot on every write). */
  guidePersonaId: string;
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
  const kind: SummaryKind = isBriefReview(snapshot)
    ? "brief"
    : isWebReview(snapshot)
      ? "web"
      : isDocumentReview(snapshot)
        ? "document"
        : "change";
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
  // Guide status fallbacks for the list (no snapshot parse at read time),
  // the same rules the list applied to the snapshot before #454: all core
  // stages done → ready; a core-stage error → error (first stored error
  // message); otherwise cards alone mean ready unless the pipeline is off.
  const stages = snapshot.pipeline?.stages as
    | Record<string, "pending" | "running" | "done" | "error">
    | undefined;
  const core = CORE_STAGES.map((s) => stages?.[s] ?? "pending");
  // Issue #475: a brief's only core stage is the brief run itself.
  const guideReady =
    kind === "brief" ? stages?.brief === "done" : stages !== undefined && core.every((v) => v === "done");
  let pipelineError: string | undefined;
  if (kind === "brief") {
    if (stages?.brief === "error") {
      const errs = snapshot.pipeline?.errors as Record<string, string | undefined> | undefined;
      pipelineError = errs?.brief ?? "The brief run failed";
    }
  } else if (stages !== undefined && core.some((v) => v === "error")) {
    const errs = snapshot.pipeline?.errors;
    const first = errs ? Object.values(errs)[0] : undefined;
    pipelineError = typeof first === "string" ? first : "A pipeline stage failed";
  }
  const hasCards = (snapshot.pages ?? []).some((p) => (p.cards ?? []).length > 0);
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
    ...(pipelineError !== undefined ? { pipelineError } : {}),
    hasCards,
    ...(prState !== undefined ? { prState } : {}),
    ...(reviewDecision !== undefined ? { reviewDecision } : {}),
    guidePersonaId: snapshot.review.guidePersonaId,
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
       guide_ready = ?, pipeline_error = ?, has_cards = ?,
       pr_state = ?, pr_review_decision = ?, web_page_key = ?, web_host = ?, web_questions = ?,
       guide_persona_id = ?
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
    summary.hasCards ? 1 : 0,
    summary.prState ?? null,
    summary.reviewDecision ?? null,
    summary.webPageKey ?? null,
    summary.webHost ?? null,
    summary.webQuestions,
    summary.guidePersonaId,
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
