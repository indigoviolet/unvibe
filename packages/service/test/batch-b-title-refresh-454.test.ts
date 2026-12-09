/**
 * Title on Refresh (issue #454): a retitled PR updates the display
 * title (and the summary column) — unless the title was passed at
 * create, which always wins. Stubbed gh + real git, shaped like the
 * refresh-449 harness.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ReviewSummary } from "@unvibe/shared";
import { FakeCommandRunner, RealCommandRunner } from "../src/exec/index.js";
import { createApp } from "../src/server.js";

const real = new RealCommandRunner();

async function git(cwd: string, ...args: string[]): Promise<string> {
  const res = await real.run("git", { args, cwd });
  if (res.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
  return res.stdout.trim();
}

async function makeRepo(): Promise<{ dir: string; head: string }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-454title-"));
  await git(dir, "init", "-b", "main");
  await git(dir, "config", "user.email", "t@example.com");
  await git(dir, "config", "user.name", "T");
  fs.writeFileSync(path.join(dir, "a.py"), "x = 1\n");
  await git(dir, "add", ".");
  await git(dir, "commit", "-m", "base");
  await git(dir, "checkout", "-b", "feature");
  fs.writeFileSync(path.join(dir, "a.py"), "x = 1\ny = 2\n");
  await git(dir, "commit", "-am", "feature");
  const head = await git(dir, "rev-parse", "HEAD");
  return { dir, head };
}

function view(head: string, title: string) {
  return {
    cmd: "gh",
    stdout: JSON.stringify({
      title,
      body: "Body.",
      author: { login: "a" },
      state: "OPEN",
      isDraft: false,
      reviewDecision: "",
      reviewRequests: [],
      latestReviews: [],
      baseRefName: "main",
      headRefName: "feature",
      headRefOid: head,
    }),
    stderr: "",
    code: 0,
  };
}

function makeRunner(fake: FakeCommandRunner) {
  return {
    run: (cmd: string, opts: Parameters<FakeCommandRunner["run"]>[1]) => {
      if (cmd === "gh") return fake.run(cmd, opts);
      if (cmd === "git" && opts.args.includes("fetch")) return Promise.resolve({ stdout: "", stderr: "", code: 0 });
      return real.run(cmd, opts);
    },
  };
}

type App = Awaited<ReturnType<typeof createApp>>["app"];

async function waitReady(app: App, headers: Record<string, string>, id: string): Promise<void> {
  const start = Date.now();
  for (;;) {
    const got = await app.inject({ method: "GET", url: `/api/reviews/${id}`, headers });
    const snap = got.json() as { ingest?: { status?: string }; version?: { n?: number } };
    if ((snap.ingest?.status ?? "ready") === "ready" && (snap.version?.n ?? 0) >= 1) return;
    if (Date.now() - start > 15000) throw new Error("review did not become ready");
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function listTitle(app: App, headers: Record<string, string>, id: string): Promise<string> {
  const list = await app.inject({ method: "GET", url: "/api/reviews", headers });
  const reviews = (list.json() as { reviews: ReviewSummary[] }).reviews;
  return reviews.find((r) => r.id === id)!.title;
}

describe("title on refresh (#454)", () => {
  it("a retitled PR updates the list title", async () => {
    const { dir, head } = await makeRepo();
    const fake = new FakeCommandRunner();
    fake.enqueue(view(head, "Old PR title"));
    const { app } = await createApp("tok", { runner: makeRunner(fake), autoPipeline: false });
    const authed = { authorization: "Bearer tok" };
    try {
      process.env.UNVIBE_REPO_ROOTS = "";
      const added = await app.inject({ method: "POST", url: "/api/repos", headers: authed, payload: { path: dir } });
      const repoId = ((added.json() as { repos: { id: string }[] }).repos.find((r) => r.id !== "demo")!.id);
      const created = await app.inject({ method: "POST", url: "/api/reviews", headers: authed, payload: { repoId, pr: 7 } });
      expect([201, 202]).toContain(created.statusCode);
      const id = (created.json() as { review: { id: string } }).review.id;
      await waitReady(app, authed, id);
      expect(await listTitle(app, authed, id)).toBe("Old PR title");
      // Same head, new title: steady-head refresh carries the retitle.
      fake.enqueue(view(head, "New PR title"));
      const refreshed = await app.inject({ method: "POST", url: `/api/reviews/${id}/refresh`, headers: authed });
      expect(refreshed.statusCode).toBe(200);
      expect(await listTitle(app, authed, id)).toBe("New PR title");
    } finally {
      await app.close();
    }
  });

  it("a passed title survives refresh", async () => {
    const { dir, head } = await makeRepo();
    const fake = new FakeCommandRunner();
    fake.enqueue(view(head, "Old PR title"));
    const { app } = await createApp("tok", { runner: makeRunner(fake), autoPipeline: false });
    const authed = { authorization: "Bearer tok" };
    try {
      process.env.UNVIBE_REPO_ROOTS = "";
      const added = await app.inject({ method: "POST", url: "/api/repos", headers: authed, payload: { path: dir } });
      const repoId = ((added.json() as { repos: { id: string }[] }).repos.find((r) => r.id !== "demo")!.id);
      const created = await app.inject({
        method: "POST",
        url: "/api/reviews",
        headers: authed,
        payload: { repoId, pr: 7, title: "My custom title" },
      });
      expect([201, 202]).toContain(created.statusCode);
      const id = (created.json() as { review: { id: string } }).review.id;
      await waitReady(app, authed, id);
      expect(await listTitle(app, authed, id)).toBe("My custom title");
      fake.enqueue(view(head, "New PR title"));
      const refreshed = await app.inject({ method: "POST", url: `/api/reviews/${id}/refresh`, headers: authed });
      expect(refreshed.statusCode).toBe(200);
      expect(await listTitle(app, authed, id)).toBe("My custom title");
    } finally {
      await app.close();
    }
  });
});
