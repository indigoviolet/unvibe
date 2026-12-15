/**
 * Kept start-page storage (issues #90, #383, #447, #463): versioned key, the
 * single v3 doc holding every section, 10-repo cap, and graceful
 * degradation when storage is unavailable.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  __resetKeptForTests,
  KEPT_CHANGES_KEY,
  MAX_KEPT_REPOS,
  appendChanges,
  appendKeptPage,
  clearAllKeptLists,
  clearKeptLists,
  getKeptDemo,
  getKeptLists,
  getKeptReadiness,
  getKeptRepos,
  getKeptReviews,
  getKeptStacks,
  getKeptViewer,
  initialKept,
  keptStatusText,
  pruneKeptLists,
  setKeptDemo,
  setKeptLists,
  setKeptReadiness,
  setKeptRepos,
  setKeptReviews,
  setKeptStacks,
  setKeptViewer,
} from "./keptChanges.js";

const ENTRY = {
  authoring: [{ kind: "pr" as const, title: "Kept PR", prNumber: 99, branch: "kept-branch" }],
  requested: [],
  branches: [{ kind: "branch" as const, title: "kept-branch", branch: "kept-branch" }],
  fetchNote: null as string | null,
};

const STACKS = {
  11: {
    position: 1,
    size: 2,
    rootNumber: 11,
    colorIndex: 3,
    source: "inferred" as const,
    members: [
      { number: 11, title: "Base", headRefName: "f1", baseRefName: "main" },
      { number: 12, title: "Top", headRefName: "f2", baseRefName: "f1" },
    ],
    baseRefName: "main",
  },
};

const REPO = {
  id: "r1",
  owner: "acme",
  name: "app",
  localPath: "/tmp/app",
  lastOpened: 7,
};

const REVIEW = {
  id: "r1",
  repoId: "repo-1",
  repoOwner: "acme",
  repoName: "app",
  title: "Fix it",
  branch: "fix-it",
  guidePersonaId: "guide",
  createdAt: 1,
  lastOpened: 2,
  versionCount: 1,
  currentVersion: 1,
  stale: false,
  totalHunks: 4,
  reviewedHunks: 0,
  pendingComments: 0,
  guideStatus: "idle" as const,
  jobs: { running: 0, queued: 0 },
  ingestStatus: "ready" as const,
};

const CHECKS = [
  { id: "git", label: "Git", status: "ok" as const, summary: "found", fix: "none" },
];

afterEach(() => {
  localStorage.clear();
  __resetKeptForTests();
  vi.restoreAllMocks();
});

describe("keptChanges storage", () => {
  it("rounds-trips a saved entry with a client fetch time", () => {
    const before = Date.now();
    const saved = setKeptLists("r1", ENTRY);
    expect(saved.fetchedAt).toBeGreaterThanOrEqual(before);
    const back = getKeptLists("r1");
    expect(back).toEqual(saved);
    expect(back?.authoring[0].prNumber).toBe(99);
  });

  it("drops a malformed stored entry instead of throwing", () => {
    localStorage.setItem(KEPT_CHANGES_KEY, "not json{{{");
    __resetKeptForTests();
    expect(getKeptLists("r1")).toBeNull();

    localStorage.setItem(
      KEPT_CHANGES_KEY,
      JSON.stringify({ version: 3, viewer: null, perRepo: { r1: { lists: { authoring: "oops" } } } }),
    );
    __resetKeptForTests();
    expect(getKeptLists("r1")).toBeNull();
  });

  it("never reads the old v1 shape (no backward compatibility)", () => {
    localStorage.setItem(
      KEPT_CHANGES_KEY,
      JSON.stringify({
        version: 1,
        viewer: null,
        repos: { r1: { ...ENTRY, fetchedAt: Date.now() } },
      }),
    );
    __resetKeptForTests();
    expect(getKeptLists("r1")).toBeNull();
    expect(getKeptViewer()).toBeNull();
  });

  it("drops an old-shape (unversioned) entry", () => {
    localStorage.setItem(
      KEPT_CHANGES_KEY,
      JSON.stringify({ version: 0, viewer: null, perRepo: { r1: { lists: { ...ENTRY, fetchedAt: Date.now() } } } }),
    );
    __resetKeptForTests();
    expect(getKeptLists("r1")).toBeNull();
  });

  it("drops a v2-shaped entry stored under the v3 key", () => {
    // A v2 doc (repos keyed by repo id) under the v3 key reads as empty:
    // `perRepo` is absent, so nothing is kept.
    localStorage.setItem(
      KEPT_CHANGES_KEY,
      JSON.stringify({ version: 3, viewer: null, repos: { r1: { ...ENTRY, fetchedAt: Date.now() } } }),
    );
    __resetKeptForTests();
    expect(getKeptLists("r1")).toBeNull();
  });

  it("rounds-trips rows with the #94/#95/#100 fields", () => {
    const saved = setKeptLists("r1", {
      authoring: [
        {
          kind: "pr" as const,
          title: "Full PR",
          prNumber: 7,
          branch: "b7",
          url: "https://github.com/acme/app/pull/7",
          additions: 1200,
          deletions: 34,
          changedFiles: 6,
        },
      ],
      requested: [
        {
          kind: "pr" as const,
          title: "Team ask",
          prNumber: 8,
          reviewScope: "team" as const,
          requestedTeams: ["core"],
        },
      ],
      branches: [],
      fetchNote: null,
    });
    const back = getKeptLists("r1");
    expect(back).toEqual(saved);
    expect(back?.authoring[0].url).toBe("https://github.com/acme/app/pull/7");
    expect(back?.requested[0].reviewScope).toBe("team");
  });

  it("drops a row with a mistyped new field instead of throwing", () => {
    localStorage.setItem(
      KEPT_CHANGES_KEY,
      JSON.stringify({
        version: 2,
        viewer: null,
        perRepo: {
          r1: {
            lists: {
              ...ENTRY,
              authoring: [{ kind: "pr", title: "Bad", prNumber: 1, additions: "many" }],
              fetchedAt: Date.now(),
            },
          },
        },
      }),
    );
    __resetKeptForTests();
    expect(getKeptLists("r1")).toBeNull();
  });

  it("ignores the demo pseudo-repo", () => {
    setKeptLists("demo", ENTRY);
    expect(getKeptLists("demo")).toBeNull();
  });

  it(`caps what is kept at ${MAX_KEPT_REPOS} repos, oldest first`, () => {
    for (let i = 0; i < MAX_KEPT_REPOS + 1; i++) {
      setKeptLists(`r${i}`, ENTRY);
    }
    expect(getKeptLists("r0")).toBeNull();
    expect(getKeptLists(`r${MAX_KEPT_REPOS}`)).not.toBeNull();
  });

  it("carries on without storage when it is unavailable or full", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    __resetKeptForTests();
    // Reads degrade to null, writes degrade to a no-op: never throws.
    expect(getKeptLists("r1")).toBeNull();
    expect(getKeptStacks("r1")).toBeNull();
    expect(getKeptRepos()).toBeNull();
    expect(getKeptReviews()).toBeNull();
    expect(getKeptReadiness()).toBeNull();
    expect(getKeptDemo()).toBeNull();
    expect(() => setKeptLists("r1", ENTRY)).not.toThrow();
    expect(() => appendKeptPage("r1", [], [])).not.toThrow();
    expect(() => setKeptStacks("r1", STACKS)).not.toThrow();
    expect(() => setKeptRepos([REPO])).not.toThrow();
    expect(() => setKeptReviews([REVIEW])).not.toThrow();
    expect(() => setKeptReadiness(CHECKS)).not.toThrow();
    expect(() => setKeptDemo([])).not.toThrow();
    expect(() => pruneKeptLists(["r1"])).not.toThrow();
    expect(() => clearKeptLists("r1")).not.toThrow();
    expect(() => clearAllKeptLists()).not.toThrow();
  });

  it("prunes repos no longer in the list and clears a removed repo", () => {
    setKeptLists("keep", ENTRY);
    setKeptLists("gone", ENTRY);
    setKeptStacks("gone", STACKS);
    pruneKeptLists(["keep"]);
    expect(getKeptLists("keep")).not.toBeNull();
    expect(getKeptLists("gone")).toBeNull();
    expect(getKeptStacks("gone")).toBeNull();
    clearKeptLists("keep");
    expect(getKeptLists("keep")).toBeNull();
  });

  it("tracks the viewer login for login-change detection", () => {
    expect(getKeptViewer()).toBeNull();
    setKeptViewer("you");
    expect(getKeptViewer()).toBe("you");
  });

  it("reads the initial repo's entry once and never throws", () => {
    localStorage.setItem("unvibe.start.repoId", "r1");
    setKeptLists("r1", ENTRY);
    const found = initialKept("unvibe.start.repoId");
    expect(found.repoId).toBe("r1");
    expect(found.kept?.authoring[0].prNumber).toBe(99);

    localStorage.setItem("unvibe.start.repoId", "demo");
    expect(initialKept("unvibe.start.repoId")).toEqual({ repoId: null, kept: null });

    localStorage.removeItem("unvibe.start.repoId");
    expect(initialKept("unvibe.start.repoId")).toEqual({ repoId: null, kept: null });
  });

  it("describes the kept age in short plain words", () => {
    const now = Date.now();
    expect(keptStatusText(null, true, now)).toBeNull();
    expect(keptStatusText(now - 10_000, false, now)).toBe("Updated just now");
    expect(keptStatusText(now - 3 * 60_000, true, now)).toBe("Updated 3m ago · refreshing…");
    expect(keptStatusText(now - 2 * 3600_000, false, now)).toBe("Updated 2h ago");
  });
});

describe("kept stacks (#447)", () => {
  it("round-trips stacks per repo with a client fetch time", () => {
    const before = Date.now();
    const saved = setKeptStacks("r1", STACKS);
    expect(saved.fetchedAt).toBeGreaterThanOrEqual(before);
    expect(getKeptStacks("r1")).toEqual(saved);
    expect(getKeptStacks("r2")).toBeNull();
  });

  it("preserves stacks across lists writes and lists across stacks writes", () => {
    setKeptLists("r1", ENTRY);
    setKeptStacks("r1", STACKS);
    expect(getKeptLists("r1")?.authoring[0].prNumber).toBe(99);
    setKeptLists("r1", { ...ENTRY, fetchNote: "stale clone" });
    expect(getKeptStacks("r1")?.stacks[11].size).toBe(2);
    expect(getKeptLists("r1")?.fetchNote).toBe("stale clone");
  });

  it("drops a mistyped stacks entry instead of throwing", () => {
    localStorage.setItem(
      KEPT_CHANGES_KEY,
      JSON.stringify({
        version: 2,
        viewer: null,
        perRepo: { r1: { stacks: { stacks: { 11: { position: "first" } }, fetchedAt: Date.now() } } },
      }),
    );
    __resetKeptForTests();
    expect(getKeptStacks("r1")).toBeNull();
  });

  it("ignores the demo pseudo-repo", () => {
    setKeptStacks("demo", STACKS);
    expect(getKeptStacks("demo")).toBeNull();
  });
});

describe("appendKeptPage (#447)", () => {
  it("appends Load-more rows without moving the fetch time", () => {
    const saved = setKeptLists("r1", ENTRY);
    const extra = [{ kind: "pr" as const, title: "Late PR", prNumber: 100, branch: "late" }];
    appendKeptPage("r1", extra, []);
    const back = getKeptLists("r1");
    expect(back?.fetchedAt).toBe(saved.fetchedAt);
    expect(back?.authoring.map((c) => c.prNumber)).toEqual([99, 100]);
  });

  it("dedupes repeated rows and is a no-op without a kept entry", () => {
    appendKeptPage("missing", [{ kind: "pr" as const, title: "Late", prNumber: 1 }], []);
    expect(getKeptLists("missing")).toBeNull();
    setKeptLists("r1", ENTRY);
    appendKeptPage("r1", [{ kind: "pr" as const, title: "Kept PR", prNumber: 99, branch: "kept-branch" }], []);
    expect(getKeptLists("r1")?.authoring).toHaveLength(1);
  });

  it("appendChanges keys PRs, branches, reviews and demo rows", () => {
    expect(appendChanges([], [])).toEqual([]);
    expect(
      appendChanges(
        [{ kind: "branch" as const, title: "b", branch: "b" }],
        [{ kind: "branch" as const, title: "b", branch: "b" }],
      ),
    ).toHaveLength(1);
  });
});

describe("kept repos, reviews, readiness and demo (#447)", () => {
  it("round-trips the kept repos list", () => {
    const before = Date.now();
    const saved = setKeptRepos([REPO]);
    expect(saved.fetchedAt).toBeGreaterThanOrEqual(before);
    expect(getKeptRepos()).toEqual(saved);
  });

  it("drops a mistyped repos entry instead of throwing", () => {
    localStorage.setItem(
      KEPT_CHANGES_KEY,
      JSON.stringify({ version: 2, viewer: null, repos: { repos: [{ id: 42 }], fetchedAt: Date.now() } }),
    );
    __resetKeptForTests();
    expect(getKeptRepos()).toBeNull();
  });

  it("round-trips the kept reviews with a client fetch time", () => {
    const before = Date.now();
    const saved = setKeptReviews([REVIEW]);
    expect(saved.fetchedAt).toBeGreaterThanOrEqual(before);
    expect(getKeptReviews()).toEqual(saved);
  });

  it("drops malformed or version-mismatched reviews instead of throwing", () => {
    localStorage.setItem(KEPT_CHANGES_KEY, "not json{{{");
    __resetKeptForTests();
    expect(getKeptReviews()).toBeNull();

    localStorage.setItem(
      KEPT_CHANGES_KEY,
      JSON.stringify({ version: 2, viewer: null, reviews: { reviews: [{ id: 42 }], fetchedAt: Date.now() } }),
    );
    __resetKeptForTests();
    expect(getKeptReviews()).toBeNull();
  });

  it("only serves the reviews to the viewer stored alongside them", () => {
    setKeptViewer("you");
    setKeptReviews([REVIEW]);
    expect(getKeptReviews()?.reviews).toHaveLength(1);
    // A changed login must not keep showing the previous user's sessions.
    setKeptViewer("someone-else");
    __resetKeptForTests();
    setKeptViewer("someone-else");
    expect(getKeptReviews()).toBeNull();
  });

  it("adopts the viewer stamp for reviews kept before the viewer was known (#464)", () => {
    // First page load: the reviews land before `gh api user` answers, so
    // they are stamped with a null viewer. Learning the viewer adopts
    // the stamp (same session, same credentials) instead of dropping
    // the rows on the next load (which flashed "Loading reviews…").
    setKeptReviews([REVIEW]);
    setKeptViewer("you");
    __resetKeptForTests();
    expect(getKeptViewer()).toBe("you");
    expect(getKeptReviews()?.reviews).toHaveLength(1);
  });

  it("round-trips the kept readiness checks", () => {
    const saved = setKeptReadiness(CHECKS);
    expect(getKeptReadiness()).toEqual(saved);
  });

  it("drops a mistyped readiness entry instead of throwing", () => {
    localStorage.setItem(
      KEPT_CHANGES_KEY,
      JSON.stringify({
        version: 2,
        viewer: null,
        readiness: { checks: [{ id: "git", status: "fine" }], fetchedAt: Date.now() },
      }),
    );
    __resetKeptForTests();
    expect(getKeptReadiness()).toBeNull();
  });

  it("round-trips the kept demo entry", () => {
    const saved = setKeptDemo([{ kind: "demo" as const, title: "Demo", demo: "urllib3-5020" }]);
    expect(getKeptDemo()).toEqual(saved);
  });

  it("clearing everything covers every section too", () => {
    setKeptLists("r1", ENTRY);
    setKeptStacks("r1", STACKS);
    setKeptRepos([REPO]);
    setKeptReviews([REVIEW]);
    setKeptReadiness(CHECKS);
    setKeptDemo([]);
    clearAllKeptLists();
    __resetKeptForTests();
    expect(getKeptLists("r1")).toBeNull();
    expect(getKeptStacks("r1")).toBeNull();
    expect(getKeptRepos()).toBeNull();
    expect(getKeptReviews()).toBeNull();
    expect(getKeptReadiness()).toBeNull();
    expect(getKeptDemo()).toBeNull();
  });
});
