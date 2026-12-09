/**
 * Golden equality for Batch A (issue #453): `GET /api/reviews` and
 * `GET /api/reviews/:id` on a fixed fixture must be byte-identical
 * before vs after, except the intended changes:
 * - guideStatus/guideDetail (newest-per-kind error rule);
 * - the embedded `jobs` arrays (memory now retains open + last 10
 *   finished + newest per kind; asserted exactly, not snapshotted).
 *
 * Snapshots are generated with `-u` on the base commit and compared on
 * the branch. Volatile `lastOpened` stamps are normalized (opening a
 * review stamps `updated_at` by design).
 *
 * Issue #463 adds a third intended change: the summary `jobs` counts
 * (running · queued from the same job-queue source as the review bar).
 * Asserted exactly below and stripped from the snapshot like the other
 * intended fields.
 */
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Job, ReviewSnapshot } from "@unvibe/shared";
import { EventBus } from "../src/events.js";
import { JobStore } from "../src/jobs/store.js";
import { createApp } from "../src/server.js";
import { ReviewStore } from "../src/state/store.js";
import { migrate } from "../src/store/index.js";

const TOKEN = "tok-golden-453";

function snapshot(id: string, over: Partial<ReviewSnapshot> = {}): ReviewSnapshot {
  return {
    review: { id, repoId: "rp_g", branch: "feature", guidePersonaId: "guide", versions: [], currentVersion: 1, createdAt: 1700000000000 },
    version: { n: 1, headSha: "h", mergeBaseSha: "m", baseRef: "main" },
    files: [],
    ingest: { status: "ready" },
    pages: [{ id: "root", kind: "root", title: "Guide", cards: [{ id: "c1", pageId: "root", title: "T", collapsed: false, revision: 1, blocks: [], undoStack: [] }] }],
    annotations: [],
    hunkStates: [],
    fileStates: [],
    viewPrefs: { showExistingComments: false, existingCommentsCollapsed: false, hideLevel: "uninteresting" },
    jobs: [],
    contributions: [],
    logTail: [],
    rev: 1,
    guideHead: { version: 1, sha: "h" },
    pipeline: { stages: { reader: "done", base: "done", critic: "done", "hunk-pass": "done", "go-deeper": "pending" } },
    ...over,
  } as unknown as ReviewSnapshot;
}

function job(reviewId: string, id: string, kind: Job["kind"], state: Job["state"], n: number, error?: string): Job {
  return {
    id,
    kind,
    model: "m",
    effort: "small",
    reviewId,
    priority: 0,
    state,
    queuedAt: 1700000000000 + n,
    startedAt: 1700000000000 + n,
    finishedAt: 1700000000000 + n,
    ...(error !== undefined ? { error } : {}),
  };
}

async function buildFixture() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-golden453-"));
  const db = new DatabaseSync(path.join(tmp, "unvibe.db"));
  // Rows first: createApp recovers the queue from the store on boot.
  migrate(db);
  db.prepare("INSERT INTO repos (id, owner, name, local_path, last_opened) VALUES (?, ?, ?, ?, ?)").run(
    "rp_g", "acme", "app", "/tmp/app", 1700000000000,
  );
  db.prepare(
    "INSERT INTO reviews (id, repo_id, branch, pr_number, current_version, created_at, data) VALUES (?, ?, ?, ?, 1, ?, ?)",
  ).run("rv_a", "rp_g", "feature", 9, 1700000000000, JSON.stringify({ title: "Stored A" }));
  // Issue #454: snapshots go through the real write path so the summary
  // columns derive exactly as the service writes them.
  const reviews = new ReviewStore(db, new EventBus());
  reviews.putSnapshot("rv_a", snapshot("rv_a"));
  db.prepare(
    "INSERT INTO reviews (id, repo_id, branch, pr_number, current_version, created_at, data) VALUES (?, ?, ?, ?, 1, ?, ?)",
  ).run("rv_b", "rp_g", "feature", null, 1700000000001, JSON.stringify({}));
  reviews.putSnapshot("rv_b", snapshot("rv_b", { pipeline: { stages: { reader: "pending", base: "pending", critic: "pending", "hunk-pass": "pending", "go-deeper": "pending" } }, pages: [] }));
  // Production reviews always have their versions rows (ingest
  // completion writes version 1); the old fallback read 0 here only
  // because the fixture omitted them.
  for (const id of ["rv_a", "rv_b"]) {
    db.prepare(
      "INSERT INTO versions (review_id, n, head_sha, merge_base_sha, base_ref, fetched_at, id_mapping) VALUES (?, 1, 'h', 'm', 'main', 1, '{}')",
    ).run(id);
  }
  // 15 finished jobs on rv_a: an old reader error superseded by a newer
  // done reader, plus hunk/ask history.
  const store = new JobStore(db);
  const jobs: Job[] = [
    job("rv_a", "jb_01", "reader", "error", 1, "reader blew up"),
    job("rv_a", "jb_02", "reader", "done", 2),
    job("rv_a", "jb_03", "concept", "done", 3),
    job("rv_a", "jb_04", "critic", "done", 4),
    job("rv_a", "jb_05", "ask", "error", 5, "ask blew up"),
    job("rv_a", "jb_06", "hunk-pass", "done", 6),
    job("rv_a", "jb_07", "hunk-pass", "done", 7),
    job("rv_a", "jb_08", "hunk-pass", "done", 8),
    job("rv_a", "jb_09", "hunk-pass", "done", 9),
    job("rv_a", "jb_10", "hunk-pass", "done", 10),
    job("rv_a", "jb_11", "hunk-pass", "done", 11),
    job("rv_a", "jb_12", "hunk-pass", "done", 12),
    job("rv_a", "jb_13", "hunk-pass", "done", 13),
    job("rv_a", "jb_14", "hunk-pass", "done", 14),
    job("rv_a", "jb_15", "hunk-pass", "done", 15),
  ];
  for (const j of jobs) store.save(j);
  const { app } = await createApp(TOKEN, { db, agents: undefined as never });
  const authed = { authorization: `Bearer ${TOKEN}` };
  return { app, authed, db, tmp, jobs };
}

/** Normalize volatile fields (opening stamps `updated_at` by design). */
function normalize(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (key, v) => (key === "lastOpened" ? 0 : v)),
  );
}

describe("golden GET equality (#453)", () => {
  // Generation mode (base commit + -u): record only. Set
  // UPDATE_GOLDEN=1 when regenerating the base snapshots.
  const generating = process.env["UPDATE_GOLDEN"] === "1";
  it("list and review responses match the base except intended fields", async () => {
    const { app, authed, db, tmp } = await buildFixture();
    try {
      const list = (await app.inject({ method: "GET", url: "/api/reviews", headers: authed })).json();
      const a = (await app.inject({ method: "GET", url: "/api/reviews/rv_a", headers: authed })).json();
      const b = (await app.inject({ method: "GET", url: "/api/reviews/rv_b", headers: authed })).json();

      if (!generating) {
        // Intended change 1: superseded error + non-core error no longer
        // fail the guide (rv_a ready, not error).
        const summaryA = (list as { reviews: { id: string; guideStatus: string; guideDetail?: string }[] }).reviews.find(
          (r) => r.id === "rv_a",
        )!;
        expect(summaryA.guideStatus).toBe("ready");

        // Intended change 3 (#463): the summary carries live job counts
        // from the same job-queue source (all fixture jobs are terminal).
        const summaries = (list as { reviews: { id: string; jobs: unknown }[] }).reviews;
        expect(summaries.find((r) => r.id === "rv_a")!.jobs).toEqual({ running: 0, queued: 0 });
        expect(summaries.find((r) => r.id === "rv_b")!.jobs).toEqual({ running: 0, queued: 0 });
        // Intended change 2: embedded jobs are the retained set (open +
        // last 10 finished + newest per kind), oldest first.
        const jobsA = (a as { jobs: { id: string }[] }).jobs.map((j) => j.id);
        expect(jobsA).toEqual([
          "jb_02", "jb_03", "jb_04", "jb_05",
          "jb_06", "jb_07", "jb_08", "jb_09", "jb_10",
          "jb_11", "jb_12", "jb_13", "jb_14", "jb_15",
        ]);
      }

      // Everything else byte-identical to the base snapshot.
      const stripped = {
        list: (list as { reviews: unknown[] }).reviews.map((r) => {
          const { guideStatus, guideDetail, jobs, ...rest } = r as Record<string, unknown>;
          void guideStatus;
          void guideDetail;
          void jobs;
          return rest;
        }),
        a: (({ jobs: _jobsA, ...rest }) => {
          void _jobsA;
          return rest;
        })(a as Record<string, unknown>),
        b: (({ jobs: _jobsB, ...rest }) => {
          void _jobsB;
          return rest;
        })(b as Record<string, unknown>),
      };
      expect(normalize(stripped)).toMatchSnapshot();
    } finally {
      await app.close();
      db.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
