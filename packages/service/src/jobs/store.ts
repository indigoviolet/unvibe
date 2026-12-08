/**
 * SQLite persistence for jobs.
 *
 * Uses the scaffold `jobs` table (migration 001) without schema changes:
 * indexed columns mirror the filter fields, everything else lives in the
 * `data` JSON column. The queue writes on every transition so the Jobs
 * view survives a restart (PRD §4.14, §16).
 */
import type { Job, JobState } from "@unvibe/shared";
import type { DatabaseSync } from "../store/db.js";
import { benchEnabled, noteJobWrite, noteSlowOp } from "../bench.js";

const TERMINAL: ReadonlySet<JobState> = new Set(["done", "error", "cancelled"]);

/** DDL for the heavy job payload table (issue #454). Owned here so
 * both the fresh-schema migration and the store's ensure use one shape. */
export const JOB_BLOBS_DDL = `CREATE TABLE IF NOT EXISTS job_blobs (
  job_id TEXT PRIMARY KEY,
  prompt_snapshot TEXT,
  turn_records JSON,
  reply_snapshot TEXT
)`;

interface JobData {
  provider?: string;
  effort: string;
  usage?: Job["usage"];
  cacheHitRate?: number;
  error?: string;
  degradedReason?: string;
  dedupeKey?: string;
  attempts?: number;
  nextRetryAt?: number;
  cardId?: string;
  annotationId?: string;
  /** Issue #160: posture stamp, tool record, checkout-reset flag. */
  accessMode?: Job["accessMode"];
  tools?: Job["tools"];
  checkoutReset?: boolean;
  /** Issue #194: timing stamps. */
  queuedAt?: number;
  startedAt?: number;
  finishedAt?: number;
  attemptTimings?: Job["attemptTimings"];
  turns?: Job["turns"];
}

export interface JobPersistence {
  save(job: Job, why?: string): void;
  /** Issue #454: heavy payloads, written once per turn (no-op when absent). */
  saveBlobs(job: Pick<Job, "id" | "promptSnapshot" | "turnRecords" | "replySnapshot">): void;
  get(id: string): Job | undefined;
  listByReview(reviewId: string): Job[];
  /** Every non-terminal job (for startup recovery). */
  listOpen(): Job[];
  /** Every stored job, oldest first (startup hydration, issue #117). */
  listAll(): Job[];
}

function rowToJob(row: {
  id: string;
  review_id: string | null;
  kind: string;
  model: string;
  priority: number;
  state: string;
  session_id: string | null;
  data: string;
  blob_prompt?: string | null;
  blob_turns?: string | null;
  blob_reply?: string | null;
}): Job {
  const data = JSON.parse(row.data) as JobData;
  let turnRecords: Job["turnRecords"] | undefined;
  if (row.blob_turns != null) {
    try {
      turnRecords = JSON.parse(row.blob_turns) as Job["turnRecords"];
    } catch {
      turnRecords = undefined;
    }
  }
  return {
    id: row.id,
    kind: row.kind as Job["kind"],
    model: row.model,
    ...(data.provider !== undefined ? { provider: data.provider } : {}),
    effort: data.effort,
    ...(row.review_id ? { reviewId: row.review_id } : {}),
    priority: row.priority,
    state: row.state as JobState,
    ...(row.session_id ? { sessionId: row.session_id } : {}),
    // Issue #454: heavy payloads ride the joined job_blobs row, never
    // the per-tick data JSON.
    ...(row.blob_prompt != null ? { promptSnapshot: row.blob_prompt } : {}),
    ...(data.usage !== undefined ? { usage: data.usage } : {}),
    ...(data.cacheHitRate !== undefined ? { cacheHitRate: data.cacheHitRate } : {}),
    ...(data.error !== undefined ? { error: data.error } : {}),
    ...(data.degradedReason !== undefined ? { degradedReason: data.degradedReason } : {}),
    ...(row.blob_reply != null ? { replySnapshot: row.blob_reply } : {}),
    ...(turnRecords !== undefined ? { turnRecords } : {}),
    ...(data.dedupeKey !== undefined ? { dedupeKey: data.dedupeKey } : {}),
    ...(data.attempts !== undefined ? { attempts: data.attempts } : {}),
    ...(data.nextRetryAt !== undefined ? { nextRetryAt: data.nextRetryAt } : {}),
    ...(data.cardId !== undefined ? { cardId: data.cardId } : {}),
    ...(data.annotationId !== undefined ? { annotationId: data.annotationId } : {}),
    ...(data.accessMode !== undefined ? { accessMode: data.accessMode } : {}),
    ...(data.tools !== undefined ? { tools: data.tools } : {}),
    ...(data.checkoutReset !== undefined ? { checkoutReset: data.checkoutReset } : {}),
    ...(data.queuedAt !== undefined ? { queuedAt: data.queuedAt } : {}),
    ...(data.startedAt !== undefined ? { startedAt: data.startedAt } : {}),
    ...(data.finishedAt !== undefined ? { finishedAt: data.finishedAt } : {}),
    ...(data.attemptTimings !== undefined ? { attemptTimings: data.attemptTimings } : {}),
    ...(data.turns !== undefined ? { turns: data.turns } : {}),
  };
}

export class JobStore implements JobPersistence {
  /** False when the DB predates the blobs table (then blobs are skipped). */
  private readonly blobs: boolean;

  constructor(private readonly db: DatabaseSync) {
    try {
      db.exec(JOB_BLOBS_DDL);
    } catch {
      // Read-only handle: the table comes from the migration instead.
    }
    let has = false;
    try {
      has =
        db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'job_blobs'").get() !==
        undefined;
    } catch {
      has = false;
    }
    this.blobs = has;
  }

  /**
   * Write the heavy payloads once per turn (issue #454): prompt and
   * turn records at turn end, reply snapshot at settle. Per-tick saves
   * carry only the small fields. Absent payloads store NULL (retry
   * clears the in-memory payloads, and the NULLs clear the row).
   */
  saveBlobs(job: Pick<Job, "id" | "promptSnapshot" | "turnRecords" | "replySnapshot">): void {
    if (!this.blobs) return;
    const t0 = performance.now();
    try {
      let turns: string | null = null;
      if (job.turnRecords !== undefined) {
        try {
          turns = JSON.stringify(job.turnRecords);
        } catch {
          turns = null;
        }
      }
      if (benchEnabled) {
        noteJobWrite((job.promptSnapshot?.length ?? 0) + (turns?.length ?? 0) + (job.replySnapshot?.length ?? 0), "job-blob");
      }
      this.db
        .prepare(
          `INSERT INTO job_blobs (job_id, prompt_snapshot, turn_records, reply_snapshot)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(job_id) DO UPDATE SET
             prompt_snapshot = excluded.prompt_snapshot,
             turn_records = excluded.turn_records,
             reply_snapshot = excluded.reply_snapshot`,
        )
        .run(job.id, job.promptSnapshot ?? null, turns, job.replySnapshot ?? null);
    } finally {
      noteSlowOp("job-save:blobs", performance.now() - t0);
    }
  }

  save(job: Job, why = "unknown"): void {
    const t0 = performance.now();
    try {
      this.saveInner(job, why);
    } finally {
      noteSlowOp(`job-save:${why}`, performance.now() - t0);
    }
  }

  private saveInner(job: Job, why: string): void {
    const data: JobData = {
      ...(job.provider !== undefined ? { provider: job.provider } : {}),
      // Issue #454: heavy payloads (prompt/turns/reply snapshots) ride
      // job_blobs, written once per turn — never the per-tick data row.
      effort: job.effort,
      ...(job.usage !== undefined ? { usage: job.usage } : {}),
      ...(job.cacheHitRate !== undefined ? { cacheHitRate: job.cacheHitRate } : {}),
      ...(job.error !== undefined ? { error: job.error } : {}),
      ...(job.degradedReason !== undefined ? { degradedReason: job.degradedReason } : {}),
      ...(job.dedupeKey !== undefined ? { dedupeKey: job.dedupeKey } : {}),
      ...(job.attempts !== undefined ? { attempts: job.attempts } : {}),
      ...(job.nextRetryAt !== undefined ? { nextRetryAt: job.nextRetryAt } : {}),
      ...(job.cardId !== undefined ? { cardId: job.cardId } : {}),
      ...(job.annotationId !== undefined ? { annotationId: job.annotationId } : {}),
      ...(job.accessMode !== undefined ? { accessMode: job.accessMode } : {}),
      ...(job.tools !== undefined ? { tools: job.tools } : {}),
      ...(job.checkoutReset !== undefined ? { checkoutReset: job.checkoutReset } : {}),
      ...(job.queuedAt !== undefined ? { queuedAt: job.queuedAt } : {}),
      ...(job.startedAt !== undefined ? { startedAt: job.startedAt } : {}),
      ...(job.finishedAt !== undefined ? { finishedAt: job.finishedAt } : {}),
      ...(job.attemptTimings !== undefined ? { attemptTimings: job.attemptTimings } : {}),
      ...(job.turns !== undefined ? { turns: job.turns } : {}),
    };
    const body = JSON.stringify(data);
    if (benchEnabled) noteJobWrite(body.length, why);
    this.db
      .prepare(
        `INSERT INTO jobs (id, review_id, kind, model, priority, state, session_id, data)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           review_id = excluded.review_id, kind = excluded.kind, model = excluded.model,
           priority = excluded.priority, state = excluded.state,
           session_id = excluded.session_id, data = excluded.data`,
      )
      .run(
        job.id,
        job.reviewId ?? null,
        job.kind,
        job.model,
        job.priority,
        job.state,
        job.sessionId ?? null,
        body,
      );
  }

  /** Jobs row plus joined blobs (nulls when the blobs table is absent). */
  private selectJobs(where: string): string {
    const blobCols = this.blobs
      ? ", jb.prompt_snapshot AS blob_prompt, jb.turn_records AS blob_turns, jb.reply_snapshot AS blob_reply"
      : ", NULL AS blob_prompt, NULL AS blob_turns, NULL AS blob_reply";
    const blobJoin = this.blobs ? "LEFT JOIN job_blobs jb ON jb.job_id = jobs.id " : "";
    return `SELECT jobs.*${blobCols} FROM jobs ${blobJoin}${where}`;
  }

  get(id: string): Job | undefined {
    const row = this.db.prepare(this.selectJobs("WHERE jobs.id = ?")).get(id) as
      | Parameters<typeof rowToJob>[0]
      | undefined;
    return row ? rowToJob(row) : undefined;
  }

  listByReview(reviewId: string): Job[] {
    const rows = this.db
      .prepare(this.selectJobs("WHERE jobs.review_id = ? ORDER BY jobs.rowid"))
      .all(reviewId) as Parameters<typeof rowToJob>[0][];
    return rows.map(rowToJob);
  }

  /**
   * Issue #450: jobs for many reviews in one query. The front-screen
   * list calls this once instead of once per review; per-review sublists
   * keep `rowid` order, identical to repeated `listByReview` calls.
   */
  listByReviews(reviewIds: string[]): Map<string, Job[]> {
    const out = new Map<string, Job[]>();
    for (const id of reviewIds) out.set(id, []);
    if (reviewIds.length === 0) return out;
    const rows = this.db
      .prepare(this.selectJobs(`WHERE jobs.review_id IN (${reviewIds.map(() => "?").join(",")}) ORDER BY jobs.rowid`))
      .all(...reviewIds) as (Parameters<typeof rowToJob>[0] & { review_id: string | null })[];
    for (const row of rows) {
      const job = rowToJob(row);
      const list = out.get(row.review_id ?? "");
      if (list) list.push(job);
      else out.set(row.review_id ?? "", [job]);
    }
    return out;
  }

  listAll(): Job[] {
    const rows = this.db.prepare(this.selectJobs("ORDER BY jobs.rowid")).all() as Parameters<
      typeof rowToJob
    >[0][];
    return rows.map(rowToJob);
  }

  listOpen(): Job[] {
    const states = [...TERMINAL].map((s) => `'${s}'`).join(",");
    const rows = this.db.prepare(this.selectJobs(`WHERE jobs.state NOT IN (${states})`)).all() as Parameters<
      typeof rowToJob
    >[0][];
    return rows.map(rowToJob);
  }
}
