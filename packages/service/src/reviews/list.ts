/**
 * Front-screen review list (PRD §4.2): every review opened before, across
 * ALL repos, most recent first.
 *
 * Summaries are derived from the durable rows (reviews + repos +
 * review_snapshots + versions count) plus the snapshot JSON for counts.
 * Snapshots can be large, so each row is parsed once and released; the
 * endpoint stays fast for dozens of sessions (no gh/git calls here).
 */
import type { ReviewSummary, ReviewSnapshot } from "@unvibe/shared";
import type { JobStatus } from "../jobs/queue.js";
import { hasNewCommits, isDefaultGuideTitle, isDocumentReview, isWebReview, prStateFromGh } from "@unvibe/shared";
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
  current_version: number;
  created_at: number;
  data: string;
  owner: string | null;
  name: string | null;
  snapshot: string | null;
  updated_at: number | null;
}

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function titleFor(dataTitle: string, snapshot: ReviewSnapshot | null, branch: string): string {
  if (dataTitle.trim() !== "") return dataTitle;
  const root = snapshot?.pages?.find((p) => p.id === "root")?.title;
  if (root && root.trim() !== "" && !isDefaultGuideTitle(root)) return root;
  return branch;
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

function guideStatusFor(
  snapshot: ReviewSnapshot | null,
  liveJobs: JobStatus[],
  pipelineDisabled: boolean,
): { status: GuideStatus; detail?: string } {
  const running = liveJobs.filter(
    (j) => j.state === "queued" || j.state === "running" || j.state === "backing-off",
  );
  if (running.length > 0) {
    const kinds = [...new Set(running.map((j) => j.kind))].slice(0, 3).join(", ");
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
  const stages = snapshot?.pipeline?.stages as
    | Record<string, "pending" | "running" | "done" | "error">
    | undefined;
  if (stages) {
    const core = CORE_STAGES.map((s) => stages[s] ?? "pending");
    if (core.every((v) => v === "done")) return { status: "ready" };
  if (core.some((v) => v === "error")) {
    const errs = snapshot?.pipeline?.errors;
    const first = errs ? Object.values(errs)[0] : undefined;
    return { status: "error", detail: typeof first === "string" ? first : "A pipeline stage failed" };
  }
  // #247: no `running` from stages. A stored `running` stage with no live
  // job is stuck (cancelled while queued), not work — and the review bar
  // counts live jobs, so the list must too. While work runs the liveJobs
  // branch above already reports it.
  }
  if (pipelineDisabled) return { status: "disabled", detail: "Pipeline disabled (UNVIBE_AGENT=none)" };
  const hasCards = (snapshot?.pages ?? []).some((p) => (p.cards ?? []).length > 0);
  if (hasCards) return { status: "ready" };
  return { status: "idle", detail: "Guide not started yet" };
}

/** Touch a review's last-opened time (best effort; never throws). */
export function touchReviewOpened(db: DatabaseSync, reviewId: string): void {
  try {
    db.prepare("UPDATE review_snapshots SET updated_at = ? WHERE review_id = ?").run(Date.now(), reviewId);
  } catch {
    // Missing snapshot row (pre-M1 data): ignore.
  }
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
        `SELECT r.id, r.repo_id, r.branch, r.pr_number, r.current_version, r.created_at, r.data,
                repos.owner AS owner, repos.name AS name,
                rs.snapshot AS snapshot, rs.updated_at AS updated_at
         FROM reviews r
         LEFT JOIN repos ON repos.id = r.repo_id
         LEFT JOIN review_snapshots rs ON rs.review_id = r.id
         ORDER BY COALESCE(rs.updated_at, r.created_at) DESC`,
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
    const data = parseJson<{ title?: string }>(row.data, {});
    const snapshot = row.snapshot ? parseJson<ReviewSnapshot | null>(row.snapshot, null) : null;
    const liveJobs = jobsById.get(row.id) ?? [];
    const files = snapshot?.files ?? [];
    const totalHunks = files.reduce((n, f) => n + (f.hunks?.length ?? 0), 0);
    const reviewedHunks = (snapshot?.hunkStates ?? []).filter((s) => s.reviewed).length;
    const pendingComments = (snapshot?.annotations ?? []).filter(
      (a) => (a as { post?: boolean }).post && !(a as { postedAt?: number }).postedAt && a.replies.some((r) => r.kind === "comment"),
    ).length;
    // #298: the start page's batched status check only sets the tag
    // (`pendingHeadSha`); a real refresh's `versionStatus` also counts.
    // Issue #413: unreviewed new commits (hunk changes), never a flag.
    const stale =
      hasNewCommits(snapshot?.versionStatus) ||
      (snapshot?.pendingHeadSha !== undefined && snapshot.pendingHeadSha !== snapshot.version.headSha);
    // #224: PR badges from the gh data stored on the description at
    // ingest/refresh time (no gh call here, per this module's contract).
    const prState = row.pr_number !== null ? prStateFromGh(snapshot?.description?.state, snapshot?.description?.isDraft) : undefined;
    const reviewDecision = row.pr_number !== null ? snapshot?.description?.reviewDecision : undefined;
    // Issue #222: document reviews have no guide pipeline; the document is ready.
    const guide =
      snapshot !== null && (isDocumentReview(snapshot) || isWebReview(snapshot))
        ? { status: "ready" as const, detail: undefined as string | undefined }
        : guideStatusFor(snapshot, liveJobs, deps.pipelineDisabled ?? false);
    const title = titleFor(data.title ?? "", snapshot, row.branch);
    // #92: ingest state rides the summary so Previous reviews marks loading/failed rows.
    const ingestStatus = snapshot?.ingest?.status ?? "ready";
    out.push({
      id: row.id,
      ...(snapshot !== null && isWebReview(snapshot) ? { kind: "web" as const } : snapshot !== null && isDocumentReview(snapshot) ? { kind: "document" as const } : {}),
      repoId: row.repo_id,
      repoOwner: row.owner ?? "local",
      repoName: row.name ?? row.repo_id,
      title,
      ...(snapshot !== null && isWebReview(snapshot)
        ? {
            webHost: (() => { try { return new URL(snapshot.web.url).host; } catch { return snapshot.web.url; } })(),
            webQuestions: snapshot.web.messages.filter((m) => m.role === "user").length,
          }
        : {}),
      branch: row.branch,
      ...(row.pr_number !== null ? { prNumber: row.pr_number } : {}),
      createdAt: row.created_at,
      lastOpened: row.updated_at ?? row.created_at,
      versionCount: versionCounts.get(row.id) ?? snapshot?.review?.versions?.length ?? row.current_version,
      currentVersion: row.current_version,
      stale,
      totalHunks,
      reviewedHunks,
      pendingComments,
      ...(prState !== undefined ? { prState } : {}),
      ...(reviewDecision !== undefined ? { reviewDecision } : {}),
      guideStatus: guide.status,
      ...(guide.detail ? { guideDetail: guide.detail } : {}),
      ingestStatus,
      ...(ingestStatus !== "ready"
        ? {
            ...(snapshot?.ingest?.step ? { ingestStep: snapshot.ingest.step } : {}),
            ...(snapshot?.ingest?.error ? { ingestError: snapshot.ingest.error } : {}),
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
