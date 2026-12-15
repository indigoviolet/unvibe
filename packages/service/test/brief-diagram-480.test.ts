/**
 * Design briefs share the guide's d2 validation + repair (issue #480).
 *
 * Brief jobs ride `runSmall`, which used to skip the diagram finalize
 * step entirely, so a broken `d2` block in a brief landed in its stored
 * card unchecked and showed the error state. Briefs now pass
 * `finalizeDiagrams` to `runSmall`, which calls the guide's shared
 * `finalizeInlineBlocks` on the brief job's own session — validate +
 * render, plus exactly one repair turn (same prompt/caps as guides).
 * Brief diagrams carry no `diff:` links; the shared path must not
 * require them.
 *
 * Through the real stack (pipeline + queue + fake runner) with a stub
 * `d2` binary via `UNVIBE_D2_BIN` (the same smart-stub pattern as
 * `diagrams.test.ts`), so no real `d2` install is needed and nothing
 * skips. No spend, no network.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentEvent } from "@unvibe/shared";
import { FakeAgentRunner } from "../src/agent/fake.js";
import { createApp } from "../src/server.js";

function textEvents(text: string): AgentEvent[] {
  return [
    { type: "text", delta: text },
    { type: "usage", inputTokens: 10, cachedReadTokens: 5, cachedWriteTokens: 0, outputTokens: 10 },
    { type: "done", stopReason: "end_turn" },
  ];
}

/**
 * Stub `d2`: version ok, rejects sources with an inline `{.class`
 * (like the real compiler), validates and renders everything else.
 */
function writeSmartD2(): { dir: string; bin: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-briefd2-"));
  const bin = path.join(dir, "d2");
  fs.writeFileSync(
    bin,
    '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "d2 v0.9.0"; exit 0; fi\n' +
      'src=$(cat)\ncase "$src" in\n"{.class"*|*"{.class"*) echo "err: invalid text beginning unquoted key" >&2; exit 1;;\n' +
      "esac\n" +
      'if [ "$1" = "validate" ]; then echo "Success!"; exit 0; fi\n' +
      'echo \'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><text>ok</text></svg>\'\nexit 0\n',
  );
  fs.chmodSync(bin, 0o755);
  return { dir, bin };
}

const SEED_MARKER = "Seeded brief material 480";

// --- brief replies (five fixed sections) ---------------------------------

function briefReply(solutionBody: string): string {
  return `## The problem

The seeded problem, in prose.

## The proposed solution

${solutionBody}

## Decisions made along the way

Unfold rather than reject.

## User-facing consequences

One unfolded value reaches callers.

## The arc of the PRs

One PR, end to end.

\`\`\`json
{"title": "Seeded brief"}
\`\`\`
`;
}

const BROKEN_DIAGRAM = `\`\`\`d2
direction: right
start: "folded value"
gone: "unmount cleanup" {.class: [bad]}
start -> gone: unfold
\`\`\``;

const CLEAN_DIAGRAM = `\`\`\`d2
direction: right
start: "folded value"
gone: "unmount cleanup"
gone.class: [bad]
start -> gone: unfold
\`\`\``;

const FIXED_REPAIR = `A fixed diagram for the brief.

\`\`\`d2
direction: right
start: "folded value"
gone: "unmount cleanup"
gone.class: [bad]
start -> gone: unfold
\`\`\`

\`\`\`json
{}
\`\`\`
`;

const NO_DIAGRAM_REPAIR = `Prose without a diagram.

\`\`\`json
{}
\`\`\`
`;

// --- seeding ---------------------------------------------------------------

type App = Awaited<ReturnType<typeof createApp>>;

function seedBrief(ctx: App["ctx"], id: string): void {
  ctx.db
    .prepare(
      "INSERT INTO repos (id, owner, name, local_path, last_opened) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING",
    )
    .run("demo", "acme", "app", "/tmp", Date.now());
  ctx.db
    .prepare(
      "INSERT INTO reviews (id, repo_id, branch, pr_number, current_version, created_at, data) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING",
    )
    .run(id, "demo", "", null, 1, Date.now(), JSON.stringify({ title: "Design brief · 1 PR" }));
  ctx.db
    .prepare(
      "INSERT INTO versions (review_id, n, head_sha, merge_base_sha, base_ref, fetched_at, id_mapping) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(review_id, n) DO NOTHING",
    )
    .run(id, 1, "abc1234def5678abc1234def5678abc1234def5", "", "main", Date.now(), JSON.stringify({}));
  ctx.reviews.putSnapshot(id, {
    review: {
      id,
      repoId: "demo",
      branch: "",
      versions: [],
      currentVersion: 1,
      guidePersonaId: "guide",
      createdAt: Date.now(),
    },
    version: {
      n: 1,
      headSha: "abc1234def5678abc1234def5678abc1234def5",
      mergeBaseSha: "",
      baseRef: "main",
      fetchedAt: Date.now(),
      idMapping: {},
    },
    files: [],
    pages: [{ id: "root", kind: "root", title: "Design brief · 1 PR", cards: [] }],
    annotations: [],
    hunkStates: [],
    fileStates: [],
    viewPrefs: { showExistingComments: true, existingCommentsCollapsed: false, hideLevel: "uninteresting" },
    jobs: [],
    contributions: [],
    logTail: [],
    rev: 1,
    ingest: { status: "ready" },
    pipeline: { stages: { brief: "pending" } },
    brief: {
      title: "Design brief · 1 PR",
      prs: [
        {
          repoId: "demo",
          owner: "acme",
          name: "app",
          prNumber: 42,
          title: "Fold headers",
          headSha: "abc1234def5678abc1234def5678abc1234def5",
          description: SEED_MARKER,
          commits: ["abc1234 fold headers"],
          diff: "diff --git a/a.py b/a.py",
        },
      ],
    },
  } as never);
}

function briefDiagram(ctx: App["ctx"], id: string): {
  source: string;
  citations?: unknown[];
  render?: { status: string; error?: string };
} {
  const snap = ctx.reviews.getSnapshot(id)!;
  const solution = snap.pages
    .find((p) => p.id === "root")!
    .cards.find((c) => c.id === "brief-solution")!;
  const dg = solution.blocks.find((b) => b.type === "diagram") as
    | { source: string; citations?: unknown[]; render?: { status: string; error?: string } }
    | undefined;
  if (!dg) throw new Error("no diagram block in the stored brief solution card");
  return dg;
}

describe("brief inline diagrams (#480)", () => {
  let stub: { dir: string; bin: string } | undefined;
  let prevBin: string | undefined;

  afterEach(() => {
    if (prevBin === undefined) delete process.env.UNVIBE_D2_BIN;
    else process.env.UNVIBE_D2_BIN = prevBin;
    if (stub) fs.rmSync(stub.dir, { recursive: true, force: true });
    stub = undefined;
  });

  it("a broken d2 block in a brief gets one repair turn and lands drawn", { timeout: 90000 }, async () => {
    const agents = new FakeAgentRunner([
      { match: "failed validation", events: textEvents(FIXED_REPAIR) },
      { match: SEED_MARKER, events: textEvents(briefReply(`The fix, with its flow.\n\n${BROKEN_DIAGRAM}`)) },
    ]);
    stub = writeSmartD2();
    prevBin = process.env.UNVIBE_D2_BIN;
    process.env.UNVIBE_D2_BIN = stub.bin;
    const { app, ctx } = await createApp("tok", { agents });
    try {
      seedBrief(ctx, "rv_brief_broken");
      await ctx.pipeline.enqueueBriefJob("rv_brief_broken");

      // Exactly one repair turn, carrying the shared marker.
      expect(agents.prompts.filter((p) => p.text.includes("failed validation"))).toHaveLength(1);
      const dg = briefDiagram(ctx, "rv_brief_broken");
      // No diff: links in, none required: the repaired source has no
      // citations and still renders.
      expect(dg.citations ?? []).toEqual([]);
      expect(dg.render?.status).toBe("ok");
      expect(dg.source).toContain("gone.class: [bad]");
      expect(dg.source).not.toContain("{.class");
      // The section prose survived the splice.
      const snap = ctx.reviews.getSnapshot("rv_brief_broken")!;
      const solution = snap.pages.find((p) => p.id === "root")!.cards.find((c) => c.id === "brief-solution")!;
      expect(JSON.stringify(solution.blocks)).toContain("The fix, with its flow.");
      expect(agents.prompts.some((p) => p.text.includes(SEED_MARKER))).toBe(true);
      // Issue #482: each PR heading in the brief's source material
      // carries the ready-to-use link (the one link form; no separate
      // `Cite as:` line), so the brief copies it verbatim.
      const briefPrompt = agents.prompts.find((p) => p.text.includes(SEED_MARKER))!.text;
      expect(briefPrompt).toContain("## [acme/app#42](https://github.com/acme/app/pull/42) — Fold headers");
      expect(briefPrompt).not.toContain("Cite as:");
    } finally {
      await app.close();
    }
  });

  it("a clean d2 block in a brief renders with no repair turn", { timeout: 90000 }, async () => {
    const agents = new FakeAgentRunner([
      { match: "failed validation", events: textEvents(FIXED_REPAIR) },
      { match: SEED_MARKER, events: textEvents(briefReply(`The fix, with its flow.\n\n${CLEAN_DIAGRAM}`)) },
    ]);
    stub = writeSmartD2();
    prevBin = process.env.UNVIBE_D2_BIN;
    process.env.UNVIBE_D2_BIN = stub.bin;
    const { app, ctx } = await createApp("tok", { agents });
    try {
      seedBrief(ctx, "rv_brief_clean");
      await ctx.pipeline.enqueueBriefJob("rv_brief_clean");

      expect(agents.prompts.filter((p) => p.text.includes("failed validation"))).toHaveLength(0);
      const dg = briefDiagram(ctx, "rv_brief_clean");
      expect(dg.render?.status).toBe("ok");
      expect(dg.source).toContain("gone.class: [bad]");
    } finally {
      await app.close();
    }
  });

  it("a repair that still fails keeps the error block and the prose, brief done", { timeout: 90000 }, async () => {
    const agents = new FakeAgentRunner([
      { match: "failed validation", events: textEvents(NO_DIAGRAM_REPAIR) },
      { match: SEED_MARKER, events: textEvents(briefReply(`The fix, with its flow.\n\n${BROKEN_DIAGRAM}`)) },
    ]);
    stub = writeSmartD2();
    prevBin = process.env.UNVIBE_D2_BIN;
    process.env.UNVIBE_D2_BIN = stub.bin;
    const { app, ctx } = await createApp("tok", { agents });
    try {
      seedBrief(ctx, "rv_brief_unfixed");
      await ctx.pipeline.enqueueBriefJob("rv_brief_unfixed");

      // Exactly one repair turn; the failure keeps the error-status
      // block (guides behaviour), never a second turn or a failed stage.
      expect(agents.prompts.filter((p) => p.text.includes("failed validation"))).toHaveLength(1);
      const dg = briefDiagram(ctx, "rv_brief_unfixed");
      expect(dg.render?.status).toBe("error");
      const snap = ctx.reviews.getSnapshot("rv_brief_unfixed")!;
      const solution = snap.pages.find((p) => p.id === "root")!.cards.find((c) => c.id === "brief-solution")!;
      expect(JSON.stringify(solution.blocks)).toContain("The fix, with its flow.");
      // `setStage` is fire-and-forget (an unawaited mutate), so poll the
      // stored stage instead of reading it the moment the job returns.
      const deadline = Date.now() + 30000;
      let stage: string | undefined;
      while (Date.now() < deadline) {
        stage = ((ctx.reviews.getSnapshot("rv_brief_unfixed")?.pipeline?.stages ?? {}) as Record<string, string>)[
          "brief"
        ];
        if (stage === "done") break;
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(stage).toBe("done");
    } finally {
      await app.close();
    }
  });
});
