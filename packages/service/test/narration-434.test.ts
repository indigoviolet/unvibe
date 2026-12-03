/**
 * Issue #434: a live model opened Go-deeper cards with its working
 * narration as the first body paragraph. The prompts now say the body
 * is the finished card; the pipeline asks for the card again on the
 * same session when a leading narration paragraph still appears, and
 * strips the paragraph when the repair still narrates.
 *
 * Fake `AgentRunner` throughout; no real agents, no real GitHub.
 */
import { describe, expect, it } from "vitest";
import type { AgentEvent, Hunk, ReviewSnapshot } from "@unvibe/shared";
import { JOB_PRIORITY } from "@unvibe/shared";
import { FakeAgentRunner } from "../src/agent/fake.js";
import { createApp } from "../src/server.js";

function textEvents(text: string): AgentEvent[] {
  return [
    { type: "text", delta: text },
    { type: "usage", inputTokens: 10, cachedReadTokens: 0, cachedWriteTokens: 0, outputTokens: 10 },
    { type: "done", stopReason: "end_turn" },
  ];
}

function hunk(start: number, hash: string): Hunk {
  return {
    contentHash: hash,
    header: `@@ -${start},2 +${start},3 @@ fn`,
    newStart: start,
    newEnd: start + 2,
    oldStart: start,
    oldEnd: start + 1,
    added: 1,
    removed: 0,
    lines: [
      { kind: "ctx", oldLine: start, newLine: start, text: "x = 1" },
      { kind: "add", newLine: start + 1, text: "y = 2" },
      { kind: "ctx", oldLine: start + 1, newLine: start + 2, text: "z = 3" },
    ],
  };
}

function seedSnapshot(id: string): ReviewSnapshot {
  return {
    review: { id, repoId: "demo", branch: "main", versions: [], currentVersion: 1, guidePersonaId: "guide", createdAt: Date.now() },
    version: { n: 1, headSha: "abc1234def5678abc1234def5678abc1234def5", mergeBaseSha: "0000000", baseRef: "main", fetchedAt: Date.now(), idMapping: {} },
    guideHead: { version: 1, sha: "abc1234def5678abc1234def5678abc1234def5" },
    files: [{ fileKey: "a-py", path: "a.py", category: "source", hunks: [hunk(1, "h1"), hunk(10, "h2")] }],
    pages: [
      {
        id: "root",
        kind: "root",
        title: "Guide",
        cards: [
          {
            id: "g-flow",
            pageId: "root",
            title: "Flow",
            collapsed: false,
            revision: 1,
            blocks: [],
            undoStack: [],
            pending: { label: "Flow", why: "follow it" },
          },
        ],
      },
    ],
    annotations: [],
    hunkStates: [],
    fileStates: [],
    viewPrefs: { showExistingComments: true, existingCommentsCollapsed: false, hideLevel: "uninteresting" },
    jobs: [],
    contributions: [],
    logTail: [],
    rev: 1,
    ingest: { status: "ready" },
    pipeline: {
      stages: { reader: "done", base: "done", critic: "done", "hunk-pass": "done", "go-deeper": "pending" },
    },
  };
}

function seedDb(ctx: Awaited<ReturnType<typeof createApp>>["ctx"], id: string): void {
  ctx.db
    .prepare("INSERT INTO repos (id, owner, name, local_path, last_opened) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING")
    .run("demo", "demo", "demo", "/tmp", Date.now());
  ctx.db
    .prepare("INSERT INTO reviews (id, repo_id, branch, pr_number, current_version, created_at, data) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING")
    .run(id, "demo", "main", null, 1, Date.now(), JSON.stringify({}));
  ctx.db
    .prepare("INSERT INTO versions (review_id, n, head_sha, merge_base_sha, base_ref, fetched_at, id_mapping) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(review_id, n) DO NOTHING")
    .run(id, 1, "abc1234def5678abc1234def5678abc1234def5", "0000000", "main", Date.now(), JSON.stringify({}));
}

async function waitFor(check: () => boolean, timeoutMs = 60000): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (check()) return;
    if (Date.now() - start > timeoutMs) throw new Error("waitFor: timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}

const NARRATED_GO_DEEPER =
  `Writing your message-rewrite safety card — pulling the code to judge…\n\n` +
  `The helper normalizes folds before parsing. [[diff:a-py:1-2]]\n\n` +
  `\`\`\`json\n{"title": "Flow"}\n\`\`\`\n`;

const CLEAN_GO_DEEPER =
  `The helper normalizes folds before parsing. [[diff:a-py:1-2]]\n\n` +
  `\`\`\`json\n{"title": "Flow"}\n\`\`\`\n`;

const STILL_NARRATED_GO_DEEPER =
  `Building your scope boundary card — one more look…\n\n` +
  `The boundary is the package root. [[diff:a-py:1-2]]\n\n` +
  `\`\`\`json\n{"title": "Flow"}\n\`\`\`\n`;

function cardText(ctx: Awaited<ReturnType<typeof createApp>>["ctx"], id: string): string {
  const snap = ctx.reviews.getSnapshot(id);
  const card = snap?.pages.find((p) => p.id === "root")?.cards.find((c) => c.id === "g-flow");
  return JSON.stringify(card?.blocks ?? []);
}

describe("narration #434", () => {
  it("go-deeper narrated reply gets one repair turn, then stores the clean card", { timeout: 90000 }, async () => {
    const agents = new FakeAgentRunner([
      { match: "Your reply opened with narration", events: textEvents(CLEAN_GO_DEEPER) },
      { match: "reply with exactly", events: textEvents("ready") },
      { match: "# Go deeper", events: textEvents(NARRATED_GO_DEEPER) },
    ]);
    const { app, ctx } = await createApp("tok", { agents: agents as unknown as never, autoPipeline: false });
    const id = `rv_nar${Math.random().toString(36).slice(2, 8)}`;
    try {
      seedDb(ctx, id);
      ctx.reviews.putSnapshot(id, seedSnapshot(id));
      await ctx.pipeline.fillGoDeeper(id, "g-flow", undefined, () => {});
      await waitFor(() => cardText(ctx, id) !== "[]");
      const stored = cardText(ctx, id);
      expect(stored).toContain("The helper normalizes folds");
      expect(stored).not.toContain("Writing your");
      // Exactly one repair turn on the same session, no more.
      const repairs = agents.prompts.filter((p) => p.text.includes("Your reply opened with narration"));
      expect(repairs.length).toBe(1);
      const firsts = agents.prompts.filter((p) => p.text.includes("# Go deeper"));
      expect(firsts.length).toBe(1);
    } finally {
      await app.close();
    }
  });

  it("go-deeper repair still narrated strips the paragraph and keeps the rest", { timeout: 90000 }, async () => {
    const agents = new FakeAgentRunner([
      { match: "Your reply opened with narration", events: textEvents(STILL_NARRATED_GO_DEEPER) },
      { match: "reply with exactly", events: textEvents("ready") },
      { match: "# Go deeper", events: textEvents(NARRATED_GO_DEEPER) },
    ]);
    const { app, ctx } = await createApp("tok", { agents: agents as unknown as never, autoPipeline: false });
    const id = `rv_nar${Math.random().toString(36).slice(2, 8)}`;
    try {
      seedDb(ctx, id);
      ctx.reviews.putSnapshot(id, seedSnapshot(id));
      await ctx.pipeline.fillGoDeeper(id, "g-flow", undefined, () => {});
      await waitFor(() => cardText(ctx, id) !== "[]");
      const stored = cardText(ctx, id);
      expect(stored).toContain("The boundary is the package root");
      expect(stored).not.toContain("Building your");
      expect(stored).not.toContain("Writing your");
      // The strip is local: still exactly one repair turn.
      const repairs = agents.prompts.filter((p) => p.text.includes("Your reply opened with narration"));
      expect(repairs.length).toBe(1);
    } finally {
      await app.close();
    }
  });

  it("go-deeper clean reply sends no repair turn", { timeout: 90000 }, async () => {
    const agents = new FakeAgentRunner([
      { match: "Your reply opened with narration", events: textEvents(CLEAN_GO_DEEPER) },
      { match: "reply with exactly", events: textEvents("ready") },
      { match: "# Go deeper", events: textEvents(CLEAN_GO_DEEPER) },
    ]);
    const { app, ctx } = await createApp("tok", { agents: agents as unknown as never, autoPipeline: false });
    const id = `rv_nar${Math.random().toString(36).slice(2, 8)}`;
    try {
      seedDb(ctx, id);
      ctx.reviews.putSnapshot(id, seedSnapshot(id));
      await ctx.pipeline.fillGoDeeper(id, "g-flow", undefined, () => {});
      await waitFor(() => cardText(ctx, id) !== "[]");
      expect(cardText(ctx, id)).toContain("The helper normalizes folds");
      expect(agents.prompts.filter((p) => p.text.includes("Your reply opened with narration")).length).toBe(0);
    } finally {
      await app.close();
    }
  });

  it("runInFork (slower) narrated reply gets one repair turn, then returns the clean card", { timeout: 90000 }, async () => {
    const narrated =
      `Digging into the fold pattern — checking spec coverage…\n\n` +
      `Old servers split headers across lines. [[diff:a-py:1-2]]\n\n` +
      `\`\`\`json\n{"slower": {"cardId": "problem"}}\n\`\`\`\n`;
    const clean =
      `Old servers split headers across lines. [[diff:a-py:1-2]]\n\n` +
      `\`\`\`json\n{"slower": {"cardId": "problem"}}\n\`\`\`\n`;
    const agents = new FakeAgentRunner([
      { match: "Your reply opened with narration", events: textEvents(clean) },
      { match: "reply with exactly", events: textEvents("ready") },
      { match: "# Help me understand", events: textEvents(narrated) },
    ]);
    const { app, ctx } = await createApp("tok", { agents: agents as unknown as never, autoPipeline: false });
    const id = `rv_nar${Math.random().toString(36).slice(2, 8)}`;
    try {
      seedDb(ctx, id);
      ctx.reviews.putSnapshot(id, seedSnapshot(id));
      const res = await ctx.pipeline.runInFork({
        reviewId: id,
        kind: "slower",
        template: "slower",
        variables: { card: "### The problem\n\nOld servers split headers.\n", terms: "", guide: "" },
        priority: JOB_PRIORITY.userRequested,
      });
      expect(res.repaired).toBe(true);
      const dumped = JSON.stringify(res.cards.flatMap((c) => c.blocks));
      expect(dumped).toContain("Old servers split headers across lines");
      expect(dumped).not.toContain("Digging into");
      expect(agents.prompts.filter((p) => p.text.includes("Your reply opened with narration")).length).toBe(1);
    } finally {
      await app.close();
    }
  });

  it("a narrated reply that declares itself degraded gets no repair turn but is still stripped (#441)", { timeout: 90000 }, async () => {
    const narrated =
      `Answering which consumer re-emits the fold — pulling the code to ground the fix.Found the layout — now fetching the hunks.A cookie jar can re-emit the raw value. [[diff:a-py:1-2]]\n\n` +
      `\`\`\`json\n{"slower": {"cardId": "problem"}, "degraded": "could not read one file"}\n\`\`\`\n`;
    const agents = new FakeAgentRunner([
      { match: "Your reply opened with narration", events: textEvents("SHOULD NOT BE ASKED") },
      { match: "reply with exactly", events: textEvents("ready") },
      { match: "# Help me understand", events: textEvents(narrated) },
    ]);
    const { app, ctx } = await createApp("tok", { agents: agents as unknown as never, autoPipeline: false });
    const id = `rv_nar${Math.random().toString(36).slice(2, 8)}`;
    try {
      seedDb(ctx, id);
      ctx.reviews.putSnapshot(id, seedSnapshot(id));
      const res = await ctx.pipeline.runInFork({
        reviewId: id,
        kind: "slower",
        template: "slower",
        variables: { card: "### The problem\n\nOld servers split headers.\n", terms: "", guide: "" },
        priority: JOB_PRIORITY.userRequested,
      });
      expect(res.repaired).toBe(false);
      const dumped = JSON.stringify(res.cards.flatMap((c) => c.blocks));
      expect(dumped).toContain("A cookie jar can re-emit the raw value");
      expect(dumped).not.toContain("Answering which");
      expect(dumped).not.toContain("now fetching");
      expect(agents.prompts.filter((p) => p.text.includes("Your reply opened with narration")).length).toBe(0);
    } finally {
      await app.close();
    }
  });
});

