/**
 * Ingest title rule (issue #454, found in #450): ingest completion
 * overwrote `reviews.data` title with the branch name, discarding a
 * title passed at create. The passed title wins; otherwise the ingested
 * title (PR title or branch name) is stored.
 *
 * Failing-first: `writeIngestCompletedRows` today always stores the
 * ingested title.
 */
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { ReviewSnapshot } from "@unvibe/shared";
import { completedTitle, writeIngestCompletedRows } from "../src/ingest/complete.js";
import { migrate } from "../src/store/index.js";

function snapshot(): ReviewSnapshot {
  return {
    review: { id: "rv_1", repoId: "rp_1", branch: "feature", guidePersonaId: "guide", versions: [], currentVersion: 1, createdAt: 1 },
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

function seed(storedTitle: string, titlePassed?: boolean): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.prepare("INSERT INTO repos (id, owner, name, local_path, last_opened) VALUES (?, ?, ?, ?, ?)").run(
    "rp_1", "acme", "app", "/tmp/app", 1,
  );
  db.prepare(
    "INSERT INTO reviews (id, repo_id, branch, pr_number, current_version, created_at, data) VALUES (?, ?, ?, ?, 1, 1, ?)",
  ).run("rv_1", "rp_1", "feature", null, JSON.stringify({ title: storedTitle, ...(titlePassed === true ? { titlePassed: true } : {}) }));
  return db;
}

function storedTitleOf(db: DatabaseSync): string {
  const row = db.prepare("SELECT data FROM reviews WHERE id = ?").get("rv_1") as { data: string };
  return (JSON.parse(row.data) as { title: string }).title;
}

describe("ingest title rule (#454)", () => {
  it("keeps a title passed at create over the ingested branch name", () => {
    expect(completedTitle({ title: "My custom title", titlePassed: true }, "feature")).toBe("My custom title");
    const db = seed("My custom title", true);
    try {
      writeIngestCompletedRows(db, "rv_1", snapshot(), "feature");
      expect(storedTitleOf(db)).toBe("My custom title");
    } finally {
      db.close();
    }
  });

  it("stores the ingested PR title when no title was passed", () => {
    expect(completedTitle({ title: "" }, "Add the thing")).toBe("Add the thing");
    const db = seed("");
    try {
      writeIngestCompletedRows(db, "rv_1", snapshot(), "Add the thing");
      expect(storedTitleOf(db)).toBe("Add the thing");
    } finally {
      db.close();
    }
  });
});
