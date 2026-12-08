/**
 * Issue #449: refresh failures carry a machine-readable reason, and the
 * failure modes are covered against the real refresh route (stubbed gh +
 * real git, shaped like real gh output).
 *
 * - Refresh while the review is still opening refuses with 409 and a
 *   `review-opening` code (the auto-refresh-on-open used to turn this
 *   into the generic "Couldn't check for new commits" toast).
 * - A failing `gh pr view` (offline / bad auth) refuses with 502 and a
 *   `github-unreachable` code, keeping gh's detail in the message.
 * - A PR whose head commit is gone (branch deleted) refuses with 502
 *   and a `branch-deleted` code naming the branch.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FakeCommandRunner, RealCommandRunner } from "../src/exec/index.js";
import { createApp } from "../src/server.js";

const real = new RealCommandRunner();

async function git(cwd: string, ...args: string[]): Promise<string> {
  const res = await real.run("git", { args, cwd });
  if (res.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
  return res.stdout.trim();
}

async function makeRepo(): Promise<{ dir: string; head: string }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-449-"));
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

function view(head: string, extra: Record<string, unknown> = {}) {
  return {
    cmd: "gh",
    stdout: JSON.stringify({
      title: "PR",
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
      ...extra,
    }),
    stderr: "",
    code: 0,
  };
}

/** gh + real git, fetches stubbed clean; gh answers come off the queue. */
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

async function addRepo(app: App, headers: Record<string, string>, dir: string): Promise<string> {
  const added = await app.inject({
    method: "POST",
    url: "/api/repos",
    headers,
    payload: { path: dir },
  });
  const repos = (added.json() as { repos: { id: string }[] }).repos;
  return repos.find((r) => r.id !== "demo")!.id;
}

async function waitReady(app: App, headers: Record<string, string>, id: string): Promise<void> {
  const start = Date.now();
  for (;;) {
    const got = await app.inject({
      method: "GET",
      url: `/api/reviews/${id}`,
      headers,
    });
    const snap = got.json() as { ingest?: { status?: string }; version?: { n?: number } };
    if ((snap.ingest?.status ?? "ready") === "ready" && (snap.version?.n ?? 0) >= 1) return;
    if (Date.now() - start > 15000) throw new Error("review did not become ready");
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe("refresh failure reasons (#449)", () => {
  it("refresh while opening refuses 409 with a review-opening code", async () => {
    const { dir, head } = await makeRepo();
    const fake = new FakeCommandRunner();
    fake.enqueue(view(head));
    const { app } = await createApp("tok", { runner: makeRunner(fake), autoPipeline: false });
    const authed = { authorization: "Bearer tok" };
    try {
      process.env.UNVIBE_REPO_ROOTS = "";
      const repoId = await addRepo(app, authed, dir);
      const created = await app.inject({
        method: "POST",
        url: "/api/reviews",
        headers: authed,
        payload: { repoId, pr: 7 },
      });
      expect([201, 202]).toContain(created.statusCode);
      const id = (created.json() as { review: { id: string } }).review.id;
      // The auto-refresh-on-open fires this early: the ingest is running.
      const fast = await app.inject({
        method: "POST",
        url: `/api/reviews/${id}/refresh`,
        headers: authed,
      });
      expect(fast.statusCode).toBe(409);
      expect(fast.json()).toMatchObject({ error: "the review is still opening", code: "review-opening" });
    } finally {
      await app.close();
    }
  });

  it("gh failing on refresh refuses 502 with a github-unreachable code", async () => {
    const { dir, head } = await makeRepo();
    const fake = new FakeCommandRunner();
    fake.enqueue(view(head));
    const { app } = await createApp("tok", { runner: makeRunner(fake), autoPipeline: false });
    const authed = { authorization: "Bearer tok" };
    try {
      process.env.UNVIBE_REPO_ROOTS = "";
      const repoId = await addRepo(app, authed, dir);
      const created = await app.inject({
        method: "POST",
        url: "/api/reviews",
        headers: authed,
        payload: { repoId, pr: 7 },
      });
      const id = (created.json() as { review: { id: string } }).review.id;
      await waitReady(app, authed, id);
      // Offline now: gh fails the way the real CLI does (nonzero + stderr).
      // Placeholder stderr (generic gh text, ANSI-wrapped): the detail
      // carries its first line, stripped.
      fake.enqueue({
        cmd: "gh",
        stdout: "",
        stderr: "\x1b[31mTo get started with GitHub CLI, please run: gh auth login\x1b[0m\n",
        code: 1,
      });
      const refreshed = await app.inject({
        method: "POST",
        url: `/api/reviews/${id}/refresh`,
        headers: authed,
      });
      expect(refreshed.statusCode).toBe(502);
      const body = refreshed.json() as { error: string; code?: string; detail?: string };
      expect(body.code).toBe("github-unreachable");
      expect(body.error).toBe("couldn't reach GitHub");
      expect(body.detail).toBe("To get started with GitHub CLI, please run: gh auth login");
    } finally {
      await app.close();
    }
  });

  it("exit-0 non-JSON gh output refuses 502 with a github-unreachable code", async () => {
    const { dir, head } = await makeRepo();
    const fake = new FakeCommandRunner();
    fake.enqueue(view(head));
    const { app } = await createApp("tok", { runner: makeRunner(fake), autoPipeline: false });
    const authed = { authorization: "Bearer tok" };
    try {
      process.env.UNVIBE_REPO_ROOTS = "";
      const repoId = await addRepo(app, authed, dir);
      const created = await app.inject({
        method: "POST",
        url: "/api/reviews",
        headers: authed,
        payload: { repoId, pr: 7 },
      });
      const id = (created.json() as { review: { id: string } }).review.id;
      await waitReady(app, authed, id);
      // Exit 0 but not JSON (a wrapper's notice, a truncated pipe): the
      // old code surfaced the raw SyntaxError, which the web can't map.
      fake.enqueue({ cmd: "gh", stdout: "this is not json", stderr: "", code: 0 });
      const refreshed = await app.inject({
        method: "POST",
        url: `/api/reviews/${id}/refresh`,
        headers: authed,
      });
      expect(refreshed.statusCode).toBe(502);
      const body = refreshed.json() as { error: string; code?: string; detail?: string };
      expect(body.code).toBe("github-unreachable");
      expect(body.error).toBe("couldn't reach GitHub");
      expect(body.detail).toBe("returned unexpected output");
    } finally {
      await app.close();
    }
  });

  it("a missing gh binary refuses 502 with a command-not-found detail", async () => {
    const { dir, head } = await makeRepo();
    const fake = new FakeCommandRunner();
    fake.enqueue(view(head));
    let ghDead = false;
    const runner = {
      run: async (cmd: string, opts: Parameters<FakeCommandRunner["run"]>[1]) => {
        if (cmd === "gh") {
          if (ghDead) throw new Error("spawn gh ENOENT");
          return fake.run(cmd, opts);
        }
        if (cmd === "git" && opts.args.includes("fetch")) return { stdout: "", stderr: "", code: 0 };
        return real.run(cmd, opts);
      },
    };
    const { app } = await createApp("tok", { runner, autoPipeline: false });
    const authed = { authorization: "Bearer tok" };
    try {
      process.env.UNVIBE_REPO_ROOTS = "";
      const repoId = await addRepo(app, authed, dir);
      const created = await app.inject({
        method: "POST",
        url: "/api/reviews",
        headers: authed,
        payload: { repoId, pr: 7 },
      });
      const id = (created.json() as { review: { id: string } }).review.id;
      await waitReady(app, authed, id);
      ghDead = true;
      const refreshed = await app.inject({
        method: "POST",
        url: `/api/reviews/${id}/refresh`,
        headers: authed,
      });
      expect(refreshed.statusCode).toBe(502);
      const body = refreshed.json() as { error: string; code?: string; detail?: string };
      expect(body.code).toBe("github-unreachable");
      expect(body.detail).toBe("command not found");
    } finally {
      await app.close();
    }
  });

  it("a deleted PR branch refuses 502 with a branch-deleted code naming the branch", async () => {
    const { dir, head } = await makeRepo();
    const fake = new FakeCommandRunner();
    fake.enqueue(view(head));
    const { app } = await createApp("tok", { runner: makeRunner(fake), autoPipeline: false });
    const authed = { authorization: "Bearer tok" };
    try {
      process.env.UNVIBE_REPO_ROOTS = "";
      const repoId = await addRepo(app, authed, dir);
      const created = await app.inject({
        method: "POST",
        url: "/api/reviews",
        headers: authed,
        payload: { repoId, pr: 7 },
      });
      const id = (created.json() as { review: { id: string } }).review.id;
      await waitReady(app, authed, id);
      // The branch is gone from the fork: gh still reports the PR, but the
      // commit is nowhere to be found (not in the pull ref, not locally).
      fake.enqueue(view("0123456789abcdef0123456789abcdef01234567"));
      const refreshed = await app.inject({
        method: "POST",
        url: `/api/reviews/${id}/refresh`,
        headers: authed,
      });
      expect(refreshed.statusCode).toBe(502);
      const body = refreshed.json() as { error: string; code?: string };
      expect(body.code).toBe("branch-deleted");
      expect(body.error).toMatch(/feature/);
    } finally {
      await app.close();
    }
  });
});
