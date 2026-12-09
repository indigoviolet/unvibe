/**
 * Issue #458: pre-fork/resume budget paths against the real service with
 * the fake runner — over budget forks a fresh base / fresh compact fork,
 * under budget resumes. No real agents, no network beyond loopback.
 */
import { describe, expect, it } from "vitest";
import type { AgentEvent, ReviewSnapshot } from "@unvibe/shared";
import { CONTEXT_HEADROOM_TOKENS, CONTEXT_WINDOW_TOKENS } from "@unvibe/shared";
import { FakeAgentRunner } from "../src/agent/fake.js";
import { createApp } from "../src/server.js";

const authed = { authorization: "Bearer tok" };
const BUDGET = CONTEXT_WINDOW_TOKENS - CONTEXT_HEADROOM_TOKENS;

function textEvents(text: string): AgentEvent[] {
  return [
    { type: "text", delta: text },
    { type: "usage", inputTokens: 10, cachedReadTokens: 5, cachedWriteTokens: 0, outputTokens: 10 },
    { type: "done", stopReason: "end_turn" },
  ];
}

const MINIMAL_READER = `## The problem\n\nThe problem paragraph.\n\n## The central change\n\nThe central paragraph.\n\n\`\`\`json\n{"cardIds": ["problem", "central"]}\n\`\`\`\n`;

const ASK_REPLY = `It retries with backoff.

\`\`\`json\n{}\n\`\`\`\n`;

function fake(): FakeAgentRunner {
  return new FakeAgentRunner([
    { match: "reply with exactly", events: textEvents("ready") },
    { match: "# Reader task", events: textEvents(MINIMAL_READER) },
    { match: "# Ask", events: textEvents(ASK_REPLY) },
  ]);
}

async function boot(): Promise<{ app: Awaited<ReturnType<typeof createApp>>["app"]; ctx: Awaited<ReturnType<typeof createApp>>["ctx"]; agents: FakeAgentRunner; id: string }> {
  const agents = fake();
  const { app, ctx } = await createApp("tok", { agents });
  const created = await app.inject({ method: "POST", url: "/api/reviews", headers: authed, payload: { repoId: "demo" } } as never);
  expect(created.statusCode).toBe(201);
  const id = (created.json() as ReviewSnapshot).review.id;
  const start = Date.now();
  while (!ctx.reviews.getSnapshot(id)?.pages.find((p) => p.id === "root")?.cards.length) {
    if (Date.now() - start > 60000) throw new Error("guide never built");
    await new Promise((r) => setTimeout(r, 50));
  }
  return { app, ctx, agents, id };
}

async function postAction(app: never, id: string, body: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await app.inject({ method: "POST", url: `/api/reviews/${id}/actions`, headers: authed, payload: body } as never);
  return { status: res.statusCode, json: (res.json() ?? {}) as Record<string, unknown> };
}

async function waitJob(ctx: { jobs: { get: (id: string) => { state: string } | undefined } }, jobId: string): Promise<string> {
  let state = "";
  const t0 = Date.now();
  for (;;) {
    const j = ctx.jobs.get(jobId);
    if (j) {
      state = j.state;
      if (state === "done" || state === "error" || state === "cancelled") break;
    }
    if (Date.now() - t0 > 60000) throw new Error("job never settled");
    await new Promise((r) => setTimeout(r, 50));
  }
  return state;
}

async function quiesce(ctx: { jobs: { listByReview: (id: string) => { state: string }[] } }, id: string): Promise<void> {
  const t0 = Date.now();
  for (;;) {
    const busy = ctx.jobs.listByReview(id).some((j) => j.state !== "done" && j.state !== "error" && j.state !== "cancelled");
    if (!busy) return;
    if (Date.now() - t0 > 60000) throw new Error("pipeline never quiesced");
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** Base-session starts (L0 system prompt): reader + base builds, not forks or small jobs. */
function l0Starts(agents: FakeAgentRunner): number {
  return agents.starts.filter((s) => s.systemPrompt.startsWith("# Unvibe instructions")).length;
}

describe("budget paths (#458)", () => {
  it("an over-budget base rebuilds fresh before the fork", { timeout: 120000 }, async () => {
    const { app, ctx, agents, id } = await boot();
    try {
      await quiesce(ctx, id);
      const keys = ctx.sessions.baseKeys().filter((k) => k.startsWith(`${id}|`));
      expect(keys).toHaveLength(1);
      const l0Before = l0Starts(agents);
      // Grow the live base past the usable window (est, manager-side).
      await ctx.sessions.appendLogBatch(keys[0], { seq: 1, text: `growth ${"x".repeat(4 * (BUDGET + 50_000))}` });
      const res = await postAction(app as never, id, {
        kind: "ask",
        quote: "raw CRLF",
        anchor: { where: "block", blockId: "b1" },
        message: "Why?",
      });
      expect(res.status).toBe(200);
      expect(await waitJob(ctx, res.json.jobId as string)).toBe("done");
      // A fresh base session started (the fork did not inherit the grown one).
      expect(l0Starts(agents)).toBeGreaterThan(l0Before);
      expect(ctx.sessions.baseInfo(keys[0])?.live).toBe(true);
    } finally {
      await app.close();
    }
  });

  it("a small base forks without rebuilding", { timeout: 120000 }, async () => {
    const { app, ctx, agents, id } = await boot();
    try {
      await quiesce(ctx, id);
      const l0Before = l0Starts(agents);
      const res = await postAction(app as never, id, {
        kind: "ask",
        quote: "raw CRLF",
        anchor: { where: "block", blockId: "b1" },
        message: "Why?",
      });
      expect(res.status).toBe(200);
      expect(await waitJob(ctx, res.json.jobId as string)).toBe("done");
      expect(l0Starts(agents)).toBe(l0Before);
    } finally {
      await app.close();
    }
  });

  it("an over-budget thread replays compactly on a fresh fork instead of resuming", { timeout: 120000 }, async () => {
    const { app, ctx, agents, id } = await boot();
    try {
      const first = await postAction(app as never, id, {
        kind: "ask",
        quote: "raw CRLF",
        anchor: { where: "block", blockId: "b1" },
        message: "First?",
      });
      expect(first.status).toBe(200);
      expect(await waitJob(ctx, first.json.jobId as string)).toBe("done");
      const annotationId = first.json.annotationId as string;
      const firstSession = (ctx.jobs.get(first.json.jobId as string) as unknown as { sessionId: string }).sessionId;
      expect(firstSession).toBeTruthy();
      // The thread session reports a window-sized history now.
      ctx.sessions.noteTurn(firstSession, 10, 10, 10, BUDGET + 1_000);
      const promptsBefore = agents.prompts.length;
      const second = await postAction(app as never, id, { kind: "reply", annotationId, message: "And then?" });
      expect(second.status).toBe(200);
      expect(await waitJob(ctx, second.json.jobId as string)).toBe("done");
      const newPrompts = agents.prompts.slice(promptsBefore);
      // Fresh fork: the full first-turn prompt (with the compact
      // transcript), not the short follow-up.
      expect(newPrompts.some((p) => p.text.includes("# Ask follow-up"))).toBe(false);
      expect(newPrompts.some((p) => p.text.includes("# Ask"))).toBe(true);
      const secondSession = (ctx.jobs.get(second.json.jobId as string) as unknown as { sessionId: string }).sessionId;
      expect(secondSession).not.toBe(firstSession);
    } finally {
      await app.close();
    }
  });

  it("a thread under budget resumes its session", { timeout: 120000 }, async () => {
    const { app, ctx, agents, id } = await boot();
    try {
      const first = await postAction(app as never, id, {
        kind: "ask",
        quote: "raw CRLF",
        anchor: { where: "block", blockId: "b1" },
        message: "First?",
      });
      expect(first.status).toBe(200);
      expect(await waitJob(ctx, first.json.jobId as string)).toBe("done");
      const annotationId = first.json.annotationId as string;
      const firstSession = (ctx.jobs.get(first.json.jobId as string) as unknown as { sessionId: string }).sessionId;
      const promptsBefore = agents.prompts.length;
      const second = await postAction(app as never, id, { kind: "reply", annotationId, message: "And then?" });
      expect(second.status).toBe(200);
      expect(await waitJob(ctx, second.json.jobId as string)).toBe("done");
      const newPrompts = agents.prompts.slice(promptsBefore);
      expect(newPrompts.some((p) => p.text.includes("# Ask follow-up"))).toBe(true);
      const secondSession = (ctx.jobs.get(second.json.jobId as string) as unknown as { sessionId: string }).sessionId;
      expect(secondSession).toBe(firstSession);
    } finally {
      await app.close();
    }
  });

  it("growth past the appended threshold rebuilds in production, once", { timeout: 120000 }, async () => {
    const { app, ctx, agents, id } = await boot();
    try {
      await quiesce(ctx, id);
      // Seed a long shared log (no contributions, so no consolidation
      // job): the next turn's growth step appends ~14k estimated tokens.
      await ctx.reviews.mutate(id, (draft) => {
        for (let i = 0; i < 160; i++) {
          draft.logTail.push({
            seq: i + 1,
            kind: "contribution",
            payload: {
              contributionId: `ct-seed-${i}`,
              items: [{ kind: "fact", text: `seeded fact ${i}: ${"analysis notes on the change set. ".repeat(8)}` }],
            },
            scope: { scope: "global" },
          });
        }
      });
      const l0Before = l0Starts(agents);
      const res = await postAction(app as never, id, {
        kind: "ask",
        quote: "raw CRLF",
        anchor: { where: "block", blockId: "b1" },
        message: "Why?",
      });
      expect(res.status).toBe(200);
      expect(await waitJob(ctx, res.json.jobId as string)).toBe("done");
      // The growth step tripped the appended-tokens trigger and swapped
      // the base in place (one fresh uncached base).
      const stats = ctx.sharedctx!.statsForReview(id);
      expect(stats.some((s) => (s.lastRebuildReason ?? "").includes("appended-tokens"))).toBe(true);
      expect(l0Starts(agents)).toBe(l0Before + 1);
      // A second turn grows nothing new (cursor carried) and rebuilds
      // nothing further.
      const res2 = await postAction(app as never, id, {
        kind: "ask",
        quote: "other text",
        anchor: { where: "block", blockId: "b1" },
        message: "Why else?",
      });
      expect(res2.status).toBe(200);
      expect(await waitJob(ctx, res2.json.jobId as string)).toBe("done");
      expect(l0Starts(agents)).toBe(l0Before + 1);
    } finally {
      await app.close();
    }
  });
});
