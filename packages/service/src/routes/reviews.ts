/**
 * Reviews (M1 service + M5 versions + M3 pipeline + #92 async open):
 * - `POST /api/reviews` — creates the review row + a loading snapshot and
 *   answers at once (202) with the placeholder; fetch + ingest run after
 *   the response, then fill the snapshot through patch events (or mark it
 *   failed with a retry). The `demo` fixture stays synchronous (201).
 * - `POST /api/reviews/:id/retry` — re-run a failed ingest (#92).
 * - `POST /api/reviews/:id/redo` — re-do the guide: delete + create in
 *   one call, answering with the new review's loading snapshot (#115).
 * - `GET /api/reviews/:id` — current snapshot (with live jobs merged in).
 * - `POST /api/reviews/:id/refresh` — fetch and compare (no agent time).
 * - `POST /api/reviews/:id/explain` — explain changes since X (one agent
 *   call, via the pipeline's ExplainBaseRunner by default).
 * - `POST /api/reviews/:id/resume` — re-enqueue interrupted pipeline stages
 *   (M3 resilience; idempotent).
 * - `POST …/actions` — M3 dispatcher (`generate` implemented, rest 501).
 *
 * Loading reviews have no `version`/`files`/`description` yet; every route
 * below refuses loading/failed snapshots cleanly (409) except the reads
 * (`GET`, list) and `retry`/`DELETE`.
 */
import type { FastifyInstance } from "fastify";
import type {
  CreateDocumentRequest,
  CreateReviewRequest,
  CreateReviewResponse,
  GetPriorGithubReviewResponse,
  RefreshResponse,
  ResetDataResponse,
  ResumeReviewResponse,
  ReviewSnapshot,
  SetSinceBaselineResponse,
  ExplainReviewResponse,
  SinceBaseline,
  SinceHunks,
  Version,
} from "@unvibe/shared";
import { DEFAULT_REVIEW_VIEW_PREFS, GUIDE_PERSONA_ID, ingestStatusOf, isBriefReview, isCommitSha, isDocumentReview, isReadySnapshot, parseDocumentMarkdown, summarizeComparison } from "@unvibe/shared";
import { guidePersonaForReview, isGuideCapable } from "../prompts/personas.js";
import { resolvePromptsDir } from "../prompts/index.js";
import { ingestRefusal } from "../reviews/index.js";
import {
  EmptyDiffError,
  ingestReview,
  newReviewId,
  readReviewRow,
  writeReviewRows,
} from "../ingest/index.js";
import { writeIngestCompletedRows } from "../ingest/complete.js";
import { transaction } from "../store/index.js";
import { guidePick } from "../settings/index.js";
import type { ServiceContext } from "./context.js";
import type { RouteDeps } from "./deps.js";
import { listAllRepos } from "./repos.js";
import { loadVersionFiles, saveVersionFiles } from "../versions/files.js";
import { refreshReview } from "../versions/refresh.js";
import { computeSinceHunks, diffFilesAtCommit, resolveSinceBaseline, unfetchableCommitMessage } from "../versions/since.js";
import {
  enqueueExplainPass,
  JsonBlockReplyParser,
  type ExplainBaseRunner,
  type ExplainReplyParser,
} from "../versions/explain.js";
import { demoFixtureName, fixturesDirDefault, ingestDemo, isDemoRequest } from "../pipeline/demo.js";
import { fetchRelatedPrs, filesDiffText, refreshManagedCheckout, resolveContextRepo } from "../repos/index.js";
import { dispatchAction } from "../pipeline/actions/dispatcher.js";
import type { Pipeline } from "../pipeline/index.js";
import {
  buildReviewIdentity,
  deleteAllReviewRows,
  listReviewIds,
  listReviewSummaries,
  markReviewOpened,
} from "../reviews/index.js";
import { registerExtensionRoutes } from "./extension.js";
import { createReviewRemover } from "./review-remover.js";
import { hasAnySubmitLease } from "../update/index.js";
import { fetchExistingComments, fetchLatestUserReview, fetchPrConversation } from "../submit/index.js";
import { readSubmitLease } from "../submit/lease.js";
import { isNoneRunner } from "../agent/factory.js";
import { hasGuideCards, reviewAttributes, traceRefresh, traceSpan, watchOpenToFirstCard } from "../traces/index.js";

export interface ReviewsRouteDeps {
  baseRunner?: ExplainBaseRunner;
  parser?: ExplainReplyParser;
  promptsDir?: string;
  pipeline?: Pipeline;
  fixturesDir?: string;
  /**
   * When false, `POST /api/reviews` does not auto-trigger the pipeline.
   * Tests that assert exact revs / empty snapshots use this to preserve
   * pre-pipeline behaviour; production and pipeline tests use the default
   * (true). Demo reviews always trigger (they exist to exercise the pipe).
   */
  autoPipeline?: boolean;
}

export type RegisterReviewsDeps = RouteDeps & ReviewsRouteDeps;

/** #92: dedupe key — repo + PR number, or repo + branch. Decided in the service so two tabs share one loading review. */
function dedupeKeyFor(repoId: string, pr: number | undefined, branch: string | undefined): string {
  return pr !== undefined ? `${repoId}|pr:${pr}` : `${repoId}|branch:${branch ?? ""}`;
}

/**
 * #149: find any review for the same source to reuse (same PR opened twice
 * goes to the same review, whether it is still loading, failed, or ready).
 * A PR review and a branch review of the same branch are different sources
 * and may both exist: PR sources match by PR number, branch sources match
 * by branch with no PR number. When stored duplicates meet the lookup, the
 * most recently active review wins (deterministic).
 */
function findReusableReview(
  ctx: ServiceContext,
  repoId: string,
  pr: number | undefined,
  branch: string | undefined,
): { id: string; snapshot: ReviewSnapshot } | null {
  let rows: { id: string }[];
  try {
    if (pr !== undefined) {
      rows = ctx.db
        .prepare(
          `SELECT r.id AS id FROM reviews r LEFT JOIN review_snapshots rs ON rs.review_id = r.id
           WHERE r.repo_id = ? AND r.pr_number = ? ORDER BY r.last_opened DESC, r.created_at DESC`,
        )
        .all(repoId, pr) as { id: string }[];
    } else {
      rows = ctx.db
        .prepare(
          `SELECT r.id AS id FROM reviews r LEFT JOIN review_snapshots rs ON rs.review_id = r.id
           WHERE r.repo_id = ? AND r.pr_number IS NULL AND r.branch = ?
           ORDER BY r.last_opened DESC, r.created_at DESC`,
        )
        .all(repoId, branch ?? "") as { id: string }[];
    }
  } catch {
    return null;
  }
  for (const row of rows) {
    const snap = ctx.reviews.getSnapshot(row.id);
    if (!snap) continue;
    // Issue #468: default paths resolve only to the Guide's review.
    if (snap.review.guidePersonaId !== GUIDE_PERSONA_ID) continue;
    return { id: row.id, snapshot: snap };
  }
  return null;
}

/**
 * Issue #468: find a review for the same source recorded with one
 * guide persona (at most one per persona per source exists). Returns
 * the review id, or null. Used to replace X's existing review before
 * a Re-do with X creates the new one.
 */
function findReviewByPersona(
  ctx: ServiceContext,
  repoId: string,
  pr: number | null,
  branch: string,
  personaId: string,
): string | null {
  let rows: { id: string }[];
  try {
    if (pr !== null) {
      rows = ctx.db
        .prepare(
          `SELECT r.id AS id FROM reviews r
           WHERE r.repo_id = ? AND r.pr_number = ? ORDER BY r.last_opened DESC, r.created_at DESC`,
        )
        .all(repoId, pr) as { id: string }[];
    } else {
      rows = ctx.db
        .prepare(
          `SELECT r.id AS id FROM reviews r
           WHERE r.repo_id = ? AND r.pr_number IS NULL AND r.branch = ?
           ORDER BY r.last_opened DESC, r.created_at DESC`,
        )
        .all(repoId, branch) as { id: string }[];
    }
  } catch {
    return null;
  }
  for (const row of rows) {
    const snap = ctx.reviews.getSnapshot(row.id);
    if (snap && snap.review.guidePersonaId === personaId) return row.id;
  }
  return null;
}

/**
 * #92: resume loading reviews left behind by a restart. Re-runs the ingest
 * (same path as retry); when the repo or source is gone, marks the review
 * failed instead of leaving it loading forever. Lease-style: the loading
 * snapshot is the durable marker (like `submit_leases`), reconciled here on
 * startup rather than via a new table.
 */
export async function resumeInterruptedIngests(
  ctx: ServiceContext,
  opts: { pipeline?: Pipeline; autoPipeline?: boolean } = {},
): Promise<{ resumed: number; failed: number }> {
  // Issue #454: loading reviews are found by the summary column — no
  // snapshot scan across every review at startup.
  let rows: { id: string }[];
  try {
    rows = ctx.db.prepare("SELECT id FROM reviews WHERE ingest_status = 'loading'").all() as { id: string }[];
  } catch {
    return { resumed: 0, failed: 0 };
  }
  let resumed = 0;
  let failed = 0;
  for (const row of rows) {
    const started = startIngestBackground(ctx, opts, row.id);
    if (started) resumed += 1;
    else failed += 1;
  }
  return { resumed, failed };
}

/**
 * #92: (re)start the background ingest for a loading review. Reads the
 * source from the durable reviews row (repo + PR/branch). Returns false
 * when the review cannot be resumed (unknown review/repo) — the caller
 * marks it failed. Fire-and-forget: never throws.
 */
function startIngestBackground(
  ctx: ServiceContext,
  opts: { pipeline?: Pipeline; autoPipeline?: boolean },
  reviewId: string,
): boolean {
  let row: { repoId: string; branch: string; prNumber: number | null } | null = null;
  try {
    row = readReviewRow(ctx.db, reviewId);
  } catch {
    return false;
  }
  if (!row) return false;
  const repo = ctx.repos.get(row.repoId);
  if (!repo) {
    void ctx.reviews
      .mutate(reviewId, (draft) => {
        draft.ingest = { status: "failed", error: "this review's repo is gone — add the repo again, then open the review again" };
      })
      .catch(() => {});
    return false;
  }
  void runIngestBackground(ctx, opts, {
    repoId: repo.id,
    repoPath: repo.localPath,
    reviewId,
    ...(row.prNumber !== null ? { pr: row.prNumber } : { branch: row.branch }),
  }).catch(() => {});
  return true;
}

/**
 * #92: background ingest after the 202 response (or retry/resume). Updates
 * the loading snapshot's step through patches ("fetching" → "reading
 * diff"), then fills it to ready in one mutate (so the page fills through
 * the usual patch events) and starts the pipeline — or marks it failed
 * with the error and a retry. Never throws; a deleted review is skipped.
 */
async function runIngestBackground(
  ctx: ServiceContext,
  opts: { pipeline?: Pipeline; autoPipeline?: boolean },
  args: { repoId: string; repoPath: string; reviewId: string; pr?: number; branch?: string; atSha?: string },
): Promise<void> {
  const { reviewId, repoPath, repoId } = args;
  const pipeline = opts.pipeline;
  const autoPipeline = opts.autoPipeline ?? true;
  try {
    const repo = ctx.repos.get(repoId);
    // #123: the repo-wide fetch runs alongside `gh pr view` for PR sources
    // (independent: git vs API) instead of serially before it; the ingest
    // awaits it where the refs are needed. Branch sources keep the old order
    // (the fresh tip is needed before resolving).
    const refresh =
      repo?.managed === true && args.pr !== undefined ? refreshManagedCheckout(ctx.runner, repo) : null;
    if (repo?.managed === true && args.pr === undefined) {
      await refreshManagedCheckout(ctx.runner, repo);
    }
    await ctx.reviews
      .mutate(reviewId, (draft) => {
        if (draft.ingest?.status === "loading") draft.ingest.step = "reading diff";
      })
      .catch(() => {});
    const ingested = await ingestReview(
      { runner: ctx.runner, dataDir: ctx.dataDir },
      { repoPath, ...(args.pr !== undefined ? { pr: args.pr } : { branch: args.branch }), ...(args.atSha ? { atSha: args.atSha } : {}) },
      reviewId,
      refresh,
    );
    // Deleted while loading: skip the write (best-effort worktree cleanup).
    if (!ctx.reviews.getSnapshot(reviewId)) {
      try {
        const { default: fs } = await import("node:fs");
        const { default: path } = await import("node:path");
        fs.rmSync(path.join(ctx.dataDir, "worktrees", reviewId), { recursive: true, force: true });
      } catch {
        // Ignore.
      }
      return;
    }
    // Issue #443: related PRs ride the ingest (stack + references),
    // before the pipeline starts so the reader prompt carries them.
    // Best effort: a gh failure leaves the field absent, never a failed
    // ingest. Branch reviews have no PR number and skip the fetch.
    let relatedPrs: ReviewSnapshot["relatedPrs"];
    if (args.pr !== undefined) {
      const relatedRepo = ctx.repos.get(repoId);
      if (relatedRepo && relatedRepo.owner !== "local") {
        try {
          const fetched = await fetchRelatedPrs(
            ctx.runner,
            relatedRepo,
            args.pr,
            ingested.description.baseMarkdown ?? "",
            filesDiffText(ingested.files),
          );
          if (fetched.length > 0) relatedPrs = fetched;
        } catch {
          // Leave absent; the reader runs without the section.
        }
      }
    }
    const snapshot: ReviewSnapshot = {
      review: { ...ingested.review, repoId },
      version: ingested.version,
      // Issue #421: no guide yet — v1 is what the reader will describe.
      guideHead: { version: 1, sha: ingested.version.headSha },
      files: ingested.files,
      description: ingested.description,
      commits: ingested.commits,
      ...(relatedPrs !== undefined ? { relatedPrs } : {}),
      pages: [],
      annotations: [],
      hunkStates: [],
      fileStates: [],
      viewPrefs: { ...DEFAULT_REVIEW_VIEW_PREFS },
      jobs: [],
      contributions: [],
      logTail: [],
      rev: 1,
      ingest: { status: "ready" },
    };
    writeIngestCompletedRows(ctx.db, reviewId, snapshot, ingested.title);
    // One mutate so the UI gets one patch (ready through the usual events).
    // Issue #393: the finished review keeps the Guide persona the
    // loading placeholder recorded (redo-with included).
    const prevGuide = ctx.reviews.getSnapshot(reviewId)?.review.guidePersonaId ?? GUIDE_PERSONA_ID;
    await ctx.reviews.mutate(reviewId, (draft) => {
      draft.review = { ...snapshot.review, guidePersonaId: prevGuide };
      draft.version = { ...snapshot.version! };
      // Issue #421: no guide yet — v1 is what the reader will describe.
      draft.guideHead = { version: snapshot.review.currentVersion, sha: snapshot.version!.headSha };
      draft.files = snapshot.files as ReviewSnapshot["files"];
      if (snapshot.relatedPrs !== undefined) draft.relatedPrs = snapshot.relatedPrs.map((r) => ({ ...r }));
      draft.description = snapshot.description ? { ...snapshot.description } : undefined;
      draft.commits = snapshot.commits ? snapshot.commits.map((c) => ({ ...c })) : undefined;
      draft.pages = [];
      draft.annotations = [];
      draft.hunkStates = [];
      draft.fileStates = [];
      draft.viewPrefs = { ...DEFAULT_REVIEW_VIEW_PREFS };
      draft.jobs = [];
      draft.contributions = [];
      draft.logTail = [];
      draft.ingest = { status: "ready" };
    });
    try {
      ctx.repos.touch(repoId);
    } catch {
      // Ignore.
    }
    if (pipeline && autoPipeline) {
      // Never fail the ingest; fire-and-forget (startReview resolves live
      // model defaults first).
      void pipeline.startReview(reviewId).catch(() => {});
    }
    // Issue #168: existing GitHub comments load with the review (PRs
    // only), best effort — a gh failure leaves the field absent and the
    // comments menu fetches on open instead. Issue #351: the PR
    // conversation rides along for the update pass's feedback matching.
    if (args.pr !== undefined) {
      const repo = ctx.repos.get(repoId);
      if (repo) {
        try {
          const comments = await fetchExistingComments(ctx.runner, repoPath, repo.owner, repo.name, args.pr);
          await ctx.reviews
            .mutate(reviewId, (draft) => {
              draft.existingComments = comments.map((c) => ({ ...c }));
            })
            .catch(() => {});
        } catch {
          // Leave absent; the menu lazy-loads.
        }
        try {
          const conversation = await fetchPrConversation(ctx.runner, repoPath, repo.owner, repo.name, args.pr);
          await ctx.reviews
            .mutate(reviewId, (draft) => {
              draft.prConversation = conversation.map((c) => ({ ...c }));
            })
            .catch(() => {});
        } catch {
          // Leave absent; the update pass works without it.
        }
      }
    }
  } catch (err) {
    try {
      await ctx.reviews.mutate(reviewId, (draft) => {
        // #179: empty diff is its own outcome, not a failure to open.
        draft.ingest =
          err instanceof EmptyDiffError
            ? { status: "empty", error: err.message.slice(0, 500) }
            : { status: "failed", error: (err as Error).message.slice(0, 500) };
      });
    } catch {
      // Deleted or unreadable: nothing to mark.
    }
  }
}

interface BeginCreateArgs {
  repoId: string;
  pr?: number;
  branch?: string;
  title?: string;
  author?: string;
  /** Issue #393: which Guide persona the new review records. */
  guidePersonaId: string;
  /**
   * Issue #468: skip the reuse lookup and create unconditionally
   * (redo paths: the replaced review is gone, and surviving reviews
   * for the source belong to other personas).
   */
  skipReuse?: boolean;
  /**
   * Issue #468: ingest the PR/branch at this commit instead of the
   * latest (Re-do with X pins X's review to the original's commit).
   */
  atSha?: string;
}

type BeginCreateResult =
  | { ok: true; status: 200 | 202; snapshot: CreateReviewResponse }
  | { ok: false; status: number; error: string };

/**
 * #115: the shared create path behind `POST /api/reviews` and redo:
 * resolve the repo, reuse a review for the same source (#92 while loading
 * or failed, #149 once ready), or insert the row + loading snapshot and
 * start the background ingest. The demo fixture is not handled here
 * (callers branch before calling).
 *
 * Issue #356: the wrapper records one `ingest` span per create (review
 * id hashed, nothing else); reuses share the same span shape. Issue
 * #366: the span also carries the review's stats-shaped attributes.
 */
async function beginReviewFromSource(
  ctx: ServiceContext,
  opts: { pipeline?: Pipeline; autoPipeline?: boolean },
  pendingIngests: Map<string, string>,
  inFlightCreates: Map<string, Promise<BeginCreateResult>>,
  args: BeginCreateArgs,
): Promise<BeginCreateResult> {
  const span = traceSpan("ingest");
  try {
    const out = await beginReviewFromSourceInner(ctx, opts, pendingIngests, inFlightCreates, args);
    if (out.ok) {
      span.setAttribute("review", out.snapshot.review.id);
      try {
        for (const [k, v] of Object.entries(reviewAttributes(out.snapshot))) span.setAttribute(k, v);
      } catch {
        // Attribute shaping never breaks ingest.
      }
    }
    span.end();
    return out;
  } catch (err) {
    span.end();
    throw err;
  }
}

async function beginReviewFromSourceInner(
  ctx: ServiceContext,
  opts: { pipeline?: Pipeline; autoPipeline?: boolean },
  pendingIngests: Map<string, string>,
  inFlightCreates: Map<string, Promise<BeginCreateResult>>,
  args: BeginCreateArgs,
): Promise<BeginCreateResult> {
  let repo = ctx.repos.get(args.repoId);
  if (!repo) {
    // Detected checkouts are addressable too: the first review remembers
    // the checkout under the same id, so the start page's selection holds.
    const found = (await listAllRepos(ctx)).find((r) => r.id === args.repoId);
    if (found) {
      ctx.repos.upsert(found);
      repo = ctx.repos.get(found.id);
    }
  }
  if (!repo) return { ok: false, status: 404, error: "unknown repo" };

  // #92/#149: same source opened twice reuses the review — decided here in
  // the service so two tabs share one row. A ready review is reused too
  // (#149): opening it again opens it (with its refresh when the source
  // moved), never a second review.
  // Issue #468: redo creates (`skipReuse`) bypass every reuse check
  // under a persona-scoped in-flight key, so a concurrent plain open
  // never shares X's new review and vice versa.
  const skip = args.skipReuse === true;
  const key = skip
    ? `${dedupeKeyFor(repo.id, args.pr, args.branch)}|persona:${args.guidePersonaId}`
    : dedupeKeyFor(repo.id, args.pr, args.branch);
  // #149: a concurrent create for the same source is already inserting —
  // await it and share its review instead of inserting a second row. (The
  // #92 `pendingIngests` entry below covers creates whose ingest is still
  // running; this covers creates that have not inserted yet.)
  const concurrent = skip ? undefined : inFlightCreates.get(key);
  if (concurrent) {
    const settled = await concurrent;
    if (settled.ok) return { ok: true, status: 200, snapshot: { ...settled.snapshot, reused: true } };
    const retry = skip ? null : findReusableReview(ctx, repo.id, args.pr, args.branch);
    if (retry) {
      if (ingestStatusOf(retry.snapshot) === "ready") markReviewOpened(ctx.db, retry.id);
      return { ok: true, status: 200, snapshot: { ...retry.snapshot, reused: true } };
    }
  }
  const pendingId = skip ? undefined : pendingIngests.get(key);
  if (pendingId) {
    const pendingSnap = ctx.reviews.getSnapshot(pendingId);
    if (pendingSnap && ingestStatusOf(pendingSnap) !== "ready") {
      return { ok: true, status: 200, snapshot: { ...pendingSnap, reused: true } };
    }
    pendingIngests.delete(key);
  }
  const reusable = skip ? null : findReusableReview(ctx, repo.id, args.pr, args.branch);
  if (reusable) {
    pendingIngests.set(key, reusable.id);
    // Opening a finished review counts as opening it (front-screen order).
    if (ingestStatusOf(reusable.snapshot) === "ready") markReviewOpened(ctx.db, reusable.id);
    return { ok: true, status: 200, snapshot: { ...reusable.snapshot, reused: true } };
  }

  // #149: claim the creation slot before inserting, so a concurrent
  // create for the same source (already past its own repo lookup) awaits
  // this insert instead of adding a second row. Everything below runs
  // synchronously until the row exists; the background ingest stays
  // fire-and-forget after the 202 response.
  let resolveCreate!: (r: BeginCreateResult) => void;
  const creating = new Promise<BeginCreateResult>((resolve) => {
    resolveCreate = resolve;
  });
  inFlightCreates.set(key, creating);
  const done = (r: BeginCreateResult): BeginCreateResult => {
    resolveCreate(r);
    if (inFlightCreates.get(key) === creating) inFlightCreates.delete(key);
    return r;
  };
  try {
    // A waiter may have inserted while this call awaited the repo lookup:
    // re-check the DB under the slot before inserting. Skipped for
    // redo creates (see above).
    const late = skip ? null : findReusableReview(ctx, repo.id, args.pr, args.branch);
    if (late) {
      pendingIngests.set(key, late.id);
      if (ingestStatusOf(late.snapshot) === "ready") markReviewOpened(ctx.db, late.id);
      return done({ ok: true, status: 200, snapshot: { ...late.snapshot, reused: true } });
    }
    // #92: create the row + loading snapshot and answer at once (202),
    // before the fetch and ingest. The web navigates immediately; the
    // ingest fills the snapshot through patch events.
    const reviewId = newReviewId();
  const branchPlaceholder = args.branch ?? (args.pr !== undefined ? `pr-${args.pr}` : "");
  const titleHint =
    args.title?.trim() || (args.pr !== undefined ? `PR #${args.pr}` : (args.branch ?? "review"));
  const now = Date.now();
  const placeholder: ReviewSnapshot = {
    review: {
      id: reviewId,
      repoId: repo.id,
      branch: branchPlaceholder,
      ...(args.pr !== undefined ? { prNumber: args.pr } : {}),
      guidePersonaId: args.guidePersonaId,
      versions: [],
      currentVersion: 0,
      createdAt: now,
    },
    // #92: placeholder (n: 0) — no real version/files/description yet.
    version: { n: 0, headSha: "", mergeBaseSha: "", baseRef: "", fetchedAt: now, idMapping: {} },
    files: [],
    pages: [],
    annotations: [],
    hunkStates: [],
    fileStates: [],
    viewPrefs: { ...DEFAULT_REVIEW_VIEW_PREFS },
    jobs: [],
    contributions: [],
    logTail: [],
    rev: 1,
    // Issue #421: no guide yet (placeholder version 0).
    guideHead: { version: 0, sha: "" },
    ingest: { status: "loading", step: "fetching" },
  };
  transaction(ctx.db, () => {
    ctx.db
      .prepare(
        "INSERT INTO reviews (id, repo_id, branch, pr_number, guide_persona_id, current_version, created_at, last_opened, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        reviewId,
        repo.id,
        branchPlaceholder,
        args.pr ?? null,
        args.guidePersonaId,
        0,
        now,
        // Issue #454: creation is an explicit open.
        now,
        // Issue #454: remember a passed title so ingest completion
        // keeps it instead of overwriting it with the branch name.
        JSON.stringify({
          title: titleHint,
          ...(args.title?.trim() ? { titlePassed: true } : {}),
          ...(args.author ? { author: args.author } : {}),
        }),
      );
    ctx.reviews.putSnapshot(reviewId, placeholder);
  });
  try {
    ctx.repos.touch(repo.id);
  } catch {
    // Ignore.
  }
  const pipeline = opts.pipeline;
  const autoPipeline = opts.autoPipeline ?? true;
  pendingIngests.set(key, reviewId);
  void runIngestBackground(
    ctx,
    { ...(pipeline ? { pipeline } : {}), autoPipeline },
    {
      repoId: repo.id,
      repoPath: repo.localPath,
      reviewId,
      ...(args.pr !== undefined ? { pr: args.pr } : { branch: args.branch }),
      ...(args.atSha ? { atSha: args.atSha } : {}),
    },
  )
      .catch(() => {})
      .finally(() => {
        if (pendingIngests.get(key) === reviewId) pendingIngests.delete(key);
      });
    return done({ ok: true, status: 202, snapshot: placeholder });
  } catch (err) {
    return done({ ok: false, status: 500, error: (err as Error).message });
  }
}

/** #115: the stored title hint for a review's loading page (best effort). */
/**
 * Issue #450: attach the review's serve-time identity to a snapshot
 * being sent to the review page (GET, create, retry, redo). Never
 * stored: `putSnapshot` keeps the bare snapshot, and this returns a
 * new object. Best effort — a row the lookup misses still serves the
 * snapshot, falling back to its own branch/root title as before.
 */
function serveSnapshot(
  ctx: ServiceContext,
  id: string,
  snapshot: ReviewSnapshot,
): ReviewSnapshot {
  try {
    const row = readReviewRow(ctx.db, id);
    const repoId = row?.repoId ?? snapshot.review.repoId;
    let owner: string | null = null;
    let name: string | null = null;
    try {
      const repo = ctx.repos.get(repoId);
      owner = repo?.owner ?? null;
      name = repo?.name ?? null;
    } catch {
      // Gone repo: the list-style fallbacks below still identify it.
    }
    return {
      ...snapshot,
      identity: buildReviewIdentity({
        dataTitle: storedTitle(ctx.db, id) ?? "",
        branch: row?.branch ?? snapshot.review.branch,
        prNumber: row?.prNumber ?? snapshot.review.prNumber ?? null,
        owner,
        name,
        repoId,
        snapshot,
      }),
    };
  } catch {
    return snapshot;
  }
}

function storedTitle(db: ServiceContext["db"], reviewId: string): string | undefined {
  try {
    const row = db.prepare("SELECT data FROM reviews WHERE id = ?").get(reviewId) as
      | { data: string }
      | undefined;
    if (!row) return undefined;
    const data = JSON.parse(row.data) as { title?: unknown };
    return typeof data.title === "string" && data.title.trim() !== "" ? data.title : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Issue #449: gh's own first line for the `github-unreachable` detail —
 * what the owner acts on (log in, fix PATH, check the network, check the
 * PR number). `gh pr view N failed: <stderr>` carries the CLI's words;
 * a missing binary and exit-0 garbage name themselves. ANSI-stripped,
 * first non-blank line, capped so a proxy novel stays out of the toast.
 * Undefined when there is nothing meaningful to show (the toast then
 * omits the parenthetical).
 */
function ghDetail(message: string): string | undefined {
  if (/^spawn gh ENOENT/.test(message)) return "command not found";
  if (/returned unexpected output/.test(message)) return "returned unexpected output";
  const after = message.replace(/^gh pr view \d+ failed:\s*/, "");
  // No \x1b literal: `no-control-regex` forbids control escapes in regex
  // literals, so the ESC comes from a char code.
  const ansi = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
  const line = after
    .split("\n")
    .map((l) => l.replace(ansi, "").trim())
    .find((l) => l !== "");
  if (!line) return undefined;
  return line.slice(0, 160);
}

export async function registerReviews(
  app: FastifyInstance,
  ctx: ServiceContext,
  deps: RegisterReviewsDeps = {},
): Promise<void> {
  const pipeline = (deps as { pipeline?: Pipeline }).pipeline;
  const autoPipeline = (deps as { autoPipeline?: boolean }).autoPipeline ?? true;
  // #92: in-flight ingests by dedupe key (two tabs opening the same PR at
  // once share one review). Entries are best-effort; the DB check above is
  // the authority across restarts.
  const pendingIngests = new Map<string, string>();
  // #149: creations currently inserting a row, by dedupe key. A concurrent
  // create for the same source awaits the in-flight insert instead of
  // adding a second row; entries live only for the synchronous insert.
  const inFlightCreates = new Map<string, Promise<BeginCreateResult>>();

  // #322: extension pr-status + `/open` deep link, sharing this module's
  // dedupe/reuse machinery so the extension opens the same review the
  // start page would.
  await registerExtensionRoutes(app, ctx, {
    lookupPrReview: (repoId, pr) => findReusableReview(ctx, repoId, pr, undefined),
    openPrReview: async (repoId, pr) => {
      const r = await beginReviewFromSource(
        ctx,
        { ...(pipeline ? { pipeline } : {}), autoPipeline },
        pendingIngests,
        inFlightCreates,
        { repoId, pr, guidePersonaId: GUIDE_PERSONA_ID },
      );
      return r.ok ? { ok: true, snapshot: r.snapshot } : { ok: false, status: r.status, error: r.error };
    },
  }, {
    ...((deps as RouteDeps).settings ? { settings: (deps as RouteDeps).settings } : {}),
    ...((deps as RouteDeps).agents ? { agents: (deps as RouteDeps).agents } : {}),
  });

  // Front screen: every review opened before, across ALL repos, most
  // recent first (PRD §4.2). No gh/git calls; summaries come from durable
  // rows + snapshots so the page stays fast with many sessions.
  app.get("/api/reviews", async () => {
    const agents = (deps as RouteDeps).agents;
    const pipelineDisabled = !pipeline || (agents ? isNoneRunner(agents) : false);
    const jobs = (deps as RouteDeps).jobs;
    const reviews = listReviewSummaries({
      db: ctx.db,
      ...(jobs ? { jobsByReviews: (ids: string[]) => jobs.listByReviews(ids) } : {}),
      pipelineDisabled,
    });
    return { reviews };
  });

  // Front screen "Remove": archive/delete the review's local data only.
  // Never touches GitHub or the user's checkout; removes the managed
  // worktree. Confirm in the UI before calling. The same remover runs
  // for Reset data and (#428) for removing a repo with its reviews.
  const removeReview = createReviewRemover(ctx, deps as RouteDeps);

  app.delete("/api/reviews/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!(await removeReview(id))) return reply.code(404).send({ error: "unknown review" });
    return { ok: true };
  });

  // Settings → Data "Reset data": Remove for every review, then empty the
  // review tables. Settings and repos stay. Refused while a Submit is in
  // flight, so a half-posted review is never forgotten.
  app.post("/api/reset", async (_req, reply) => {
    if (hasAnySubmitLease(ctx.db)) {
      return reply.code(409).send({ error: "A review is being submitted. Try again when it has finished." });
    }
    let reviewsRemoved = 0;
    for (const id of listReviewIds(ctx.db)) {
      if (await removeReview(id)) reviewsRemoved += 1;
    }
    deleteAllReviewRows(ctx.db);
    // #453: every row is gone — drop the whole snapshot cache.
    try {
      ctx.reviews.clear();
    } catch {
      // Best effort: the rows are already gone.
    }
    const body: ResetDataResponse = { ok: true, reviewsRemoved };
    return body;
  });

  app.post("/api/reviews", async (req, reply) => {
    const raw = (req.body ?? {}) as CreateReviewRequest & Partial<CreateDocumentRequest>;
    // Issue #222: document reviews are created synchronously from the
    // pasted Markdown (no ingest, no pipeline — nothing generated up front).
    if ((raw as { kind?: string }).kind === "document") {
      // Issue #422: document creation is experimental — refuse while
      // Markdown docs is off (existing doc reviews stay in storage).
      if ((deps as RouteDeps).settings?.get().experimental.markdownDocs !== true) {
        return reply.code(403).send({
          error:
            "Markdown docs is an experimental feature — turn it on in Settings → Experimental to create document reviews",
        });
      }
      const docBody = raw as CreateDocumentRequest;
      const markdown = typeof docBody.markdown === "string" ? docBody.markdown : "";
      if (markdown.trim() === "") return reply.code(400).send({ error: "paste the document's Markdown first" });
      if (markdown.length > 200_000) return reply.code(400).send({ error: "that document is too large (200,000 characters at most)" });
      const picks = Array.isArray(docBody.contextRepos) ? docBody.contextRepos : [];
      if (picks.length < 1) {
        return reply.code(400).send({ error: "pick at least one context repo" });
      }
      const document = parseDocumentMarkdown(markdown);
      if (document.blocks.length === 0) return reply.code(400).send({ error: "that document has no readable content" });
      if (typeof docBody.title === "string" && docBody.title.trim() !== "") document.title = docBody.title.trim().slice(0, 200);
      const contextRepos: import("@unvibe/shared").ContextRepoRef[] = [];
      for (const pick of picks) {
        if (!pick || typeof pick.repoId !== "string") return reply.code(400).send({ error: "each context repo needs a repo" });
        if (pick.source !== "worktree" && pick.source !== "origin-main" && pick.source !== "local") {
          return reply.code(400).send({ error: "each context repo needs a reading location: a worktree, origin/main, or the local copy" });
        }
        let repo = ctx.repos.get(pick.repoId);
        if (!repo) {
          const found = (await listAllRepos(ctx)).find((r) => r.id === pick.repoId);
          if (found) {
            ctx.repos.upsert(found);
            repo = ctx.repos.get(found.id);
          }
        }
        if (!repo) return reply.code(404).send({ error: "unknown repo" });
        try {
          contextRepos.push(await resolveContextRepo(ctx.runner, repo, pick.source, pick.worktreePath));
        } catch (err) {
          return reply.code(400).send({ error: (err as Error).message });
        }
      }
      const { createHash } = await import("node:crypto");
      const reviewId = newReviewId();
      const now = Date.now();
      const docSha = createHash("sha256").update(markdown, "utf8").digest("hex");
      const version: Version = { n: 1, headSha: docSha, mergeBaseSha: docSha, baseRef: "document", fetchedAt: now, idMapping: {} };
      const snapshot: ReviewSnapshot = {
        review: {
          id: reviewId,
          repoId: contextRepos[0].repoId,
          branch: "document",
          // Issue #393: document reviews never re-do; the built-in Guide stands.
          guidePersonaId: GUIDE_PERSONA_ID,
          versions: [version],
          currentVersion: 1,
          createdAt: now,
        },
        document,
        contextRepos,
        version,
        // Issue #421: the document guide describes this head.
        guideHead: { version: 1, sha: docSha },
        files: [],
        pages: [],
        annotations: [],
        hunkStates: [],
        fileStates: [],
        viewPrefs: { ...DEFAULT_REVIEW_VIEW_PREFS },
        jobs: [],
        contributions: [],
        logTail: [],
        rev: 1,
        ingest: { status: "ready" },
      };
      transaction(ctx.db, () => {
        ctx.db
          .prepare("INSERT INTO reviews (id, repo_id, branch, pr_number, guide_persona_id, current_version, created_at, last_opened, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .run(reviewId, contextRepos[0].repoId, "document", null, snapshot.review.guidePersonaId, 1, now, now, JSON.stringify({ title: document.title }));
        ctx.db
          .prepare("INSERT INTO versions (review_id, n, head_sha, merge_base_sha, base_ref, fetched_at, id_mapping) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(review_id, n) DO NOTHING")
          .run(reviewId, 1, docSha, docSha, "document", now, "{}");
        ctx.reviews.putSnapshot(reviewId, snapshot);
      });
      try {
        ctx.repos.touch(contextRepos[0].repoId);
      } catch {
        // Ignore.
      }
      return reply.code(201).send(serveSnapshot(ctx, snapshot.review.id, snapshot));
    }
    const body = raw as CreateReviewRequest;
    if (!body.repoId) return reply.code(400).send({ error: "repoId is required" });

    // Demo mode: repo-less fixture review running the same pipeline path.
    if (isDemoRequest(body)) {
      const reviewId = newReviewId();
      const fixturesDir = (deps as { fixturesDir?: string }).fixturesDir ?? fixturesDirDefault();
      void demoFixtureName(body);
      let ingested;
      try {
        ingested = ingestDemo(fixturesDir, reviewId, ctx.dataDir);
      } catch (err) {
        return reply.code(500).send({ error: `couldn't load the demo: ${(err as Error).message}` });
      }
      const snapshot: ReviewSnapshot = {
        review: ingested.review,
        version: ingested.version,
        // Issue #421: no guide yet — v1 is what the reader will describe.
        guideHead: { version: 1, sha: ingested.version.headSha },
        files: ingested.files,
        description: ingested.description,
        ingest: { status: "ready" },
        pages: [
          {
            id: "root",
            kind: "root",
            title: ingested.title,
            cards: [],
          },
        ],
        annotations: [],
        hunkStates: [],
        fileStates: [],
        viewPrefs: { ...DEFAULT_REVIEW_VIEW_PREFS },
        jobs: [],
        contributions: [],
        logTail: [],
        rev: 1,
      };
      transaction(ctx.db, () => {
        // Demo repo row (synthetic, so jobs FK + refresh joins work).
        ctx.db
          .prepare(
            "INSERT INTO repos (id, owner, name, local_path, last_opened) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING",
          )
          .run("demo", "urllib3", "urllib3", fixturesDir, Date.now());
        writeReviewRows(ctx.db, "demo", { ...ingested, review: snapshot.review });
        saveVersionFiles(ctx.db, reviewId, ingested.version.n, ingested.files);
        ctx.reviews.putSnapshot(reviewId, snapshot);
      });
      if (pipeline) {
        // Pipeline trigger never fails creation; the stage records the error.
        // Fire-and-forget: startReview resolves live model defaults first.
        void pipeline.startReview(reviewId).catch(() => {});
      }
      return reply.code(201).send(serveSnapshot(ctx, snapshot.review.id, snapshot));
    }

    if (body.pr === undefined && !body.branch) {
      return reply.code(400).send({ error: "either pr or branch is required" });
    }
    const created = await beginReviewFromSource(
      ctx,
      { ...(pipeline ? { pipeline } : {}), autoPipeline },
      pendingIngests,
      inFlightCreates,
      {
        repoId: body.repoId,
        ...(body.pr !== undefined ? { pr: body.pr } : { branch: body.branch }),
        ...(body.title !== undefined ? { title: body.title } : {}),
        ...(body.author !== undefined ? { author: body.author } : {}),
        guidePersonaId: GUIDE_PERSONA_ID,
      },
    );
    if (!created.ok) return reply.code(created.status).send({ error: created.error });
    return reply.code(created.status).send(serveSnapshot(ctx, created.snapshot.review.id, created.snapshot));
  });

  // #92: retry a failed ingest. Loading reviews return the current snapshot
  // (already running); ready reviews refuse; demo reviews never retry.
  app.post("/api/reviews/:id/retry", async (req, reply) => {
    const { id } = req.params as { id: string };
    const snap = ctx.reviews.getSnapshot(id);
    if (!snap) return reply.code(404).send({ error: "unknown review" });
    const st = ingestStatusOf(snap);
    if (st === "ready") return reply.code(409).send({ error: "the review already opened" });
    if (st === "loading") return reply.code(200).send(serveSnapshot(ctx, id, snap));
    if (snap.review.repoId === "demo") {
      return reply.code(409).send({ error: "the demo can't be retried" });
    }
    await ctx.reviews.mutate(id, (draft) => {
      draft.ingest = { status: "loading", step: "fetching" };
    }).catch(() => {});
    const after = ctx.reviews.getSnapshot(id);
    const started = startIngestBackground(ctx, { ...(pipeline ? { pipeline } : {}), autoPipeline }, id);
    if (!started) {
      return reply.code(502).send({ error: "this review's repo is gone — add the repo again, then open the review again" });
    }
    return reply.code(202).send(serveSnapshot(ctx, id, after ?? snap));
  });

  // #115: re-do a review's guide — delete + create in one call, reusing
  // both paths so "same as delete + recreate" stays true by construction.
  // Running jobs are cancelled first (like delete); the review gets a new
  // id, so the web navigates to the new loading page (same as a fresh
  // open). Refused for the demo, while loading/failed (like
  // refresh/update/resume), while a submit is in flight for the review
  // (delete does not check — redo must never lose a submission), and when
  // the repo is gone (nothing is deleted then).
  // Issue #393: `Re-do with <persona>` — same semantics, same refusals;
  // the body names the guide-capable persona and the new review records
  // it. Issue #401: an absent body re-does with the effective default
  // guide persona; the built-in Guide id still re-does exactly as before.
  app.post("/api/reviews/:id/redo", async (req, reply) => {
    const { id } = req.params as { id: string };
    const snap = ctx.reviews.getSnapshot(id);
    if (!snap) return reply.code(404).send({ error: "unknown review" });
    if (snap.review.repoId === "demo") {
      return reply.code(409).send({ error: "the demo guide can't be re-done" });
    }
    if (isDocumentReview(snap)) {
      return reply.code(409).send({ error: "a document review can't be re-done — paste a new document to start another" });
    }
    const refusedRedo = ingestRefusal(snap);
    if (refusedRedo) return reply.code(409).send({ error: refusedRedo });
    if (readSubmitLease(ctx.db, id)) {
      return reply.code(409).send({ error: "A review is being submitted. Try again when it has finished." });
    }
    const body = (req.body ?? {}) as { personaId?: unknown };
    const ownPersona = snap.review.guidePersonaId;
    const requestedRaw =
      typeof body.personaId === "string" && body.personaId.trim() !== ""
        ? body.personaId.trim()
        : null;
    // Issue #468: plain Re-do guide replaces this review with its own
    // persona. "Re-do with X" creates (or replaces) X's own review of
    // the same source, pinned to this review's commit — this review
    // stays untouched, and at most one review per persona per source
    // exists. There is no "Re-do with Guide" off an alternate review
    // (plain Re-do on the default review already covers the Guide).
    const requested = requestedRaw ?? ownPersona;
    if (requestedRaw === GUIDE_PERSONA_ID && ownPersona !== GUIDE_PERSONA_ID) {
      return reply.code(409).send({ error: "plain Re-do guide already re-runs this review — switch to the default review to re-do the Guide" });
    }
    const settings = (deps as RouteDeps).settings?.get();
    if (requested !== ownPersona) {
      const persona = settings?.personas?.find((p) => p.id === requested);
      if (!persona) return reply.code(404).send({ error: `unknown persona ${requested}` });
      if (!persona.enabled) return reply.code(409).send({ error: `persona "${persona.name}" is disabled` });
      const dir = deps.promptsDir ?? resolvePromptsDir();
      const hasFork = dir ? isGuideCapable(dir, requested) : false;
      if (!persona.guideCapable && !hasFork) {
        return reply.code(409).send({ error: `persona "${persona.name}" can't write a guide` });
      }
    }
    const row = readReviewRow(ctx.db, id);
    if (!row) return reply.code(404).send({ error: "unknown review" });
    if (row.prNumber === null && row.branch === "") {
      return reply.code(409).send({ error: "this review has no PR or branch to open again" });
    }
    const repoKnown =
      ctx.repos.get(row.repoId) ?? (await listAllRepos(ctx)).find((r) => r.id === row.repoId);
    if (!repoKnown) {
      return reply
        .code(409)
        .send({ error: "this review's repo is gone — add the repo again, then open the review again" });
    }
    const title = storedTitle(ctx.db, id);
    // Issue #468: replacing X's existing review (same source, same
    // persona) first, so at most one review per persona per source
    // exists. A plain re-do removes this review; a Re-do with X leaves
    // it untouched.
    if (requested !== ownPersona) {
      const prior = findReviewByPersona(ctx, row.repoId, row.prNumber, row.branch, requested);
      if (prior && prior !== id && !(await removeReview(prior))) {
        return reply.code(404).send({ error: "unknown review" });
      }
    } else if (!(await removeReview(id))) {
      return reply.code(404).send({ error: "unknown review" });
    }
    const created = await beginReviewFromSource(
      ctx,
      { ...(pipeline ? { pipeline } : {}), autoPipeline },
      pendingIngests,
      inFlightCreates,
      {
        repoId: row.repoId,
        ...(row.prNumber !== null ? { pr: row.prNumber } : { branch: row.branch }),
        ...(title !== undefined ? { title } : {}),
        guidePersonaId: requested,
        // Redo never reuses (the replaced review is gone, and any other
        // surviving review for this source belongs to another persona).
        skipReuse: true,
        // Issue #468: a Re-do with X reviews the same commit this
        // review was written at — never newer commits that landed
        // since. Plain re-do re-ingests latest, as before.
        ...(requested !== ownPersona && snap.version.headSha
          ? { atSha: snap.version.headSha }
          : {}),
      },
    );
    if (!created.ok) return reply.code(created.status).send({ error: created.error });
    return reply.code(created.status).send(serveSnapshot(ctx, created.snapshot.review.id, created.snapshot));
  });

  app.get("/api/reviews/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const snapshot = ctx.reviews.getSnapshot(id);
    if (!snapshot) return reply.code(404).send({ error: "unknown review" });
    // Opening a review marks it recently opened for the front-screen list
    // (most recent first). Only this open path (and create/retry/resume)
    // stamps `last_opened` — background reads, job writes and WS traffic
    // never do, so they never reorder the list.
    markReviewOpened(ctx.db, id);
    // Issue #356: review-open-to-first-card — watch for the first guide
    // content when the opened review has no cards yet (already-guided
    // opens return below without watching).
    if (!hasGuideCards(snapshot)) {
      try {
        watchOpenToFirstCard(ctx.bus, id);
      } catch {
        // Tracing never breaks the open path.
      }
    }
    // Merge live jobs so the Jobs view + usage totals stay current without
    // waiting for a patch event.
    const jobs = (deps as RouteDeps).jobs;
    const withJobs: ReviewSnapshot = jobs ? { ...snapshot, jobs: jobs.listByReview(id) } : snapshot;
    return serveSnapshot(ctx, id, withJobs);
  });

  app.post("/api/reviews/:id/refresh", async (req, reply) => {
    const { id } = req.params as { id: string };
    // Demo reviews have no remote to fetch: refresh is a no-op (checked
    // first — demo rows exist in the DB for jobs/refresh joins, so the
    // row lookup below would otherwise fall through to a failing git fetch
    // and a spurious 502 on every review open).
    const first = ctx.reviews.getSnapshot(id);
    if (!first) return reply.code(404).send({ error: "unknown review" });
    const refused = ingestRefusal(first);
    if (refused) {
      // Issue #449: the code tells the web whether to say "still
      // opening" or to quote the stored failure. The automatic
      // check-on-open stays silent either way (see ReviewBar).
      const code = ingestStatusOf(first) === "loading" ? "review-opening" : "review-not-ready";
      return reply.code(409).send({ error: refused, code });
    }
    // Issue #222: document reviews have a single version — refresh is a
    // no-op (the web checks for new commits on every review open).
    if (isDocumentReview(first)) {
      const response: RefreshResponse = { review: first.review, newVersion: false };
      return response;
    }
    // Issue #475: briefs pin their PRs at build time and never refresh.
    if (isBriefReview(first)) {
      const response: RefreshResponse = { review: first.review, newVersion: false };
      return response;
    }
    if (first.review.repoId === "demo") {
      const response: RefreshResponse = { review: first.review, newVersion: false };
      return response;
    }
    const row = readReviewRow(ctx.db, id);
    if (!row) return reply.code(404).send({ error: "unknown review" });
    const repo = ctx.repos.get(row.repoId);
    if (!repo) return reply.code(404).send({ error: "unknown repo" });
    // #27: fetch managed clones before refresh (best effort, stale on
    // failure); never fetch a user's own checkout implicitly.
    await refreshManagedCheckout(ctx.runner, repo);
    const snapshot = ctx.reviews.getSnapshot(id);
    if (!snapshot) return reply.code(404).send({ error: "unknown review" });

    let result;
    try {
      // Issue #356: one `refresh` span per refresh (review id hashed).
      result = await traceRefresh(
        id,
        () =>
          refreshReview(
            { runner: ctx.runner, db: ctx.db, reviews: ctx.reviews },
            repo.localPath,
            id,
            row,
            snapshot,
          ),
        // Issue #366: the refresh span carries the review's
        // stats-shaped attributes from the landed snapshot.
        () => {
          const landed = ctx.reviews.getSnapshot(id);
          return landed ? reviewAttributes(landed) : undefined;
        },
      );
    } catch (err) {
      const message = (err as Error).message;
      // Issue #449: name the failure so a manual Refresh can say it in
      // plain words (the automatic check stays silent; see ReviewBar).
      // `failed` (nonzero exit: offline, bad auth, unknown PR) and
      // `returned unexpected output` (exit-0 non-JSON: a wrapper's
      // notice or a truncated pipe) both mean GitHub gave no usable
      // answer for this PR. A missing `gh` binary (`spawn gh ENOENT`)
      // is the same bucket: the owner installs or fixes PATH. The
      // `detail` carries gh's own first line so the toast says how to
      // fix it; the short `error` stays stable for matching.
      if (/^gh pr view \d+ (failed|returned unexpected output)/.test(message) || /^spawn gh ENOENT/.test(message)) {
        return reply.code(502).send({ error: "couldn't reach GitHub", code: "github-unreachable", detail: ghDetail(message) });
      }
      if (/^the PR's branch /.test(message)) {
        return reply.code(502).send({ error: message, code: "branch-deleted" });
      }
      return reply.code(502).send({ error: `refresh failed: ${message}` });
    }
    // Issue #168: existing GitHub comments reload with the review (PRs
    // only), whether or not new commits arrived — best effort, so a gh
    // failure keeps the previous list. Issue #351: the PR conversation
    // reloads beside it for the update pass's feedback matching.
    if (row.prNumber !== null && row.prNumber !== undefined) {
      try {
        const comments = await fetchExistingComments(ctx.runner, repo.localPath, repo.owner, repo.name, row.prNumber);
        await ctx.reviews
          .mutate(id, (draft) => {
            draft.existingComments = comments.map((c) => ({ ...c }));
          })
          .catch(() => {});
      } catch {
        // Keep the previous list.
      }
      try {
        const conversation = await fetchPrConversation(ctx.runner, repo.localPath, repo.owner, repo.name, row.prNumber);
        await ctx.reviews
          .mutate(id, (draft) => {
            draft.prConversation = conversation.map((c) => ({ ...c }));
          })
          .catch(() => {});
      } catch {
        // Keep the previous list.
      }
      // Issue #443: refresh the stored related-PR data on Pull (stack +
      // references). The existing guide card is NOT rewritten (#413);
      // Re-do picks the new data up. Best effort: keep the previous list.
      try {
        const snap = ctx.reviews.getSnapshot(id);
        const related = await fetchRelatedPrs(
          ctx.runner,
          repo,
          row.prNumber,
          snap?.description?.baseMarkdown ?? "",
          filesDiffText(snap?.files ?? []),
        );
        await ctx.reviews
          .mutate(id, (draft) => {
            if (related.length > 0) draft.relatedPrs = related.map((r) => ({ ...r }));
            else delete draft.relatedPrs;
          })
          .catch(() => {});
      } catch {
        // Keep the previous list.
      }
    }
    if (!result.moved) {
      const response: RefreshResponse = { review: snapshot.review, newVersion: false };
      return response;
    }
    const after = ctx.reviews.getSnapshot(id);
    const response: RefreshResponse = {
      review: after?.review ?? snapshot.review,
      newVersion: true,
      comparison: summarizeComparison(result.comparison),
      version: result.version,
    };
    return response;
  });

  /**
   * Issue #413: resolve the X an Explain run explains from. An explicit
   * `{ version }` reads the stored version diff; `{ sha }` diffs through
   * git (unfetchable → loud error, nothing persisted); absent means the
   * stored/default baseline with its stored hunk set.
   */
  async function resolveExplainBaseline(
    reviewId: string,
    snapshot: ReviewSnapshot,
    body: { version?: unknown; sha?: unknown },
  ): Promise<{ baseline: SinceBaseline; since: SinceHunks }> {
    const current = snapshot.review.currentVersion;
    const headSha = snapshot.version.headSha.toLowerCase();
    // Issue #413: X = the head is an empty range — refuse before any
    // agent spend. Explicit picks get 400s for malformed values, but
    // the head itself is a well-formed, meaningless X (409).
    if (typeof body.sha === "string") {
      if (!isCommitSha(body.sha)) throw new Error("sha must be a commit sha (4-64 hex chars)");
      const sha = body.sha.toLowerCase();
      if (sha === headSha || headSha.startsWith(sha) || sha.startsWith(headSha)) {
        throw new Error("Nothing to explain: X is the current head");
      }
      const row = readReviewRow(ctx.db, reviewId);
      if (!row) throw new Error("unknown review");
      const repo = ctx.repos.get(row.repoId);
      if (!repo) throw new Error("unknown repo");
      const bFiles = await diffFilesAtCommit(ctx.runner, repo.localPath, snapshot.version.mergeBaseSha, sha);
      const since = computeSinceHunks(bFiles, snapshot.files);
      return { baseline: { kind: "commit", sha }, since };
    }
    if (typeof body.version === "number") {
      if (!Number.isSafeInteger(body.version) || body.version < 1 || body.version > current) {
        throw new Error(`version must be a version 1 to ${current}`);
      }
      if (body.version === current) {
        throw new Error("Nothing to explain: X is the current head");
      }
      const bFiles = loadVersionFiles(ctx.db, reviewId, body.version);
      if (!bFiles) throw new Error(`no files stored for version ${body.version}`);
      const since = computeSinceHunks(bFiles, snapshot.files);
      return { baseline: { kind: "version", version: body.version }, since };
    }
    return { baseline: resolveSinceBaseline(snapshot), since: snapshot.sinceHunks ?? { added: [], changed: [] } };
  }

  app.post("/api/reviews/:id/explain", async (req, reply) => {
    // Issue #413: explain changes since X — one agent call, only on
    // stored/default baseline). The end is always the head. The run
    // replaces the Changes-since-X section whole and touches nothing
    // else in the old guide.
    const { id } = req.params as { id: string };
    const snapshot = ctx.reviews.getSnapshot(id);
    if (!snapshot) return reply.code(404).send({ error: "unknown review" });
    const refusedExplain = ingestRefusal(snapshot);
    if (refusedExplain) return reply.code(409).send({ error: refusedExplain });
    // #179: never spend agent time on an empty diff (e.g. after a refresh
    // emptied it).
    if ((snapshot.files ?? []).every((f) => f.hunks.length === 0 && !f.isBinary)) {
      return reply.code(409).send({ error: "No changes to review: the diff is empty, so there is nothing to explain." });
    }
    if (!deps.jobs || !deps.baseRunner) {
      return reply.code(501).send({ error: "not available in this build" });
    }
    const body = (req.body ?? {}) as { version?: unknown; sha?: unknown };
    const parser = deps.parser ?? new JsonBlockReplyParser();
    let provider = "main";
    let model = "main-model";
    let effort = "";
    // Issue #393: the explain pass runs as the review's Guide persona.
    let explainGuideId: string | undefined;
    let explainLens = "";
    try {
      const s = (deps as RouteDeps).settings?.get();
      if (s) {
        const guide = guidePersonaForReview(s.personas ?? [], snapshot.review.guidePersonaId);
        explainGuideId = guide.id;
        explainLens = guide.lens;
        if (guide.id === GUIDE_PERSONA_ID) {
          const pick = guidePick(s);
          provider = pick.provider;
          model = pick.model;
          effort = pick.effort;
        } else if (guide.followMain) {
          const pick = guidePick(s);
          provider = pick.provider;
          model = pick.model;
        } else {
          provider = guide.provider;
          model = guide.model;
        }
      }
    } catch {
      // Keep defaults.
    }
    void req;
    try {
      const resolved = await resolveExplainBaseline(id, snapshot, body);
      // The stored/default X can be the head (one-version review with
      // nothing picked): refuse before any agent spend.
      if (resolved.baseline.kind === "version" && resolved.baseline.version >= snapshot.review.currentVersion) {
        return reply.code(409).send({ error: "Nothing to explain: X is the current head" });
      }
      // Issue #446: the explain pass caps `{{x_hunks}}` at the prompt size limit.
      const explainCap = (deps as RouteDeps).settings?.get()?.promptSizeLimitTokens;
      const job = enqueueExplainPass(
        {
          jobs: deps.jobs,
          reviews: ctx.reviews,
          baseRunner: deps.baseRunner,
          parser,
          ...(deps.promptsDir !== undefined ? { promptsDir: deps.promptsDir } : {}),
          provider,
          model,
          effort,
          ...(explainGuideId !== undefined ? { guidePersonaId: explainGuideId, lens: explainLens } : {}),
          ...(explainCap !== undefined ? { promptCapTokens: explainCap } : {}),
        },
        { reviewId: id, toVersion: snapshot.review.currentVersion, baseline: resolved.baseline, since: resolved.since },
      );
      const response: ExplainReviewResponse = { jobId: job.id, toVersion: snapshot.review.currentVersion };
      return reply.code(202).send(response);
    } catch (err) {
      const msg = (err as Error).message;
      if (/no prompts dir/.test(msg)) return reply.code(500).send({ error: msg });
      if (/^Nothing to explain/.test(msg)) return reply.code(409).send({ error: msg });
      if (/version must be|sha must be|no files stored|couldn't |Couldn't /.test(msg)) {
        const code = /Couldn't find commit/.test(msg) ? 502 : 400;
        return reply.code(code).send({ error: msg });
      }
      return reply.code(500).send({ error: msg });
    }
  });

  app.post("/api/reviews/:id/since-baseline", async (req, reply) => {
    // Issue #351/#413: record the X the next Explain (or the
    // still-pending guide run) explains from — any earlier version, or
    // any commit sha. The since-hunk set is hunk-content comparison
    // against the head diff — never git ancestry, so a rebased or
    // force-pushed X works the same. Recording X never starts an
    // agent run: the pending guide run picks it up, or the next Explain
    // explains from it. An unfetchable commit sha fails loudly here.
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { version?: unknown; sha?: unknown };
    if (typeof body !== "object" || Array.isArray(body)) {
      return reply.code(400).send({ error: "invalid baseline body" });
    }
    const snapshot = ctx.reviews.getSnapshot(id);
    if (!snapshot) return reply.code(404).send({ error: "unknown review" });
    const refusedBaseline = ingestRefusal(snapshot);
    // Step 2: a commit baseline may be picked while the review is still
    // opening (the offer lives on the loading screen) — it is stored
    // without the hunk set and the pending guide run fills it in. Every
    // other pick needs a ready review.
    const loadingPick = typeof body.sha === "string" && !isReadySnapshot(snapshot);
    if (!loadingPick && refusedBaseline) return reply.code(409).send({ error: refusedBaseline });
    if (isDocumentReview(snapshot)) {
      return reply.code(409).send({ error: "document reviews have a single version — there is no baseline to pick" });
    }
    if (typeof body.sha === "string") {
      if (!isCommitSha(body.sha)) {
        return reply.code(400).send({ error: "sha must be a commit sha (4-64 hex chars)" });
      }
      const sha = body.sha.toLowerCase();
      if (loadingPick) {
        try {
          await ctx.reviews.mutate(id, (draft) => {
            draft.sinceBaseline = { kind: "commit", sha };
            delete draft.sinceHunks;
            delete draft.sinceError;
          });
        } catch (err) {
          return reply.code(404).send({ error: (err as Error).message });
        }
        const response: SetSinceBaselineResponse = {
          ok: true,
          baseline: { kind: "commit", sha },
          changedHunks: 0,
          newHunks: 0,
        };
        return response;
      }
      // Commit baselines diff through git, so the checkout must be known
      // (the version path below needs stored diffs only).
      const row = readReviewRow(ctx.db, id);
      if (!row) return reply.code(404).send({ error: "unknown review" });
      const repo = ctx.repos.get(row.repoId);
      if (!repo) return reply.code(404).send({ error: "unknown repo" });
      let bFiles;
      try {
        bFiles = await diffFilesAtCommit(ctx.runner, repo.localPath, snapshot.version.mergeBaseSha, sha);
      } catch (err) {
        // Step 2: the failed pick leaves the stored baseline alone but
        // records `sinceError`, so the picker and the offer show a
        // persistent inline message until the baseline changes.
        const message = err instanceof Error ? err.message : unfetchableCommitMessage(sha);
        try {
          await ctx.reviews.mutate(id, (draft) => {
            draft.sinceError = message;
          });
        } catch {
          // The review is gone; the 502 below still names the sha.
        }
        return reply.code(502).send({ error: message });
      }
      const since = computeSinceHunks(bFiles, snapshot.files);
      try {
        await ctx.reviews.mutate(id, (draft) => {
          draft.sinceBaseline = { kind: "commit", sha };
          draft.sinceHunks = { added: [...since.added], changed: [...since.changed] };
          delete draft.sinceError;
        });
      } catch (err) {
        return reply.code(404).send({ error: (err as Error).message });
      }
      const response: SetSinceBaselineResponse = {
        ok: true,
        baseline: { kind: "commit", sha },
        changedHunks: since.changed.length,
        newHunks: since.added.length,
      };
      return response;
    }
    const current = snapshot.review.currentVersion;
    if (!Number.isSafeInteger(body.version) || (body.version as number) < 1 || (body.version as number) >= current) {
      return reply
        .code(400)
        .send({ error: `version must be an earlier version (1 to ${current - 1})` });
    }
    const version = body.version as number;
    const bFiles = loadVersionFiles(ctx.db, id, version);
    if (!bFiles) return reply.code(404).send({ error: `no files stored for version ${version}` });
    const since = computeSinceHunks(bFiles, snapshot.files);
    try {
      await ctx.reviews.mutate(id, (draft) => {
        draft.sinceBaseline = { kind: "version", version };
        draft.sinceHunks = { added: [...since.added], changed: [...since.changed] };
        delete draft.sinceError;
      });
    } catch (err) {
      return reply.code(404).send({ error: (err as Error).message });
    }
    const response: SetSinceBaselineResponse = {
      ok: true,
      baseline: { kind: "version", version },
      changedHunks: since.changed.length,
      newHunks: since.added.length,
    };
    return response;
  });

  app.delete("/api/reviews/:id/since-baseline", async (req, reply) => {
    // Issue #351 step 2: clear a picked baseline (the offer's checkbox
    // toggled off before the guide run, or back to the default B after
    // it). The refresh default applies again on the next refresh.
    const { id } = req.params as { id: string };
    const snapshot = ctx.reviews.getSnapshot(id);
    if (!snapshot) return reply.code(404).send({ error: "unknown review" });
    // Clearing works while opening too (the offer's checkbox toggled off).
    if (ingestStatusOf(snapshot) !== "loading") {
      const refusedBaseline = ingestRefusal(snapshot);
      if (refusedBaseline) return reply.code(409).send({ error: refusedBaseline });
    }
    if (isDocumentReview(snapshot)) {
      return reply.code(409).send({ error: "document reviews have a single version — there is no baseline to pick" });
    }
    try {
      await ctx.reviews.mutate(id, (draft) => {
        delete draft.sinceBaseline;
        delete draft.sinceHunks;
        delete draft.sinceError;
      });
    } catch (err) {
      return reply.code(404).send({ error: (err as Error).message });
    }
    return { ok: true as const };
  });

  app.get("/api/reviews/:id/prior-github-review", async (req, reply) => {
    // Issue #351 step 2: the reviewer's own latest GitHub review on this
    // PR (read-only `gh api`, filtered to the authenticated user's login;
    // other users' reviews are ignored). Best effort: every failure —
    // branch reviews, the demo, unknown repos, unreachable GitHub — answers
    // null, never an error, so the open flow simply shows no offer.
    const { id } = req.params as { id: string };
    const snapshot = ctx.reviews.getSnapshot(id);
    if (!snapshot) return reply.code(404).send({ error: "unknown review" });
    // No ingest gate: the offer lives on the loading screen, and the data
    // (repo row + read-only `gh api`) never depends on the ingest.
    const response: GetPriorGithubReviewResponse = { review: null };
    if (isDocumentReview(snapshot)) return response;
    const row = readReviewRow(ctx.db, id);
    if (!row || row.prNumber === null || row.prNumber === undefined) return response;
    const repo = ctx.repos.get(row.repoId) ?? (await listAllRepos(ctx)).find((r) => r.id === row.repoId);
    if (!repo) return response;
    if (repo.owner === undefined || repo.name === undefined) return response;
    try {
      const found = await fetchLatestUserReview(ctx.runner, repo.localPath, repo.owner, repo.name, row.prNumber);
      if (!found) return response;
      const out: GetPriorGithubReviewResponse = {
        review: {
          sha: found.sha,
          author: found.author,
          ...(found.submittedAt !== undefined ? { submittedAt: found.submittedAt } : {}),
        },
      };
      return out;
    } catch {
      return response;
    }
  });

  app.post("/api/reviews/:id/resume", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!pipeline) return reply.code(501).send({ error: "not available in this build" });
    const snapshot = ctx.reviews.getSnapshot(id);
    if (!snapshot) return reply.code(404).send({ error: "unknown review" });
    const refusedResume = ingestRefusal(snapshot);
    if (refusedResume) return reply.code(409).send({ error: refusedResume });
    if (isDocumentReview(snapshot)) {
      return reply.code(409).send({ error: "document reviews generate nothing up front — there is nothing to resume" });
    }
    void req;
    try {
      const { jobIds, pendingStages } = await pipeline.resumeReview(id);
      const response: ResumeReviewResponse = { resumed: jobIds.length > 0, jobIds, pendingStages: pendingStages as ResumeReviewResponse["pendingStages"] };
      return response;
    } catch (err) {
      return reply.code(500).send({ error: (err as Error).message });
    }
  });

  app.post("/api/reviews/:id/actions", async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { kind?: string };
    if (!body.kind) return reply.code(400).send({ error: "action kind is required" });
    const snapshot = ctx.reviews.getSnapshot(id);
    if (!snapshot && body.kind !== "generate") {
      // Generate validates the review itself; everything else 404s early.
      return reply.code(404).send({ error: "unknown review" });
    }
    if (snapshot) {
      const refusedAction = ingestRefusal(snapshot);
      if (refusedAction) return reply.code(409).send({ error: refusedAction });
    }
    const routeDeps = deps as RouteDeps & { fixturesDir?: string; promptsDir?: string };
    return dispatchAction(
      body as Parameters<typeof dispatchAction>[0],
      {
        pipeline,
        jobs: (deps as RouteDeps).jobs,
        reviews: ctx.reviews,
        reviewId: id,
        ...(routeDeps.sessions ? { sessions: routeDeps.sessions } : {}),
        ...(routeDeps.settings ? { settings: routeDeps.settings } : {}),
        ...(routeDeps.sharedctx ? { sharedctx: routeDeps.sharedctx } : {}),
        ...(routeDeps.fixturesDir ? { fixturesDir: routeDeps.fixturesDir } : {}),
        ...(routeDeps.promptsDir ? { promptsDir: routeDeps.promptsDir } : {}),
      },
      reply,
    );
  });

  // #92: restart recovery — resume loading ingests left behind (or mark
  // failed). Fire-and-forget so startup never blocks on gh/git.
  void resumeInterruptedIngests(ctx, { ...(pipeline ? { pipeline } : {}), autoPipeline }).catch(() => {});
}
