/**
 * Front-screen review list (PRD §4.2): every review opened before, across
 * ALL repos, most recent first.
 *
 * Summaries come from the `reviews` summary columns (issue #454) plus
 * the repos row and the versions count — the snapshot JSON is never
 * parsed here, so the endpoint stays fast under load (no gh/git calls).
 */
import type { PrReviewDecision, PrState, ReviewSummary } from "@unvibe/shared";
import { jobCounts, type JobCounts } from "@unvibe/shared";
import type { JobStatus } from "../jobs/queue.js";
import { noteSlowOp } from "../bench.js";
import type { DatabaseSync } from "../store/index.js";

export interface ListReviewsDeps {
  db: DatabaseSync;
  /**
   * Issue #450: batched jobs lookup — one call for all reviews, not one
   * per review. Missing ids read as no jobs. Issue #453: compact
   * statuses (open + every finished job), not full bodies.
   */
  jobsByReviews?: (reviewIds: string[]) => Map<string, JobStatus[]>;
  pipelineDisabled?: boolean;
}

interface ReviewRow {
  id: string;
  repo_id: string;
  branch: string;
  pr_number: number | null;
  guide_persona_id: string;
  current_version: number;
  created_at: number;
  kind: string;
  title: string;
  last_opened: number;
  ingest_status: string;
  ingest_step: string | null;
  ingest_error: string | null;
  stale: number;
  total_hunks: number;
  reviewed_hunks: number;
  pending_comments: number;
  guide_ready: number;
  has_cards: number;
  pipeline_error: string | null;
  pr_state: string | null;
  pr_review_decision: string | null;
  web_page_key: string | null;
  web_host: string | null;
  web_questions: number;
  owner: string | null;
  name: string | null;
}

type GuideStatus = ReviewSummary["guideStatus"];

/**
 * Pipeline stages that must finish before the guide counts as ready.
 * `go-deeper` is on demand (placeholder cards generate when asked, demo
 * auto-fill aside), so a pending go-deeper never blocks readiness — live
 * `go-deeper` jobs still report as running through `liveJobs` above.
 *
 * Running is reported from live jobs only (#247): a stage can stay
 * `running` in the stored snapshot with no live job behind it (a queued
 * job was cancelled before it ran, so its run never marked the stage),
 * and the review bar counts live jobs too — reporting stages here showed
 * dots on the start page while the review showed nothing running.
 */
const CORE_STAGES = ["reader", "base", "critic", "hunk-pass"] as const;

interface GuideColumns {
  kind: string;
  guideReady: boolean;
  pipelineError?: string | undefined;
  hasCards: boolean;
}

function guideStatusFor(
  cols: GuideColumns,
  liveJobs: JobStatus[],
  counts: JobCounts,
  pipelineDisabled: boolean,
): { status: GuideStatus; detail?: string } {
  // Issue #222: document/web reviews have no guide pipeline; always ready.
  if (cols.kind === "document" || cols.kind === "web") return { status: "ready", detail: undefined };
  // Issue #463: the running state derives from the same counts the
  // review bar's chip uses, so the row and the bar agree by construction.
  if (counts.running + counts.queued > 0) {
    const kinds = [...new Set(liveJobs.filter((j) => j.state === "queued" || j.state === "running" || j.state === "backing-off").map((j) => j.kind))].slice(0, 3).join(", ");
    return { status: "running", detail: `Running: ${kinds}` };
  }
  // Issue #453: an old error job must not fail the guide forever. Only
  // the newest job of each core-stage kind counts — a superseded error
  // (a newer job of the same kind finished or is queued) is history.
  // Non-core kinds (ask, explain, ...) never fail the guide; their
  // errors surface on the Debug jobs list, not the guide status.
  const newestByKind = new Map<string, JobStatus>();
  for (const j of liveJobs) newestByKind.set(j.kind, j);
  const errored = CORE_STAGES.map((k) => newestByKind.get(k)).filter(
    (j): j is JobStatus => j !== undefined && j.state === "error",
  );
  if (errored.length > 0) {
    return { status: "error", detail: errored[0].error ?? `${errored.length} job(s) failed` };
  }
  if (cols.guideReady) return { status: "ready" };
  // A stored core-stage error with no live job behind it (restart with
  // pruned memory, or the jobs queue unwired): the snapshot said error.
  if (cols.pipelineError !== undefined) {
    return { status: "error", detail: cols.pipelineError };
  }
  // #247: no `running` from stored stages. A stored `running` stage with
  // no live job is stuck (cancelled while queued), not work — and the
  // review bar counts live jobs, so the list must too. While work runs
  // the liveJobs branch above already reports it.
  if (pipelineDisabled) return { status: "disabled", detail: "Pipeline disabled (UNVIBE_AGENT=none)" };
  if (cols.hasCards) return { status: "ready" };
  return { status: "idle", detail: "Guide not started yet" };
}

export function listReviewSummaries(deps: ListReviewsDeps): ReviewSummary[] {
  const t0 = performance.now();
  try {
    return listReviewSummariesInner(deps);
  } finally {
    noteSlowOp("list-summaries", performance.now() - t0);
  }
}

function listReviewSummariesInner(deps: ListReviewsDeps): ReviewSummary[] {
  const { db } = deps;
  let rows: ReviewRow[];
  try {
    rows = db
      .prepare(
        `SELECT r.id, r.repo_id, r.branch, r.pr_number, r.guide_persona_id, r.current_version, r.created_at,
                r.kind, r.title, r.last_opened, r.ingest_status, r.ingest_step, r.ingest_error,
                r.stale, r.total_hunks, r.reviewed_hunks, r.pending_comments,
                r.guide_ready, r.has_cards, r.pipeline_error, r.pr_state, r.pr_review_decision,
                r.web_page_key, r.web_host, r.web_questions,
                repos.owner AS owner, repos.name AS name
         FROM reviews r
         LEFT JOIN repos ON repos.id = r.repo_id
         ORDER BY r.last_opened DESC, r.created_at DESC`,
      )
      .all() as unknown as ReviewRow[];
  } catch {
    return [];
  }

  const versionCounts = new Map<string, number>();
  try {
    const vc = db
      .prepare("SELECT review_id AS reviewId, COUNT(*) AS n FROM versions GROUP BY review_id")
      .all() as unknown as { reviewId: string; n: number }[];
    for (const r of vc) versionCounts.set(r.reviewId, r.n);
  } catch {
    // versions table missing in a bare test DB: fall back per-row below.
  }

  const out: ReviewSummary[] = [];
  const jobsById = deps.jobsByReviews ? safeJobsByReviews(deps.jobsByReviews, rows.map((r) => r.id)) : new Map<string, JobStatus[]>();
  for (const row of rows) {
    const liveJobs = jobsById.get(row.id) ?? [];
    // Issue #222: document reviews have no guide pipeline; the document is ready.
    // Issue #463: counts come from the same job queue the review bar
    // counts from — the row and the bar agree by construction.
    const counts = jobCounts(liveJobs);
    const guide = guideStatusFor(
      {
        kind: row.kind,
        guideReady: row.guide_ready === 1,
        hasCards: row.has_cards === 1,
        ...(row.pipeline_error != null ? { pipelineError: row.pipeline_error } : {}),
      },
      liveJobs,
      counts,
      deps.pipelineDisabled ?? false,
    );
    // #92: ingest state rides the summary so Previous reviews marks loading/failed rows.
    const ingestStatus = row.ingest_status as ReviewSummary["ingestStatus"];
    out.push({
      id: row.id,
      guidePersonaId: row.guide_persona_id,
      ...(row.kind === "web"
        ? { kind: "web" as const }
        : row.kind === "document"
          ? { kind: "document" as const }
          : row.kind === "brief"
            ? { kind: "brief" as const }
            : {}),
      repoId: row.repo_id,
      repoOwner: row.owner ?? "local",
      repoName: row.name ?? row.repo_id,
      title: row.title,
      ...(row.kind === "web"
        ? {
            webHost: row.web_host ?? "",
            webQuestions: row.web_questions,
          }
        : {}),
      branch: row.branch,
      ...(row.pr_number !== null ? { prNumber: row.pr_number } : {}),
      createdAt: row.created_at,
      lastOpened: row.last_opened || row.created_at,
      versionCount: versionCounts.get(row.id) ?? row.current_version,
      currentVersion: row.current_version,
      stale: row.stale === 1,
      totalHunks: row.total_hunks,
      reviewedHunks: row.reviewed_hunks,
      pendingComments: row.pending_comments,
      ...(row.pr_state != null ? { prState: row.pr_state as PrState } : {}),
      ...(row.pr_review_decision != null ? { reviewDecision: row.pr_review_decision as PrReviewDecision } : {}),
      guideStatus: guide.status,
      ...(guide.detail ? { guideDetail: guide.detail } : {}),
      jobs: counts,
      ingestStatus,
      ...(ingestStatus !== "ready"
        ? {
            ...(row.ingest_step != null ? { ingestStep: row.ingest_step } : {}),
            ...(row.ingest_error != null ? { ingestError: row.ingest_error } : {}),
          }
        : {}),
    });
  }
  return out;
}

function safeJobsByReviews(fn: (ids: string[]) => Map<string, JobStatus[]>, ids: string[]): Map<string, JobStatus[]> {
  try {
    return fn(ids) ?? new Map<string, JobStatus[]>();
  } catch {
    return new Map<string, JobStatus[]>();
  }
}
