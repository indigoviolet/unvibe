/**
 * Shared-context cleanup on review delete (issue #454):
 * `sharedctx_cursors` gains `review_id` so both it and `sharedctx_bases`
 * are removed with the review.
 *
 * Failing-first: cursors carry no review link and delete never touches
 * either sharedctx table, so rows survive a review delete.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { JobStore } from "../src/jobs/store.js";
import { deleteReviewLocal } from "../src/reviews/delete.js";
import { SharedContextStore } from "../src/sharedctx/store.js";
import { migrate } from "../src/store/index.js";

function db(): DatabaseSync {
  const d = new DatabaseSync(":memory:");
  migrate(d);
  return d;
}

describe("sharedctx cleanup on review delete (#454)", () => {
  it("removeReview drops the review's bases and cursors, nothing else's", () => {
    const d = db();
    try {
      const store = new SharedContextStore(d);
      store.observe({
        reviewId: "rv_gone",
        baseKey: "base",
        baseTokens: 10,
        appendedTokens: 2,
        supersededTokens: 1,
        lastRebuildReason: null,
        lastUsedAt: 5,
      });
      store.observe({
        reviewId: "rv_kept",
        baseKey: "base",
        baseTokens: 10,
        appendedTokens: 2,
        supersededTokens: 1,
        lastRebuildReason: null,
        lastUsedAt: 5,
      });
      store.seedCursor("rv_gone:card:c1", 7, { reviewId: "rv_gone" });
      store.seedCursor("rv_kept:card:c1", 7, { reviewId: "rv_kept" });

      store.removeReview("rv_gone");

      expect(store.statsForReview("rv_gone")).toEqual([]);
      expect(store.getCursor("rv_gone:card:c1")).toEqual({ lastSeenSeq: 0 });
      expect(store.statsForReview("rv_kept")).toHaveLength(1);
      expect(store.getCursor("rv_kept:card:c1").lastSeenSeq).toBe(7);
    } finally {
      d.close();
    }
  });

  it("deleteReviewLocal removes jobs, blobs, bases and cursors with the review", async () => {
    const d = db();
    try {
      d.prepare("INSERT INTO repos (id, owner, name, local_path, last_opened) VALUES (?, ?, ?, ?, ?)").run(
        "rp_1", "acme", "app", "/tmp/app", 1,
      );
      d.prepare(
        "INSERT INTO reviews (id, repo_id, branch, pr_number, current_version, created_at, data) VALUES (?, ?, ?, ?, 1, 1, ?)",
      ).run("rv_gone", "rp_1", "feature", null, JSON.stringify({ title: "t" }));
      const jobs = new JobStore(d);
      jobs.save({
        id: "jb_1", kind: "reader", model: "m", effort: "small", reviewId: "rv_gone",
        priority: 0, state: "done", promptSnapshot: "P",
      });
      jobs.saveBlobs({ id: "jb_1", promptSnapshot: "P", turnRecords: undefined, replySnapshot: undefined });
      const sharedctx = new SharedContextStore(d);
      sharedctx.observe({
        reviewId: "rv_gone", baseKey: "base", baseTokens: 1,
        appendedTokens: 0, supersededTokens: 0, lastRebuildReason: null, lastUsedAt: 1,
      });
      sharedctx.seedCursor("rv_gone:card:c1", 7, { reviewId: "rv_gone" });
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-454del-"));
      try {
        const res = await deleteReviewLocal(
          { db: d, runner: { run: async () => ({ stdout: "", stderr: "", code: 0 }) }, dataDir },
          "rv_gone",
        );
        expect(res.deleted).toBe(true);
      } finally {
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
      expect(jobs.listByReview("rv_gone")).toEqual([]);
      expect(jobs.get("jb_1")).toBeUndefined();
      expect(sharedctx.statsForReview("rv_gone")).toEqual([]);
      expect(sharedctx.getCursor("rv_gone:card:c1")).toEqual({ lastSeenSeq: 0 });
    } finally {
      d.close();
    }
  });
}
);
