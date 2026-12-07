/**
 * #443: the reader prompt carries the Related PRs section only when the
 * review has related PRs, and the Related PRs card lands with plain
 * external GitHub links (never in-app review links).
 *
 * Fake runner, no network, no real agents.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { RelatedPr, ReviewSnapshot } from "@unvibe/shared";
import { FakeAgentRunner } from "../src/agent/fake.js";
import { RealCommandRunner } from "../src/exec/index.js";
import { createApp, type AppContext } from "../src/server.js";

const real = new RealCommandRunner();

async function git(cwd: string, ...args: string[]): Promise<string> {
  const res = await real.run("git", { args, cwd });
  if (res.code !== 0) throw new Error(`git ${args.join(" ")}: ${res.stderr}`);
  return res.stdout.trim();
}

function related(): RelatedPr[] {
  return [
    {
      number: 11,
      repo: "acme/app",
      title: "Stack base change",
      state: "OPEN",
      baseRefName: "main",
      headRefName: "feat-a",
      url: "https://github.com/acme/app/pull/11",
      description: "Sets up the helper.",
      relation: "earlier",
      position: 1,
      size: 2,
    },
  ];
}

const GUIDE = [
  "## The problem",
  "",
  "The feature changes the return value [[diff:a-py:1-3]].",
  "",
  "## The central idea",
  "",
  "It now returns the new value.",
  "",
  "## Related PRs",
  "",
  "Earlier, [acme/app#11](https://github.com/acme/app/pull/11) set up the helper this PR builds on.",
  "",
  "## Decisions and questions",
  "",
  "### Decisions",
  "",
  "- Chose the simple return.",
  "",
  '```json',
  '{"pendingCards": [{"id": "g-1", "label": "Why one", "why": "Judge one."}, {"id": "g-2", "label": "Why two", "why": "Judge two."}, {"id": "g-3", "label": "Why three", "why": "Judge three."}]}',
  "```",
  "",
].join("\n");

function files() {
  return [
    {
      fileKey: "a-py",
      path: "a.py",
      category: "source" as const,
      hunks: [
        {
          contentHash: "h111",
          header: "@@ -1,2 +1,3 @@",
          newStart: 1,
          newEnd: 3,
          oldStart: 1,
          oldEnd: 2,
          added: 1,
          removed: 0,
          lines: [
            { kind: "ctx" as const, oldLine: 1, newLine: 1, text: "x = 1" },
            { kind: "add" as const, newLine: 2, text: "y = 2" },
            { kind: "ctx" as const, oldLine: 2, newLine: 3, text: "z = 3" },
          ],
        },
      ],
    },
  ];
}

async function setupReview(
  ctx: AppContext["ctx"],
  id: string,
  relatedPrs: RelatedPr[] | undefined,
): Promise<string> {
  ctx.db
    .prepare("INSERT INTO repos (id, owner, name, local_path, last_opened) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING")
    .run("demo", "demo", "demo", "/tmp", Date.now());
  ctx.db
    .prepare("INSERT INTO reviews (id, repo_id, branch, pr_number, current_version, created_at, data) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING")
    .run(id, "demo", "main", null, 1, Date.now(), JSON.stringify({}));
  ctx.db
    .prepare("INSERT INTO versions (review_id, n, head_sha, merge_base_sha, base_ref, fetched_at, id_mapping) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(review_id, n) DO NOTHING")
    .run(id, 1, "abc1234def5678abc1234def5678abc1234def5", "0000000", "main", Date.now(), JSON.stringify({}));
  const snap: ReviewSnapshot = {
    review: { id, repoId: "demo", branch: "main", versions: [], currentVersion: 1, guidePersonaId: "guide", createdAt: Date.now() },
    version: {
      n: 1,
      headSha: "abc1234def5678abc1234def5678abc1234def5",
      mergeBaseSha: "0000000",
      baseRef: "main",
      fetchedAt: Date.now(),
      idMapping: {},
    },
    guideHead: { version: 1, sha: "abc1234def5678abc1234def5678abc1234def5" },
    files: files(),
    pages: [{ id: "root", kind: "root", title: "Guide", cards: [] }],
    annotations: [],
    hunkStates: [],
    fileStates: [],
    viewPrefs: { showExistingComments: true, existingCommentsCollapsed: false, hideLevel: "uninteresting" },
    jobs: [],
    contributions: [],
    logTail: [],
    rev: 1,
    ingest: { status: "ready" },
    ...(relatedPrs !== undefined ? { relatedPrs } : {}),
  };
  ctx.reviews.putSnapshot(id, snap);
  const worktree = path.join(ctx.dataDir, "worktrees", id);
  fs.mkdirSync(worktree, { recursive: true });
  await git(worktree, "init", "-b", "main");
  await git(worktree, "config", "user.email", "t@example.com");
  await git(worktree, "config", "user.name", "T");
  fs.writeFileSync(path.join(worktree, "a.py"), "x = 1\ny = 2\nz = 3\n");
  await git(worktree, "add", ".");
  await git(worktree, "commit", "-m", "base");
  return worktree;
}

async function waitFor(
  check: () => boolean,
  timeoutMs = 30000,
): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (check()) return;
    if (Date.now() - start > timeoutMs) throw new Error("waitFor: timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe("#443 reader Related PRs section (fake runner)", () => {
  it("prompt carries the section and the card lands with an external link", async () => {
    const agents = new FakeAgentRunner();
    const { app, ctx } = await createApp("tok", { agents: agents as unknown as never, autoPipeline: false });
    try {
      const id = `rv_rel${Math.random().toString(36).slice(2, 8)}`;
      await setupReview(ctx, id, related());
      agents.addScript({
        match: "Reader",
        events: [
          { type: "text", delta: GUIDE },
          { type: "done", stopReason: "end_turn" },
        ],
      });
      await ctx.pipeline.startReview(id);
      await waitFor(() => ctx.jobs.listByReview(id).some((j) => j.kind === "reader" && j.state === "done"), 60000);
      const prompt = agents.prompts[0]?.text ?? "";
      expect(prompt).toContain("## Related PRs");
      expect(prompt).toContain("[acme/app#11](https://github.com/acme/app/pull/11)");
      const root = ctx.reviews.getSnapshot(id)!.pages.find((p) => p.id === "root")!;
      const card = root.cards.find((c) => c.title === "Related PRs");
      expect(card).toBeDefined();
      const html = card!.blocks.map((b) => (b.type === "paragraph" ? b.text : "")).join("\n");
      expect(html).toContain('href="https://github.com/acme/app/pull/11"');
      expect(html).toContain('target="_blank"');
      expect(html).not.toContain('class="cx"');
    } finally {
      await app.close();
    }
  }, 90000);

  it("prompt has no section without related PRs", async () => {
    const agents = new FakeAgentRunner();
    const { app, ctx } = await createApp("tok", { agents: agents as unknown as never, autoPipeline: false });
    try {
      const id = `rv_norel${Math.random().toString(36).slice(2, 8)}`;
      await setupReview(ctx, id, undefined);
      agents.addScript({
        match: "Reader",
        events: [
          { type: "text", delta: GUIDE },
          { type: "done", stopReason: "end_turn" },
        ],
      });
      await ctx.pipeline.startReview(id);
      await waitFor(() => ctx.jobs.listByReview(id).some((j) => j.kind === "reader" && j.state === "done"), 60000);
      expect(agents.prompts[0]?.text ?? "").not.toContain("Related PRs");
    } finally {
      await app.close();
    }
  }, 90000);
});
