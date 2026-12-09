/**
 * List-level live job counts (issue #463): the queue publishes a
 * per-review `{ running, queued }` event on every counts change, so the
 * start page can patch its rows in place. Emitted only when the counts
 * change — usage/text republishes ride the `job` event alone.
 */
import { describe, expect, it } from "vitest";
import { JOB_PRIORITY, type ReviewEvent } from "@unvibe/shared";
import { openDatabase } from "../src/store/db.js";
import { migrate } from "../src/store/migrate.js";
import { FakeRandom, ManualClock } from "../src/jobs/clock.js";
import { JobQueue } from "../src/jobs/queue.js";
import { JobStore } from "../src/jobs/store.js";

async function flush(n = 20): Promise<void> {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
}

function countsOf(events: ReviewEvent[]): { reviewId: string; running: number; queued: number }[] {
  return events
    .filter((e) => e.type === "job-counts")
    .map((e) => ({
      reviewId: (e as { reviewId: string }).reviewId,
      running: (e as { running: number }).running,
      queued: (e as { queued: number }).queued,
    }));
}

describe("job-counts events (#463)", () => {
  it("publishes counts on enqueue, start and finish — and only on change", async () => {
    const db = openDatabase(":memory:");
    migrate(db);
    db.prepare("INSERT INTO repos (id, owner, name, local_path) VALUES ('repo1', 'o', 'n', '/tmp')").run();
    db.prepare("INSERT INTO reviews (id, repo_id, branch, created_at) VALUES ('r1', 'repo1', 'b', 0)").run();
    const events: ReviewEvent[] = [];
    const queue = new JobQueue({
      clock: new ManualClock(),
      random: new FakeRandom([0.5]),
      getConcurrencyCap: () => 4,
      onEvent: (_review, e) => events.push(e),
      persist: new JobStore(db),
    });
    const spec = (over: Partial<Parameters<JobQueue["enqueue"]>[0]> = {}) => ({
      reviewId: "r1",
      kind: "ask" as const,
      provider: "claude",
      model: "m",
      effort: "",
      priority: JOB_PRIORITY.background,
      run: async () => {},
      ...over,
    });

    let release!: () => void;
    let reportUsage!: (u: { inputTokens: number }) => void;
    const gate = new Promise<void>((res) => {
      release = res;
    });
    queue.enqueue(
      spec({
        run: (ctx) => {
          reportUsage = (u) => ctx.reportUsage(u);
          return gate.then(() => {});
        },
      }),
    );
    await flush();
    // Enqueued (queued 1) then started (running 1, queued 0).
    expect(countsOf(events)).toEqual([
      { reviewId: "r1", running: 0, queued: 1 },
      { reviewId: "r1", running: 1, queued: 0 },
    ]);

    // A usage report republishes the `job` event but not the counts.
    const before = events.length;
    reportUsage({ inputTokens: 10 });
    await flush();
    expect(events.length).toBeGreaterThan(before);
    expect(countsOf(events)).toHaveLength(2);

    release();
    await queue.drain();
    await flush();
    const running = queue.listByReview("r1").find((j) => j.id)!;
    expect(running.state).toBe("done");
    expect(countsOf(events)).toEqual([
      { reviewId: "r1", running: 0, queued: 1 },
      { reviewId: "r1", running: 1, queued: 0 },
      { reviewId: "r1", running: 0, queued: 0 },
    ]);
  });

  it("counts queued-behind-cap and backing-off as queued", async () => {
    const db = openDatabase(":memory:");
    migrate(db);
    db.prepare("INSERT INTO repos (id, owner, name, local_path) VALUES ('repo1', 'o', 'n', '/tmp')").run();
    db.prepare("INSERT INTO reviews (id, repo_id, branch, created_at) VALUES ('r1', 'repo1', 'b', 0)").run();
    const events: ReviewEvent[] = [];
    const queue = new JobQueue({
      clock: new ManualClock(),
      random: new FakeRandom([0.5]),
      getConcurrencyCap: () => 1,
      onEvent: (_review, e) => events.push(e),
      persist: new JobStore(db),
    });
    const spec = (over: Partial<Parameters<JobQueue["enqueue"]>[0]> = {}) => ({
      reviewId: "r1",
      kind: "ask" as const,
      provider: "claude",
      model: "m",
      effort: "",
      priority: JOB_PRIORITY.background,
      run: async () => {},
      ...over,
    });
    let release!: () => void;
    const gate = new Promise<void>((res) => {
      release = res;
    });
    queue.enqueue(spec({ run: () => gate.then(() => {}) }));
    queue.enqueue(spec());
    await flush();
    const counts = countsOf(events);
    expect(counts[counts.length - 1]).toEqual({ reviewId: "r1", running: 1, queued: 1 });
    release();
    await queue.drain();
    await flush();
    expect(countsOf(events)[countsOf(events).length - 1]).toEqual({
      reviewId: "r1",
      running: 0,
      queued: 0,
    });
  });
});
