/**
 * Reviews-list batched jobs lookup (issue #450): the batched response is
 * identical to the per-review one across review states, and the lookup
 * runs exactly once.
 */
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { Job, ReviewSnapshot } from "@unvibe/shared";
import { EventBus } from "../src/events.js";
import { JobStore } from "../src/jobs/store.js";
import { listReviewSummaries } from "../src/reviews/list.js";
import { ReviewStore } from "../src/state/store.js";
import { migrate } from "../src/store/index.js";

function snapshot(over: Partial<ReviewSnapshot> = {}): ReviewSnapshot {
  return {
    review: { id: "rv_x", repoId: "rp_1", branch: "b", guidePersonaId: "guide", versions: [], currentVersion: 1, createdAt: 1 },
    version: { n: 1, headSha: "h", mergeBaseSha: "m", baseRef: "main" },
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
    ...over,
  } as ReviewSnapshot;
}

function job(reviewId: string, id: string, state: Job["state"], kind: Job["kind"] = "reader"): Job {
  return {
    id,
    kind,
    model: "m",
    effort: "small",
    reviewId,
    priority: 0,
    state,
    queuedAt: 1,
    startedAt: 1,
    finishedAt: 2,
  };
}

function hunk(contentHash: string) {
  return {
    contentHash,
    header: "@@ -1 +1 @@",
    newStart: 1,
    newEnd: 1,
    oldStart: 1,
    oldEnd: 1,
    added: 1,
    removed: 0,
    lines: [],
  };
}

describe("GET /api/reviews with batched jobs", () => {
  it("matches the per-review response across states with one lookup", () => {
    const db = new DatabaseSync(":memory:");
    try {
      migrate(db);
      db.prepare(
        "INSERT INTO repos (id, owner, name, local_path, last_opened) VALUES (?, ?, ?, ?, ?)",
      ).run("rp_1", "acme", "app", "/tmp/app", 1);
      const insertReview =
        "INSERT INTO reviews (id, repo_id, branch, pr_number, current_version, created_at, data) VALUES (?, ?, ?, ?, 1, 1, ?)";
      // Issue #454: snapshots go through the real write path so the
      // summary columns derive exactly as the service writes them.
      const reviews = new ReviewStore(db, new EventBus());
      const insertSnap = (id: string, snap: ReviewSnapshot): void => {
        reviews.putSnapshot(id, { ...snap, review: { ...snap.review, id } });
      };
      // Ready PR: stored title, badges, hunk counts, pending comment, done pipeline, live jobs.
      const ready = snapshot({
        review: { id: "rv_ready", repoId: "rp_1", branch: "feature", prNumber: 9, guidePersonaId: "guide", versions: [], currentVersion: 1, createdAt: 1 },
        description: { html: "<p>x</p>", rev: "1", source: "pr", editable: false, state: "OPEN", isDraft: false, reviewDecision: "approved" },
        pages: [{ id: "root", kind: "root", title: "Custom root", cards: [] }],
        files: [{ fileKey: "f", path: "a.py", category: "source", hunks: [hunk("h1"), hunk("h2")] }],
        hunkStates: [
          { contentHash: "h1", folded: false, reviewed: true },
          { contentHash: "h2", folded: false, reviewed: false },
        ],
        annotations: [
          {
            id: "t1",
            type: "thread",
            anchor: {
              host: { kind: "block", blockId: "b1" },
              quotedText: "",
              prefix: "",
              suffix: "",
              position: 0,
              version: 1,
            },
            replies: [
              {
                id: "r1",
                blocks: [],
                revision: 1,
                undoStack: [],
                kind: "comment",
                who: "you",
                question: null,
                seq: 1,
              },
            ],
            open: true,
            pinned: false,
            post: true,
          },
        ],
        pipeline: { stages: { reader: "done", base: "done", critic: "done", "hunk-pass": "done", "go-deeper": "pending" } },
      });
      // Branch-only: no PR, error job, idle guide.
      const branch = snapshot({
        review: { id: "rv_branch", repoId: "rp_1", branch: "feature", guidePersonaId: "guide", versions: [], currentVersion: 1, createdAt: 1 },
        files: [{ fileKey: "f", path: "a.py", category: "source", hunks: [hunk("h1")] }],
      });
      const loading = snapshot({ ingest: { status: "loading" } });
      const failed = snapshot({ ingest: { status: "failed", error: "boom" } });
      const empty = snapshot({ ingest: { status: "empty", error: "No changes to review: the diff is empty." } });
      const doc = snapshot({ document: { title: "Doc", markdown: "# Doc", blocks: [] } });
      db.prepare(insertReview).run("rv_ready", "rp_1", "feature", 9, JSON.stringify({ title: "Stored title" }));
      insertSnap("rv_ready", ready);
      db.prepare(insertReview).run("rv_branch", "rp_1", "feature", null, JSON.stringify({}));
      insertSnap("rv_branch", branch);
      for (const [id, snap] of [["rv_loading", loading], ["rv_failed", failed], ["rv_empty", empty], ["rv_doc", doc]] as const) {
        db.prepare(insertReview).run(id, "rp_1", "feature", null, JSON.stringify({}));
        insertSnap(id, snap);
      }
      db.prepare(
        "INSERT INTO versions (review_id, n, head_sha, merge_base_sha, base_ref, fetched_at, id_mapping) VALUES (?, 1, 'h', 'm', 'main', 1, '{}')",
      ).run("rv_ready");

      const store = new JobStore(db);
      store.save(job("rv_ready", "jb_run", "running"));
      store.save({ ...job("rv_ready", "jb_big", "done"), promptSnapshot: "p".repeat(1000), turnRecords: [] });
      store.save(job("rv_branch", "jb_err", "error"));

      // Reference: the old per-review contract through the same store.
      const expected = listReviewSummaries({
        db,
        jobsByReviews: (ids) => new Map(ids.map((id) => [id, store.listByReview(id)])),
      });
      // Actual: one batched query; count the store calls.
      let calls = 0;
      const batched = (ids: string[]) => {
        calls += 1;
        return store.listByReviews(ids);
      };
      const actual = listReviewSummaries({ db, jobsByReviews: batched });
      expect(calls).toBe(1);
      expect(actual).toEqual(expected);
      expect(actual).toHaveLength(6);
      expect(actual.find((r) => r.id === "rv_ready")).toMatchObject({
        title: "Stored title",
        prNumber: 9,
        prState: "open",
        totalHunks: 2,
        reviewedHunks: 1,
        pendingComments: 1,
        guideStatus: "running",
      });
      expect(actual.find((r) => r.id === "rv_branch")?.guideStatus).toBe("error");
      expect(actual.find((r) => r.id === "rv_loading")?.ingestStatus).toBe("loading");
      expect(actual.find((r) => r.id === "rv_failed")?.ingestStatus).toBe("failed");
      expect(actual.find((r) => r.id === "rv_doc")?.kind).toBe("document");
    } finally {
      db.close();
    }
  });
});
