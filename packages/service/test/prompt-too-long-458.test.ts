/**
 * Issue #458: a provider "Prompt is too long" never surfaces verbatim —
 * the job fails with a plain action message. Fake runner only.
 */
import { describe, expect, it } from "vitest";
import type { AgentEvent, ReviewSnapshot } from "@unvibe/shared";
import { isPromptTooLongError, promptTooLongMessage } from "../src/agent/acp/errors.js";
import { FakeAgentRunner } from "../src/agent/fake.js";
import { createApp } from "../src/server.js";

const authed = { authorization: "Bearer tok" };

function textEvents(text: string): AgentEvent[] {
  return [
    { type: "text", delta: text },
    { type: "usage", inputTokens: 10, cachedReadTokens: 5, cachedWriteTokens: 0, outputTokens: 10 },
    { type: "done", stopReason: "end_turn" },
  ];
}

const MINIMAL_READER = `## The problem\n\nThe problem paragraph.\n\n## The central change\n\nThe central paragraph.\n\n\`\`\`json\n{"cardIds": ["problem", "central"]}\n\`\`\`\n`;

describe("prompt-too-long mapping (#458)", () => {
  it("recognises the provider wording", () => {
    expect(
      isPromptTooLongError(
        "Prompt is too long · the request is ~1473532 tokens (limit 1000000) but this conversation is only ~773861 tokens",
      ),
    ).toBe(true);
    expect(isPromptTooLongError("Internal error: Prompt is too large")).toBe(true);
    expect(isPromptTooLongError("rate limited, try again")).toBe(false);
  });

  it("maps to a plain job error naming the fix", () => {
    const msg = promptTooLongMessage("claude-opus-5-5");
    expect(msg).toContain("too long");
    expect(msg).toContain("Start a new thread");
    expect(msg).toContain("Prompt size limit");
  });

  it("an ask turn that hits it fails with the plain message, not the provider text", async () => {
    const agents = new FakeAgentRunner([
      { match: "reply with exactly", events: textEvents("ready") },
      { match: "# Reader task", events: textEvents(MINIMAL_READER) },
      {
        match: "# Ask",
        events: [
          {
            type: "error",
            message:
              "Prompt is too long · the request is ~1473532 tokens (limit 1000000) but this conversation is only ~773861 tokens",
            retryable: false,
          } satisfies AgentEvent,
        ],
      },
    ]);
    const { app, ctx } = await createApp("tok", { agents });
    try {
      const created = await app.inject({
        method: "POST",
        url: "/api/reviews",
        headers: authed,
        payload: { repoId: "demo" },
      } as never);
      expect(created.statusCode).toBe(201);
      const id = (created.json() as ReviewSnapshot).review.id;
      const start = Date.now();
      while (!ctx.reviews.getSnapshot(id)?.pages.find((p) => p.id === "root")?.cards.length) {
        if (Date.now() - start > 60000) throw new Error("guide never built");
        await new Promise((r) => setTimeout(r, 50));
      }
      const res = await app.inject({
        method: "POST",
        url: `/api/reviews/${id}/actions`,
        headers: authed,
        payload: { kind: "ask", quote: "raw CRLF", anchor: { where: "block", blockId: "b1" }, message: "Why?" },
      } as never);
      expect(res.statusCode).toBe(200);
      const jobId = (res.json() as { jobId: string }).jobId;
      const annotationId = (res.json() as { annotationId: string }).annotationId;
      const t0 = Date.now();
      for (;;) {
        const j = ctx.jobs.get(jobId);
        if (j && (j.state === "done" || j.state === "error" || j.state === "cancelled")) break;
        if (Date.now() - t0 > 60000) throw new Error("job never settled");
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(ctx.jobs.get(jobId)?.state).toBe("error");
      const ann = ctx.reviews.getSnapshot(id)!.annotations.find((a) => a.id === annotationId)!;
      expect(ann.error ?? "").toContain("Start a new thread");
      expect(ann.error ?? "").not.toContain("1473532");
    } finally {
      await app.close();
    }
  });
});
