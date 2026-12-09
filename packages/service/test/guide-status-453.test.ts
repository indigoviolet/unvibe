/**
 * False "error" guide status (issue #453): only the newest job of each
 * core-stage kind counts. A superseded error (an older error with a newer
 * job of the same kind behind it) and non-core errors (ask, explain, ...)
 * must not fail the guide.
 */
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { Job, ReviewSnapshot } from "@unvibe/shared";
import { EventBus } from "../src/events.js";
import { listReviewSummaries } from "../src/reviews/list.js";
import { ReviewStore } from "../src/state/store.js";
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

function summaries(jobs: Job[], snap: ReviewSnapshot = snapshot(), pipelineDisabled = false) {
  const db = new DatabaseSync(":memory:");
  try {
    migrate(db);
    db.prepare("INSERT INTO repos (id, owner, name, local_path, last_opened) VALUES (?, ?, ?, ?, ?)").run(
      "rp_1", "acme", "app", "/tmp/app", 1,
    );
    db.prepare(
      "INSERT INTO reviews (id, repo_id, branch, pr_number, current_version, created_at, data) VALUES (?, ?, ?, ?, 1, 1, ?)",
    ).run("rv_x", "rp_1", "feature", null, JSON.stringify({}));
    // Issue #454: the real write path derives the summary columns.
    new ReviewStore(db, new EventBus()).putSnapshot("rv_x", snap);
    const out = listReviewSummaries({
      db,
      jobsByReviews: () => new Map([["rv_x", jobs]]),
      pipelineDisabled,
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
      job("critic", "done"),
      job("hunk-pass", "done"),
    ]);
    expect(s.guideStatus).toBe("ready");
  });

  it("the newest core-stage error still fails the guide", () => {
    const s = summaries([
      job("reader", "done"),
      job("reader", "error", "reader blew up again"),
      job("critic", "done"),
      job("hunk-pass", "done"),
    ]);
    expect(s.guideStatus).toBe("error");
    expect(s.guideDetail).toBe("reader blew up again");
  });

  it("a non-core error never fails the guide", () => {
    const s = summaries([
      job("reader", "done"),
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

// Issue #454: the list reads summary columns instead of the snapshot; the
// stored-stage fallbacks (no live jobs) must match what the snapshot said.
function withStages(
  stages: Record<string, string>,
  opts: { errors?: Record<string, unknown>; cards?: boolean } = {},
): ReviewSnapshot {
  const s = snapshot() as unknown as {
    pipeline: { stages: Record<string, string>; errors?: Record<string, unknown> };
    pages: { cards: unknown[] }[];
  };
  s.pipeline = { stages, ...(opts.errors ? { errors: opts.errors } : {}) };
  if (opts.cards === false) s.pages[0].cards = [];
  return s as unknown as ReviewSnapshot;
}

describe("stored-stage guide status from summary columns (#454)", () => {
  const coreRunning = { reader: "done", base: "done", critic: "running", "hunk-pass": "pending" };

  it("a core-stage error with no message still reads as an error", () => {
    const s = summaries([], withStages({ ...coreRunning, critic: "error" }));
    expect(s.guideStatus).toBe("error");
    expect(s.guideDetail).toBe("A pipeline stage failed");
  });

  it("a non-core stage error does not fail an unfinished guide", () => {
    const s = summaries([], withStages(coreRunning, { errors: { "go-deeper": "deeper blew up" }, cards: false }));
    expect(s.guideStatus).toBe("idle");
  });

  it("with the pipeline disabled, an unfinished guide with cards reads as disabled", () => {
    const s = summaries([], withStages(coreRunning), true);
    expect(s.guideStatus).toBe("disabled");
  });

  it("an unfinished guide with cards and no error reads as ready", () => {
    const s = summaries([], withStages(coreRunning));
    expect(s.guideStatus).toBe("ready");
  });
});
