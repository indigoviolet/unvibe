/**
 * Jobs history survives pruning and restart (issue #453, decision 5):
 * memory keeps open jobs plus the last 10 finished per review (and the
 * newest finished of every kind); the DB keeps every row (never
 * deleted); `GET /api/jobs?review=` shows the full history after a
 * restart, and pruned jobs still resolve via `GET /api/jobs/:id`.
 */
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FakeAgentRunner } from "../src/agent/fake.js";
import { JobStore } from "../src/jobs/store.js";
import { createApp } from "../src/server.js";

const TOKEN = "tok-jobs-history-453";

describe("jobs history across prune and restart (#453)", () => {
  it("25 finished jobs: memory prunes, the DB keeps all, the API lists all after restart", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-jobs453-"));
    const db = new DatabaseSync(path.join(tmp, "unvibe.db"));
    const agents = new FakeAgentRunner();
    const first = await createApp(TOKEN, { db, agents });
    try {
      db.prepare(
        "INSERT INTO repos (id, owner, name, local_path, last_opened) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING",
      ).run("rp_hist", "acme", "app", "/tmp/app", Date.now());
      db.prepare(
        "INSERT INTO reviews (id, repo_id, branch, pr_number, current_version, created_at, data) VALUES (?, ?, ?, ?, 1, ?, ?)",
      ).run("rv_hist", "rp_hist", "feature", null, Date.now(), JSON.stringify({}));
      for (let i = 0; i < 25; i++) {
        first.ctx.jobs.enqueue({
          reviewId: "rv_hist",
          kind: i % 5 === 0 ? "reader" : "ask",
          provider: "replay",
          model: "m",
          effort: "small",
          priority: 0,
          run: () => Promise.resolve(),
        });
      }
      await first.ctx.jobs.drain(10_000);
      const listed = first.ctx.jobs.listByReview("rv_hist");
      // Memory pruned: last 10 finished + newest per kind (reader + ask).
      expect(listed.length).toBeLessThan(25);
      expect(listed.length).toBeGreaterThanOrEqual(10);
      const states = first.ctx.jobs.listReviewStates("rv_hist");
      expect(states).toHaveLength(25);
      // Rows are never deleted.
      expect(new JobStore(db).listAll().filter((j) => j.reviewId === "rv_hist")).toHaveLength(25);
    } finally {
      await first.app.close();
    }
    // "Restart": a fresh app on the same DB recovers from the store.
    const second = await createApp(TOKEN, { db, agents });
    try {
      const res = await second.app.inject({
        method: "GET",
        url: "/api/jobs?review=rv_hist",
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      expect(res.statusCode).toBe(200);
      expect((res.json() as { jobs: unknown[] }).jobs).toHaveLength(25);
      // A pruned (non-retained) finished job still resolves in full.
      const states = second.ctx.jobs.listReviewStates("rv_hist");
      expect(states).toHaveLength(25);
      const oldest = states[0];
      const one = await second.app.inject({
        method: "GET",
        url: `/api/jobs/${oldest.id}`,
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      expect(one.statusCode).toBe(200);
      expect((one.json() as { job: { id: string } }).job.id).toBe(oldest.id);
      // And the rows are still all there.
      expect(new JobStore(db).listAll().filter((j) => j.reviewId === "rv_hist")).toHaveLength(25);
    } finally {
      await second.app.close();
      db.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
