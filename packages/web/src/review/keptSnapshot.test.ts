/**
 * Kept review snapshots (issue #450): pure logic only — key shape, entry
 * validation (no old-shape reads) and the bounded LRU index.
 */
import { describe, expect, it } from "vitest";
import {
  KEPT_SNAPSHOT_INDEX_KEY,
  KEPT_SNAPSHOT_PREFIX,
  MAX_KEPT_SNAPSHOTS,
  isUsableKeptSnapshot,
  keptSnapshotKey,
  recordOpen,
  shouldApplyKept,
} from "./keptSnapshot.js";

function snap(reviewId = "rv_1", rev = 5): unknown {
  return {
    review: { id: reviewId, repoId: "rp_1", branch: "feature", guidePersonaId: "guide" },
    rev,
    pages: [],
    files: [],
    jobs: [],
  };
}

describe("keptSnapshotKey", () => {
  it("is versioned and per-review", () => {
    expect(keptSnapshotKey("rv_1")).toBe(`${KEPT_SNAPSHOT_PREFIX}rv_1`);
    expect(KEPT_SNAPSHOT_PREFIX).toContain(".v1:");
    expect(KEPT_SNAPSHOT_INDEX_KEY).toContain(".v1");
  });
});

describe("isUsableKeptSnapshot", () => {
  it("accepts a snapshot for this review with a rev", () => {
    expect(isUsableKeptSnapshot(snap("rv_1"), "rv_1")).toBe(true);
  });

  it("rejects another review's snapshot, missing revs and non-arrays", () => {
    expect(isUsableKeptSnapshot(snap("rv_2"), "rv_1")).toBe(false);
    expect(isUsableKeptSnapshot({ ...(snap("rv_1") as object), rev: "5" }, "rv_1")).toBe(false);
    expect(isUsableKeptSnapshot({ ...(snap("rv_1") as object), pages: null }, "rv_1")).toBe(false);
    expect(isUsableKeptSnapshot({ ...(snap("rv_1") as object), files: {} }, "rv_1")).toBe(false);
    expect(isUsableKeptSnapshot(null, "rv_1")).toBe(false);
    expect(isUsableKeptSnapshot("Guide", "rv_1")).toBe(false);
  });
});

describe("shouldApplyKept", () => {
  it("paints when the store is empty", () => {
    expect(shouldApplyKept(null, "rv_1")).toBe(true);
  });

  it("never overwrites the fresh snapshot (fresh fetch won the race)", () => {
    // Same rev, different bytes (live jobs merged after the keep): the
    // kept copy must not downgrade them.
    const fresh = { ...(snap("rv_1", 7) as object), jobs: [{ id: "new" }] };
    expect(shouldApplyKept(fresh as never, "rv_1")).toBe(false);
  });

  it("paints over another review's snapshot (stale store entry)", () => {
    expect(shouldApplyKept(snap("rv_9") as never, "rv_1")).toBe(true);
  });
});

describe("recordOpen", () => {
  it("stamps the opened review and keeps insertion order", () => {
    const { entries, evicted } = recordOpen([{ id: "a", openedAt: 1 }], "b", 2);
    expect(evicted).toEqual([]);
    expect(entries).toEqual([
      { id: "a", openedAt: 1 },
      { id: "b", openedAt: 2 },
    ]);
  });

  it("re-opening restamps instead of duplicating", () => {
    const { entries, evicted } = recordOpen(
      [
        { id: "a", openedAt: 1 },
        { id: "b", openedAt: 2 },
      ],
      "a",
      3,
    );
    expect(evicted).toEqual([]);
    expect(entries).toEqual([
      { id: "b", openedAt: 2 },
      { id: "a", openedAt: 3 },
    ]);
  });

  it(`evicts the least recently opened beyond ${MAX_KEPT_SNAPSHOTS}`, () => {
    const full = Array.from({ length: MAX_KEPT_SNAPSHOTS }, (_, i) => ({ id: `r${i}`, openedAt: i + 1 }));
    const { entries, evicted } = recordOpen(full, "new", 100);
    expect(entries).toHaveLength(MAX_KEPT_SNAPSHOTS);
    expect(evicted).toEqual(["r0"]);
    expect(entries.map((e) => e.id)).toContain("new");
    expect(entries.map((e) => e.id)).not.toContain("r0");
  });
});
