/**
 * Reviews-list batched jobs lookup (issue #450): the batched response is
 * identical to the per-review one across review states, and the lookup
 * runs exactly once.
 */
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { Job, ReviewSnapshot } from "@unvibe/shared";
import { JobStore } from "../src/jobs/store.js";
import { listReviewSummaries } from "../src/reviews/list.js";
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
    viewPrefs: { diff: "unified", contextLines: 3 },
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
      const insertSnap =
        "INSERT INTO review_snapshots (review_id, rev, snapshot, updated_at) VALUES (?, 1, ?, 1)";
      // Ready PR: stored title, badges, hunk counts, pending comment, done pipeline, live jobs.
      const ready = snapshot({
        review: { id: "rv_ready", repoId: "rp_1", branch: "feature", prNumber: 9, guidePersonaId: "guide", versions: [], currentVersion: 1, createdAt: 1 },
        description: { html: "<p>x</p>", rev: "1", source: "pr", editable: false, state: "OPEN", isDraft: false, reviewDecision: "approved" },
        pages: [{ id: "root", kind: "root", title: "Custom root", cards: [{ id: "c1" }], links: [] }],
        files: [{ hunks: [{}, {}] }],
        hunkStates: [{ reviewed: true }, { reviewed: false }],
        annotations: [{ post: true, replies: [{ kind: "comment" }] }],
        pipeline: { stages: { reader: "done", base: "done", critic: "done", "hunk-pass": "done" } },
      });
      // Branch-only: no PR, error job, idle guide.
      const branch = snapshot({
        review: { id: "rv_branch", repoId: "rp_1", branch: "feature", guidePersonaId: "guide", versions: [], currentVersion: 1, createdAt: 1 },
        files: [{ hunks: [{}] }],
      });
      const loading = snapshot({ ingest: { status: "loading" } });
      const failed = snapshot({ ingest: { status: "failed", error: "boom" } });
      const empty = snapshot({ ingest: { status: "empty", error: "No changes to review: the diff is empty." } });
      const doc = snapshot({ document: { title: "Doc", markdown: "# Doc", blocks: [] } });
      db.prepare(insertReview).run("rv_ready", "rp_1", "feature", 9, JSON.stringify({ title: "Stored title" }));
      db.prepare(insertSnap).run("rv_ready", JSON.stringify(ready));
      db.prepare(insertReview).run("rv_branch", "rp_1", "feature", null, JSON.stringify({}));
      db.prepare(insertSnap).run("rv_branch", JSON.stringify(branch));
      for (const [id, snap] of [["rv_loading", loading], ["rv_failed", failed], ["rv_empty", empty], ["rv_doc", doc]] as const) {
        db.prepare(insertReview).run(id, "rp_1", "feature", null, JSON.stringify({}));
        db.prepare(insertSnap).run(id, JSON.stringify(snap));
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
