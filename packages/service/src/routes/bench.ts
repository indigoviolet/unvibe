/**
 * Bench debug endpoints (issue #452): `GET /api/debug/bench` reports
 * event-loop delay, write counters and RSS; `POST /api/debug/bench/reset`
 * zeros the counters. Registered only when `UNVIBE_BENCH=1` (see
 * `routes/index.ts`); token-gated like everything else under `/api/*`.
 */
import type { FastifyInstance } from "fastify";
import { benchEnabled, benchReport, benchResetCounters, perfReport } from "../bench.js";

export async function registerBench(app: FastifyInstance): Promise<void> {
  // Issue #453: the perf readout is always on (Debug Performance tab);
  // the write counters stay bench-gated.
  app.get("/api/debug/perf", async () => perfReport());
  if (!benchEnabled) return;
  app.get("/api/debug/bench", async () => benchReport());
  app.post("/api/debug/bench/reset", async () => {
    benchResetCounters();
    return { ok: true };
  });
}
