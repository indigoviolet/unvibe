/**
 * Bench instrumentation (issue #452): event-loop delay plus write
 * counters for the `mise run bench:storage` bench. Active only with
 * `UNVIBE_BENCH=1`; every helper below is a no-op otherwise, so normal
 * runs pay one boolean check and carry no monitor.
 */
import { monitorEventLoopDelay } from "node:perf_hooks";

/** True only under the bench. Read once; never toggled at runtime. */
export const benchEnabled = process.env["UNVIBE_BENCH"] === "1";

const histogram = benchEnabled ? monitorEventLoopDelay({ resolution: 10 }) : null;
if (histogram) histogram.enable();

export interface BenchCounters {
  /** Full `review_snapshots` UPDATEs (ReviewStore.applyMutate commits). */
  snapshotWrites: number;
  /** Bytes of snapshot JSON written (sum of UPDATE body sizes). */
  snapshotBytes: number;
  /** `jobs` row writes (JobStore.save calls). */
  jobWrites: number;
  /** Bytes of job `data` JSON written. */
  jobBytes: number;
}

const counters: BenchCounters = {
  snapshotWrites: 0,
  snapshotBytes: 0,
  jobWrites: 0,
  jobBytes: 0,
};

/** Count one full-snapshot UPDATE of `bytes` JSON bytes. No-op unless benched. */
export function noteSnapshotWrite(bytes: number): void {
  if (!benchEnabled) return;
  counters.snapshotWrites += 1;
  counters.snapshotBytes += bytes;
}

/** Count one job-row save of `bytes` data-JSON bytes. No-op unless benched. */
export function noteJobWrite(bytes: number): void {
  if (!benchEnabled) return;
  counters.jobWrites += 1;
  counters.jobBytes += bytes;
}

export interface BenchReport extends BenchCounters {
  enabled: boolean;
  eventLoop: { maxMs: number; p99Ms: number; samples: number };
  rssBytes: number;
}

/** Current counters + event-loop delay stats + RSS. */
export function benchReport(): BenchReport {
  return {
    enabled: benchEnabled,
    eventLoop: histogram
      ? {
          maxMs: histogram.max / 1e6,
          p99Ms: histogram.percentile(99) / 1e6,
          samples: histogram.count,
        }
      : { maxMs: 0, p99Ms: 0, samples: 0 },
    rssBytes: process.memoryUsage().rss,
    ...counters,
  };
}

/** Zero the write counters and restart event-loop delay history. */
export function benchResetCounters(): void {
  counters.snapshotWrites = 0;
  counters.snapshotBytes = 0;
  counters.jobWrites = 0;
  counters.jobBytes = 0;
  try {
    histogram?.reset();
  } catch {
    // Older runtimes without reset: history keeps accumulating.
  }
}
