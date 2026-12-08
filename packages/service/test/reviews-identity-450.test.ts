/**
 * Review identity for the review page (issue #450): serve-time derivation
 * from already-stored data, identical to what the front-screen list shows.
 */
import { describe, expect, it } from "vitest";
import type { ReviewSnapshot } from "@unvibe/shared";
import { buildReviewIdentity } from "../src/reviews/identity.js";

function snapshot(over: Partial<ReviewSnapshot> = {}): ReviewSnapshot {
  return {
    review: { id: "rv_x", repoId: "rp_x", branch: "b", guidePersonaId: "guide", versions: [], currentVersion: 1, createdAt: 1 },
    version: { n: 1, headSha: "h", mergeBaseSha: "m", baseRef: "main", fetchedAt: 0, idMapping: {} },
    files: [],
    ingest: { status: "ready" },
    pages: [{ id: "root", kind: "root", title: "Guide", cards: [] }],
    annotations: [],
    hunkStates: [],
    fileStates: [],
    viewPrefs: { showExistingComments: false, existingCommentsCollapsed: false, hideLevel: "uninteresting" },
    jobs: [],
    contributions: [],
    logTail: [],
    rev: 1,
    guideHead: { version: 1, sha: "h" },
    ...over,
  } as ReviewSnapshot;
}

describe("buildReviewIdentity", () => {
  it("prefers the stored review title, links the PR, carries badges", () => {
    const snap = snapshot({
      description: {
        html: "<p>x</p>",
        rev: "1",
        source: "pr",
        editable: false,
        state: "OPEN",
        isDraft: false,
        reviewDecision: "approved",
      },
    });
    expect(
      buildReviewIdentity({
        dataTitle: "Add the thing",
        branch: "feature",
        prNumber: 12,
        owner: "acme",
        name: "app",
        repoId: "rp_x",
        snapshot: snap,
      }),
    ).toEqual({
      repoOwner: "acme",
      repoName: "app",
      title: "Add the thing",
      branch: "feature",
      prUrl: "https://github.com/acme/app/pull/12",
      prNumber: 12,
      prState: "open",
      reviewDecision: "approved",
    });
  });

  it("falls back to the non-default root title, then the branch; no PR link", () => {
    const snap = snapshot({ pages: [{ id: "root", kind: "root", title: "Custom root", cards: [] }] });
    const id = buildReviewIdentity({
      dataTitle: "",
      branch: "feature",
      prNumber: null,
      owner: "acme",
      name: "app",
      repoId: "rp_x",
      snapshot: snap,
    });
    expect(id.title).toBe("Custom root");
    expect(id.prUrl).toBeNull();
    expect(id.prNumber).toBeUndefined();
    expect(id.prState).toBeUndefined();
  });

  it("uses the branch when no title is stored anywhere", () => {
    const id = buildReviewIdentity({
      dataTitle: "   ",
      branch: "feature",
      prNumber: null,
      owner: "acme",
      name: "app",
      repoId: "rp_x",
      snapshot: snapshot(),
    });
    expect(id.title).toBe("feature");
  });

  it("falls back to local/repoId when the repo row is gone", () => {
    const id = buildReviewIdentity({
      dataTitle: "T",
      branch: "b",
      prNumber: 7,
      owner: null,
      name: null,
      repoId: "rp_gone",
      snapshot: snapshot(),
    });
    expect(id.repoOwner).toBe("local");
    expect(id.repoName).toBe("rp_gone");
  });

  it("never links the demo", () => {
    const id = buildReviewIdentity({
      dataTitle: "T",
      branch: "main",
      prNumber: 5020,
      owner: "demo",
      name: "urllib3-5020",
      repoId: "demo",
      snapshot: snapshot(),
    });
    expect(id.prUrl).toBeNull();
  });
});
