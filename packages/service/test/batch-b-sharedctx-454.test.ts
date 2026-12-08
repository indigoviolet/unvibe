/**
 * Shared-context cleanup on review delete (issue #454):
 * `sharedctx_cursors` gains `review_id` so both it and `sharedctx_bases`
 * are removed with the review.
 *
 * Failing-first: cursors carry no review link and delete never touches
 * either sharedctx table, so rows survive a review delete.
 */
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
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
}
);
