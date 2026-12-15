/**
 * Fake `gh` + `git` for the #474 Build guide journey and its tour frame.
 *
 * One scratch repo (acme/app): list searches (authoring 21+23, requested
 * 22+24 direct and 25 team), `pr view` (24 fails so its ingest fails),
 * the stack query (21+22 chained) and the batched status query, plus an
 * offline fake `git` (fetch fails, ls-remote answers the probe).
 * No network beyond loopback.
 *
 * Badges (the overlap hard cases): 21 is stacked and APPROVED, 22 is
 * stacked, draft and APPROVED; 23 is unstacked and APPROVED; 24 and 25
 * carry no badges. The search nodes, `pr view` and the status query
 * agree per PR.
 */
import { writeFileSync } from "node:fs";
import path from "node:path";

/** PR sets served by the fake gh (authoring: 21 + 23; requested: 22 + 24 direct, 25 team; 21+22 stacked). */
function prNode(n: number, title: string, author: string, branch: string, extra = ""): string {
  return `{"__typename":"PullRequest","number":${n},"title":"${title}","author":{"login":"${author}"},"updatedAt":"2026-10-01T00:00:00Z","headRefName":"${branch}","additions":${10 + n},"deletions":${n},"changedFiles":2,"url":"https://github.com/acme/app/pull/${n}","state":"OPEN","isDraft":false${extra}}`;
}

export function writeFakeGh474(binDir: string, logDir: string, headSha: string, pools?: { team?: string[] }): void {
  const authoring = [
    prNode(21, "Build the first guide", "you", "feat-a", `,"reviewDecision":"APPROVED"`),
    prNode(23, "Already has a review", "you", "reviewed-branch", `,"reviewDecision":"APPROVED"`),
  ];
  const direct = [
    `{"__typename":"PullRequest","number":22,"title":"Please review this","author":{"login":"teammate"},"updatedAt":"2026-10-01T00:00:00Z","headRefName":"feat-b","additions":32,"deletions":22,"changedFiles":2,"url":"https://github.com/acme/app/pull/22","state":"OPEN","isDraft":true,"reviewDecision":"APPROVED","reviewRequests":{"nodes":[{"requestedReviewer":{"__typename":"User","login":"reviewer"}}]},"latestReviews":{"nodes":[]}}`,
    `{"__typename":"PullRequest","number":24,"title":"Fails to open","author":{"login":"teammate"},"updatedAt":"2026-10-01T00:00:00Z","headRefName":"broken-branch","additions":34,"deletions":24,"changedFiles":2,"url":"https://github.com/acme/app/pull/24","state":"OPEN","isDraft":false,"reviewRequests":{"nodes":[{"requestedReviewer":{"__typename":"User","login":"reviewer"}}]},"latestReviews":{"nodes":[]}}`,
  ];
  const team =
    pools?.team ??
    [
      `{"__typename":"PullRequest","number":25,"title":"Team asks too","author":{"login":"teammate"},"updatedAt":"2026-10-01T00:00:00Z","headRefName":"team-branch","additions":35,"deletions":25,"changedFiles":2,"url":"https://github.com/acme/app/pull/25","state":"OPEN","isDraft":false,"reviewRequests":{"nodes":[{"requestedReviewer":{"__typename":"Team","slug":"core"}}]},"latestReviews":{"nodes":[]}}`,
    ];
  const stackNodes = [
    `{"number":21,"title":"Build the first guide","headRefName":"feat-a","baseRefName":"main","isCrossRepository":false,"stack":null,"stackEntry":null}`,
    `{"number":22,"title":"Please review this","headRefName":"feat-b","baseRefName":"feat-a","isCrossRepository":false,"stack":null,"stackEntry":null}`,
  ];
  const statusFields: Record<number, { draft: boolean; decision: string }> = {
    21: { draft: false, decision: "APPROVED" },
    22: { draft: true, decision: "APPROVED" },
    23: { draft: false, decision: "APPROVED" },
  };
  const statusNodes = [21, 22, 23, 24, 25]
    .map((n) => {
      const f = statusFields[n] ?? { draft: false, decision: "" };
      return `"pr${n}":{"number":${n},"state":"OPEN","isDraft":${f.draft},"reviewDecision":"${f.decision}","headRefOid":"${headSha}","reviewRequests":{"nodes":[]},"latestReviews":{"nodes":[]}}`;
    })
    .join(",");
  const script = `#!/bin/sh
LOG="${logDir}"
mkdir -p "$LOG"
printf '%s\\n' "$*" >> "$LOG/calls.log"
if [ "$1" = "pr" ] && [ "$2" = "view" ]; then
  n="$3"
  case "$n" in
    21|22|23|25)
      case "$n" in
        21) T="Build the first guide"; D=false; DEC="APPROVED" ;;
        22) T="Please review this"; D=true; DEC="APPROVED" ;;
        23) T="Already has a review"; D=false; DEC="APPROVED" ;;
        25) T="Team asks too"; D=false; DEC="" ;;
      esac
      # The list fixture authors 21 + 23 to you and the rest to
      # teammate; pr view must agree (the confirm screen reads this).
      # Draft/decision agree with the search nodes too.
      case "$n" in
        21|23) A="you" ;; *) A="teammate" ;;
      esac
      printf '{"title":"%s","body":"Body.","author":{"login":"%s"},"state":"OPEN","isDraft":%s,"reviewDecision":"%s","reviewRequests":[],"latestReviews":[],"baseRefName":"main","headRefName":"feature","headRefOid":"${headSha}"}\\n' "$T" "$A" "$D" "$DEC"
      exit 0
      ;;
    # 24 fails, slowly: a real failed ingest takes seconds (fetch, diff
    # attempts), so the retry's working state stays observable.
    24) sleep 4; echo "fake gh: pr view $n is down (e2e)" >&2; exit 1 ;;
    *) echo "fake gh: pr view $n is down (e2e)" >&2; exit 1 ;;
  esac
fi
if [ "$1" = "api" ] && [ "$2" = "graphql" ]; then
  case "$*" in
    *pullRequests\\(*)
      echo '{"data":{"repository":{"pullRequests":{"pageInfo":{"hasNextPage":false,"endCursor":null},"nodes":[${stackNodes.join(",")}]}}}}'
      ;;
    *pullRequest\\(number:*)
      echo '{"data":{"repository":{${statusNodes}}}}'
      ;;
    *reviewed-by:*) echo '{"data":{"search":{"pageInfo":{"hasNextPage":false,"endCursor":null},"nodes":[]}}}' ;;
    *user-review-requested:@me*) echo '{"data":{"search":{"pageInfo":{"hasNextPage":false,"endCursor":null},"nodes":[${direct.join(",")}]}}}' ;;
    *review-requested:@me*) echo '{"data":{"search":{"pageInfo":{"hasNextPage":false,"endCursor":null},"nodes":[${team.join(",")}]}}}' ;;
    *author:@me*|*is:pr*) echo '{"data":{"search":{"pageInfo":{"hasNextPage":false,"endCursor":null},"nodes":[${authoring.join(",")}]}}}' ;;
    *) echo '{"data":{"search":{"pageInfo":{"hasNextPage":false,"endCursor":null},"nodes":[]}}}' ;;
  esac
  exit 0
fi
if [ "$1" = "api" ] && [ "$2" = "user" ]; then echo '{"login":"reviewer"}'; exit 0; fi
if [ "$1" = "auth" ] && [ "$2" = "status" ]; then echo "e2e stub: logged in as reviewer"; exit 0; fi
case "$*" in *pulls/*/comments*) echo '[]'; exit 0 ;; esac
echo "fake gh: unexpected call: $*" >&2; exit 1
`;
  writeFileSync(path.join(binDir, "gh"), script, { mode: 0o755 });
}

/** Fake `git`: fetch fails offline (best-effort); ls-remote answers the
 * readiness probe so the page stays clean. No sleeps: the UI observes
 * the whole ingest through the session's loading state (PR rows read
 * Building… until it settles) and the optimistic retry flip, so the
 * windows stay observable at full speed. */
export function writeFakeGit474(binDir: string, realGit: string, headSha: string): void {
  const script = `#!/bin/sh
case "$1" in
  fetch)
    echo "fake git: fetch stubbed offline (e2e)" >&2
    exit 1
    ;;
esac
case "$*" in
  # Readiness git check: answer the probe so the page stays clean.
  *ls-remote*) printf "${headSha}\tHEAD\n"; exit 0 ;;
esac
exec "${realGit}" "$@"
`;
  writeFileSync(path.join(binDir, "git"), script, { mode: 0o755 });
}

/** Settle the PR lists: the refresh spinner is gone (shared helper). */
export async function settleLists(page: import("@playwright/test").Page): Promise<void> {
  await page.locator(".prblock .spin").waitFor({ state: "detached", timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(500);
}
