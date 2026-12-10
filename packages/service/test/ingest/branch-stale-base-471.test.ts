/**
 * #471: opening a branch review (no PR) can show a diff far bigger than
 * the branch (stale or missing default-branch ref) — the branch analogue
 * of #470.
 *
 * Setup: the remote's default branch moved ahead (M0 -> M1 -> M2 with
 * drift commits), the feature branch forked from the new tip M2. The
 * local clone is single-branch style (fetch refspec covers only the
 * feature branch) with a stale local `main` at M0 and no `origin/main` —
 * like a narrowed checkout whose remote-tracking ref was never updated.
 *
 * Branch ingest fetches only the branch name best-effort, then takes the
 * merge-base against `origin/main` (from `origin/HEAD`), falling back to
 * bare `main`. A bare `git fetch origin feature` never updates
 * `origin/main`, so the fallback resolves against the stale local `main`
 * (M0). merge-base(M0, head) then predates the branch's true base (M2)
 * and the diff swallows the default branch's own drift: 3 files instead
 * of the branch's 1.
 *
 * Expected (failing before the fix): the branch-sized diff
 * (branch.txt only) with the merge-base at the remote's current
 * default tip — on first open (ingest) and on the refresh path
 * (`resolveHead` must fetch the default branch too, so the refresh
 * merge-base reads a fresh tip).
 *
 * Real `git` against a local bare origin (fast, no network); no `gh`
 * (branches need none). Scratch repos only.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { RealCommandRunner } from "../../src/exec/index.js";
import { ingestReview, resolveHead } from "../../src/ingest/index.js";

const real = new RealCommandRunner();

async function git(cwd: string, ...args: string[]): Promise<string> {
  const res = await real.run("git", { args, cwd });
  if (res.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
  return res.stdout.trim();
}

/**
 * Seed: main M0 (base.txt) -> M1 (+drift1.txt) -> M2 (+drift2.txt), then
 * feature branched from M2 (+branch.txt). Push main + feature to a bare
 * origin, then make a SINGLE-BRANCH clone of feature only with a stale
 * local `main` at M0 and no `origin/main`.
 */
async function makeSingleBranchClone(): Promise<{
  work: string;
  m2: string;
  head: string;
}> {
  const seed = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-471-seed-"));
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
  fs.writeFileSync(path.join(seed, "branch.txt"), "branch\n");
  await git(seed, "add", ".");
  await git(seed, "commit", "-m", "branch change");
  const head = await git(seed, "rev-parse", "HEAD");

  const origin = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-471-origin-"));
  await git(origin, "init", "--bare", "-q");
  await git(seed, "remote", "add", "origin", origin);
  await git(seed, "push", "-q", "origin", "main", "feature");

  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-471-work-"));
  const work = path.join(parent, "work");
  await git(parent, "clone", "-q", "--single-branch", "--branch", "feature", origin, work);
  // No upstream: this is what reaches the default-branch fallback (a
  // branch tracking origin/feature would resolve its base at the
  // upstream instead). Stale local default (the checkout predates the
  // default's drift) and no origin/main: the narrowed refspec never
  // tracked it.
  await git(work, "branch", "--unset-upstream", "feature");
  await git(work, "branch", "main", m0);
  return { work, m2, head };
}

describe("#471 stale default branch in a narrowed clone (branch review)", () => {
  it("ingest resolves the merge-base against the fetched default tip, not a stale local main", async () => {
    const { work, m2, head } = await makeSingleBranchClone();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-471-data-"));

    const out = await ingestReview({ runner: real, dataDir }, { repoPath: work, branch: "feature" });

    expect(out.version.headSha).toBe(head);
    // The true default tip — not the stale local main.
    expect(out.version.mergeBaseSha).toBe(m2);
    // The branch-sized diff: the default branch's own drift stays out.
    expect(out.files.map((f) => f.path).sort()).toEqual(["branch.txt"]);
    // The fetch updated the remote-tracking ref it resolved against.
    expect(await git(work, "rev-parse", "origin/main")).toBe(m2);
  });

  it("resolveHead (refresh path) fetches the default branch too", async () => {
    const { work, m2, head } = await makeSingleBranchClone();

    const out = await resolveHead(real, work, { branch: "feature" });

    expect(out.headSha).toBe(head);
    // The refresh merge-base must read a fresh tip.
    expect(await git(work, "rev-parse", "origin/main")).toBe(m2);
  });
});
