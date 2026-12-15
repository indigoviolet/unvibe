/**
 * #433: a live model answered the Examples action with a trailing JSON
 * ARRAY where the parser requires an object, and the job errored and
 * aborted.
 *
 * Every on-demand reply parser with the same weakness routes a
 * wrong-shaped trailing block (an array where an object is required, an
 * unparseable block) through the existing repair turn in the same
 * session, naming the expected shape. A still-bad repair keeps the
 * usable text and degrades the job with a clear message — never an
 * abort. Clean replies take no repair turn. Fake runner only.
 *
 * Covered here: examples, go-deeper (generate), slower (the +terms path
 * shares the slower template and variables, so one slower suite covers
 * both), concept page, diagram, explain/ask conversation replies,
 * persona.
 */
import { describe, expect, it } from "vitest";
import type { AgentEvent, Job, ReviewSnapshot, Session } from "@unvibe/shared";
import { PERSONA_COLORS, type Persona } from "@unvibe/shared";
import { FakeAgentRunner, type FakeScript } from "../src/agent/fake.js";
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

/** Marker of the #433 trailing-shape repair turn (fake scripts match it). */
const SHAPE_REPAIR_MARK = "trailing JSON block in your previous reply did not parse";

const READER_433 = `## The problem

The problem paragraph with context.

## The central change

The central paragraph with context.

## Notes

Some notes paragraph.

\`\`\`json
{"cardIds": ["problem", "central", "extra"], "pendingCards": [{"id": "g-flow", "label": "Flow", "why": "why one"}, {"id": "g-flow-2", "label": "Flow two", "why": "why two"}, {"id": "g-flow-3", "label": "Flow three", "why": "why three"}]}
\`\`\`
`;

/**
 * Stateful fake: `addFirstTurn` queues a one-shot first-turn reply for
 * the next prompt containing `match` (background prompts never match, so
 * the queue survives until the action's own turn); each trailing-shape
 * repair turn consumes one queued reply.
 */
class ShapeFake extends FakeAgentRunner {
  private owned: FakeScript[];
  repairQueue: AgentEvent[][] = [];
  private oneshots: FakeScript[] = [];
  constructor(scripts: FakeScript[]) {
    super(scripts);
    this.owned = scripts;
  }
  addFirstTurn(match: string, text: string): void {
    this.oneshots.push({ match, events: textEvents(text) });
  }
  override async *prompt(
    session: Session,
    text: string,
    signal?: AbortSignal,
  ): AsyncIterable<AgentEvent> {
    this.prompts.push({ sessionId: session.id, text });
    void signal;
    if (text.includes(SHAPE_REPAIR_MARK)) {
      const events = this.repairQueue.shift();
      if (!events) throw new Error("unexpected trailing-shape repair turn (queue empty)");
      for (const e of events) yield e;
      return;
    }
    const one = this.oneshots.findIndex((s) => text.includes(s.match));
    if (one >= 0) {
      const [script] = this.oneshots.splice(one, 1);
      for (const e of script!.events) yield e;
      return;
    }
    const script = this.owned.find((s) => text.includes(s.match));
    const events = script?.events ?? [{ type: "done", stopReason: "end_turn" } satisfies AgentEvent];
    for (const e of events) yield e;
  }
}

function arrayTail(body: string): string {
  return `${body}\n\n\`\`\`json\n["not", "an", "object"]\n\`\`\`\n`;
}

async function openShapeReview(agents: ShapeFake) {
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
    return !!snap?.pages.find((p) => p.id === "root")?.cards.find((c) => c.id === "reader-2");
  });
  await waitFor(() => {
    const jobs = ctx.jobs.listByReview(id).filter((j: Job) => j.kind === "reader");
    return jobs.length > 0 && ["done", "error", "cancelled"].includes(jobs[jobs.length - 1].state);
  });
  return { app, ctx, id };
}

async function postAction(
  app: { inject: (o: never) => Promise<{ statusCode: number; json: () => unknown }> },
  id: string,
  body: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await app.inject({
    method: "POST",
    url: `/api/reviews/${id}/actions`,
    headers: authed,
    payload: body,
  } as never);
  return { status: res.statusCode, json: (res.json() ?? {}) as Record<string, unknown> };
}

async function waitForJob(
  ctx: { jobs: { get: (id: string) => { state: string } | undefined } },
  jobId: string,
  timeoutMs = 60000,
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

function shapeRepairs(agents: ShapeFake): string[] {
  return agents.prompts.filter((p) => p.text.includes(SHAPE_REPAIR_MARK)).map((p) => p.text);
}

function rootCard(ctx: { reviews: { getSnapshot(id: string): ReviewSnapshot | null } }, id: string, cardId: string) {
  return ctx.reviews
    .getSnapshot(id)!
    .pages.find((p) => p.id === "root")!
    .cards.find((c) => c.id === cardId)!;
}

function baseFake(): ShapeFake {
  return new ShapeFake([
    { match: "reply with exactly", events: textEvents("ready") },
    { match: "# Reader task", events: textEvents(READER_433) },
  ]);
}

describe("trailing shape repair (#433)", () => {
  it("examples: array tail → one repair turn → stored examples; bad repair → degraded, never aborted; clean → no repair", { timeout: 180000 }, async () => {
    const agents = baseFake();
    const { app, ctx, id } = await openShapeReview(agents);
    try {
      // Array tail: one repair turn names the object shape, result stored.
      agents.addFirstTurn("# Examples", arrayTail("::: example\nFirst usable example.\n:::\n"));
      agents.repairQueue.push(textEvents("::: example\nRepaired example.\n:::\n\n```json\n{}\n```\n"));
      const res = await postAction(app, id, { kind: "examples", cardId: "problem" });
      expect(res.status).toBe(200);
      expect(await waitForJob(ctx, res.json.jobId as string)).toBe("done");
      await waitFor(() =>
        rootCard(ctx, id, "problem").blocks.some((b) => b.type === "aside" && b.kind === "Example"),
      );
      const repairs = shapeRepairs(agents);
      expect(repairs).toHaveLength(1);
      expect(repairs[0]).toContain("not-object: trailing JSON block must be an object");
      expect(repairs[0]).toContain("End with one trailing json OBJECT shaped");
      expect(repairs[0]).toContain("not an array");
      const stored = rootCard(ctx, id, "problem").blocks.filter((b) => b.type === "aside" && b.kind === "Example");
      expect(stored).toHaveLength(1);
      expect(ctx.jobs.get(res.json.jobId as string)?.degradedReason ?? null).toBeNull();

      // Clean reply: no repair turn.
      agents.addFirstTurn("# Examples", "::: example\nClean example.\n:::\n\n```json\n{}\n```\n");
      const clean = await postAction(app, id, { kind: "examples", cardId: "central" });
      expect(clean.status).toBe(200);
      expect(await waitForJob(ctx, clean.json.jobId as string)).toBe("done");
      await waitFor(() =>
        rootCard(ctx, id, "central").blocks.some((b) => b.type === "aside" && b.kind === "Example"),
      );
      expect(shapeRepairs(agents)).toHaveLength(1);
      expect(
        rootCard(ctx, id, "central").blocks.filter((b) => b.type === "aside" && b.kind === "Example").length,
      ).toBeGreaterThan(0);

      // Repair still bad: usable text kept, job degraded with a clear
      // message — never aborted.
      agents.addFirstTurn("# Examples", arrayTail("::: example\nDoomed example.\n:::\n"));
      agents.repairQueue.push(textEvents(arrayTail("::: example\nStill doomed.\n:::\n")));
      const bad = await postAction(app, id, { kind: "examples", cardId: "reader-2" });
      expect(bad.status).toBe(200);
      expect(await waitForJob(ctx, bad.json.jobId as string)).toBe("done");
      await waitFor(() =>
        rootCard(ctx, id, "reader-2").blocks.some((b) => b.type === "aside" && b.kind === "Example"),
      );
      expect(shapeRepairs(agents)).toHaveLength(2);
      expect(
        rootCard(ctx, id, "reader-2").blocks.filter((b) => b.type === "aside" && b.kind === "Example").length,
      ).toBeGreaterThan(0);
      expect(JSON.stringify(rootCard(ctx, id, "reader-2").blocks)).toContain("Doomed example.");
      expect(JSON.stringify(rootCard(ctx, id, "reader-2").blocks)).not.toContain("Still doomed");
      expect(ctx.jobs.get(bad.json.jobId as string)?.degradedReason).toContain(
        "The examples reply's trailing data block did not parse and the repair reply did not parse either",
      );
    } finally {
      await app.close();
    }
  });

  it("slower: array tail → one repair turn → rewrite stored; bad repair → degraded; clean → no repair", { timeout: 180000 }, async () => {
    const agents = baseFake();
    const { app, ctx, id } = await openShapeReview(agents);
    try {
      agents.addFirstTurn("# Help me understand", arrayTail("A slower rewritten problem paragraph, saying more.\n"));
      agents.repairQueue.push(
        textEvents("A repaired slower rewrite, saying more.\n\n```json\n{\"slower\": {\"cardId\": \"problem\"}}\n```\n"),
      );
      const res = await postAction(app, id, { kind: "slower", cardId: "problem" });
      expect(res.status).toBe(200);
      expect(await waitForJob(ctx, res.json.jobId as string)).toBe("done");
      await waitFor(() => JSON.stringify(rootCard(ctx, id, "problem").blocks).includes("repaired slower rewrite"));
      const repairs = shapeRepairs(agents);
      expect(repairs).toHaveLength(1);
      expect(repairs[0]).toContain('"slower"');
      expect(ctx.jobs.get(res.json.jobId as string)?.degradedReason ?? null).toBeNull();

      agents.addFirstTurn(
        "# Help me understand",
        "A clean slower rewrite.\n\n```json\n{\"slower\": {\"cardId\": \"central\"}}\n```\n",
      );
      const clean = await postAction(app, id, { kind: "slower", cardId: "central" });
      expect(clean.status).toBe(200);
      expect(await waitForJob(ctx, clean.json.jobId as string)).toBe("done");
      await waitFor(() => JSON.stringify(rootCard(ctx, id, "central").blocks).includes("clean slower rewrite"));
      expect(shapeRepairs(agents)).toHaveLength(1);

      agents.addFirstTurn("# Help me understand", arrayTail("A doomed slower rewrite.\n"));
      agents.repairQueue.push(textEvents(arrayTail("A still doomed slower rewrite.\n")));
      const bad = await postAction(app, id, { kind: "slower", cardId: "reader-2" });
      expect(bad.status).toBe(200);
      expect(await waitForJob(ctx, bad.json.jobId as string)).toBe("done");
      await waitFor(() =>
        JSON.stringify(rootCard(ctx, id, "reader-2").blocks).includes("A doomed slower rewrite."),
      );
      expect(shapeRepairs(agents)).toHaveLength(2);
      expect(JSON.stringify(rootCard(ctx, id, "reader-2").blocks)).not.toContain("still doomed");
      expect(ctx.jobs.get(bad.json.jobId as string)?.degradedReason).toContain(
        "the result is stored without its trailing data",
      );
    } finally {
      await app.close();
    }
  });

  it("go-deeper: array tail → one repair turn → filled card; bad repair → degraded with placeholder title; clean → no repair", { timeout: 180000 }, async () => {
    const agents = baseFake();
    const { app, ctx, id } = await openShapeReview(agents);
    try {
      agents.addFirstTurn("# Go deeper", arrayTail("The flow in full: first this, then that.\n"));
      agents.repairQueue.push(textEvents("The repaired flow in full.\n\n```json\n{\"title\": \"Flow repaired\"}\n```\n"));
      const res = await postAction(app, id, { kind: "generate", cardId: "g-flow" });
      expect(res.status).toBe(200);
      expect(await waitForJob(ctx, res.json.jobId as string)).toBe("done");
      await waitFor(() => rootCard(ctx, id, "g-flow").title === "Flow repaired");
      const repairs = shapeRepairs(agents);
      expect(repairs).toHaveLength(1);
      expect(repairs[0]).toContain('"title"');

      agents.addFirstTurn("# Go deeper", "The second flow in full.\n\n```json\n{\"title\": \"Flow two\"}\n```\n");
      const clean = await postAction(app, id, { kind: "generate", cardId: "g-flow-2" });
      expect(clean.status).toBe(200);
      expect(await waitForJob(ctx, clean.json.jobId as string)).toBe("done");
      await waitFor(() => rootCard(ctx, id, "g-flow-2").title === "Flow two");
      expect(shapeRepairs(agents)).toHaveLength(1);

      agents.addFirstTurn("# Go deeper", arrayTail("The doomed flow in full.\n"));
      agents.repairQueue.push(textEvents(arrayTail("The still doomed flow.\n")));
      const bad = await postAction(app, id, { kind: "generate", cardId: "g-flow-3" });
      expect(bad.status).toBe(200);
      expect(await waitForJob(ctx, bad.json.jobId as string)).toBe("done");
      await waitFor(() => JSON.stringify(rootCard(ctx, id, "g-flow-3").blocks).includes("The doomed flow in full."));
      expect(JSON.stringify(rootCard(ctx, id, "g-flow-3").blocks)).not.toContain("still doomed");
      expect(shapeRepairs(agents)).toHaveLength(2);
      // The card fills from the usable text with its placeholder title.
      expect(rootCard(ctx, id, "g-flow-3").title).toBe("Flow three");
      expect(ctx.jobs.get(bad.json.jobId as string)?.degradedReason).toContain(
        "the card keeps its placeholder title",
      );
    } finally {
      await app.close();
    }
  });

  it("concept: array tail → one repair turn → filled page; bad repair → degraded with working title; clean → no repair", { timeout: 180000 }, async () => {
    const agents = baseFake();
    const { app, ctx, id } = await openShapeReview(agents);
    try {
      const pageBlocks = (slug: string) =>
        ctx.reviews.getSnapshot(id)!.pages.find((p) => p.id === `c-${slug}`)?.cards[0].blocks.length ?? 0;
      agents.addFirstTurn("# Concept page", arrayTail("Alpha concept prose with substance.\n"));
      agents.repairQueue.push(textEvents("Repaired alpha concept prose.\n\n```json\n{\"title\": \"Alpha Thing\"}\n```\n"));
      const res = await postAction(app, id, { kind: "concept", slug: "alpha-thing" });
      expect(res.status).toBe(200);
      expect(await waitForJob(ctx, res.json.jobId as string)).toBe("done");
      await waitFor(() => pageBlocks("alpha-thing") > 0);
      const repairs = shapeRepairs(agents);
      expect(repairs).toHaveLength(1);
      expect(repairs[0]).toContain('"title"');
      expect(ctx.reviews.getSnapshot(id)!.pages.find((p) => p.id === "c-alpha-thing")!.title).toBe("Alpha Thing");

      agents.addFirstTurn("# Concept page", "Beta concept prose.\n\n```json\n{\"title\": \"Beta Page\"}\n```\n");
      const clean = await postAction(app, id, { kind: "concept", slug: "beta-thing" });
      expect(clean.status).toBe(200);
      expect(await waitForJob(ctx, clean.json.jobId as string)).toBe("done");
      await waitFor(() => pageBlocks("beta-thing") > 0);
      expect(shapeRepairs(agents)).toHaveLength(1);

      agents.addFirstTurn("# Concept page", arrayTail("Doomed gamma prose.\n"));
      agents.repairQueue.push(textEvents(arrayTail("Still doomed gamma prose.\n")));
      const bad = await postAction(app, id, { kind: "concept", slug: "gamma-thing" });
      expect(bad.status).toBe(200);
      expect(await waitForJob(ctx, bad.json.jobId as string)).toBe("done");
      await waitFor(() =>
        JSON.stringify(ctx.reviews.getSnapshot(id)!.pages.find((p) => p.id === "c-gamma-thing")!.cards[0].blocks).includes(
          "Doomed gamma prose.",
        ),
      );
      expect(
        JSON.stringify(ctx.reviews.getSnapshot(id)!.pages.find((p) => p.id === "c-gamma-thing")!.cards[0].blocks),
      ).not.toContain("Still doomed");
      expect(shapeRepairs(agents)).toHaveLength(2);
      expect(ctx.reviews.getSnapshot(id)!.pages.find((p) => p.id === "c-gamma-thing")!.title).toBe("gamma-thing");
      expect(ctx.jobs.get(bad.json.jobId as string)?.degradedReason).toContain(
        "the page keeps its working title",
      );
    } finally {
      await app.close();
    }
  });

  it("diagram: array tail → one repair turn → stored diagram; bad repair → degraded; clean → no repair", { timeout: 240000 }, async () => {
    const agents = baseFake();
    const { app, ctx, id } = await openShapeReview(agents);
    try {
      const hasDiagram = (cardId: string) => rootCard(ctx, id, cardId).blocks.some((b) => b.type === "diagram");
      const d2 = (trailer: string) => `\`\`\`d2\ndirection: right\na -> b\n\`\`\`\n\nA walkthrough of the one hop.\n\n${trailer}`;
      agents.addFirstTurn("# Diagram", arrayTail(d2("")));
      agents.repairQueue.push(textEvents(d2("```json\n{}\n```\n")));
      const res = await postAction(app, id, { kind: "diagram", cardId: "problem" });
      expect(res.status).toBe(200);
      expect(await waitForJob(ctx, res.json.jobId as string)).toBe("done");
      // Finalize (compile + render) lands after the job resolves, so wait
      // for the block itself, not just the job.
      await waitFor(() => hasDiagram("problem"), 120000);
      const repairs = shapeRepairs(agents);
      expect(repairs).toHaveLength(1);
      expect(repairs[0]).toContain("shaped {}");

      agents.addFirstTurn("# Diagram", d2("```json\n{}\n```\n"));
      const clean = await postAction(app, id, { kind: "diagram", cardId: "central" });
      expect(clean.status).toBe(200);
      expect(await waitForJob(ctx, clean.json.jobId as string)).toBe("done");
      await waitFor(() => hasDiagram("central"), 120000);
      expect(shapeRepairs(agents)).toHaveLength(1);

      agents.addFirstTurn("# Diagram", arrayTail(d2("")));
      agents.repairQueue.push(textEvents(arrayTail(d2(""))));
      const bad = await postAction(app, id, { kind: "diagram", cardId: "reader-2" });
      expect(bad.status).toBe(200);
      expect(await waitForJob(ctx, bad.json.jobId as string)).toBe("done");
      await waitFor(() => hasDiagram("reader-2"), 120000);
      expect(shapeRepairs(agents)).toHaveLength(2);
      expect(ctx.jobs.get(bad.json.jobId as string)?.degradedReason).toContain(
        "the result is stored without its trailing data",
      );
    } finally {
      await app.close();
    }
  });

  it("explain: array tail → one repair turn → stored answer; bad repair → degraded; clean → no repair", { timeout: 180000 }, async () => {
    const agents = baseFake();
    const { app, ctx, id } = await openShapeReview(agents);
    try {
      // Each phase anchors a different card: the same anchor+quote would
      // reuse the stored thread with no job (PRD #12 reuse).
      const blockFor = (cardId: string) => ({
        quote: (rootCard(ctx, id, cardId).blocks.find((b) => b.type === "paragraph") as { text: string }).text,
        blockId: rootCard(ctx, id, cardId).blocks[0].id,
      });
      const threadBlocks = (annotationId: string) =>
        (ctx.reviews.getSnapshot(id)!.annotations.find((a) => a.id === annotationId)?.replies ?? [])[0]?.blocks
          .length ?? 0;
      const ask = async (body: unknown) => postAction(app, id, body);
      const phaseA = blockFor("problem");
      agents.addFirstTurn("# Ask", arrayTail("A usable explanation of the problem.\n"));
      agents.repairQueue.push(textEvents("A repaired explanation.\n\n```json\n{}\n```\n"));
      const res = await ask({ kind: "explain", quote: phaseA.quote, anchor: { where: "block", blockId: phaseA.blockId } });
      expect(res.status).toBe(200);
      expect(await waitForJob(ctx, res.json.jobId as string)).toBe("done");
      await waitFor(() => threadBlocks(res.json.annotationId as string) > 0);
      const repairs = shapeRepairs(agents);
      expect(repairs).toHaveLength(1);
      expect(repairs[0]).toContain('"anchor"');
      expect(ctx.reviews.getSnapshot(id)!.annotations.find((a) => a.id === (res.json.annotationId as string))!.error ?? null).toBeNull();
      expect(ctx.jobs.get(res.json.jobId as string)?.degradedReason ?? null).toBeNull();

      const phaseC = blockFor("central");
      agents.addFirstTurn("# Ask", "A clean explanation.\n\n```json\n{}\n```\n");
      const clean = await ask({ kind: "explain", quote: phaseC.quote, anchor: { where: "block", blockId: phaseC.blockId } });
      expect(clean.status).toBe(200);
      expect(await waitForJob(ctx, clean.json.jobId as string)).toBe("done");
      await waitFor(() => threadBlocks(clean.json.annotationId as string) > 0);
      expect(shapeRepairs(agents)).toHaveLength(1);

      const phaseB = blockFor("reader-2");
      agents.addFirstTurn("# Ask", arrayTail("A doomed explanation.\n"));
      agents.repairQueue.push(textEvents(arrayTail("A still doomed explanation.\n")));
      const bad = await ask({ kind: "explain", quote: phaseB.quote, anchor: { where: "block", blockId: phaseB.blockId } });
      expect(bad.status).toBe(200);
      expect(await waitForJob(ctx, bad.json.jobId as string)).toBe("done");
      await waitFor(() =>
        JSON.stringify(
          (ctx.reviews.getSnapshot(id)!.annotations.find((a) => a.id === (bad.json.annotationId as string))?.replies ??
            [])[0]?.blocks,
        ).includes("A doomed explanation."),
      );
      expect(
        JSON.stringify(
          (ctx.reviews.getSnapshot(id)!.annotations.find((a) => a.id === (bad.json.annotationId as string))?.replies ??
            [])[0]?.blocks,
        ),
      ).not.toContain("still doomed");
      expect(shapeRepairs(agents)).toHaveLength(2);
      expect(
        ctx.reviews.getSnapshot(id)!.annotations.find((a) => a.id === (bad.json.annotationId as string))!.error ??
          null,
      ).toBeNull();
      expect(ctx.jobs.get(bad.json.jobId as string)?.degradedReason).toContain(
        "the result is stored without its trailing data",
      );
    } finally {
      await app.close();
    }
  });

  it("go-deeper with BOTH a wrong-shaped trailer and leading narration takes exactly one combined repair turn (#433 + #434)", { timeout: 180000 }, async () => {
    const agents = baseFake();
    const { app, ctx, id } = await openShapeReview(agents);
    try {
      // One reply, two problems: leading work narration plus an array
      // where the trailing object belongs.
      const narratedArrayTail =
        `Digging into the fold pattern — checking spec coverage…\n\n` +
        `The flow in full: first this, then that.\n\n` +
        `\`\`\`json\n["not", "an", "object"]\n\`\`\`\n`;
      agents.addFirstTurn("# Go deeper", narratedArrayTail);
      agents.repairQueue.push(
        textEvents(`The repaired flow in full.\n\n\`\`\`json\n{"title": "Flow fixed"}\n\`\`\`\n`),
      );
      const res = await postAction(app, id, { kind: "generate", cardId: "g-flow" });
      expect(res.status).toBe(200);
      expect(await waitForJob(ctx, res.json.jobId as string)).toBe("done");
      await waitFor(() => rootCard(ctx, id, "g-flow").title === "Flow fixed");
      // Exactly one repair turn, naming both problems.
      const repairs = shapeRepairs(agents);
      expect(repairs).toHaveLength(1);
      expect(repairs[0]).toContain("End with one trailing json OBJECT shaped");
      expect(repairs[0]).toContain("Your reply opened with narration");
      expect(
        agents.prompts.filter((x) => x.text.includes("Your reply opened with narration")),
      ).toHaveLength(1);
      // The stored result is clean: narration gone, body kept.
      const stored = JSON.stringify(rootCard(ctx, id, "g-flow").blocks);
      expect(stored).toContain("The repaired flow in full");
      expect(stored).not.toContain("Digging into");
      expect(ctx.jobs.get(res.json.jobId as string)?.degradedReason ?? null).toBeNull();
    } finally {
      await app.close();
    }
  });

  it("persona: array tail → one repair turn → stored variant; bad repair → degraded; clean → no repair", { timeout: 180000 }, async () => {
    const agents = baseFake();
    const { app, ctx, id } = await openShapeReview(agents);
    try {
      const persona: Persona = {
        id: "historian",
        name: "Historian",
        followMain: false,
        provider: "claude",
        model: "claude-opus-5-5",
        lens: "You are a historian: you read every card asking what came before.",
        cardInstruction: "",
        enabled: true,
        color: PERSONA_COLORS[0],
        guideCapable: false,
        focus: "",
        emoji: "🦉",
      };
      const seed = ctx.settings.get().personas ?? [];
      const patched = await app.inject({
        method: "PUT",
        url: "/api/settings",
        headers: authed,
        payload: { personas: [...seed, persona] },
      } as never);
      expect(patched.statusCode).toBe(200);
      const variantRevision = () => rootCard(ctx, id, "problem").variants?.["historian"]?.revision ?? 0;

      agents.addFirstTurn("# Persona card", arrayTail("A usable historian version.\n"));
      agents.repairQueue.push(textEvents("A repaired historian version.\n\n```json\n{\"title\": \"Historian\"}\n```\n"));
      const res = await postAction(app, id, { kind: "persona", cardId: "problem", personaId: "historian" });
      expect(res.status).toBe(200);
      expect(await waitForJob(ctx, res.json.jobId as string)).toBe("done");
      await waitFor(() => variantRevision() >= 1);
      const repairs = shapeRepairs(agents);
      expect(repairs).toHaveLength(1);
      expect(repairs[0]).toContain('"title"');
      expect(rootCard(ctx, id, "problem").variants?.["historian"]?.blocks.length ?? 0).toBeGreaterThan(0);
      expect(rootCard(ctx, id, "problem").variants?.["historian"]?.error ?? null).toBeNull();
      expect(ctx.jobs.get(res.json.jobId as string)?.degradedReason ?? null).toBeNull();

      agents.addFirstTurn("# Persona card", "A clean historian version.\n\n```json\n{\"title\": \"Historian\"}\n```\n");
      const clean = await postAction(app, id, { kind: "persona", cardId: "problem", personaId: "historian" });
      expect(clean.status).toBe(200);
      expect(await waitForJob(ctx, clean.json.jobId as string)).toBe("done");
      await waitFor(() => variantRevision() >= 2);
      expect(shapeRepairs(agents)).toHaveLength(1);

      agents.addFirstTurn("# Persona card", arrayTail("A doomed historian version.\n"));
      agents.repairQueue.push(textEvents(arrayTail("A still doomed historian version.\n")));
      const bad = await postAction(app, id, { kind: "persona", cardId: "problem", personaId: "historian" });
      expect(bad.status).toBe(200);
      expect(await waitForJob(ctx, bad.json.jobId as string)).toBe("done");
      await waitFor(() =>
        JSON.stringify(rootCard(ctx, id, "problem").variants?.["historian"]?.blocks).includes(
          "A doomed historian version.",
        ),
      );
      expect(JSON.stringify(rootCard(ctx, id, "problem").variants?.["historian"]?.blocks)).not.toContain(
        "still doomed",
      );
      expect(shapeRepairs(agents)).toHaveLength(2);
      expect(ctx.jobs.get(bad.json.jobId as string)?.degradedReason).toContain(
        "the result is stored without its trailing data",
      );
    } finally {
      await app.close();
    }
  });
});
