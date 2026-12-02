/**
 * Critic repair-then-degrade (issue #440).
 *
 * A live model's critic reply ended with a trailing JSON block that
 * didn't parse; the critic job errored, and the review got no findings
 * and no note. The critic gets the #433 treatment: a broken or
 * wrong-shaped trailing block gets ONE repair turn in the same session,
 * naming the expected findings shape and the parse error (combined with
 * the citation half and #434's narration guard when they also apply —
 * still one turn total). A still-broken repair stores nothing and ends
 * the job degraded with a clear note — never errored, never failing the
 * review. A clean reply takes no repair turn. Fake runner only.
 */
import { describe, expect, it } from "vitest";
import type { AgentEvent, Job, ReviewSnapshot } from "@unvibe/shared";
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

async function waitFor(check: () => boolean, timeoutMs = 60000, intervalMs = 50): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (check()) return;
    if (Date.now() - start > timeoutMs) throw new Error("waitFor: timed out");
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

/** Marker of the #433/#440 trailing-shape repair turn (fake scripts match it). */
const SHAPE_REPAIR_MARK = "trailing JSON block in your previous reply did not parse";

const PROBLEM = `## The problem\n\nThe change reworks how headers unfold.\n`;
const CENTRAL = `## The central idea\n\nUnfold every fold right after parsing, before anything reads the headers.\n`;
const DECISIONS = `## Decisions and questions\n\n**Decisions**\n- **Normalise in getresponse.** Chosen over cleaning the copy.\n`;
const FULL_DATA = `{"pendingCards":[{"id":"g-a","label":"A direction","why":"why a"},{"id":"g-b","label":"B direction","why":"why b"},{"id":"g-c","label":"C direction","why":"why c"}]}`;
const COMPLETE_READER = `${PROBLEM}\n${CENTRAL}\n${DECISIONS}\n\`\`\`json\n${FULL_DATA}\n\`\`\`\n`;

const EVIDENCE = `## Evidence\n\nThe fold regex misses the space left by an earlier fold.\n`;
const ASSESSMENT = `## Assessment\n\nWorth a test for adjacent folds.\n`;

function arrayTail(body: string): string {
  return `${body}\n\n\`\`\`json\n["not", "an", "object"]\n\`\`\`\n`;
}

/** Broken critic first turn: usable Evidence/Assessment cards, array where the findings object belongs. */
const BROKEN_CRITIC = arrayTail(`${EVIDENCE}\n${ASSESSMENT}`);

/** Valid critic reply carrying one finding. */
const FIXED_CRITIC =
  `${EVIDENCE}\n${ASSESSMENT}\n` +
  `\`\`\`json\n{"findings": [{"title": "Adjacent folds yield two spaces", "confidence": "high", "summary": "The lookbehind keeps a space left by an earlier fold.", "cardIds": ["ev-1", "as-1"]}]}\n\`\`\`\n`;

/** One reply, three problems: leading work narration, two unverifiable citations, and an array trailer. */
const NARRATED_BROKEN_CRITIC =
  `Digging into the fold pattern — checking spec coverage…\n\n` +
  `## Evidence\n\nSuspicious lines here [[diff:no-such-file:1-2]] and there [[diff:no-such-file:3-4]].\n\n` +
  `## Assessment\n\nNeeds a look.\n\n` +
  `\`\`\`json\n["still", "an", "array"]\n\`\`\`\n`;

async function openWith(scripts: { match: string; events: AgentEvent[] }[]) {
  const agents = new FakeAgentRunner(scripts);
  const { app, ctx } = await createApp("tok", { agents });
  const created = await app.inject({
    method: "POST",
    url: "/api/reviews",
    headers: authed,
    payload: { repoId: "demo" },
  } as never);
  expect(created.statusCode).toBe(201);
  const id = (created.json() as ReviewSnapshot).review.id;
  await waitFor(() => {
    const snap = ctx.reviews.getSnapshot(id);
    return !!snap?.pages.find((p) => p.id === "root")?.cards.find((c) => c.id === "problem");
  });
  await waitFor(() => {
    const jobs = ctx.jobs.listByReview(id).filter((j: Job) => j.kind === "reader");
    return jobs.length > 0 && ["done", "error", "cancelled"].includes(jobs[jobs.length - 1].state);
  });
  return { agents, app, ctx, id };
}

async function waitCriticDone(ctx: {
  jobs: { listByReview(id: string): Job[]; get(id: string): Job | undefined };
}, id: string): Promise<Job> {
  let job: Job | undefined;
  await waitFor(() => {
    const jobs = ctx.jobs.listByReview(id).filter((j) => j.kind === "critic");
    job = jobs[jobs.length - 1];
    return job !== undefined && ["done", "error", "cancelled"].includes(job.state);
  });
  return ctx.jobs.get(job!.id)!;
}

function shapeRepairs(agents: FakeAgentRunner): string[] {
  return agents.prompts.filter((p) => p.text.includes(SHAPE_REPAIR_MARK)).map((p) => p.text);
}

function findingPages(ctx: { reviews: { getSnapshot(id: string): ReviewSnapshot | null } }, id: string) {
  return ctx.reviews.getSnapshot(id)!.pages.filter((p) => p.kind === "finding");
}

describe("critic repair-then-degrade (#440)", () => {
  it("broken block → one repair turn → findings stored; no degraded reason", { timeout: 120000 }, async () => {
    const { agents, app, ctx, id } = await openWith([
      { match: SHAPE_REPAIR_MARK, events: textEvents(FIXED_CRITIC) },
      { match: "reply with exactly", events: textEvents("ready") },
      { match: "# Reader task", events: textEvents(COMPLETE_READER) },
      { match: "# Critic task", events: textEvents(BROKEN_CRITIC) },
    ]);
    try {
      const job = await waitCriticDone(ctx, id);
      expect(job.state).toBe("done");
      expect(job.degradedReason).toBeUndefined();
      // Exactly one repair turn, naming the expected findings shape and
      // the parse failure — an object, never an array.
      const repairs = shapeRepairs(agents);
      expect(repairs).toHaveLength(1);
      expect(repairs[0]).toContain("not-object: trailing JSON block must be an object");
      expect(repairs[0]).toContain('"findings"');
      expect(repairs[0]).toContain("End with one trailing json OBJECT shaped");
      expect(repairs[0]).toContain("not an array");
      expect(job.promptSnapshot).toContain("--- repair turn ---");
      // The repaired findings land as a finding page.
      const findings = findingPages(ctx, id);
      expect(findings).toHaveLength(1);
      expect(findings[0].title).toBe("Adjacent folds yield two spaces");
    } finally {
      await app.close();
    }
  });

  it("still-broken repair → job degraded with the note, review not failed, guide stands", { timeout: 120000 }, async () => {
    const { agents, app, ctx, id } = await openWith([
      { match: SHAPE_REPAIR_MARK, events: textEvents(BROKEN_CRITIC) },
      { match: "reply with exactly", events: textEvents("ready") },
      { match: "# Reader task", events: textEvents(COMPLETE_READER) },
      { match: "# Critic task", events: textEvents(BROKEN_CRITIC) },
    ]);
    try {
      const job = await waitCriticDone(ctx, id);
      // Degraded, not errored.
      expect(job.state).toBe("done");
      expect(job.degradedReason).toBe(
        "The critic reply's trailing data block did not parse and the repair reply did not parse either, so no findings were stored.",
      );
      expect(shapeRepairs(agents)).toHaveLength(1);
      // No findings were produced — and the guide stands.
      expect(findingPages(ctx, id)).toHaveLength(0);
      const root = ctx.reviews.getSnapshot(id)!.pages.find((p) => p.id === "root")!;
      expect(root.cards.map((c) => c.id)).toEqual(expect.arrayContaining(["problem", "central"]));
      // The review is not failed: the critic stage is done (not error),
      // and no job errored.
      expect(ctx.reviews.getSnapshot(id)!.pipeline!.stages.critic).toBe("done");
      expect(ctx.reviews.getSnapshot(id)!.pipeline!.errors?.critic).toBeUndefined();
      expect(ctx.jobs.listByReview(id).filter((j) => j.state === "error")).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it("clean reply → no repair turn, findings stored", { timeout: 120000 }, async () => {
    const { agents, app, ctx, id } = await openWith([
      { match: "reply with exactly", events: textEvents("ready") },
      { match: "# Reader task", events: textEvents(COMPLETE_READER) },
      { match: "# Critic task", events: textEvents(FIXED_CRITIC) },
    ]);
    try {
      const job = await waitCriticDone(ctx, id);
      expect(job.state).toBe("done");
      expect(job.degradedReason).toBeUndefined();
      expect(shapeRepairs(agents)).toHaveLength(0);
      expect(job.promptSnapshot).not.toContain("--- repair turn ---");
      const findings = findingPages(ctx, id);
      expect(findings).toHaveLength(1);
      expect(findings[0].title).toBe("Adjacent folds yield two spaces");
    } finally {
      await app.close();
    }
  });

  it("broken block plus bad citations plus narration takes exactly one combined repair turn", { timeout: 120000 }, async () => {
    const { agents, app, ctx, id } = await openWith([
      { match: SHAPE_REPAIR_MARK, events: textEvents(FIXED_CRITIC) },
      { match: "reply with exactly", events: textEvents("ready") },
      { match: "# Reader task", events: textEvents(COMPLETE_READER) },
      { match: "# Critic task", events: textEvents(NARRATED_BROKEN_CRITIC) },
    ]);
    try {
      const job = await waitCriticDone(ctx, id);
      expect(job.state).toBe("done");
      expect(job.degradedReason).toBeUndefined();
      // Still one turn, naming every problem.
      const repairs = shapeRepairs(agents);
      expect(repairs).toHaveLength(1);
      expect(repairs[0]).toContain("End with one trailing json OBJECT shaped");
      expect(repairs[0]).toContain("Some citations in your previous reply could not be verified");
      expect(repairs[0]).toContain("Your reply opened with narration");
      expect(
        agents.prompts.filter((p) => p.text.includes("Your reply opened with narration")),
      ).toHaveLength(1);
      const findings = findingPages(ctx, id);
      expect(findings).toHaveLength(1);
      expect(findings[0].title).toBe("Adjacent folds yield two spaces");
    } finally {
      await app.close();
    }
  });
});
