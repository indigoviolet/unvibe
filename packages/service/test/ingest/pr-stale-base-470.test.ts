/**
 * #470: opening a PR can show a diff far bigger than the PR (stale or
 * missing base ref).
 *
 * Setup: the remote's base branch moved ahead (M0 -> M1 -> M2 with drift
 * commits), the PR branched from the new tip M2. The local clone is
 * single-branch style (fetch refspec covers only the PR branch) with a
 * stale local `main` at M0 and no `origin/main` — like a narrowed checkout
 * whose remote-tracking ref was never updated.
 *
 * Ingest fetches `refs/pull/<n>/head <base>` best-effort, then takes the
 * merge-base against `origin/<base>`, falling back to bare `<base>`. A bare
 * `git fetch origin <base>` only updates `origin/<base>` through git's
 * opportunistic remote-tracking update, which needs the remote's fetch
 * refspec to cover the branch — here it does not, so `origin/main` stays
 * missing and the fallback resolves against the stale local `main` (M0).
 * merge-base(M0, head) then predates the PR's true base (M2) and the diff
 * swallows the base's own drift: 3 files instead of the PR's 1.
 *
 * Expected (failing before the fix): the PR-sized diff (pr.txt only) with
 * the merge-base at the remote's current base tip.
 *
 * Real `git` against a local bare origin (fast, no network); `gh` faked.
 * Scratch repos only — never the owner's private PR data.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { CommandRunner, RunOptions, RunResult } from "../../src/exec/index.js";
import { FakeCommandRunner, RealCommandRunner } from "../../src/exec/index.js";
import { ingestReview } from "../../src/ingest/index.js";

const real = new RealCommandRunner();

async function git(cwd: string, ...args: string[]): Promise<string> {
  const res = await real.run("git", { args, cwd });
  if (res.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
  return res.stdout.trim();
}

/**
 * Seed: main M0 (base.txt) -> M1 (+drift1.txt) -> M2 (+drift2.txt), then
 * feature branched from M2 (+pr.txt). Push main, feature and the pull
 * ref to a bare origin, then make a SINGLE-BRANCH clone of feature only
 * with a stale local `main` at M0 and no `origin/main`.
 */
async function makeSingleBranchClone(): Promise<{
  work: string;
  m2: string;
  head: string;
}> {
  const seed = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-470-seed-"));
  await git(seed, "init", "-b", "main");
  await git(seed, "config", "user.email", "test@example.com");
  await git(seed, "config", "user.name", "Test");
  fs.writeFileSync(path.join(seed, "base.txt"), "base\n");
  await git(seed, "add", ".");
  await git(seed, "commit", "-m", "M0 base");
  const m0 = await git(seed, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(seed, "drift1.txt"), "drift1\n");
  await git(seed, "add", ".");
  await git(seed, "commit", "-m", "M1 drift");
  fs.writeFileSync(path.join(seed, "drift2.txt"), "drift2\n");
  await git(seed, "add", ".");
  await git(seed, "commit", "-m", "M2 drift");
  const m2 = await git(seed, "rev-parse", "HEAD");
  await git(seed, "checkout", "-b", "feature");
  fs.writeFileSync(path.join(seed, "pr.txt"), "pr\n");
  await git(seed, "add", ".");
  await git(seed, "commit", "-m", "PR change");
  const head = await git(seed, "rev-parse", "HEAD");

  const origin = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-470-origin-"));
  await git(origin, "init", "--bare", "-q");
  await git(seed, "remote", "add", "origin", origin);
  await git(seed, "push", "-q", "origin", "main", "feature", "feature:refs/pull/42/head");

  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-470-work-"));
  const work = path.join(parent, "work");
  await git(parent, "clone", "-q", "--single-branch", "--branch", "feature", origin, work);
  // Stale local base (the checkout predates the base's drift) and no
  // origin/main: the narrowed refspec never tracked it.
  await git(work, "branch", "main", m0);
  return { work, m2, head };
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

describe("#470 stale base ref in a narrowed clone", () => {
  it("ingest resolves the merge-base against the fetched base tip, not a stale local base", async () => {
    const { work, m2, head } = await makeSingleBranchClone();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-470-data-"));
    const fake = new FakeCommandRunner();
    fake.enqueue(prView(head));
    const runner: CommandRunner = {
      run: (cmd: string, opts: RunOptions): Promise<RunResult> =>
        cmd === "gh" ? fake.run(cmd, opts) : real.run(cmd, opts),
    };

    const out = await ingestReview({ runner, dataDir }, { repoPath: work, pr: 42 });

    // The true base tip — not the stale local main.
    expect(out.version.mergeBaseSha).toBe(m2);
    // The PR-sized diff: the base's own drift stays out.
    expect(out.files.map((f) => f.path).sort()).toEqual(["pr.txt"]);
    // The fetch updated the remote-tracking ref it resolved against.
    expect(await git(work, "rev-parse", "origin/main")).toBe(m2);
  });
});
