/**
 * Issue #478: a background sessions refresh landing after the server-side
 * delete (the terminal job-counts reload that cancelling a building
 * review's jobs triggers) must hold the row whose removal is in flight,
 * so its inline confirm still flashes "✓ Confirmed" and `sessionRemoved`
 * applies the removal — instead of the refresh unmounting the row
 * mid-flash.
 *
 * Issue #484: several removals in flight at once — every deleting row
 * the fresh list dropped is held at its shown index, in shown order,
 * until its own `sessionRemoved` releases only that id.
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
const deleting = (...idsToHold: string[]): ReadonlySet<string> => new Set(idsToHold);

describe("withDeletingRowHeld (#478, #484)", () => {
  it("holds the deleting row the fresh list no longer has, at its shown index", () => {
    const shown = [summary("r1"), summary("r2"), summary("r3")];
    const fresh = [summary("r1"), summary("r3")];
    expect(ids(withDeletingRowHeld(fresh, shown, deleting("r2")))).toEqual(["r1", "r2", "r3"]);
    // The held row is the shown object itself (its confirm state lives there).
    expect(withDeletingRowHeld(fresh, shown, deleting("r2"))[1]).toBe(shown[1]);
  });

  it("clamps the held row to the end when the fresh list shrank past it", () => {
    const shown = [summary("r1"), summary("r2")];
    expect(ids(withDeletingRowHeld([summary("r9")], shown, deleting("r2")))).toEqual(["r9", "r2"]);
  });

  it("applies the fresh list as-is when it still contains the deleting row", () => {
    const shown = [summary("r1"), summary("r2")];
    const fresh = [summary("r1"), summary("r2")];
    expect(withDeletingRowHeld(fresh, shown, deleting("r2"))).toBe(fresh);
  });

  it("applies the fresh list as-is with no deletion in flight", () => {
    const shown = [summary("r1"), summary("r2")];
    const fresh = [summary("r1")];
    expect(withDeletingRowHeld(fresh, shown, deleting())).toBe(fresh);
  });

  it("applies the fresh list as-is when the deleting row was never shown", () => {
    const fresh = [summary("r1")];
    expect(withDeletingRowHeld(fresh, [summary("r1")], deleting("r-gone"))).toBe(fresh);
    expect(withDeletingRowHeld(fresh, null, deleting("r1"))).toBe(fresh);
  });

  it("holds several deleting rows at their shown indices, in shown order (#484)", () => {
    const shown = [summary("r1"), summary("r2"), summary("r3"), summary("r4")];
    const fresh = [summary("r1"), summary("r4")];
    // Set insertion order must not matter: row order follows `shown`.
    expect(ids(withDeletingRowHeld(fresh, shown, deleting("r3", "r2")))).toEqual(["r1", "r2", "r3", "r4"]);
    const held = withDeletingRowHeld(fresh, shown, deleting("r2", "r3"));
    expect(held[1]).toBe(shown[1]);
    expect(held[2]).toBe(shown[2]);
  });

  it("one finishing releases only its own hold; the other stays held (#484)", () => {
    const fresh = [summary("r1"), summary("r4")];
    // r2's sessionRemoved ran (released from the set, filtered from the
    // shown list); r3 is still deleting, so a refresh keeps only r3 held.
    const afterR2 = [summary("r1"), summary("r3"), summary("r4")];
    expect(ids(withDeletingRowHeld(fresh, afterR2, deleting("r3")))).toEqual(["r1", "r3", "r4"]);
    // And once r3's own failure/success releases it too, the fresh list
    // applies untouched.
    expect(withDeletingRowHeld(fresh, afterR2, deleting())).toBe(fresh);
  });

  it("holds only the deleting rows the fresh list dropped, not ones it still has (#484)", () => {
    const shown = [summary("r1"), summary("r2"), summary("r3")];
    const fresh = [summary("r1"), summary("r2")];
    const held = withDeletingRowHeld(fresh, shown, deleting("r2", "r3"));
    expect(ids(held)).toEqual(["r1", "r2", "r3"]);
    // r2 came from the fresh list (not duplicated from `shown`).
    expect(held[1]).toBe(fresh[1]);
  });

  it("clamps several held rows to the end, keeping their shown order (#484)", () => {
    const shown = [summary("r1"), summary("r2"), summary("r3")];
    expect(ids(withDeletingRowHeld([summary("r9")], shown, deleting("r2", "r3")))).toEqual(["r9", "r2", "r3"]);
  });
});
