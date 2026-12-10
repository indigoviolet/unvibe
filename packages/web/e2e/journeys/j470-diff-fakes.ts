/**
 * Shared fakes for the #470 diff-mismatch journey.
 *
 * A scratch seed with a drifted base (M0 -> M1 -> M2, 15-line drift
 * files each) and a PR branch from the new tip M2 (+pr.txt, 1 line),
 * pushed to a local bare origin (file path, no network). Clones are
 * single-branch checkouts of the PR branch with a stale local `main`
 * at M0 and no `origin/main` — the narrowed-clone shape from #470.
 *
 * The stub `gh` serves `pr view 42` with GitHub's counts (1 file,
 * 1 addition, 0 deletions); the stub `git` delegates to the real binary
 * except that, once `flagDir/no-base-fetch` exists, fetches carrying the
 * explicit base refspec (`refs/heads/main`) fail — the forced persistent
 * mismatch for the note half of the journey.
 */
import { writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function blob(lines: number, tag: string): string {
  return Array.from({ length: lines }, (_, i) => `${tag} line ${i + 1}`).join("\n") + "\n";
}

/** Seed + bare origin: base drift M0 -> M1 -> M2, PR branch from M2. */
export function makeDriftedSeed(dir: string, originParent: string): { origin: string; m0: string; m2: string; head: string } {
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "T");
  writeFileSync(path.join(dir, "base.txt"), "base\n");
  git(dir, "add", ".");
  git(dir, "commit", "-m", "M0 base");
  const m0 = git(dir, "rev-parse", "HEAD");
  writeFileSync(path.join(dir, "drift1.txt"), blob(15, "drift1"));
  git(dir, "add", ".");
  git(dir, "commit", "-m", "M1 drift");
  writeFileSync(path.join(dir, "drift2.txt"), blob(15, "drift2"));
  git(dir, "add", ".");
  git(dir, "commit", "-m", "M2 drift");
  const m2 = git(dir, "rev-parse", "HEAD");
  git(dir, "checkout", "-b", "feature");
  writeFileSync(path.join(dir, "pr.txt"), "pr\n");
  git(dir, "add", ".");
  git(dir, "commit", "-m", "PR change");
  const head = git(dir, "rev-parse", "HEAD");
  const origin = path.join(originParent, `origin.git`);
  git(originParent, "init", "--bare", "-q", origin);
  git(dir, "remote", "add", "origin", origin);
  git(dir, "push", "-q", "origin", "main", "feature", "feature:refs/pull/42/head");
  return { origin, m0, m2, head };
}

/** Narrowed clone: single-branch checkout of `feature` + stale local `main` at `m0`. */
export function makeNarrowClone(origin: string, destParent: string, name: string, m0: string): string {
  const work = path.join(destParent, name);
  git(destParent, "clone", "-q", "--single-branch", "--branch", "feature", origin, work);
  git(work, "branch", "main", m0);
  return work;
}

/** Stub `gh`: `pr view 42` with GitHub's counts; everything else empty/offline-safe. */
export function writeFakeGh470(binDir: string, headSha: string): void {
  const viewJson = JSON.stringify({
    title: "Drifted-base PR",
    body: "One-line PR on a drifted base.",
    author: { login: "you" },
    state: "OPEN",
    isDraft: false,
    reviewDecision: "",
    reviewRequests: [],
    latestReviews: [],
    baseRefName: "main",
    headRefName: "feature",
    headRefOid: headSha,
    changedFiles: 1,
    additions: 1,
    deletions: 0,
  });
  const emptyStacks = JSON.stringify({
    data: { repository: { pullRequests: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } },
  });
  const script = `#!/bin/sh
if [ "$1" = "pr" ] && [ "$2" = "view" ]; then
  printf '%s' '${viewJson}'; exit 0
fi
if [ "$1" = "api" ] && [ "$2" = "graphql" ]; then printf '%s' '${emptyStacks}'; exit 0; fi
case "$*" in *pulls/42/comments*) echo '[]'; exit 0 ;; esac
case "$*" in *issues/42/comments*) echo '[]'; exit 0 ;; esac
if [ "$1" = "auth" ] && [ "$2" = "status" ]; then echo "fake-host: Logged in (e2e stub)"; exit 0; fi
if [ "$1" = "api" ] && [ "$2" = "user" ]; then echo '{"login":"you"}'; exit 0; fi
if [ "$1" = "pr" ] && [ "$2" = "list" ]; then echo '[]'; exit 0; fi
echo "fake gh: unexpected call: $*" >&2; exit 1
`;
  writeFileSync(path.join(binDir, "gh"), script, { mode: 0o755 });
}

/**
 * Fake `git`: everything delegates to the real binary, except that once
 * `flagDir/no-base-fetch` exists, fetches carrying the explicit base
 * refspec fail — the base tip stays stale/missing forever.
 */
export function writeFakeGit470(binDir: string, realGit: string, flagDir: string): void {
  const script = `#!/bin/sh
case "$*" in
  *refs/heads/main*)
    if [ -e "${flagDir}/no-base-fetch" ]; then
      echo "fake git: base fetch stubbed stale (e2e)" >&2; exit 1
    fi
    ;;
esac
exec "${realGit}" "$@"
`;
  writeFileSync(path.join(binDir, "git"), script, { mode: 0o755 });
}
