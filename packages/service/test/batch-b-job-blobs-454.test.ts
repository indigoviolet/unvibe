/**
 * Job blobs (issue #454): `promptSnapshot` and `turnRecords` leave the
 * per-tick row. `save` writes only small fields; `saveBlobs` writes the
 * heavy payloads once per turn. Reads join them back, so the Debug job
 * view and `GET /api/jobs/:id` still show full prompts and turns.
 */
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { Job } from "@unvibe/shared";
import { JobStore } from "../src/jobs/store.js";
import { migrate } from "../src/store/index.js";

function job(over: Partial<Job> = {}): Job {
  return {
    id: "jb_1",
    kind: "reader",
    model: "m",
    effort: "small",
    reviewId: "rv_1",
    priority: 0,
    state: "running",
    promptSnapshot: "prompt ".repeat(500),
    turnRecords: [{ label: "turn", output: "out ".repeat(500), outputOriginalLength: 2500, tools: [], startedAt: 1 }],
    usage: { inputTokens: 10, outputTokens: 5 },
    ...over,
  } as Job;
}

function seed(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.prepare("INSERT INTO repos (id, owner, name, local_path, last_opened) VALUES (?, ?, ?, ?, ?)").run(
    "rp_1", "acme", "app", "/tmp/app", 1,
  );
  db.prepare(
    "INSERT INTO reviews (id, repo_id, branch, pr_number, current_version, created_at, data) VALUES (?, ?, ?, ?, 1, 1, ?)",
  ).run("rv_1", "rp_1", "feature", null, JSON.stringify({ title: "t" }));
  return db;
}

describe("job blobs (#454)", () => {
  it("per-tick saves carry only small fields; reads join the blobs", () => {
    const db = seed();
    try {
      const store = new JobStore(db);
      store.save(job());
      const row = db.prepare("SELECT data FROM jobs WHERE id = ?").get("jb_1") as { data: string };
      const data = JSON.parse(row.data) as Record<string, unknown>;
      expect(data).not.toHaveProperty("promptSnapshot");
      expect(data).not.toHaveProperty("turnRecords");
      expect(data.usage).toEqual({ inputTokens: 10, outputTokens: 5 });
      // Small: hundreds of bytes, not tens of KB.
      expect(row.data.length).toBeLessThan(1000);
      // No blobs yet: reads show no payloads.
      expect(store.get("jb_1")!.promptSnapshot).toBeUndefined();
      // Turn end writes the blobs; reads show them again.
      store.saveBlobs(job());
      const full = store.get("jb_1")!;
      expect(full.promptSnapshot).toBe("prompt ".repeat(500));
      expect(full.turnRecords).toHaveLength(1);
      expect(store.listByReview("rv_1")[0]!.turnRecords).toHaveLength(1);
      expect(store.listAll()[0]!.promptSnapshot).toBe("prompt ".repeat(500));
    } finally {
      db.close();
    }
  });

  it("retry clears the blobs", () => {
    const db = seed();
    try {
      const store = new JobStore(db);
      store.save(job());
      store.saveBlobs(job());
      expect(store.get("jb_1")!.promptSnapshot).toBeDefined();
      store.saveBlobs({ id: "jb_1", promptSnapshot: undefined, turnRecords: undefined, replySnapshot: undefined });
      const cleared = store.get("jb_1")!;
      expect(cleared.promptSnapshot).toBeUndefined();
      expect(cleared.turnRecords).toBeUndefined();
    } finally {
      db.close();
    }
  });
});
