/**
 * WS patch replay (issue #453): every `patch` event a client receives
 * during a streamed answer must apply in order to the final server
 * snapshot. Guards the batched/streaming mutates (usage batching, hunk
 * batching, partial gating, logTail trim): any op the client cannot
 * replay breaks this equality.
 */
import { describe, expect, it } from "vitest";
import type { AgentEvent, ReviewEvent, ReviewSnapshot, StatePatchOp } from "@unvibe/shared";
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

const READER = `## The problem

The problem paragraph.

## The central change

The central paragraph.

\`\`\`json
{"cardIds": ["problem", "central"]}
\`\`\`
`;

// Multi-paragraph answer: several blocks stream in, then the trailer.
const ANSWER_BODY = `First answer body about the fold.

Second answer body about ordering.

Third answer body with more detail.

\`\`\`json
{}
\`\`\`
`;

function chunked(text: string, n: number): AgentEvent[] {
  const events: AgentEvent[] = [];
  for (let i = 0; i < text.length; i += n) {
    events.push({ type: "text", delta: text.slice(i, i + n) });
  }
  events.push({
    type: "usage",
    inputTokens: 10,
    cachedReadTokens: 5,
    cachedWriteTokens: 0,
    outputTokens: 10,
  });
  events.push({ type: "done", stopReason: "end_turn" });
  return events;
}

async function waitFor(
  fn: () => boolean,
  timeoutMs = 30_000,
): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (fn()) return;
    if (Date.now() - start > timeoutMs) throw new Error("waitFor: timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** Minimal RFC 6902 applier mirroring the web client's patch semantics. */
function applyOps(doc: unknown, ops: StatePatchOp[]): unknown {
  const root = JSON.parse(JSON.stringify(doc)) as unknown;
  for (const op of ops) {
    const segments = op.path
      .split("/")
      .slice(1)
      .map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"));
    let node: unknown = root;
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i];
      if (Array.isArray(node)) node = node[Number(seg)];
      else node = (node as Record<string, unknown>)[seg];
    }
    const last = segments[segments.length - 1];
    if (Array.isArray(node)) {
      const idx = last === "-" ? node.length : Number(last);
      if (op.op === "remove") node.splice(idx, 1);
      else if (op.op === "add") node.splice(idx, 0, (op as { value: unknown }).value);
      else node[idx] = (op as { value: unknown }).value;
    } else {
      const obj = node as Record<string, unknown>;
      if (op.op === "remove") delete obj[last];
      else obj[last] = (op as { value: unknown }).value;
    }
  }
  return root;
}

describe("WS patch replay (#453)", () => {
  it("patches from a streamed multi-delta ask replay to the server snapshot", async () => {
    const agents = new FakeAgentRunner([
      { match: "reply with exactly", events: textEvents("ready") },
      { match: "# Reader task", events: textEvents(READER) },
      { match: "# Ask", events: chunked(ANSWER_BODY, 7) },
    ]);
    const { app, ctx } = await createApp("tok", { agents });
    try {
      const created = await app.inject({ method: "POST", url: "/api/reviews", headers: authed, payload: { repoId: "demo" } });
      expect(created.statusCode).toBe(201);
      const id = (created.json() as ReviewSnapshot).review.id;
      await waitFor(
        () => (ctx.reviews.getSnapshot(id)?.pages.find((p) => p.id === "root")?.cards.length ?? 0) > 0,
      );

      // Subscribe like a WS client, then stream the ask.
      const patches: Extract<ReviewEvent, { type: "patch" }>[] = [];
      const unsub = ctx.bus.subscribe(id, (event) => {
        if (event.type === "patch") patches.push(event);
      });
      const initial = JSON.parse(JSON.stringify(ctx.reviews.getSnapshot(id))) as ReviewSnapshot;
      try {
        const res = await app.inject({
          method: "POST",
          url: `/api/reviews/${id}/actions`,
          headers: authed,
          payload: {
            kind: "ask",
            quote: "central paragraph",
            anchor: { where: "block", blockId: "central#b1" },
            message: "How does this behave under load?",
          },
        });
        expect(res.statusCode).toBe(200);
        const annotationId = (res.json() as { annotationId: string }).annotationId;
        await waitFor(() => {
          const turn = ctx.reviews
            .getSnapshot(id)
            ?.annotations.find((a) => a.id === annotationId)?.replies?.[0];
          return !!turn && !turn.working && (turn.blocks?.length ?? 0) > 0;
        });
      } finally {
        unsub();
      }

      // The patches chain without gaps from the initial rev...
      expect(patches.length).toBeGreaterThan(0);
      let rev = initial.rev;
      let replayed: unknown = initial;
      for (const p of patches) {
        expect(p.baseRev).toBe(rev);
        replayed = applyOps(replayed, p.ops);
        (replayed as ReviewSnapshot).rev = p.headRev;
        rev = p.headRev;
      }
      // ...to exactly the server snapshot.
      const final = ctx.reviews.getSnapshot(id);
      expect(final).not.toBeNull();
      expect(rev).toBe(final!.rev);
      expect(replayed).toEqual(JSON.parse(JSON.stringify(final)));
    } finally {
      await app.close();
    }
  });
});
