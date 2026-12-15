/**
 * #459: stacked PR retargeted to main and rebased.
 *
 * PR B is stacked on PR A. After ingest, A squash-merges into main, B is
 * retargeted to main (`gh` reports `baseRefName: main`) and rebased onto
 * the new main tip, then the review refreshes.
 *
 * The managed clone's `origin/main` is stale (no fetch has run since the
 * squash-merge): refresh must fetch the PR's *current* base tip before
 * computing the merge-base, or `merge-base(stale-origin/main, head)` lands
 * on the pre-merge main and the stored commit list, version diff and
 * `sinceHunks` all inflate with main's drift.
 *
 * Expected: B's commits only, the diff holding B's own changes against
 * main, and `sinceHunks` covering only B's real changes (here: none — B
 * itself did not change, only its base moved).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { CommandRunner, RunOptions, RunResult } from "../src/exec/index.js";
import { FakeCommandRunner, RealCommandRunner } from "../src/exec/index.js";
import type { ReviewSnapshot } from "@unvibe/shared";

const real = new RealCommandRunner();
const authed = { authorization: "Bearer tok" };

async function git(cwd: string, ...args: string[]): Promise<string> {
  const res = await real.run("git", { args, cwd });
  if (res.code !== 0) throw new Error(`git ${args.join(" ")}: ${res.stderr}`);
  return res.stdout.trim();
}

function ghPrView(opts: { baseRefName: string; headRefName: string; headRefOid: string }): {
  cmd: string;
  stdout: string;
  stderr: string;
  code: number;
} {
  return {
    cmd: "gh",
    stdout: JSON.stringify({
      title: "Stacked feature",
      body: "",
      author: { login: "you" },
      state: "OPEN",
      isDraft: false,
      baseRefName: opts.baseRefName,
      headRefName: opts.headRefName,
      headRefOid: opts.headRefOid,
    }),
    stderr: "",
    code: 0,
  };
}

/**
 * Repo: main(M0: base.txt) -> stacked-a(A1: +a.txt) -> feature-b(B1: +b.txt).
 * `origin/main` points at the pre-merge M0 (stale managed clone); the bare
 * `main` is the live local branch.
 */
async function makeStackedRepo(): Promise<{ dir: string; m0: string; a1: string; b1: string }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-459-"));
  await git(dir, "init", "-b", "main");
  await git(dir, "config", "user.email", "t@example.com");
  await git(dir, "config", "user.name", "T");
  fs.writeFileSync(path.join(dir, "base.txt"), "base\n");
  await git(dir, "add", ".");
  await git(dir, "commit", "-m", "base");
  const m0 = await git(dir, "rev-parse", "HEAD");
  await git(dir, "checkout", "-b", "stacked-a");
  fs.writeFileSync(path.join(dir, "a.txt"), "a\n");
  await git(dir, "add", ".");
  await git(dir, "commit", "-m", "stacked base change");
  const a1 = await git(dir, "rev-parse", "HEAD");
  await git(dir, "checkout", "-b", "feature-b");
  fs.writeFileSync(path.join(dir, "b.txt"), "b\n");
  await git(dir, "add", ".");
  await git(dir, "commit", "-m", "stacked feature change");
  const b1 = await git(dir, "rev-parse", "HEAD");
  // Stale remote-tracking ref: the managed clone has not fetched since M0.
  await git(dir, "update-ref", "refs/remotes/origin/main", m0);
  return { dir, m0, a1, b1 };
}

async function waitReady(
  inject: (o: { method: string; url: string; headers: unknown }) => Promise<{ statusCode: number; json(): unknown }>,
  id: string,
): Promise<ReviewSnapshot> {
  const start = Date.now();
  while (Date.now() - start < 15000) {
    const got = await inject({ method: "GET", url: `/api/reviews/${id}`, headers: authed });
    if (got.statusCode === 200) {
      const snap = got.json() as ReviewSnapshot;
      if ((snap.ingest?.status ?? "ready") === "ready" && (snap.version?.n ?? 0) >= 1) return snap;
      if ((snap.ingest?.status ?? "") === "failed") throw new Error(`ingest failed: ${snap.ingest?.error ?? ""}`);
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("timed out waiting for ingest");
}

describe("#459 stacked retarget + rebase refresh", () => {
  it("uses the PR's current base: B's commits, B's diff, no drift in sinceHunks", async () => {
    const { createApp } = await import("../src/server.js");
    const { dir, b1 } = await makeStackedRepo();

    const fake = new FakeCommandRunner();
    fake.enqueue(ghPrView({ baseRefName: "stacked-a", headRefName: "feature-b", headRefOid: b1 }));

    // Fresh main tip once A squash-merges (set below); the fetch stub
    // emulates `git fetch origin main` bringing `origin/main` up to it.
    let freshMain = "";
    const fetchCmds: string[] = [];
    const runner: CommandRunner = {
      run: async (cmd: string, opts: RunOptions): Promise<RunResult> => {
        if (cmd === "gh") return fake.run(cmd, opts);
        if (cmd === "git" && opts.args.includes("fetch")) {
          fetchCmds.push(opts.args.join(" "));
          if (opts.args.some((a) => a.includes("main")) && freshMain) {
            await git(dir, "update-ref", "refs/remotes/origin/main", freshMain);
          }
          return { stdout: "", stderr: "", code: 0 };
        }
        return real.run(cmd, opts);
      },
    };

    const { app } = await createApp("tok", { runner, autoPipeline: false });
    try {
      process.env.UNVIBE_REPO_ROOTS = "";
      const added = await app.inject({ method: "POST", url: "/api/repos", headers: authed, payload: { path: dir } });
      const repoId = (added.json() as { repos: { id: string }[] }).repos.find((r) => r.id !== "demo")!.id;
      const created = await app.inject({ method: "POST", url: "/api/reviews", headers: authed, payload: { repoId, pr: 10 } });
      expect([201, 202]).toContain(created.statusCode);
      const id = (created.json() as { review: { id: string } }).review.id;
      const v1 = await waitReady((o) => app.inject({ ...o, headers: authed }), id);
      expect(v1.commits?.map((c) => c.subject)).toEqual(["stacked feature change"]);
      expect(v1.version.baseRef).toBe("stacked-a");

      // A squash-merges into main (new commit, new tip; origin/main stays stale).
      await git(dir, "checkout", "main");
      fs.writeFileSync(path.join(dir, "a.txt"), "a\n");
      await git(dir, "add", ".");
      await git(dir, "commit", "-m", "squash stacked-a");
      freshMain = await git(dir, "rev-parse", "HEAD");

      // B is retargeted to main and rebased onto it.
      await git(dir, "checkout", "feature-b");
      await git(dir, "rebase", "main");
      const b1prime = await git(dir, "rev-parse", "HEAD");
      expect(b1prime).not.toBe(b1);

      // gh now reports the new base.
      fake.enqueue(ghPrView({ baseRefName: "main", headRefName: "feature-b", headRefOid: b1prime }));
      const refreshed = await app.inject({ method: "POST", url: `/api/reviews/${id}/refresh`, headers: authed });
      expect(refreshed.statusCode).toBe(200);
      expect(refreshed.json()).toMatchObject({ newVersion: true });

      const snap = await waitReady((o) => app.inject({ ...o, headers: authed }), id);

      // v2 tracks the PR's current base, not the stored stacked-a ref.
      expect(snap.version.baseRef).toBe("main");
      expect(snap.version.mergeBaseSha).toBe(freshMain);

      // B's commits only — none of main's drift, none of A's content.
      expect(snap.commits?.map((c) => c.sha)).toEqual([b1prime]);

      // The version diff is B's own changes against main.
      expect(snap.files.map((f) => f.path).sort()).toEqual(["b.txt"]);

      // sinceHunks: v1 (B-on-A) vs v2 (B-on-main) share the same B hunks
      // by content — A's move into main is base content on both sides,
      // never diff content — so nothing is flagged since B itself did
      // not change, only its base moved.
      const since = [...(snap.sinceHunks?.added ?? []), ...(snap.sinceHunks?.changed ?? [])];
      expect(since).toEqual([]);

      // The current base tip was fetched before the merge-base ran.
      expect(fetchCmds.some((c) => c.includes("fetch") && c.includes("main"))).toBe(true);
    } finally {
      await app.close();
    }
  });
});
