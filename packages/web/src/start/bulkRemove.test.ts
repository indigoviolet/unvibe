/**
 * Issue #485: pure matching + label logic for the Reviews heading's
 * "remove all merged + closed" action. The caller passes only the
 * selected repo's visible reviews, so these cases pin the matching
 * (merged/closed only, list order kept) and the three label variants
 * (plus never-shown at zero).
 */
import { describe, expect, it } from "vitest";
import type { PrState } from "@unvibe/shared";
import { bulkRemovePlan, isSettledPr, settledPrReviews } from "./bulkRemove.js";

const review = (id: string, prState?: PrState) => ({ id, prState });

describe("isSettledPr (#485)", () => {
  it("is true exactly for merged and closed", () => {
    expect(isSettledPr("merged")).toBe(true);
    expect(isSettledPr("closed")).toBe(true);
    expect(isSettledPr("open")).toBe(false);
    expect(isSettledPr("draft")).toBe(false);
    expect(isSettledPr(undefined)).toBe(false);
  });
});

describe("bulkRemovePlan (#485)", () => {
  it("matches merged and closed reviews in list order, skipping open/draft/branch rows", () => {
    const sessions = [
      review("open1", "open"),
      review("m1", "merged"),
      review("branch1"),
      review("c1", "closed"),
      review("draft1", "draft"),
      review("m2", "merged"),
    ];
    expect(settledPrReviews(sessions).map((s) => s.id)).toEqual(["m1", "c1", "m2"]);
    const plan = bulkRemovePlan(sessions);
    expect(plan.reviews.map((s) => s.id)).toEqual(["m1", "c1", "m2"]);
    expect(plan.merged).toBe(2);
    expect(plan.closed).toBe(1);
    expect(plan.label).toBe("Remove merged & closed (3)");
  });

  it("labels merged-only matches", () => {
    const plan = bulkRemovePlan([review("o", "open"), review("m", "merged")]);
    expect(plan.label).toBe("Remove merged (1)");
    expect(plan.merged).toBe(1);
    expect(plan.closed).toBe(0);
  });

  it("labels closed-only matches", () => {
    const plan = bulkRemovePlan([review("c1", "closed"), review("c2", "closed")]);
    expect(plan.label).toBe("Remove closed (2)");
    expect(plan.merged).toBe(0);
    expect(plan.closed).toBe(2);
  });

  it("never shows at zero: no matches means no label and no reviews", () => {
    expect(bulkRemovePlan([])).toEqual({ reviews: [], merged: 0, closed: 0, label: null });
    expect(bulkRemovePlan([review("o", "open"), review("d", "draft"), review("b")]).label).toBeNull();
  });
});
