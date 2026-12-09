/**
 * Live job counts (issue #98, #463): split jobs into running vs queued
 * for the small `running · queued` indicator. One helper shared by the
 * review bar and the start-page row so both count the same way:
 * `running` counts jobs on an agent now; `queued` counts jobs waiting —
 * `queued` for a free slot and `backing-off` for its next retry.
 * Terminal states (done/error/cancelled) are not live and count for
 * neither. Takes any `{ state }` slice, so full `Job`s and compact
 * queue `JobStatus`es feed the same mapping.
 */
import type { JobState } from "./entities.js";

export interface JobCounts {
  running: number;
  queued: number;
}

export function jobCounts(jobs: ReadonlyArray<{ state: JobState }>): JobCounts {
  let running = 0;
  let queued = 0;
  for (const job of jobs) {
    if (job.state === "running") running += 1;
    else if (job.state === "queued" || job.state === "backing-off") queued += 1;
  }
  return { running, queued };
}
