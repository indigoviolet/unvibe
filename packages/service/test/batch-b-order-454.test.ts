/**
 * Last-opened ordering (issue #454): background writes must not reorder
 * the front-screen list. Only an explicit open stamps `last_opened`.
 *
 * Failing-first: a `ReviewStore.mutate` today bumps
 * `review_snapshots.updated_at`, which `listReviewSummaries` orders by —
 * so a background job write on an older review moves it to the top.
 */
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { ReviewSnapshot } from "@unvibe/shared";
import { EventBus } from "../src/events.js";
import { listReviewSummaries } from "../src/reviews/list.js";
import { markReviewOpened } from "../src/reviews/summary.js";
import { ReviewStore } from "../src/state/store.js";
import { migrate } from "../src/store/index.js";

function snapshot(id: string): ReviewSnapshot {
  return {
    review: { id, repoId: "rp_1", branch: "b", guidePersonaId: "guide", versions: [], currentVersion: 1, createdAt: 1 },
    version: { n: 1, headSha: "h", mergeBaseSha: "m", baseRef: "main", fetchedAt: 1, idMapping: {} },
    files: [],
    ingest: { status: "ready" },
    pages: [],
    annotations: [],
    hunkStates: [],
    fileStates: [],
    viewPrefs: { showExistingComments: false, existingCommentsCollapsed: false, hideLevel: "uninteresting" },
    jobs: [],
    contributions: [],
    logTail: [],
    rev: 1,
    guideHead: { version: 1, sha: "h" },
  } as unknown as ReviewSnapshot;
}

function seed(): { db: DatabaseSync; store: ReviewStore } {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.prepare("INSERT INTO repos (id, owner, name, local_path, last_opened) VALUES (?, ?, ?, ?, ?)").run(
    "rp_1", "acme", "app", "/tmp/app", 1,
  );
  // rv_old opened long ago, rv_new opened recently: the list shows rv_new first.
  db.prepare(
    "INSERT INTO reviews (id, repo_id, branch, pr_number, current_version, created_at, data) VALUES (?, ?, ?, ?, 1, ?, ?)",
  ).run("rv_old", "rp_1", "old", null, 1000, JSON.stringify({ title: "old" }));
  db.prepare(
    "INSERT INTO reviews (id, repo_id, branch, pr_number, current_version, created_at, data) VALUES (?, ?, ?, ?, 1, ?, ?)",
  ).run("rv_new", "rp_1", "new", null, 2000, JSON.stringify({ title: "new" }));
  const store = new ReviewStore(db, new EventBus());
  store.putSnapshot("rv_old", snapshot("rv_old"));
  store.putSnapshot("rv_new", snapshot("rv_new"));
  // Explicit opens: old first, then new — newest open sorts first.
  markReviewOpened(db, "rv_old", 3000);
  markReviewOpened(db, "rv_new", 4000);
  return { db, store };
}

function order(db: DatabaseSync): string[] {
  return listReviewSummaries({ db }).map((r) => r.id);
}

describe("last-opened order (#454)", () => {
  it("a background mutate does not reorder the list", async () => {
    const { db, store } = seed();
    try {
      expect(order(db)).toEqual(["rv_new", "rv_old"]);
      // A background job write lands on the older review.
      await store.mutate("rv_old", (draft) => {
        draft.logTail.push({ seq: 1, kind: "note", payload: {}, scope: { scope: "global" } });
      });
      expect(order(db)).toEqual(["rv_new", "rv_old"]);
    } finally {
      db.close();
    }
  });

  it("an explicit open moves the review to the top", () => {
    const { db } = seed();
    try {
      markReviewOpened(db, "rv_old", 5000);
      expect(order(db)).toEqual(["rv_old", "rv_new"]);
      const summaries = listReviewSummaries({ db });
      expect(summaries.find((r) => r.id === "rv_old")!.lastOpened).toBe(5000);
    } finally {
      db.close();
    }
  });
}
);
