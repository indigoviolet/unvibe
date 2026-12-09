/**
 * Priority job queue (PRD §12).
 *
 * - Per-provider concurrency cap (default 16, injectable so it can follow
 *   the `sessionsPerProvider` setting).
 * - Priority order: user-requested > visible > background
 *   (`JOB_PRIORITY` in `@unvibe/shared`); raisable while queued.
 * - Rate-limit back-off: a job's `run` throws {@link RetryableError} for
 *   exponential back-off with injected jitter (deterministic in tests);
 *   the job visibly sits in `backing-off`.
 * - Cancellation through `AbortSignal`, while queued, backing off, or
 *   running. An abort always wins over a late success.
 * - Dedupe: identical requests (anchor, kind, revision, base version) share
 *   one job/result while the first is still active.
 * - Every state change, usage report and streamed-text delta is emitted
 *   as a shared `ReviewEvent` via `onEvent`, for the review's event bus.
 * - Jobs persist through `JobPersistence` so the Jobs view survives a
 *   restart; `recover()` marks every open job interrupted (terminal).
 */
import { randomUUID } from "node:crypto";
import {
  jobCounts,
  jobDedupeKeyString,
  type AccessMode,
  type Job,
  type JobDedupeKey,
  type JobKind,
  type JobState,
  type JobTurnRecord,
  type ReviewEvent,
  type TokenUsage,
} from "@unvibe/shared";
import { computeBackoffDelay } from "./backoff.js";
import { MathRandom, RealClock, type Clock, type RandomSource } from "./clock.js";
import { isSafeToken, jobEndAttributes, jobStartAttributes, traceSpan } from "../traces/index.js";
import type { ReviewSnapshot } from "@unvibe/shared";
import { isAbortError, partialUsageOf, RetryableError, type PartialUsageCarrier } from "./errors.js";
import type { JobPersistence } from "./store.js";
import { reportError } from "../telemetry/sentry.js";

export const DEFAULT_CONCURRENCY_CAP = 16;
export const DEFAULT_MAX_ATTEMPTS = 8;
export const DEFAULT_BACKOFF_BASE_MS = 1000;
export const DEFAULT_BACKOFF_MAX_MS = 60_000;
/**
 * #123/#182: small-model jobs (hunk summaries) run in their own concurrency
 * bucket per provider, so the hunk pass never queues behind main-model
 * critics. Both buckets use the same per-provider cap
 * (`getConcurrencyCap`, the `sessionsPerProvider` setting, read live on
 * every pump), so the setting bounds each bucket separately. Provider
 * rate limits still surface as retryable errors and back off through
 * the usual schedule.
 */
const SMALL_JOB_KINDS: ReadonlySet<JobKind> = new Set(["hunk-pass", "summarize", "consolidate"]);
export const INTERRUPTED_MESSAGE = "stopped because the service restarted — retry to run it again";

/** Context handed to a job's `run` function. */
export interface JobContext {
  /** Aborts when the job is cancelled (e.g. its card closed). */
  signal: AbortSignal;
  /** Accumulate token usage; republishes the job event. */
  reportUsage(usage: Partial<TokenUsage>): void;
  /** Stream a text delta; published as a `text` ReviewEvent. */
  reportText(delta: string): void;
  /** Record the exact prompt sent (Settings links to it). */
  setPromptSnapshot(text: string): void;
  /** Record the agent session backing this job. */
  setSessionId(id: string): void;
  /**
   * Issue #160: record one agent tool call on the job (shown on the
   * Debug page). `detail` is best-effort argument text from the adapter.
   * Issue #207: an `end` call (extra.status) attaches its truncated
   * `result` to the matching call, on the flat list and on the turn.
   */
  reportTool(
    name: string,
    detail?: string,
    extra?: { id?: string; result?: string; status?: "start" | "end" },
  ): void;
  /** Record the agent's `degraded` reason for a kept answer (Debug page). */
  setDegradedReason(reason: string): void;
  /** Issue #194: start a timed agent turn (e.g. "first", "repair"). */
  beginTurn(label: string, prompt?: string): void;
  /** Issue #194: finish the current timed turn started by `beginTurn`. */
  endTurn(): void;
  /**
   * Issue #207: record the exact prompt of the agent turn now starting
   * (called by the streaming collectors, which know the prompt). Lands
   * on the open turn record, or opens an implicit one.
   */
  setTurnPrompt(text: string): void;
  /**
   * Issue #207: record one turn's derived usage and, when the runner
   * sent it, its raw usage payload (stored verbatim) on the open turn.
   */
  reportTurnUsage(usage: TokenUsage, raw?: unknown): void;
}

export type JobFn = (ctx: JobContext) => Promise<void>;

export interface EnqueueOptions {
  reviewId: string;
  kind: JobKind;
  provider: string;
  model: string;
  /** Thinking level the job runs with (issue #172), "" for the adapter default. */
  effort: string;
  priority: number;
  dedupe?: JobDedupeKey;
  promptSnapshot?: string;
  sessionId?: string;
  /**
   * Issue #160: posture stamp override. Background jobs (which always
   * run locked down — see `postureFor`) pass it explicitly; otherwise
   * the queue's `getAccessMode` decides.
   */
  accessMode?: AccessMode;
  /**
   * Card the job works on, when card-scoped (slower/examples/diagram/
   * generate/concept). Carried on the job itself (so
   * snapshots, WS events and the debug views can match it) as well as on
   * the entry (for `text` events).
   */
  cardId?: string;
  /** Issue #136: annotation the streamed text belongs to (conversation fills). */
  annotationId?: string;
  run: JobFn;
}

export interface QueueOptions {
  maxAttempts?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  clock?: Clock;
  random?: RandomSource;
  /** Per-provider running-job cap. Defaults to a constant 4. */
  getConcurrencyCap?: (provider: string) => number;
  /** Sink for ReviewEvents (wired to the review's EventBus by the service). */
  onEvent?: (reviewId: string, event: ReviewEvent) => void;
  persist?: JobPersistence | null;
  /**
   * Issue #160: the agent-access posture to stamp on each enqueued job
   * (`job.accessMode`). Absent → no stamp (queues built directly in
   * tests). The service wires this from settings.
   */
  getAccessMode?: () => AccessMode | undefined;
  /**
   * Issue #160: post-job hook, run after `run` resolves (success or
   * non-abort failure) and before the job settles. Receives the live job
   * object and may mutate it (e.g. set `checkoutReset`). Never fails the
   * job: throws are caught and reported. Skipped for cancelled jobs.
   */
  afterRun?: (job: Job) => Promise<void> | void;
  /**
   * Issue #354: true when a review's rows are gone (deleted mid-run).
   * The service wires this to the review store. Jobs whose review
   * vanished stop quietly: no save, no event, no throw — at most one
   * debug line when they settle.
   */
  isReviewGone?: (reviewId: string) => boolean;
  /**
   * Issue #366: snapshot for a review's job spans (diff paths for
   * read membership, hunk spans for `get_hunk` ranges). Absent in
   * bare queues (tests) — reads then record without diff membership.
   */
  getReviewSnapshot?: (reviewId: string) => ReviewSnapshot | null | undefined;
}

interface Entry {
  job: Job;
  run?: JobFn;
  reviewId: string;
  cardId?: string;
  annotationId?: string;
  seq: number;
  abort?: AbortController;
  /** Streamed reply text, accumulated for `replySnapshot` on failure (#180). */
  replyText?: string;
  /**
   * Issue #453: coalesced WS text. Deltas accumulate here and flush as
   * one event at most every `TEXT_FLUSH_MS` (plus at job end), so the
   * stream stays live without a 1:1 event per delta.
   */
  textPending?: string;
  textFlushedAt?: number;
  textTimer?: NodeJS.Timeout;
  /** Issue #207: the open turn record (also the last of `job.turnRecords`). */
  currentTurn?: JobTurnRecord;
  /** Issue #207: prompt snapshot already consumed by earlier turns. */
  snapshotBaseline?: string;
}

/** Cap on a stored failed reply: enough to read, bounded for the DB. */
const REPLY_SNAPSHOT_CAP = 100_000;

/**
 * Issue #453: WS text events flush at most this often per job (plus at
 * job end). The streaming UI stays live; the event count drops ~8x in
 * the storage bench (16-char deltas every 2 ms → one event per 50 ms).
 */
const TEXT_FLUSH_MS = 50;

/** Issue #207: size caps for stored turn records. */
export const TURN_PROMPT_CAP = 20_000;
export const TURN_OUTPUT_CAP = 20_000;
export const TOOL_RESULT_CAP = 2_000;
export const TOOL_DETAIL_CAP = 2_000;

/** Truncate with a marker naming the original length (#207). */
export function truncateForRecord(text: string, cap: number): string {
  if (text.length <= cap) return text;
  return `${text.slice(0, cap)}\n… [truncated: showing ${cap} of ${text.length} chars]`;
}

function cloneRaw(raw: unknown): unknown {
  if (raw === undefined) return undefined;
  try {
    return JSON.parse(JSON.stringify(raw)) as unknown;
  } catch {
    return raw;
  }
}

/**
 * List-view copy of a job: prompt and reply snapshots ride separately
 * (`GET /api/jobs/:id/output`, `GET /api/jobs/:id/reply`), so lists stay
 * small after hundreds of jobs (PRD §16 snapshot size). `get()` keeps
 * the full job.
 */
function stripForList(job: Job): Job {
  const out = copy(job);
  delete out.promptSnapshot;
  delete out.replySnapshot;
  delete out.turnRecords;
  return out;
}

function copy(job: Job): Job {
  return {
    ...job,
    usage: job.usage ? { ...job.usage } : undefined,
    tools: job.tools ? job.tools.map((t) => ({ ...t })) : undefined,
    attemptTimings: job.attemptTimings ? job.attemptTimings.map((t) => ({ ...t })) : undefined,
    turns: job.turns ? job.turns.map((t) => ({ ...t })) : undefined,
    turnRecords: job.turnRecords
      ? job.turnRecords.map((t) => ({
          ...t,
          tools: t.tools.map((x) => ({ ...x })),
          usage: t.usage ? { ...t.usage } : undefined,
          rawUsage: cloneRaw(t.rawUsage),
        }))
      : undefined,
  };
}

/**
 * Light copy for the per-tick paths (issue #454): the small save and
 * WS events never carry turn records, so skip their deep copy — with
 * hundreds of tool events per guide on growing records, the discarded
 * deep copy was pure GC pressure on the streaming path.
 */
function copySmall(job: Job): Job {
  return {
    ...job,
    usage: job.usage ? { ...job.usage } : undefined,
    tools: job.tools ? job.tools.map((t) => ({ ...t })) : undefined,
    attemptTimings: job.attemptTimings ? job.attemptTimings.map((t) => ({ ...t })) : undefined,
    turns: job.turns ? job.turns.map((t) => ({ ...t })) : undefined,
    turnRecords: undefined,
  };
}

/** Cap on tool calls recorded per job (issue #160). */
export const MAX_JOB_TOOLS = 100;

/**
 * Full finished jobs retained in memory per review (issue #453). Open
 * jobs are always retained; beyond the finished cap only a compact
 * {@link JobStatus} row is kept (the DB holds the full history — rows
 * are never deleted). The cap keeps the last N finished jobs plus the
 * newest finished job of every kind, so status checks that ask "what is
 * the newest reader/base/critic outcome" stay exact.
 */
export const MAX_RETAINED_FINISHED = 10;

/**
 * Compact per-job status for scans (issue #453): id, kind, state, plus
 * the dedupe key (hunk-pass budget/cited scans) and the error text
 * (guide status detail). Fixed-size small — safe to retain for every
 * finished job while full bodies live in the DB.
 */
export interface JobStatus {
  id: string;
  kind: JobKind;
  state: JobState;
  dedupeKey?: string;
  error?: string;
}

function toStatus(job: Job): JobStatus {
  return {
    id: job.id,
    kind: job.kind,
    state: job.state,
    ...(job.dedupeKey !== undefined ? { dedupeKey: job.dedupeKey } : {}),
    ...(job.error !== undefined ? { error: job.error } : {}),
  };
}

export class JobQueue {
  private readonly entries = new Map<string, Entry>();
  private readonly dedupe = new Map<string, string>();
  /**
   * Issue #453: full entries indexed by review (open jobs plus retained
   * finished ones) — per-review reads never scan the whole queue.
   */
  private readonly reviewIndex = new Map<string, Set<string>>();
  /**
   * Issue #453: compact status of every finished job per review, oldest
   * first. Full bodies beyond the finished cap live only in the DB.
   */
  private readonly finishedIndex = new Map<string, Array<JobStatus & { seq: number }>>();
  /**
   * Issue #463: last published `running:queued` counts per review, so
   * the global `job-counts` channel emits only on change.
   */
  private readonly lastCounts = new Map<string, string>();
  private seq = 0;
  private readonly maxAttempts: number;
  private readonly backoffBaseMs: number;
  private readonly backoffMaxMs: number;
  private readonly clock: Clock;
  private readonly random: RandomSource;
  private readonly getConcurrencyCap: (provider: string) => number;
  private readonly onEvent: (reviewId: string, event: ReviewEvent) => void;
  private readonly persist: JobPersistence | null;
  private readonly getAccessMode: () => AccessMode | undefined;
  private readonly afterRun: (job: Job) => Promise<void> | void;
  private readonly isReviewGone: (reviewId: string) => boolean;
  private readonly getReviewSnapshot: (reviewId: string) => ReviewSnapshot | null | undefined;
  private drainWaiters: Array<() => void> = [];

  constructor(opts: QueueOptions = {}) {
    this.maxAttempts = opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.backoffBaseMs = opts.backoffBaseMs ?? DEFAULT_BACKOFF_BASE_MS;
    this.backoffMaxMs = opts.backoffMaxMs ?? DEFAULT_BACKOFF_MAX_MS;
    this.clock = opts.clock ?? new RealClock();
    this.random = opts.random ?? new MathRandom();
    this.getConcurrencyCap = opts.getConcurrencyCap ?? (() => DEFAULT_CONCURRENCY_CAP);
    this.onEvent = opts.onEvent ?? (() => {});
    this.persist = opts.persist ?? null;
    this.getAccessMode = opts.getAccessMode ?? (() => undefined);
    this.afterRun = opts.afterRun ?? (() => {});
    this.isReviewGone = opts.isReviewGone ?? (() => false);
    this.getReviewSnapshot = opts.getReviewSnapshot ?? (() => undefined);
  }

  // -- enqueue --------------------------------------------------------

  /**
   * Dedupe scope: identical requests share one job/result while active,
   * but only within the same review. A global namespace let a review
   * attach to another review's live job (e.g. its reader to a foreign
   * reader at the same base version): the job ran for the other review
   * while this one waited forever with no job row of its own (#276).
   */
  private dedupeScope(reviewId: string, key: string): string {
    return `${reviewId}|${key}`;
  }

  enqueue(opts: EnqueueOptions): Job {
    const dedupeKey = opts.dedupe ? jobDedupeKeyString(opts.dedupe) : undefined;
    const scopedKey = dedupeKey === undefined ? undefined : this.dedupeScope(opts.reviewId, dedupeKey);
    if (scopedKey) {
      const existing = this.dedupe.get(scopedKey);
      if (existing) {
        const entry = this.entries.get(existing);
        if (entry && !isTerminal(entry.job.state)) return copy(entry.job);
        this.dedupe.delete(scopedKey);
      }
    }
    const job: Job = {
      id: randomUUID(),
      kind: opts.kind,
      model: opts.model,
      provider: opts.provider,
      effort: opts.effort,
      reviewId: opts.reviewId,
      priority: opts.priority,
      state: "queued",
      attempts: 0,
      queuedAt: this.clock.now(),
      ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
      ...(opts.promptSnapshot !== undefined ? { promptSnapshot: opts.promptSnapshot } : {}),
      ...(dedupeKey ? { dedupeKey } : {}),
      ...(opts.annotationId ? { annotationId: opts.annotationId } : {}),
      ...(opts.cardId ? { cardId: opts.cardId } : {}),
    };
    // Issue #160: stamp the posture this job was enqueued under. The
    // session itself keeps the posture it started with (base key); a
    // settings flip between enqueue and session start lands the job on
    // the new base while this stamp still names the old one — a
    // seconds-wide window, stated in the docs.
    const accessMode = opts.accessMode ?? this.getAccessMode();
    if (accessMode !== undefined) job.accessMode = accessMode;
    const entry: Entry = {
      job,
      run: opts.run,
      reviewId: opts.reviewId,
      cardId: opts.cardId,
      ...(opts.annotationId ? { annotationId: opts.annotationId } : {}),
      seq: this.seq++,
    };
    // #221: persist before registering in memory. If the store throws,
    // the error surfaces to the caller and no orphan entry (queued,
    // 0 attempts, never runnable) is left in entries/dedupe. This is
    // deliberately the raw (throwing) save: enqueue answers the caller,
    // so a store failure is a 500, not a silent drop (#276). Every other
    // save goes through the guarded `save`, which contains #354 crashes.
    this.saveRaw(entry, "enqueue");
    // Issue #454: the enqueue-time payloads (prompt) persist with the
    // row, under the same throwing contract — a store failure surfaces
    // to the caller, never a half-persisted job.
    this.persist?.saveBlobs(copy(entry.job));
    this.entries.set(job.id, entry);
    this.indexEntry(entry);
    if (scopedKey) this.dedupe.set(scopedKey, job.id);
    this.emit(entry);
    this.pump();
    return copy(job);
  }

  // -- reads ----------------------------------------------------------

  get(id: string): Job | undefined {
    const entry = this.entries.get(id);
    if (entry) return copy(entry.job);
    // Issue #453: pruned finished jobs resolve from the DB on demand.
    // Memory is the fast path; the store is the full history.
    try {
      const stored = this.persist?.get(id);
      return stored ? copy(stored) : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Full jobs for a review, oldest first: every open job plus the last
   * {@link MAX_RETAINED_FINISHED} finished ones (issue #453). Pruned
   * finished jobs resolve via {@link get} / {@link listHistory}.
   */
  listByReview(reviewId: string): Job[] {
    const ids = this.reviewIndex.get(reviewId);
    if (!ids) return [];
    const found: Entry[] = [];
    for (const id of ids) {
      const e = this.entries.get(id);
      if (e) found.push(e);
    }
    return found.sort((a, b) => a.seq - b.seq).map((e) => stripForList(e.job));
  }

  /**
   * Compact status of every job for a review, oldest first: open jobs
   * plus one row per finished job (issue #453). Fixed-size rows, so
   * scans (guide status, hunk-pass budget/completion) stay exact without
   * holding full bodies.
   */
  listReviewStates(reviewId: string): JobStatus[] {
    // Rollup rows first, then full entries (open or retained finished)
    // overwrite by id — the full entry's state and seq are freshest.
    const seen = new Map<string, JobStatus & { seq: number }>();
    for (const row of this.finishedIndex.get(reviewId) ?? []) seen.set(row.id, row);
    const ids = this.reviewIndex.get(reviewId);
    if (ids) {
      for (const id of ids) {
        const e = this.entries.get(id);
        if (e) seen.set(id, { ...toStatus(e.job), seq: e.seq });
      }
    }
    return [...seen.values()]
      .sort((a, b) => a.seq - b.seq)
      .map(({ seq, ...rest }: JobStatus & { seq: number }) => {
        void seq;
        return rest;
      });
  }

  /**
   * Full history for a review, oldest first, from the DB (issue #453:
   * Debug jobs history and any view that needs pruned finished jobs).
   * Open jobs ride along from the same rows — every transition saves —
   * so the list matches memory to within an in-flight turn.
   */
  listHistory(reviewId: string): Job[] {
    if (!this.persist) return this.listByReview(reviewId);
    try {
      const stored = this.persist.listByReview(reviewId);
      if (stored.length > 0) return stored.map((j) => stripForList(j));
    } catch {
      // Fall through to memory below.
    }
    return this.listByReview(reviewId);
  }

  /**
   * Issue #450: jobs for many reviews in one pass. The front-screen
   * list calls this once instead of once per review; per-review sublists
   * keep `seq` order, identical to repeated `listByReview` calls.
   */
  listByReviews(reviewIds: string[]): Map<string, JobStatus[]> {
    const out = new Map<string, JobStatus[]>();
    for (const id of reviewIds) out.set(id, this.listReviewStates(id));
    return out;
  }

  /**
   * Jobs that are not yet terminal (queued, running, backing-off).
   * Orphaned entries without a `run` function (found at startup, awaiting
   * `rebind`) are skipped, matching {@link drain}'s definition of done —
   * they can never execute, so they must not block idle exit.
   */
  activeCount(): number {
    let n = 0;
    for (const e of this.entries.values()) {
      if (e.run === undefined) continue;
      if (!isTerminal(e.job.state)) n += 1;
    }
    return n;
  }

  /**
   * The same non-terminal set `activeCount` counts, oldest first, capped
   * at `limit`. The version-picker switch route reports these so the UI
   * can name what's running instead of refusing with a bare count
   * (issue #36 follow-up: switch with running jobs).
   */
  listActive(limit = 5): Job[] {
    const ordered = [...this.entries.values()].sort((a, b) => a.seq - b.seq);
    const out: Job[] = [];
    for (const e of ordered) {
      if (e.run === undefined) continue;
      if (isTerminal(e.job.state)) continue;
      out.push(copy(e.job));
      if (out.length >= limit) break;
    }
    return out;
  }

  // -- priority -------------------------------------------------------

  /** Raise (or lower) a job's priority; takes effect while queued. */
  setPriority(id: string, priority: number): Job {
    const entry = this.required(id);
    entry.job.priority = priority;
    this.save(entry, "set-priority");
    this.emit(entry);
    this.pump();
    return copy(entry.job);
  }

  /**
   * Re-target a job at a new card (issue #152: promote moves a
   * conversation's fill to a page card while it runs, so the page shows
   * the working state through the usual `cardId` match). The job keeps
   * running; only its address changes.
   */
  retarget(id: string, cardId: string): Job {
    const entry = this.required(id);
    entry.job.cardId = cardId;
    entry.cardId = cardId;
    this.save(entry, "retarget");
    this.emit(entry);
    return copy(entry.job);
  }

  // -- cancellation ---------------------------------------------------

  /** Cancel a job: immediate while queued/backing-off, abort while running. */
  cancel(id: string): Job {
    const entry = this.required(id);
    if (isTerminal(entry.job.state)) return copy(entry.job);
    entry.abort?.abort();
    this.closeAttempt(entry);
    entry.job.finishedAt = this.clock.now();
    entry.job.state = "cancelled";
    entry.job.error = undefined;
    entry.job.nextRetryAt = undefined;
    if (entry.replyText) entry.job.replySnapshot = entry.replyText;
    this.forgetDedupe(entry);
    this.flushText(entry);
    this.save(entry, "cancel");
    this.saveBlobs(entry);
    this.emit(entry);
    this.noteFinished(entry);
    this.checkDrain();
    return copy(entry.job);
  }

  /**
   * Drop every entry for a review (review delete, #115 redo). Without
   * this, finished jobs linger in memory after their rows are deleted, so
   * the jobs endpoint keeps listing a deleted review's jobs. Dedupe keys
   * go too, so a re-opened review starts clean. Callers cancel live jobs
   * first; a detached run settling afterwards stops quietly (#354: the
   * gone-review check in `settle` skips the save, so no FK error).
   */
  dropReview(reviewId: string): void {
    for (const [id, entry] of this.entries) {
      if (entry.reviewId !== reviewId) continue;
      this.forgetDedupe(entry);
      this.entries.delete(id);
    }
    this.reviewIndex.delete(reviewId);
    this.finishedIndex.delete(reviewId);
    this.checkDrain();
  }

  // -- retry / rebind -------------------------------------------------

  /**
   * Retry a terminal job under the same id (used after errors and after
   * a restart marked jobs interrupted). Reuses the stored `run` when no
   * new one is given; throws when neither exists.
   */
  retry(id: string, run?: JobFn): Job {
    const entry = this.required(id);
    if (!isTerminal(entry.job.state)) return copy(entry.job);
    if (run) entry.run = run;
    if (!entry.run) throw new Error(`JobQueue.retry: no run function for job ${id}`);
    entry.job.state = "queued";
    entry.job.attempts = 0;
    entry.job.queuedAt = this.clock.now();
    entry.job.startedAt = undefined;
    entry.job.finishedAt = undefined;
    entry.job.attemptTimings = undefined;
    entry.job.turns = undefined;
    entry.job.error = undefined;
    entry.job.nextRetryAt = undefined;
    entry.job.replySnapshot = undefined;
    entry.replyText = undefined;
    entry.job.turnRecords = undefined;
    entry.currentTurn = undefined;
    entry.snapshotBaseline = undefined;
    if (entry.job.dedupeKey) this.dedupe.set(this.dedupeScope(entry.reviewId, entry.job.dedupeKey), entry.job.id);
    this.removeFinished(entry);
    this.save(entry, "retry");
    // Issue #454: retry cleared the in-memory payloads; clear the row too.
    this.saveBlobs(entry);
    this.emit(entry);
    this.pump();
    return copy(entry.job);
  }

  /**
   * Attach a `run` function to a job entry that lost it. `recover()` no
   * longer produces such entries (open jobs come back interrupted), so
   * this is only for hand-built queues in tests.
   */
  rebind(id: string, run: JobFn): Job {
    const entry = this.required(id);
    entry.run = run;
    this.pump();
    return copy(entry.job);
  }

  // -- restart recovery -------------------------------------------------

  /**
   * Reconcile jobs persisted by a previous process (issue #117: pass every
   * stored job, so finished jobs stay listed after a restart). Every open
   * job — running, backing off, or still queued — is marked interrupted
   * (terminal `error`, retryable by re-enqueueing). Queued jobs come back
   * as interrupted rather than orphans: nothing in the service rebinds a
   * persisted job to a fresh `run` (pipeline stages re-enqueue via
   * `resumeReview`, on-demand turns rebuild via the action retry paths),
   * so an orphan could never execute — and worse, its dedupe key would
   * make a fresh re-enqueue silently attach to the dead job. Finished
   * jobs (done, error, cancelled) load back unchanged as history: the
   * Jobs view lists them with their prompts and results. Hydrated entries
   * carry no `run`, so they never execute, never count as active, and
   * never block idle exit.
   */
  recover(savedJobs: Job[]): { interrupted: Job[]; orphaned: Job[]; cancelled: Job[] } {
    const interrupted: Job[] = [];
    const orphaned: Job[] = [];
    // Persisted `cancelled` jobs (#272): a graceful shutdown cancels
    // every open fill, so a cancelled job with a turn still marked
    // working died mid-fill — the app settles those like interrupted
    // ones. (Explicit Debug cancels already settled their turns, so the
    // app's working-check skips them.)
    const cancelled: Job[] = [];
    // Issue #453: finished jobs hydrate as compact rollup rows (plus the
    // last N per review as full entries); the DB stays the full history.
    // Only open jobs become interrupted full entries.
    const finishedByReview = new Map<string, Job[]>();
    for (const saved of savedJobs) {
      if (this.entries.has(saved.id)) continue;
      if (isTerminal(saved.state)) {
        const key = saved.reviewId ?? "";
        let list = finishedByReview.get(key);
        if (!list) {
          list = [];
          finishedByReview.set(key, list);
        }
        list.push(saved);
        continue;
      }
      const job: Job = {
        ...saved,
        state: "error",
        error: INTERRUPTED_MESSAGE,
        nextRetryAt: undefined,
      };
      this.entries.set(job.id, {
        job,
        run: undefined,
        reviewId: job.reviewId ?? "",
        ...(job.cardId ? { cardId: job.cardId } : {}),
        seq: this.seq++,
      });
      const entry = this.entries.get(job.id)!;
      this.indexEntry(entry);
      // The dead job must not block a fresh re-enqueue under the same key.
      this.forgetDedupe(entry);
      this.save(entry, "recover");
      this.emit(entry);
      interrupted.push(copy(job));
    }
    for (const [reviewId, list] of finishedByReview) {
      for (const saved of list) {
        if (saved.state === "cancelled") cancelled.push(copy(saved));
        const rows = this.finishedIndex.get(reviewId) ?? [];
        rows.push({ ...toStatus(saved), seq: this.seq++ });
        this.finishedIndex.set(reviewId, rows);
      }
      // Last N finished per review plus the newest finished of every
      // kind stay full entries (run undefined, as before — they never
      // execute, never count as active), mirroring the steady-state
      // retention in noteFinished. The entry shares its rollup row's seq
      // so status order matches finish order.
      const rows = this.finishedIndex.get(reviewId) ?? [];
      const seqById = new Map(rows.map((r) => [r.id, r.seq]));
      const keepIds = JobQueue.retainedIds(rows);
      for (const saved of list) {
        if (!keepIds.has(saved.id) || this.entries.has(saved.id)) continue;
        this.entries.set(saved.id, {
          job: { ...saved },
          run: undefined,
          reviewId,
          ...(saved.cardId ? { cardId: saved.cardId } : {}),
          seq: seqById.get(saved.id) ?? this.seq++,
        });
        this.indexEntry(this.entries.get(saved.id)!);
      }
    }
    return { interrupted, orphaned, cancelled };
  }

  /** Abort everything; used on service shutdown. */
  shutdown(): void {
    for (const entry of this.entries.values()) {
      if (!isTerminal(entry.job.state)) {
        entry.abort?.abort();
        this.closeAttempt(entry);
        entry.job.finishedAt = this.clock.now();
        entry.job.state = "cancelled";
        entry.job.nextRetryAt = undefined;
        if (entry.replyText) entry.job.replySnapshot = entry.replyText;
        this.flushText(entry);
        this.save(entry, "shutdown");
        this.saveBlobs(entry);
        this.emit(entry);
        this.noteFinished(entry);
      }
    }
    this.dedupe.clear();
    this.checkDrain();
  }

  /** Test helper: resolve once no runnable job is active or pending. */
  async drain(timeoutMs = 5000): Promise<void> {
    if (this.isDrained()) return;
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.drainWaiters = this.drainWaiters.filter((w) => w !== done);
        reject(new Error("JobQueue.drain: timed out"));
      }, timeoutMs);
      const done = (): void => {
        clearTimeout(timer);
        resolve();
      };
      this.drainWaiters.push(done);
    });
  }

  // -- internals --------------------------------------------------------

  private required(id: string): Entry {
    const entry = this.entries.get(id);
    if (!entry) throw new Error(`JobQueue: unknown job ${id}`);
    return entry;
  }

  /** Start queued jobs while per-provider caps allow, highest priority first. */
  private pump(): void {
    const queued = [...this.entries.values()]
      .filter((e) => e.job.state === "queued" && e.run !== undefined)
      .sort((a, b) => b.job.priority - a.job.priority || a.seq - b.seq);
    // Caps and running counts are read once per pump, not once per queued
    // job: the cap lookup reads the live setting (a store read in the
    // service), and a large fan-out (hundreds of hunk jobs) pumps on every
    // settle, so per-entry lookups made big runs quadratic in store reads.
    const caps = new Map<string, number>();
    const running = new Map<string, number>();
    for (const e of this.entries.values()) {
      if (e.job.state !== "running") continue;
      const key = `${e.job.provider ?? ""}|${SMALL_JOB_KINDS.has(e.job.kind)}`;
      running.set(key, (running.get(key) ?? 0) + 1);
    }
    for (const entry of queued) {
      const provider = entry.job.provider ?? "";
      const small = SMALL_JOB_KINDS.has(entry.job.kind);
      let cap = caps.get(provider);
      if (cap === undefined) {
        cap = this.getConcurrencyCap(provider);
        caps.set(provider, cap);
      }
      const key = `${provider}|${small}`;
      const n = running.get(key) ?? 0;
      if (n >= cap) continue;
      running.set(key, n + 1);
      void this.execute(entry);
    }
  }

  /** Issue #194: close the open attempt timing and any open turn. */
  private closeAttempt(entry: Entry): void {
    const now = this.clock.now();
    const timings = entry.job.attemptTimings;
    const open = timings?.[timings.length - 1];
    if (open && open.finishedAt === undefined) open.finishedAt = now;
    for (const turn of entry.job.turns ?? []) {
      if (turn.finishedAt === undefined) turn.finishedAt = now;
    }
    this.closeTurnRecord(entry);
  }

  /** Issue #207: finish the open turn record, stamping its truncation marker. */
  private closeTurnRecord(entry: Entry): void {
    const turn = entry.currentTurn;
    if (!turn) return;
    if (turn.finishedAt === undefined) turn.finishedAt = this.clock.now();
    if (turn.outputOriginalLength > TURN_OUTPUT_CAP && !turn.output.includes("[truncated:")) {
      turn.output = `${turn.output.slice(0, TURN_OUTPUT_CAP)}\n… [truncated: showing ${TURN_OUTPUT_CAP} of ${turn.outputOriginalLength} chars]`;
    }
    entry.currentTurn = undefined;
  }

  /** Issue #207: store a turn prompt (capped, with its original length). */
  private setRecordPrompt(turn: JobTurnRecord, text: string): void {
    turn.prompt = truncateForRecord(text, TURN_PROMPT_CAP);
    turn.promptOriginalLength = text.length;
  }

  /**
   * Issue #207: the open turn record, opening an implicit one when a
   * turn's events arrive without a `beginTurn` (diagram repairs and
   * other untimed turns inside a job).
   */
  private openTurn(entry: Entry): JobTurnRecord {
    if (entry.currentTurn) return entry.currentTurn;
    const label = (entry.job.turnRecords?.length ?? 0) === 0 ? "first" : "follow-up";
    const turn: JobTurnRecord = { label, output: "", outputOriginalLength: 0, tools: [], startedAt: this.clock.now() };
    entry.job.turnRecords = [...(entry.job.turnRecords ?? []), turn];
    entry.currentTurn = turn;
    return turn;
  }

  /** Issue #207: per-turn prompt segment from the cumulative snapshot. */
  private deriveTurnPrompt(entry: Entry): string | undefined {
    const snapshot = entry.job.promptSnapshot;
    if (!snapshot) return undefined;
    const base = entry.snapshotBaseline ?? "";
    const segment = snapshot.startsWith(base) ? snapshot.slice(base.length) : snapshot;
    entry.snapshotBaseline = snapshot;
    const stripped = segment.replace(/^\n\n--- [^\n]+ ---\n/, "");
    return stripped === "" ? undefined : stripped;
  }

  /**
   * Issue #354: `pump` runs this fire-and-forget (`void`), so an escape
   * is an unhandled rejection and exits the service process — the reported
   * crash was a FOREIGN KEY throw out of `settle` taking this path. The
   * inner state machine guards its own store writes; this wrapper is the
   * general backstop for the unforeseen: it logs and marks the job failed
   * in memory where it can, and never rejects.
   */
  private async execute(entry: Entry): Promise<void> {
    try {
      await this.executeInner(entry);
    } catch (err) {
      try {
        if (!isTerminal(entry.job.state)) {
          entry.job.state = "error";
          entry.job.error = err instanceof Error ? err.message : String(err);
        }
      } catch {
        // In-memory bookkeeping must not throw.
      }
      console.warn(
        `JobQueue: job ${entry.job.id} failed outside its state machine: ${err instanceof Error ? err.message : String(err)}`,
      );
      reportError(err, { jobId: entry.job.id, kind: entry.job.kind, hook: "execute" });
      try {
        this.pump();
      } catch {
        // Already logged above; the queue must stay usable.
      }
      try {
        this.checkDrain();
      } catch {
        // Already logged above.
      }
    }
  }

  private async executeInner(entry: Entry): Promise<void> {
    const job = entry.job;
    job.state = "running";
    job.attempts = (job.attempts ?? 0) + 1;
    job.nextRetryAt = undefined;
    // Issue #194: timing stamps (first start kept across back-off retries).
    const now = this.clock.now();
    if (job.startedAt === undefined) job.startedAt = now;
    job.attemptTimings = [...(job.attemptTimings ?? []), { attempt: job.attempts, startedAt: now }];
    const controller = new AbortController();
    entry.abort = controller;
    this.save(entry, "start");
    this.emit(entry);

    const ctx = this.makeContext(entry, controller);
    // Opt-in performance traces (issues #356, #366): one `job <kind>`
    // span per attempt. Routing attributes at start (raw ids hash on
    // export); every former stats field lands at end (see
    // `jobEndAttributes`). A no-op while recording is off.
    const jobSpan = traceSpan(`job ${isSafeToken(job.kind) ? job.kind : "other"}`, {
      ...jobStartAttributes(job, job.attempts ?? 1),
      ...(job.sessionId ? { "job.session": job.sessionId } : {}),
      ...(job.effort !== undefined ? { "job.effort": job.effort } : {}),
    });
    try {
      await entry.run!(ctx);
      if (!controller.signal.aborted) await this.runAfterHook(entry);
      this.settle(entry, controller, controller.signal.aborted ? "cancelled" : "done");
    } catch (err) {
      // Issue #151 backstop: a turn that ended early carries its counted
      // usage on the error; record it on the job unless the run already
      // did (marked on the error, so never twice).
      const partial = partialUsageOf(err);
      if (partial && !(err as PartialUsageCarrier).partialUsageReported) {
        (err as PartialUsageCarrier).partialUsageReported = true;
        ctx.reportUsage(partial);
      }
      if (controller.signal.aborted || isAbortError(err)) {
        this.settle(entry, controller, "cancelled");
        return;
      }
      if (err instanceof RetryableError && (job.attempts ?? 1) < this.maxAttempts) {
        await this.backOff(entry, controller, err);
        return;
      }
      job.error = err instanceof Error ? err.message : String(err);
      reportError(err, { jobId: job.id, kind: job.kind, provider: job.provider, attempts: job.attempts });
      // The agent may have touched the checkout before failing: verify it
      // too, before the job settles as error.
      await this.runAfterHook(entry);
      this.settle(entry, controller, "error");
    } finally {
      // Issue #366: the span carries the job's stats fields. The
      // snapshot resolves read diff-membership and hunk ranges;
      // without it (bare queues, deleted reviews) reads record raw.
      let snapshot: ReviewSnapshot | null | undefined;
      try {
        snapshot = job.reviewId ? this.getReviewSnapshot(job.reviewId) : undefined;
      } catch {
        snapshot = undefined;
      }
      try {
        jobSpan.end(jobEndAttributes(job, snapshot));
      } catch {
        try {
          jobSpan.end({ "job.state": job.state });
        } catch {
          // Tracing never breaks jobs.
        }
      }
    }
  }

  /** Run the post-job hook; never fails the job. */
  private async runAfterHook(entry: Entry): Promise<void> {
    try {
      await this.afterRun(entry.job);
    } catch (err) {
      reportError(err, { jobId: entry.job.id, kind: entry.job.kind, hook: "afterRun" });
    }
  }

  private async backOff(entry: Entry, controller: AbortController, err: RetryableError): Promise<void> {
    const job = entry.job;
    this.closeAttempt(entry);
    const attemptIndex = (job.attempts ?? 1) - 1;
    const delay = computeBackoffDelay(attemptIndex, this.backoffBaseMs, this.backoffMaxMs, this.random.next());
    job.state = "backing-off";
    job.error = err.message;
    job.nextRetryAt = this.clock.now() + delay;
    this.flushText(entry);
    this.save(entry, "backoff");
    this.emit(entry);
    try {
      await this.clock.sleep(delay, controller.signal);
    } catch (sleepErr) {
      if (controller.signal.aborted || isAbortError(sleepErr)) {
        this.settle(entry, controller, "cancelled");
        return;
      }
      job.error = sleepErr instanceof Error ? sleepErr.message : String(sleepErr);
      this.settle(entry, controller, "error");
      return;
    }
    if (controller.signal.aborted) {
      this.settle(entry, controller, "cancelled");
      return;
    }
    if (this.reviewGone(entry)) {
      // #354: deleted while backing off — stop quietly (settle logs).
      this.settle(entry, controller, "cancelled");
      return;
    }
    job.state = "queued";
    job.nextRetryAt = undefined;
    this.save(entry, "requeue");
    this.emit(entry);
    entry.abort = undefined;
    this.pump();
    this.checkDrain();
  }

  private settle(entry: Entry, controller: AbortController, state: Job["state"]): void {
    if (entry.abort === controller) entry.abort = undefined;
    this.closeAttempt(entry);
    if (isTerminal(state)) entry.job.finishedAt = this.clock.now();
    entry.job.state = state;
    if (state !== "backing-off") entry.job.nextRetryAt = undefined;
    if (state === "cancelled") entry.job.error = undefined;
    // A failed job keeps its reply for the Debug page (#180).
    if ((state === "error" || state === "cancelled") && entry.replyText) {
      entry.job.replySnapshot = entry.replyText;
    }
    if (isTerminal(state)) this.forgetDedupe(entry);
    // Issue #453: the terminal job event follows the text remainder.
    if (isTerminal(state)) this.flushText(entry);
    if (this.reviewGone(entry)) {
      // #354: the review was deleted mid-run — stop quietly. No save
      // (the rows are gone: persisting would throw FOREIGN KEY) and no
      // event; at most this one debug line, then pump + drain as usual.
      console.debug(`JobQueue: job ${entry.job.id} settled ${state} after its review was deleted; dropping`);
    } else {
      this.save(entry, `settle-${state}`);
      // Issue #454: the terminal write carries the final payloads
      // (reply snapshot on failure, full turn records).
      this.saveBlobs(entry);
      this.emit(entry);
    }
    if (isTerminal(state)) this.noteFinished(entry);
    this.pump();
    this.checkDrain();
  }

  /** #354: whether the entry's review rows are gone (never throws). */
  private reviewGone(entry: Entry): boolean {
    try {
      return this.isReviewGone(entry.reviewId);
    } catch {
      return false;
    }
  }

  private makeContext(entry: Entry, controller: AbortController): JobContext {
    const job = entry.job;
    return {
      signal: controller.signal,
      reportUsage: (usage) => {
        job.usage = {
          inputTokens: (job.usage?.inputTokens ?? 0) + (usage.inputTokens ?? 0),
          cachedReadTokens: (job.usage?.cachedReadTokens ?? 0) + (usage.cachedReadTokens ?? 0),
          cachedWriteTokens: (job.usage?.cachedWriteTokens ?? 0) + (usage.cachedWriteTokens ?? 0),
          outputTokens: (job.usage?.outputTokens ?? 0) + (usage.outputTokens ?? 0),
        };
        // Read share (#125, M0 spike pitfall #2): inputTokens counts
        // UNCACHED input only, so the rate is read/(input+read+write),
        // never cached/input (which can exceed 1); writes never count.
        const total = job.usage.inputTokens + job.usage.cachedReadTokens + job.usage.cachedWriteTokens;
        job.cacheHitRate = total > 0 ? job.usage.cachedReadTokens / total : undefined;
        this.save(entry, "usage");
        this.emit(entry);
      },
      reportText: (delta) => {
        // Keep the streamed reply so a failed job can show it on the
        // Debug page (#180); stamped onto the job only on failure.
        if ((entry.replyText?.length ?? 0) < REPLY_SNAPSHOT_CAP) {
          entry.replyText = ((entry.replyText ?? "") + delta).slice(0, REPLY_SNAPSHOT_CAP);
        }
        // Issue #207: the same stream lands on the open turn record, for
        // every job (not only failures), capped per turn.
        const turn = this.openTurn(entry);
        turn.outputOriginalLength += delta.length;
        if (turn.output.length < TURN_OUTPUT_CAP) {
          turn.output = (turn.output + delta).slice(0, TURN_OUTPUT_CAP);
        }
        // Issue #453: coalesce WS text — accumulate and flush one event
        // per window; the last remainder flushes at job end (settle,
        // back-off, cancel, shutdown), so no text is ever lost.
        entry.textPending = (entry.textPending ?? "") + delta;
        const now = this.clock.now();
        if (now - (entry.textFlushedAt ?? 0) >= TEXT_FLUSH_MS) {
          this.flushText(entry);
        } else if (entry.textTimer === undefined) {
          entry.textTimer = setTimeout(() => {
            entry.textTimer = undefined;
            this.flushText(entry);
          }, TEXT_FLUSH_MS);
          entry.textTimer.unref?.();
        }
      },
      setPromptSnapshot: (text) => {
        job.promptSnapshot = text;
        this.save(entry, "prompt-snapshot");
        // Issue #454: the prompt lands once per turn, not per tick.
        this.saveBlobs(entry);
        this.emit(entry);
      },
      setSessionId: (id) => {
        job.sessionId = id;
        this.save(entry, "session");
        this.emit(entry);
      },
      reportTool: (name, detail, extra) => {
        const status = extra?.status ?? "start";
        const turn = this.openTurn(entry);
        if (status === "end") {
          // Attach the truncated result to the matching call: by adapter
          // id when present, else the last unfinished call of this name.
          const match = (list: Job["tools"]) =>
            list
              ? [...list].reverse().find((t) => (extra?.id ? t.id === extra.id : t.name === name && t.finishedAt === undefined))
              : undefined;
          const flat = match(job.tools);
          if (flat) {
            flat.finishedAt = this.clock.now();
            if (extra?.result !== undefined) {
              flat.result = truncateForRecord(extra.result, TOOL_RESULT_CAP);
              flat.resultOriginalLength = extra.result.length;
            }
            // The start event may carry no arguments yet (adapters stream
            // them in on later updates); backfill from the end event.
            if (detail !== undefined && (flat.detail === undefined || flat.detail === "{}")) {
              flat.detail = truncateForRecord(detail, TOOL_DETAIL_CAP);
            }
          }
          let rec = match(turn.tools);
          if (!rec) {
            rec = { name, ...(extra?.id ? { id: extra.id } : {}), startedAt: this.clock.now() };
            turn.tools = [...turn.tools, rec];
          }
          rec.finishedAt = this.clock.now();
          if (extra?.result !== undefined) {
            rec.result = truncateForRecord(extra.result, TOOL_RESULT_CAP);
            rec.resultOriginalLength = extra.result.length;
          }
          if (detail !== undefined && (rec.detail === undefined || rec.detail === "{}")) rec.detail = truncateForRecord(detail, TOOL_DETAIL_CAP);
          this.save(entry, "tool");
          this.emit(entry);
          return;
        }
        if ((job.tools?.length ?? 0) < MAX_JOB_TOOLS) {
          const tools = [...(job.tools ?? [])];
          tools.push({
            name,
            ...(extra?.id ? { id: extra.id } : {}),
            ...(detail !== undefined ? { detail: truncateForRecord(detail, TOOL_DETAIL_CAP) } : {}),
            startedAt: this.clock.now(),
          });
          job.tools = tools;
        }
        if (turn.tools.length < MAX_JOB_TOOLS) {
          turn.tools = [
            ...turn.tools,
            {
              name,
              ...(extra?.id ? { id: extra.id } : {}),
              ...(detail !== undefined ? { detail: truncateForRecord(detail, TOOL_DETAIL_CAP) } : {}),
              startedAt: this.clock.now(),
            },
          ];
        }
        this.save(entry, "tool");
        this.emit(entry);
      },
      beginTurn: (label, prompt) => {
        job.turns = [...(job.turns ?? []), { label, startedAt: this.clock.now() }];
        this.closeTurnRecord(entry);
        const turn: JobTurnRecord = { label, output: "", outputOriginalLength: 0, tools: [], startedAt: this.clock.now() };
        const text = prompt ?? this.deriveTurnPrompt(entry);
        if (text !== undefined) this.setRecordPrompt(turn, text);
        job.turnRecords = [...(job.turnRecords ?? []), turn];
        entry.currentTurn = turn;
        this.save(entry, "begin-turn");
        this.emit(entry);
      },
      endTurn: () => {
        const turns = job.turns;
        const open = turns?.[turns.length - 1];
        if (open && open.finishedAt === undefined) {
          open.finishedAt = this.clock.now();
        }
        this.closeTurnRecord(entry);
        this.save(entry, "end-turn");
        // Issue #454: turn records persist at turn end, never per tick.
        this.saveBlobs(entry);
        this.emit(entry);
      },
      setTurnPrompt: (text) => {
        const turn = entry.currentTurn;
        if (turn && turn.prompt !== undefined && (turn.outputOriginalLength > 0 || turn.tools.length > 0 || turn.usage !== undefined)) {
          // A new prompt on a turn that already answered: a new turn.
          this.closeTurnRecord(entry);
          const next = this.openTurn(entry);
          this.setRecordPrompt(next, text);
          return;
        }
        this.setRecordPrompt(this.openTurn(entry), text);
      },
      reportTurnUsage: (usage, raw) => {
        const turn = this.openTurn(entry);
        turn.usage = {
          inputTokens: (turn.usage?.inputTokens ?? 0) + usage.inputTokens,
          cachedReadTokens: (turn.usage?.cachedReadTokens ?? 0) + usage.cachedReadTokens,
          cachedWriteTokens: (turn.usage?.cachedWriteTokens ?? 0) + usage.cachedWriteTokens,
          outputTokens: (turn.usage?.outputTokens ?? 0) + usage.outputTokens,
        };
        if (raw !== undefined) turn.rawUsage = cloneRaw(raw);
        this.save(entry, "turn-usage");
        this.emit(entry);
      },
      setDegradedReason: (reason) => {
        job.degradedReason = reason;
        this.save(entry, "degraded");
        this.emit(entry);
      },
    };
  }

  private forgetDedupe(entry: Entry): void {
    const key = entry.job.dedupeKey;
    if (!key) return;
    const scoped = this.dedupeScope(entry.reviewId, key);
    if (this.dedupe.get(scoped) === entry.job.id) this.dedupe.delete(scoped);
  }

  /** Issue #453: track a full entry in the per-review index. */
  private indexEntry(entry: Entry): void {
    let set = this.reviewIndex.get(entry.reviewId);
    if (!set) {
      set = new Set();
      this.reviewIndex.set(entry.reviewId, set);
    }
    set.add(entry.job.id);
  }

  /** Issue #453: drop a full entry from the per-review index. */
  private unindexEntry(entry: Entry): void {
    const set = this.reviewIndex.get(entry.reviewId);
    if (set) {
      set.delete(entry.job.id);
      if (set.size === 0) this.reviewIndex.delete(entry.reviewId);
    }
  }

  /**
   * Issue #453 retention: the last N finished rows plus the newest row
   * of every kind stay full entries; the rest demote to rollup-only.
   * Shared by steady-state settle and restart recovery so both paths
   * retain the same set.
   */
  private static retainedIds(rows: Array<JobStatus & { seq: number }>): Set<string> {
    const keep = new Set(rows.slice(-MAX_RETAINED_FINISHED).map((r) => r.id));
    const seenKinds = new Set<string>();
    for (let i = rows.length - 1; i >= 0; i--) {
      if (seenKinds.has(rows[i].kind)) continue;
      seenKinds.add(rows[i].kind);
      keep.add(rows[i].id);
    }
    return keep;
  }

  /**
   * Issue #453: record a terminal job in the finished rollup, then
   * demote full finished entries beyond the retention cap (last N plus
   * newest per kind) to rollup-only. The DB keeps every full body; rows
   * are never deleted.
   */
  private noteFinished(entry: Entry): void {
    const reviewId = entry.reviewId;
    let rows = this.finishedIndex.get(reviewId);
    if (!rows) {
      rows = [];
      this.finishedIndex.set(reviewId, rows);
    }
    const at = rows.findIndex((r) => r.id === entry.job.id);
    const row = { ...toStatus(entry.job), seq: entry.seq };
    if (at >= 0) rows[at] = row;
    else rows.push(row);
    // Newest per kind always stays a full entry (status exactness).
    const keepIds = JobQueue.retainedIds(rows);
    for (const [id, e] of this.entries) {
      if (e.reviewId !== reviewId || !isTerminal(e.job.state)) continue;
      if (!keepIds.has(id)) {
        this.entries.delete(id);
        this.unindexEntry(e);
      }
    }
  }

  /** Issue #453: a retried job is open again — drop its finished rollup row. */
  private removeFinished(entry: Entry): void {
    const rows = this.finishedIndex.get(entry.reviewId);
    if (!rows) return;
    const at = rows.findIndex((r) => r.id === entry.job.id);
    if (at >= 0) rows.splice(at, 1);
    if (rows.length === 0) this.finishedIndex.delete(entry.reviewId);
  }

  /**
   * Raw persist used only by `enqueue` (#221): a store failure there
   * answers the caller (a 500), so it must throw (#276).
   */
  private saveRaw(entry: Entry, why = "unknown"): void {
    // Issue #454: small row here; the payloads go through saveBlobs.
    this.persist?.save(copySmall(entry.job), why);
  }

  /**
   * Issue #354: every other persist goes through here. A store throw
   * inside a job must never take the service down — `settle` runs on a
   * fire-and-forget promise, where a throw is an unhandled rejection and
   * exits the process. So this skips vanished reviews silently and
   * contains any other store error to a log line; the in-memory state
   * above already holds.
   */
  private save(entry: Entry, why = "unknown"): void {
    if (this.reviewGone(entry)) return;
    try {
      this.persist?.save(copySmall(entry.job), why);
    } catch (err) {
      console.warn(
        `JobQueue: persisting job ${entry.job.id} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      reportError(err, { jobId: entry.job.id, kind: entry.job.kind, hook: "persist" });
    }
  }

  /**
   * Issue #454: heavy payloads persist once per turn (never per tick),
   * through the same never-throw contract as `save`.
   */
  private saveBlobs(entry: Entry): void {
    if (this.reviewGone(entry)) return;
    try {
      this.persist?.saveBlobs(copy(entry.job));
    } catch (err) {
      console.warn(
        `JobQueue: persisting job blobs ${entry.job.id} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      reportError(err, { jobId: entry.job.id, kind: entry.job.kind, hook: "persist-blobs" });
    }
  }

  /**
   * Issue #453: flush a job's coalesced text remainder as one event.
   * Never throws; a missing remainder is a no-op.
   */
  private flushText(entry: Entry): void {
    if (entry.textTimer !== undefined) {
      clearTimeout(entry.textTimer);
      entry.textTimer = undefined;
    }
    const pending = entry.textPending;
    entry.textPending = undefined;
    if (!pending) return;
    entry.textFlushedAt = this.clock.now();
    try {
      this.onEvent(entry.reviewId, {
        type: "text",
        jobId: entry.job.id,
        ...(entry.cardId ? { cardId: entry.cardId } : {}),
        ...(entry.annotationId ? { annotationId: entry.annotationId } : {}),
        delta: pending,
      });
    } catch {
      // Best-effort delivery, like emit below.
    }
  }

  /**
   * Issue #354: event delivery is best-effort for the same reason —
   * never throws out of a job.
   */
  private emit(entry: Entry): void {
    if (this.reviewGone(entry)) return;
    try {
      // Turn records ride the per-job output endpoint (#207), never the
      // event stream: they are far too large for every state change.
      // Issue #453: prompt and reply snapshots ride the same per-job
      // endpoints (`GET /api/jobs/:id/...`) — never the event stream
      // (4.3 MB per guide build in the #452 baseline).
      const job = copySmall(entry.job);
      delete job.promptSnapshot;
      delete job.replySnapshot;
      this.onEvent(entry.reviewId, { type: "job", job });
      // Issue #463: per-review live counts for the start page's global
      // channel. Emitted only when the counts change (not on every
      // usage/text republish), so the channel stays quiet while work
      // streams; the terminal transition back to 0 · 0 rides the same
      // path and clears the row chip.
      try {
        const counts = jobCounts(this.listReviewStates(entry.reviewId));
        const key = `${counts.running}:${counts.queued}`;
        if (this.lastCounts.get(entry.reviewId) !== key) {
          this.lastCounts.set(entry.reviewId, key);
          this.onEvent(entry.reviewId, {
            type: "job-counts",
            reviewId: entry.reviewId,
            running: counts.running,
            queued: counts.queued,
          });
        }
      } catch {
        // Best-effort delivery, like the job event above.
      }
    } catch (err) {
      console.warn(
        `JobQueue: emitting job ${entry.job.id} event failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      reportError(err, { jobId: entry.job.id, kind: entry.job.kind, hook: "emit" });
    }
  }

  private isDrained(): boolean {
    for (const e of this.entries.values()) {
      if (e.run === undefined) continue; // orphaned (needs rebind) or interrupted
      if (!isTerminal(e.job.state)) return false;
    }
    return true;
  }

  private checkDrain(): void {
    if (!this.isDrained()) return;
    const waiters = this.drainWaiters;
    this.drainWaiters = [];
    for (const w of waiters) w();
  }
}

function isTerminal(state: Job["state"]): boolean {
  return state === "done" || state === "error" || state === "cancelled";
}

export { RetryableError };
