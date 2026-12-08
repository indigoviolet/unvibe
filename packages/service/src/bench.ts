/**
 * Bench instrumentation (issue #452): event-loop delay plus write
 * counters for the `mise run bench:storage` bench. Active only with
 * `UNVIBE_BENCH=1`; every helper below is a no-op otherwise, so normal
 * runs pay one boolean check and carry no monitor.
 */
import { monitorEventLoopDelay } from "node:perf_hooks";

/** True only under the bench. Read once; never toggled at runtime. */
export const benchEnabled = process.env["UNVIBE_BENCH"] === "1";

/**
 * Issue #453: event-loop delay is always measured (one unref'd 10 ms
 * timer — it never holds the loop open). The Debug Performance tab and
 * the bench both read it; write counters stay bench-gated.
 */
const histogram = monitorEventLoopDelay({ resolution: 10 });
histogram.enable();

export interface BenchCounters {
  /** Full `review_snapshots` UPDATEs (ReviewStore.applyMutate commits). */
  snapshotWrites: number;
  /** Bytes of snapshot JSON written (sum of UPDATE body sizes). */
  snapshotBytes: number;
  /** Full `review_snapshots` SELECT+parse reads (ReviewStore.getSnapshot). */
  snapshotReads: number;
  /** Bytes of snapshot JSON parsed (sum of SELECT body sizes). */
  snapshotReadBytes: number;
  /** `jobs` row writes (JobStore.save calls). */
  jobWrites: number;
  /** Bytes of job `data` JSON written. */
  jobBytes: number;
}

const counters: BenchCounters = {
  snapshotWrites: 0,
  snapshotBytes: 0,
  snapshotReads: 0,
  snapshotReadBytes: 0,
  jobWrites: 0,
  jobBytes: 0,
};

/** Per-`why` snapshot write attribution (issue #453 Step 0). */
const snapshotByWhy = new Map<string, { writes: number; bytes: number }>();
/** Per-`why` job write attribution (issue #453 Step 0). */
const jobByWhy = new Map<string, { writes: number; bytes: number }>();

/**
 * Count one full-snapshot UPDATE of `bytes` JSON bytes. No-op unless
 * benched. `why` names the mutate site (issue #453 Step 0 attribution).
 */
export function noteSnapshotWrite(bytes: number, why = "unknown"): void {
  if (!benchEnabled) return;
  counters.snapshotWrites += 1;
  counters.snapshotBytes += bytes;
  const slot = snapshotByWhy.get(why) ?? { writes: 0, bytes: 0 };
  slot.writes += 1;
  slot.bytes += bytes;
  snapshotByWhy.set(why, slot);
}

/**
 * Count one full-snapshot SELECT+parse of `bytes` JSON bytes. No-op
 * unless benched (issue #453 Step 0: read amplification).
 */
export function noteSnapshotRead(bytes: number): void {
  if (!benchEnabled) return;
  counters.snapshotReads += 1;
  counters.snapshotReadBytes += bytes;
}

/**
 * Count one job-row save of `bytes` data-JSON bytes. No-op unless
 * benched. `why` names the save site (issue #453 Step 0 attribution).
 */
export function noteJobWrite(bytes: number, why = "unknown"): void {
  if (!benchEnabled) return;
  counters.jobWrites += 1;
  counters.jobBytes += bytes;
  const slot = jobByWhy.get(why) ?? { writes: 0, bytes: 0 };
  slot.writes += 1;
  slot.bytes += bytes;
  jobByWhy.set(why, slot);
}

export interface WhyAttribution {
  why: string;
  writes: number;
  bytes: number;
}

export interface BenchReport extends BenchCounters {
  enabled: boolean;
  eventLoop: { maxMs: number; p99Ms: number; samples: number };
  rssBytes: number;
  /** Snapshot writes grouped by mutate `why`, most bytes first. */
  snapshotByWhy: WhyAttribution[];
  /** Job writes grouped by save `why`, most bytes first. */
  jobByWhy: WhyAttribution[];
  /** Worst operations past the slow threshold, most ms first. */
  slowOps: { label: string; ms: number; at: number; count: number }[];
}

function byWhy(map: Map<string, { writes: number; bytes: number }>): WhyAttribution[] {
  return [...map.entries()]
    .map(([why, v]) => ({ why, writes: v.writes, bytes: v.bytes }))
    .sort((a, b) => b.bytes - a.bytes);
}

/**
 * Event-loop delay + slow ops + RSS for the always-on `GET
 * /api/debug/perf` endpoint (issue #453). No write counters: those stay
 * bench-gated.
 */
export function perfReport(): { eventLoop: { maxMs: number; p99Ms: number }; slowOps: typeof slowOps; rssBytes: number } {
  return {
    eventLoop: { maxMs: histogram.max / 1e6, p99Ms: histogram.percentile(99) / 1e6 },
    slowOps: [...slowOps],
    rssBytes: process.memoryUsage().rss,
  };
}

/** Current counters + event-loop delay stats + RSS. */
export function benchReport(): BenchReport {
  return {
    enabled: benchEnabled,
    eventLoop: {
      maxMs: histogram.max / 1e6,
      p99Ms: histogram.percentile(99) / 1e6,
      samples: histogram.count,
    },
    rssBytes: process.memoryUsage().rss,
    ...counters,
    snapshotByWhy: byWhy(snapshotByWhy),
    jobByWhy: byWhy(jobByWhy),
    slowOps: [...slowOps],
  };
}

/** Operations slower than this are logged (issue #453: Debug readout + stall attribution). */
export const SLOW_OP_MS = 50;

/** Worst slow operations seen, most ms first (bounded). */
const slowOps: { label: string; ms: number; at: number; count: number }[] = [];
const SLOW_OP_CAP = 50;

/**
 * Record one operation's wall time. Cheap (two clock reads + compare);
 * warns on stderr past the threshold so slow handlers and mutates are
 * always visible, and stashes the worst for the bench report.
 */
export function noteSlowOp(label: string, ms: number): void {
  if (!(ms >= SLOW_OP_MS)) return;
  console.warn(`[slow-op] ${label} took ${ms.toFixed(0)} ms`);
  const at = Date.now();
  const existing = slowOps.find((s) => s.label === label);
  if (existing) {
    existing.count += 1;
    if (ms > existing.ms) {
      existing.ms = ms;
      existing.at = at;
    }
  } else if (slowOps.length < SLOW_OP_CAP) {
    slowOps.push({ label, ms, at, count: 1 });
  }
  slowOps.sort((a, b) => b.ms - a.ms);
}

/** Zero the write counters and restart event-loop delay history. */
export function benchResetCounters(): void {
  counters.snapshotWrites = 0;
  counters.snapshotBytes = 0;
  counters.snapshotReads = 0;
  counters.snapshotReadBytes = 0;
  counters.jobWrites = 0;
  counters.jobBytes = 0;
  snapshotByWhy.clear();
  jobByWhy.clear();
  slowOps.length = 0;
  try {
    histogram.reset();
  } catch {
    // Older runtimes without reset: history keeps accumulating.
  }
}
