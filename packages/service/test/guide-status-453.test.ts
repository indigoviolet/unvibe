/**
 * False "error" guide status (issue #453): only the newest job of each
 * core-stage kind counts. A superseded error (an older error with a newer
 * job of the same kind behind it) and non-core errors (ask, explain, ...)
 * must not fail the guide.
 */
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { Job, ReviewSnapshot } from "@unvibe/shared";
import { listReviewSummaries } from "../src/reviews/list.js";
import { migrate } from "../src/store/index.js";

function snapshot(): ReviewSnapshot {
  return {
    review: { id: "rv_x", repoId: "rp_1", branch: "b", guidePersonaId: "guide", versions: [], currentVersion: 1, createdAt: 1 },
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
  } as unknown as ReviewSnapshot;
}

let seq = 0;
function job(kind: Job["kind"], state: Job["state"], error?: string): Job {
  seq += 1;
  return {
    id: `jb_${seq}`,
    kind,
    model: "m",
    effort: "small",
    reviewId: "rv_x",
    priority: 0,
    state,
    queuedAt: 1,
    startedAt: 1,
    finishedAt: 2,
    ...(error !== undefined ? { error } : {}),
  };
}

function summaries(jobs: Job[]) {
  const db = new DatabaseSync(":memory:");
  try {
    migrate(db);
    db.prepare("INSERT INTO repos (id, owner, name, local_path, last_opened) VALUES (?, ?, ?, ?, ?)").run(
      "rp_1", "acme", "app", "/tmp/app", 1,
    );
    db.prepare(
      "INSERT INTO reviews (id, repo_id, branch, pr_number, current_version, created_at, data) VALUES (?, ?, ?, ?, 1, 1, ?)",
    ).run("rv_x", "rp_1", "feature", null, JSON.stringify({}));
    db.prepare("INSERT INTO review_snapshots (review_id, rev, snapshot, updated_at) VALUES (?, 1, ?, 1)").run(
      "rv_x", JSON.stringify(snapshot()),
    );
    const out = listReviewSummaries({
      db,
      jobsByReviews: () => new Map([["rv_x", jobs]]),
    });
    return out.find((r) => r.id === "rv_x")!;
  } finally {
    db.close();
  }
}

describe("guide status newest-per-kind (#453)", () => {
  it("a superseded core-stage error does not fail the guide", () => {
    const s = summaries([
      job("reader", "error", "reader blew up"),
      job("reader", "done"),
      job("base", "done"),
      job("critic", "done"),
      job("hunk-pass", "done"),
    ]);
    expect(s.guideStatus).toBe("ready");
  });

  it("the newest core-stage error still fails the guide", () => {
    const s = summaries([
      job("reader", "done"),
      job("reader", "error", "reader blew up again"),
      job("base", "done"),
      job("critic", "done"),
      job("hunk-pass", "done"),
    ]);
    expect(s.guideStatus).toBe("error");
    expect(s.guideDetail).toBe("reader blew up again");
  });

  it("a non-core error never fails the guide", () => {
    const s = summaries([
      job("reader", "done"),
      job("base", "done"),
      job("critic", "done"),
      job("hunk-pass", "done"),
      job("ask", "error", "ask blew up"),
    ]);
    expect(s.guideStatus).toBe("ready");
  });

  it("an old error with no newer same-kind job still fails the guide", () => {
    const s = summaries([job("reader", "error", "reader blew up")]);
    expect(s.guideStatus).toBe("error");
  });
});
