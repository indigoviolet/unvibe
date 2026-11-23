/**
 * Issue #435 end to end over HTTP with scripted fakes (no real agents):
 * - a findings reply carrying raw `[[…]]` tokens in its `##` titles
 *   stores clean card titles;
 * - a concept reply with several `##` sections flattens into one card
 *   with unique block IDs (first occurrence stable, later ones `-cN`).
 */
import { beforeEach, describe, expect, it } from "vitest";
import type { AgentEvent, Block, ReviewSnapshot } from "@unvibe/shared";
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

const MINIMAL_READER = `## The problem

The problem paragraph.

## The central change

The central paragraph.

\`\`\`json
{"cardIds": ["problem", "central"]}
\`\`\`
`;

// Card titles carry raw link tokens (the #432 re-record defect): the
// Assessment card keeps the issue's exact shape, the Evidence card a
// labeled token. No meta titles, so stored titles come from the `##`
// lines through parseCards.
const CRITIC_WITH_TOKEN_TITLES = `## Evidence [[concept:fold|folding]]

The description claims one thing, the code does another.

## Assessment [[card:f1-assessment]]

Folded headers are mishandled.

\`\`\`json
{"findings": [{"id": "f1", "confidence": "high", "summary": "s", "cardIds": ["f1-ev", "f1-as"]}]}
\`\`\`
`;

// Three `##` sections: per-card `b1, b2, …` numbering repeats when
// flattened into the single concept card (b1,b2,b1,b2,b1). The trailer
// title carries a token too (JSON-title path).
const CONCEPT_MULTI_SECTION = `## What it is

First aspect of the idea.

Second aspect of the idea.

## Why it matters

The risk it explains.

The alternative that was not taken.

## Example

A concrete trace.

\`\`\`json
{"title": "Folding [[concept:folding]] done right"}
\`\`\`
`;

function fakeWith(scripts: { match: string; events: AgentEvent[] }[]): FakeAgentRunner {
  return new FakeAgentRunner([
    { match: "reply with exactly", events: textEvents("ready") },
    { match: "# Reader task", events: textEvents(MINIMAL_READER) },
    ...scripts,
  ]);
}

async function createDemoReview(app: {
  inject: (o: never) => Promise<{ statusCode: number; json: () => unknown }>;
}): Promise<string> {
  const created = await app.inject({
    method: "POST",
    url: "/api/reviews",
    headers: authed,
    payload: { repoId: "demo" },
  } as never);
  expect(created.statusCode).toBe(201);
  return (created.json() as ReviewSnapshot).review.id;
}

async function waitFor(check: () => boolean, timeoutMs = 30000, intervalMs = 50): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (check()) return;
    if (Date.now() - start > timeoutMs) throw new Error("waitFor: timed out");
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

async function waitForJob(
  ctx: { jobs: { get: (id: string) => { state: string } | undefined } },
  jobId: string,
  timeoutMs = 30000,
): Promise<string> {
  let state = "";
  await waitFor(() => {
    const j = ctx.jobs.get(jobId);
    if (!j) return false;
    state = j.state;
    return state === "done" || state === "error" || state === "cancelled";
  }, timeoutMs);
  return state;
}

function titles(blocks: Block[]): string[] {
  return blocks.map((b) => b.id);
}

describe("issue #435 through the pipeline (scripted fakes)", () => {
  beforeEach(() => {
    process.env.UNVIBE_REPO_ROOTS = "";
  });

  it("findings card titles never store link syntax", { timeout: 90000 }, async () => {
    const agents = fakeWith([{ match: "# Critic task", events: textEvents(CRITIC_WITH_TOKEN_TITLES) }]);
    const { app, ctx } = await createApp("tok", { agents });
    try {
      const id = await createDemoReview(app);
      await waitFor(() => !!ctx.reviews.getSnapshot(id)?.pages.find((p) => p.id === "f1"));
      const page = ctx.reviews.getSnapshot(id)!.pages.find((p) => p.id === "f1")!;
      expect(page.cards.map((c) => c.title)).toEqual(["Evidence folding", "Assessment"]);
      for (const card of page.cards) {
        expect(card.title).not.toContain("[[");
      }
    } finally {
      await app.close();
    }
  });

  it("concept fills renumber duplicate block ids deterministically", { timeout: 90000 }, async () => {
    const agents = fakeWith([{ match: "# Concept page", events: textEvents(CONCEPT_MULTI_SECTION) }]);
    const { app, ctx } = await createApp("tok", { agents });
    try {
      const id = await createDemoReview(app);
      await waitFor(() => !!ctx.reviews.getSnapshot(id)?.pages.find((p) => p.id === "root")?.cards.length);
      const res = await app.inject({
        method: "POST",
        url: `/api/reviews/${id}/actions`,
        headers: authed,
        payload: { kind: "concept", slug: "folding" },
      } as never);
      expect(res.statusCode).toBe(200);
      const jobId = (res.json() as { jobId?: string }).jobId;
      if (jobId) expect(await waitForJob(ctx, jobId)).toBe("done");
      await waitFor(
        () => (ctx.reviews.getSnapshot(id)?.pages.find((p) => p.id === "c-folding")?.cards[0]?.blocks.length ?? 0) > 0,
      );
      const page = ctx.reviews.getSnapshot(id)!.pages.find((p) => p.id === "c-folding")!;
      // The JSON trailer title is stripped like every other title path.
      expect(page.title).toBe("Folding done right");
      expect(titles(page.cards[0].blocks)).toEqual(["b1", "b2", "b1-c2", "b2-c2", "b1-c3"]);
      expect(new Set(titles(page.cards[0].blocks)).size).toBe(page.cards[0].blocks.length);
    } finally {
      await app.close();
    }
  });
});
