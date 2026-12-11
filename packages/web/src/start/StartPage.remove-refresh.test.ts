/**
 * Issue #478: a background sessions refresh landing after the server-side
 * delete (the terminal job-counts reload that cancelling a building
 * review's jobs triggers) must hold the row whose removal is in flight,
 * so its inline confirm still flashes "✓ Confirmed" and `sessionRemoved`
 * applies the removal — instead of the refresh unmounting the row
 * mid-flash.
 */
import { describe, expect, it } from "vitest";
import type { ReviewSummary } from "@unvibe/shared";
import { withDeletingRowHeld } from "./StartPage.js";

function summary(id: string): ReviewSummary {
  return {
    id,
    repoId: "demo",
    repoOwner: "urllib3",
    repoName: "urllib3",
    title: `Review ${id}`,
    guidePersonaId: "guide",
    branch: "feature",
    createdAt: 0,
    lastOpened: 0,
    versionCount: 1,
    currentVersion: 1,
    stale: false,
    totalHunks: 0,
    reviewedHunks: 0,
    pendingComments: 0,
    guideStatus: "running",
    ingestStatus: "ready",
    jobs: { running: 0, queued: 0 },
  };
}

const ids = (rows: ReviewSummary[]): string[] => rows.map((r) => r.id);

describe("withDeletingRowHeld (#478)", () => {
  it("holds the deleting row the fresh list no longer has, at its shown index", () => {
    const shown = [summary("r1"), summary("r2"), summary("r3")];
    const fresh = [summary("r1"), summary("r3")];
    expect(ids(withDeletingRowHeld(fresh, shown, "r2"))).toEqual(["r1", "r2", "r3"]);
    // The held row is the shown object itself (its confirm state lives there).
    expect(withDeletingRowHeld(fresh, shown, "r2")[1]).toBe(shown[1]);
  });

  it("clamps the held row to the end when the fresh list shrank past it", () => {
    const shown = [summary("r1"), summary("r2")];
    expect(ids(withDeletingRowHeld([summary("r9")], shown, "r2"))).toEqual(["r9", "r2"]);
  });

  it("applies the fresh list as-is when it still contains the deleting row", () => {
    const shown = [summary("r1"), summary("r2")];
    const fresh = [summary("r1"), summary("r2")];
    expect(withDeletingRowHeld(fresh, shown, "r2")).toBe(fresh);
  });

  it("applies the fresh list as-is with no deletion in flight", () => {
    const shown = [summary("r1"), summary("r2")];
    const fresh = [summary("r1")];
    expect(withDeletingRowHeld(fresh, shown, null)).toBe(fresh);
  });

  it("applies the fresh list as-is when the deleting row was never shown", () => {
    const fresh = [summary("r1")];
    expect(withDeletingRowHeld(fresh, [summary("r1")], "r-gone")).toBe(fresh);
    expect(withDeletingRowHeld(fresh, null, "r1")).toBe(fresh);
  });
});
