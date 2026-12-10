/**
 * #470 accurate by construction: the built diff is compared against
 * `gh pr view` counts; a big mismatch re-fetches the base explicitly and
 * retries once, and a persistent disagreement is kept as `diffMismatch`
 * for the visible note.
 *
 * Setup mirrors pr-stale-base-470 (single-branch clone, stale local base)
 * but the base drift is large (2 × 15-line files), so the stale-base diff
 * (3 files, 31 additions) trips the "big mismatch" bar against GitHub's
 * (1 file, 1 addition). Real `git` against a local bare origin; `gh`
 * faked. Scratch repos only.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { CommandRunner, RunOptions, RunResult } from "../../src/exec/index.js";
import { FakeCommandRunner, RealCommandRunner } from "../../src/exec/index.js";
import { isBigMismatch, mismatchForDiff } from "../../src/ingest/index.js";
import { ingestReview } from "../../src/ingest/index.js";

const real = new RealCommandRunner();

async function git(cwd: string, ...args: string[]): Promise<string> {
  const res = await real.run("git", { args, cwd });
  if (res.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
  return res.stdout.trim();
}

function blob(lines: number, tag: string): string {
  return Array.from({ length: lines }, (_, i) => `${tag} line ${i + 1}`).join("\n") + "\n";
}

/** Seed: main M0 -> M1 (+drift1, 15 lines) -> M2 (+drift2, 15 lines), then feature from M2 (+pr.txt, 1 line). */
async function makeDriftedRepo(): Promise<{ work: string; m0: string; m2: string; head: string }> {
  const seed = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-470c-seed-"));
  await git(seed, "init", "-b", "main");
  await git(seed, "config", "user.email", "test@example.com");
  await git(seed, "config", "user.name", "Test");
  fs.writeFileSync(path.join(seed, "base.txt"), "base\n");
  await git(seed, "add", ".");
  await git(seed, "commit", "-m", "M0 base");
  const m0 = await git(seed, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(seed, "drift1.txt"), blob(15, "drift1"));
  await git(seed, "add", ".");
  await git(seed, "commit", "-m", "M1 drift");
  fs.writeFileSync(path.join(seed, "drift2.txt"), blob(15, "drift2"));
  await git(seed, "add", ".");
  await git(seed, "commit", "-m", "M2 drift");
  const m2 = await git(seed, "rev-parse", "HEAD");
  await git(seed, "checkout", "-b", "feature");
  fs.writeFileSync(path.join(seed, "pr.txt"), "pr\n");
  await git(seed, "add", ".");
  await git(seed, "commit", "-m", "PR change");
  const head = await git(seed, "rev-parse", "HEAD");

  const origin = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-470c-origin-"));
  await git(origin, "init", "--bare", "-q");
  await git(seed, "remote", "add", "origin", origin);
  await git(seed, "push", "-q", "origin", "main", "feature", "feature:refs/pull/42/head");

  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-470c-work-"));
  const work = path.join(parent, "work");
  await git(parent, "clone", "-q", "--single-branch", "--branch", "feature", origin, work);
  await git(work, "branch", "main", m0);
  return { work, m0, m2, head };
}

function prView(head: string): { cmd: string; stdout: string; stderr: string; code: number } {
  return {
    cmd: "gh",
    stdout: JSON.stringify({
      title: "Feature",
      body: "Body.",
      author: { login: "octocat" },
      state: "OPEN",
      isDraft: false,
      baseRefName: "main",
      headRefName: "feature",
      headRefOid: head,
      changedFiles: 1,
      additions: 1,
      deletions: 0,
    }),
    stderr: "",
    code: 0,
  };
}

/** Runner with gh faked; base fetches swallowed while `swallow()` is true, everything else real. */
function makeRunner(
  fake: FakeCommandRunner,
  fetchLog: string[][],
  swallow: () => boolean,
): CommandRunner {
  return {
    run: async (cmd: string, opts: RunOptions): Promise<RunResult> => {
      if (cmd === "gh") return fake.run(cmd, opts);
      if (cmd === "git" && opts.args.includes("fetch")) {
        fetchLog.push(opts.args);
        if (opts.args.some((a) => a.includes("refs/heads/main")) && swallow()) {
          return { stdout: "", stderr: "", code: 0 };
        }
      }
      return real.run(cmd, opts);
    },
  };
}

describe("isBigMismatch", () => {
  it("agrees when the file count matches, whatever the lines", () => {
    expect(isBigMismatch({ files: 2, additions: 100, deletions: 50 }, { files: 2, additions: 1, deletions: 1 })).toBe(false);
  });

  it("fires when files AND churn both differ well beyond tolerance", () => {
    expect(isBigMismatch({ files: 3, additions: 31, deletions: 0 }, { files: 1, additions: 1, deletions: 0 })).toBe(true);
  });

  it("ignores a file-count wobble with only recount-level line noise", () => {
    // A binary file or rename counted on one side only: files differ, no churn.
    expect(isBigMismatch({ files: 2, additions: 10, deletions: 4 }, { files: 1, additions: 10, deletions: 4 })).toBe(false);
    // Small per-file recount drift stays under the line tolerance.
    expect(isBigMismatch({ files: 5, additions: 30, deletions: 12 }, { files: 3, additions: 25, deletions: 10 })).toBe(false);
  });

  it("mismatchForDiff skips the check when gh reports no counts", () => {
    expect(mismatchForDiff({}, "diff --git a/x b/x\n")).toBe(null);
  });
});

describe("#470 retry + note at ingest", () => {
  it("a swallowed first base fetch mismatches, then the retry lands the PR-sized diff with no note", async () => {
    const { work, m2, head } = await makeDriftedRepo();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-470c-data-"));
    const fake = new FakeCommandRunner();
    fake.enqueue(prView(head));
    const fetchLog: string[][] = [];
    let swallowsLeft = 1;
    const runner = makeRunner(fake, fetchLog, () => {
      if (swallowsLeft > 0) {
        swallowsLeft -= 1;
        return true;
      }
      return false;
    });

    const out = await ingestReview({ runner, dataDir }, { repoPath: work, pr: 42 });

    // The retry re-resolved against the fetched tip: PR-sized, no note.
    expect(out.version.mergeBaseSha).toBe(m2);
    expect(out.files.map((f) => f.path).sort()).toEqual(["pr.txt"]);
    expect(out.version.diffMismatch).toBeUndefined();
    // The base refspec went out at least twice (first attempt + retry).
    expect(fetchLog.filter((a) => a.some((x) => x.includes("refs/heads/main"))).length).toBeGreaterThanOrEqual(2);
  });

  it("a persistently unfetchable base keeps the wrong diff AND the mismatch record", async () => {
    const { work, m0, head } = await makeDriftedRepo();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-470c-data-"));
    const fake = new FakeCommandRunner();
    fake.enqueue(prView(head));
    const fetchLog: string[][] = [];
    const runner = makeRunner(fake, fetchLog, () => true);

    const out = await ingestReview({ runner, dataDir }, { repoPath: work, pr: 42 });

    // Still stale — but flagged instead of silently wrong.
    expect(out.version.mergeBaseSha).toBe(m0);
    expect(out.files.map((f) => f.path).sort()).toEqual(["drift1.txt", "drift2.txt", "pr.txt"]);
    expect(out.version.diffMismatch).toEqual({
      localFiles: 3,
      ghFiles: 1,
      localAdditions: 31,
      localDeletions: 0,
      ghAdditions: 1,
      ghDeletions: 0,
    });
  });
});

describe("#470 note on refresh", () => {
  it("a rebased head over a moved base records the mismatch on the new version", async () => {
    const { createApp } = await import("../../src/server.js");
    // Same drifted shape, but the clone starts life knowing the seed so
    // the test can advance the remote afterwards (full clone, real pushes).
    const seed = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-470r-seed-"));
    await git(seed, "init", "-b", "main");
    await git(seed, "config", "user.email", "test@example.com");
    await git(seed, "config", "user.name", "Test");
    fs.writeFileSync(path.join(seed, "base.txt"), "base\n");
    await git(seed, "add", ".");
    await git(seed, "commit", "-m", "M0 base");
    fs.writeFileSync(path.join(seed, "drift1.txt"), blob(15, "drift1"));
    await git(seed, "add", ".");
    await git(seed, "commit", "-m", "M1 drift");
    fs.writeFileSync(path.join(seed, "drift2.txt"), blob(15, "drift2"));
    await git(seed, "add", ".");
    await git(seed, "commit", "-m", "M2 drift");
    const m2 = await git(seed, "rev-parse", "HEAD");
    await git(seed, "checkout", "-b", "feature");
    fs.writeFileSync(path.join(seed, "pr.txt"), "pr\n");
    await git(seed, "add", ".");
    await git(seed, "commit", "-m", "PR change");
    const f1 = await git(seed, "rev-parse", "HEAD");
    const origin = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-470r-origin-"));
    await git(origin, "init", "--bare", "-q");
    await git(seed, "remote", "add", "origin", origin);
    await git(seed, "push", "-q", "origin", "main", "feature", "feature:refs/pull/42/head");
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-470r-work-"));
    const work = path.join(parent, "work");
    await git(parent, "clone", "-q", origin, work);

    const fake = new FakeCommandRunner();
    fake.enqueue(prView(f1));
    // Base fetches pass during ingest, then go dark for the refresh.
    let swallowBase = false;
    const fetchLog: string[][] = [];
    const runner: CommandRunner = {
      run: async (cmd: string, opts: RunOptions): Promise<RunResult> => {
        if (cmd === "gh") return fake.run(cmd, opts);
        if (cmd === "git" && opts.args.includes("fetch")) {
          fetchLog.push(opts.args);
          if (swallowBase && opts.args.some((a) => a.includes("refs/heads/main"))) {
            return { stdout: "", stderr: "", code: 0 };
          }
        }
        return real.run(cmd, opts);
      },
    };
    const { app } = await createApp("tok", { runner, autoPipeline: false });
    const authed = { authorization: "Bearer tok" };
    try {
      process.env.UNVIBE_REPO_ROOTS = "";
      const added = await app.inject({ method: "POST", url: "/api/repos", headers: authed, payload: { path: work } });
      const repoId = (added.json() as { repos: { id: string }[] }).repos.find((r) => r.id !== "demo")!.id;
      const created = await app.inject({ method: "POST", url: "/api/reviews", headers: authed, payload: { repoId, pr: 42 } });
      expect([201, 202]).toContain(created.statusCode);
      const id = (created.json() as { review: { id: string } }).review.id;
      const start = Date.now();
      while (Date.now() - start < 15000) {
        const got = await app.inject({ method: "GET", url: `/api/reviews/${id}`, headers: authed });
        if (got.statusCode === 200) {
          const snap = got.json() as { ingest?: { status?: string }; version?: { n?: number } };
          if ((snap.ingest?.status ?? "ready") === "ready" && (snap.version?.n ?? 0) >= 1) break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      // v1 is clean: the fetched base tip gives the PR-sized diff.
      {
        const got = await app.inject({ method: "GET", url: `/api/reviews/${id}`, headers: authed });
        const snap = got.json() as { version: { mergeBaseSha: string; diffMismatch?: unknown }; files: { path: string }[] };
        expect(snap.version.mergeBaseSha).toBe(m2);
        expect(snap.files.map((f) => f.path).sort()).toEqual(["pr.txt"]);
        expect(snap.version.diffMismatch).toBeUndefined();
      }

      // Base moves ahead (M3, +15 drift lines); the PR rebases onto it.
      await git(seed, "checkout", "-q", "main");
      fs.writeFileSync(path.join(seed, "drift3.txt"), blob(25, "drift3"));
      await git(seed, "add", ".");
      await git(seed, "commit", "-q", "-m", "M3 drift");
      await git(seed, "checkout", "-q", "feature");
      await git(seed, "rebase", "-q", "main");
      const f2 = await git(seed, "rev-parse", "HEAD");
      expect(f2).not.toBe(f1);
      await git(seed, "push", "-q", "--force", "origin", "main", "feature", "feature:refs/pull/42/head");

      // The refresh runs dark: base fetches are swallowed, so the
      // merge-base stays on the stale tip and the diff swallows the
      // base's new drift — flagged on v2 instead of silently wrong.
      swallowBase = true;
      fake.enqueue(prView(f2));
      const refreshed = await app.inject({ method: "POST", url: `/api/reviews/${id}/refresh`, headers: authed });
      expect(refreshed.statusCode).toBe(200);
      expect(refreshed.json()).toMatchObject({ newVersion: true });
      const got = await app.inject({ method: "GET", url: `/api/reviews/${id}`, headers: authed });
      const snap = got.json() as {
        version: { n: number; mergeBaseSha: string; diffMismatch?: unknown };
        files: { path: string }[];
      };
      expect(snap.version.n).toBe(2);
      expect(snap.version.mergeBaseSha).toBe(m2);
      expect(snap.files.map((f) => f.path).sort()).toEqual(["drift3.txt", "pr.txt"]);
      expect(snap.version.diffMismatch).toEqual({
        localFiles: 2,
        ghFiles: 1,
        localAdditions: 26,
        localDeletions: 0,
        ghAdditions: 1,
        ghDeletions: 0,
      });
    } finally {
      await app.close();
    }
  });
});
