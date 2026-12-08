/**
 * Shared fakes for the #449 refresh-failure journey.
 *
 * A scratch repo with a `feature` branch behind remote
 * `acme/widget`; the reviewed PR is 7. The stub `gh` answers `pr view`
 * from a flag file: while the flag is absent the PR view succeeds (so
 * the review opens); once the journey touches the flag, `pr view` fails
 * the way the real CLI does offline (nonzero + stderr). Comment lists
 * and the stacks query always answer empty.
 */
import { writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", args, { cwd, stdio: "ignore" });
}

/** Scratch repo: main + feature, remote acme/widget, PR 7. */
export function makePrRepo(dir: string): { dir: string; headSha: string } {
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "T");
  writeFileSync(path.join(dir, "app.py"), "def widget():\n    return 1\n");
  git(dir, "add", ".");
  git(dir, "commit", "-m", "base");
  git(dir, "checkout", "-b", "feature");
  writeFileSync(path.join(dir, "app.py"), "def widget():\n    return 2\n");
  git(dir, "commit", "-am", "feature work");
  const headSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
  git(dir, "remote", "add", "origin", "https://github.com/acme/widget.git");
  return { dir, headSha };
}

/**
 * Stub `gh`: `pr view 7` succeeds until `flagDir/gh-down` exists, then
 * fails offline-style. Everything else the refresh path touches answers
 * empty. `flagDir` must exist.
 */
export function writeFakeGh449(binDir: string, flagDir: string, headSha: string): void {
  const viewJson = JSON.stringify({
    title: "Widget work",
    body: "Does the widget thing.",
    author: { login: "you" },
    state: "OPEN",
    isDraft: false,
    reviewDecision: "",
    reviewRequests: [],
    latestReviews: [],
    baseRefName: "main",
    headRefName: "feature",
    headRefOid: headSha,
  });
  const emptyStacks = JSON.stringify({
    data: { repository: { pullRequests: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } },
  });
  const script = `#!/bin/sh
FLAG="${flagDir}/gh-down"
if [ "$1" = "pr" ] && [ "$2" = "view" ]; then
  if [ -e "$FLAG" ]; then echo "unable to access 'https://github.com/': Could not resolve host" >&2; exit 1; fi
  printf '%s' '${viewJson}'; exit 0
fi
if [ "$1" = "api" ] && [ "$2" = "graphql" ]; then printf '%s' '${emptyStacks}'; exit 0; fi
case "$*" in *pulls/7/comments*) echo '[]'; exit 0 ;; esac
case "$*" in *issues/7/comments*) echo '[]'; exit 0 ;; esac
if [ "$1" = "auth" ] && [ "$2" = "status" ]; then echo "fake-host: Logged in (e2e stub)"; exit 0; fi
if [ "$1" = "api" ] && [ "$2" = "user" ]; then echo '{"login":"you"}'; exit 0; fi
if [ "$1" = "pr" ] && [ "$2" = "list" ]; then echo '[]'; exit 0; fi
echo "fake gh: unexpected call: $*" >&2; exit 1
`;
  writeFileSync(path.join(binDir, "gh"), script, { mode: 0o755 });
}

/** Fake `git`: fail fetch/ls-remote offline, delegate the rest to the real binary. */
export function writeFakeGit449(binDir: string, realGit: string): void {
  // Match on "$*": the service runs `git -c <credential> fetch …`, so
  // `$1` is `-c`, never `fetch`.
  const script = `#!/bin/sh
case "$*" in
  *fetch*) echo "fake git: fetch stubbed offline (e2e)" >&2; exit 1 ;;
esac
case "$*" in
  *ls-remote*) echo "fake git: ls-remote stubbed offline (e2e)" >&2; exit 1 ;;
esac
exec "${realGit}" "$@"
`;
  writeFileSync(path.join(binDir, "git"), script, { mode: 0o755 });
}
