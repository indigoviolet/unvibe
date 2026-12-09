/**
 * Shared fakes for the #443 Related PRs journey + tour.
 *
 * A 3-PR implicit stack (11/12/13) over one scratch repo; the reviewed
 * PR is 12, whose description references #20 and whose diff references
 * #21. The stub `gh` serves the PR views, the stacks GraphQL query, and
 * empty comment lists. The reader answers from the journey-only
 * `related-prs` replay recording (matched by `related-prs-marker`).
 */
import { writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import type { RunningService } from "../service-harness.js";
import { apiJson } from "./journey-helpers.js";

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", args, { cwd, stdio: "ignore" });
}

/** Scratch repo: main → feature-11 → feature (reviewed) → feature-13. */
export function makeRelatedRepo(dir: string): { dir: string; featureSha: string } {
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "T");
  writeFileSync(path.join(dir, "app.py"), "def beta():\n    return 1\n");
  git(dir, "add", ".");
  git(dir, "commit", "-m", "base");
  git(dir, "checkout", "-b", "feature-11");
  writeFileSync(path.join(dir, "app.py"), "def beta():\n    return 2\n");
  git(dir, "commit", "-am", "base change");
  git(dir, "checkout", "-b", "feature");
  writeFileSync(
    path.join(dir, "app.py"),
    "# related-prs-marker\ndef beta():\n    # see #21 for the follow-up idea\n    return 3\n",
  );
  git(dir, "commit", "-am", "middle change");
  const featureSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
  git(dir, "checkout", "-b", "feature-13");
  writeFileSync(
    path.join(dir, "app.py"),
    "# related-prs-marker\ndef beta():\n    # see #21 for the follow-up idea\n    return 4\n",
  );
  git(dir, "commit", "-am", "top change");
  git(dir, "checkout", "feature");
  git(dir, "remote", "add", "origin", "https://github.com/acme/related.git");
  return { dir, featureSha };
}

/** Stub `gh`: PR views for the stack (11/12/13) + references (20/21), the stacks query, empty comments. */
export function writeFakeGhRelated(binDir: string, featureSha: string): void {
  const view = (n: number, title: string, body: string, base: string, head: string, oid: string): string =>
    `    ${n}) printf '%s' '${JSON.stringify({ title, body, author: { login: "you" }, state: "OPEN", isDraft: false, baseRefName: base, headRefName: head, headRefOid: oid, url: `https://github.com/acme/related/pull/${n}` })}'; exit 0 ;;`;
  const nodes = JSON.stringify({
    data: {
      repository: {
        pullRequests: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [
            { number: 11, title: "Stack base change", headRefName: "feature-11", baseRefName: "main", isCrossRepository: false, stack: null, stackEntry: null },
            { number: 12, title: "Stack middle change", headRefName: "feature", baseRefName: "feature-11", isCrossRepository: false, stack: null, stackEntry: null },
            { number: 13, title: "Stack top change", headRefName: "feature-13", baseRefName: "feature", isCrossRepository: false, stack: null, stackEntry: null },
          ],
        },
      },
    },
  });
  const script = `#!/bin/sh
if [ "$1" = "pr" ] && [ "$2" = "view" ]; then
  case "$3" in
${view(11, "Stack base change", "Base of the stack.", "main", "feature-11", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")}
${view(12, "Stack middle change", "Follows up on #20.", "feature-11", "feature", featureSha)}
${view(13, "Stack top change", "Top of the stack.", "feature", "feature-13", "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb")}
${view(20, "Helper groundwork", "Lays the groundwork this stack follows up on.", "main", "feat-x", "cccccccccccccccccccccccccccccccccccccccc")}
${view(21, "Follow-up idea", "The idea the middle change borrows.", "main", "feat-y", "dddddddddddddddddddddddddddddddddddddddd")}
  esac
  echo "fake gh: unexpected pr view $3" >&2; exit 1
fi
if [ "$1" = "api" ] && [ "$2" = "graphql" ]; then printf '%s' '${nodes}'; exit 0; fi
case "$*" in *pulls/12/comments*) echo '[]'; exit 0 ;; esac
case "$*" in *issues/12/comments*) echo '[]'; exit 0 ;; esac
echo "fake gh: unexpected call: $*" >&2; exit 1
`;
  writeFileSync(path.join(binDir, "gh"), script, { mode: 0o755 });
}

/** Fake `git`: fail fetch/ls-remote offline, delegate the rest to the real binary. */
export function writeFakeGitNoFetch(binDir: string, realGit: string): void {
  const script = `#!/bin/sh
case "$1" in
  fetch) echo "fake git: fetch stubbed offline (e2e)" >&2; exit 1 ;;
esac
case "$*" in
  *ls-remote*) echo "fake git: ls-remote stubbed offline (e2e)" >&2; exit 1 ;;
esac
exec "${realGit}" "$@"
`;
  writeFileSync(path.join(binDir, "git"), script, { mode: 0o755 });
}

/** Wait until a review's reader job settles. */
export async function waitRelatedReaderDone(
  svc: RunningService,
  id: string,
  timeoutMs = 120_000,
): Promise<void> {
  const start = Date.now();
  for (;;) {
    const jobs = await apiJson(svc, "GET", `/api/jobs?review=${encodeURIComponent(id)}`);
    if (jobs.status !== 200) throw new Error(`jobs failed: ${jobs.status}`);
    const reader = ((jobs.json as { jobs: { kind: string; state: string }[] }).jobs ?? [])
      .filter((j) => j.kind === "reader")
      .at(-1);
    if (reader && ["done", "error", "cancelled"].includes(reader.state)) return;
    if (Date.now() - start > timeoutMs) throw new Error("reader job did not settle in time");
    await new Promise((r) => setTimeout(r, 1000));
  }
}
