/**
 * Fakes for the design-brief journey (issue #475): two stacked scratch
 * repos behind a fake `gh`, plus a fake `gh repo clone` for companion
 * adds.
 *
 * Repo A (`acme/related`, registered by path): PRs #11 (base) and #12
 * (top) on local branches `rel-11` / `rel-12`, with a native stack in
 * the GraphQL answer. Repo B (`acme/client`, unregistered): PRs #41
 * (base) and #42 (top) on `cli-41` / `cli-42`; added through the real
 * clone path, whose `gh repo clone` call the fake `gh` maps onto the
 * local fixture checkout (offline, no network).
 *
 * `gh pr view` answers per-PR metadata with an empty head OID so the
 * ingest resolves heads from the local branches (no fetch needed).
 *
 * Two further stacked repos (`acme/extra`, `acme/more`, registered by
 * path by the journey) exist only so the confirm screen can reach the
 * brief limits in the UI (#481): related + client + extra is exactly
 * at the 3-repo limit; adding more goes over it.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
import path from "node:path";

function git(dir: string, ...args: string[]): string {
  return execSync(`git ${args.map((a) => `'${a}'`).join(" ")}`, {
    cwd: dir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** Scratch repo with a two-PR stack: main → s1 → s2 (one commit each). */
export function makeStackRepo(
  dir: string,
  branches: [string, string],
  files: { path: string; base: string; head: string; top: string }[],
): { dir: string } {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "T");
  for (const f of files) {
    mkdirSync(path.join(dir, path.dirname(f.path)), { recursive: true });
    writeFileSync(path.join(dir, f.path), f.base);
  }
  git(dir, "add", ".");
  git(dir, "commit", "-m", "base");
  git(dir, "checkout", "-b", branches[0]);
  for (const f of files) {
    writeFileSync(path.join(dir, f.path), f.base + f.head);
  }
  git(dir, "add", ".");
  git(dir, "commit", "-m", `stack base ${branches[0]}`);
  git(dir, "checkout", "-b", branches[1]);
  for (const f of files) {
    writeFileSync(path.join(dir, f.path), f.base + f.head + f.top);
  }
  git(dir, "add", ".");
  git(dir, "commit", "-m", `stack top ${branches[1]}`);
  return { dir };
}

/**
 * Fake `git` (issue #475): `ls-remote` is answered like #474's fake so
 * the readiness probe stays clean (no offline banner); fetch fails
 * offline; everything else delegates to the real binary.
 */
export function writeFakeGitBrief(binDir: string, realGit: string, headSha: string): void {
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

export interface BriefFakePr {
  number: number;
  title: string;
  author: string;
  head: string;
  base: string;
  body: string;
}

const PR_11: BriefFakePr = {
  number: 11,
  title: "Folded base value",
  author: "you",
  head: "rel-11",
  base: "main",
  body: "First paragraph of the folded base.\n\nSecond paragraph with details.",
};
const PR_12: BriefFakePr = {
  number: 12,
  title: "Bump folded value on top",
  author: "teammate",
  head: "rel-12",
  base: "rel-11",
  body: "Builds on the base value.\n\nAdds the top change.",
};
const PR_41: BriefFakePr = {
  number: 41,
  title: "Accept folded lines",
  author: "teammate",
  head: "cli-41",
  base: "main",
  body: "Client accepts folded lines.\n\nFirst step of the companion stack.",
};
const PR_42: BriefFakePr = {
  number: 42,
  // Long enough to wrap/clamp in the narrow source pane (hard case).
  title: "Unfold continuation lines before the cookie jar ever sees them",
  author: "you",
  head: "cli-42",
  base: "cli-41",
  body: "Unfold continuation lines.\n\nSecond step of the companion stack.",
};

const PR_51: BriefFakePr = {
  number: 51,
  title: "Extra base change",
  author: "you",
  head: "ext-51",
  base: "main",
  body: "Extra base change.\n\nFirst step of the extra stack.",
};
const PR_52: BriefFakePr = {
  number: 52,
  title: "Extra top change",
  author: "teammate",
  head: "ext-52",
  base: "ext-51",
  body: "Extra top change.\n\nSecond step of the extra stack.",
};
const PR_61: BriefFakePr = {
  number: 61,
  title: "More base change",
  author: "you",
  head: "more-61",
  base: "main",
  body: "More base change.\n\nFirst step of the more stack.",
};
const PR_62: BriefFakePr = {
  number: 62,
  title: "More top change",
  author: "teammate",
  head: "more-62",
  base: "more-61",
  body: "More top change.\n\nSecond step of the more stack.",
};

/** PRs served per repo key (`owner/name`). */
export const BRIEF_FAKE_PRS: Record<string, BriefFakePr[]> = {
  "acme/related": [PR_11, PR_12],
  "acme/client": [PR_41, PR_42],
  "acme/extra": [PR_51, PR_52],
  "acme/more": [PR_61, PR_62],
};

function stackNode(p: BriefFakePr, position: number, size: number, root: number): object {
  return {
    number: p.number,
    title: p.title,
    headRefName: p.head,
    baseRefName: p.base,
    isCrossRepository: false,
    stack: { number: root, size, baseRefName: "main" },
    stackEntry: { position },
  };
}

function stacksPayload(key: string): string {
  const prs = BRIEF_FAKE_PRS[key] ?? [];
  const root = prs[0]?.number ?? 0;
  const nodes = prs.map((p, i) => stackNode(p, i + 1, prs.length, root));
  return JSON.stringify({
    data: {
      repository: {
        pullRequests: { pageInfo: { hasNextPage: false, endCursor: null }, nodes },
      },
    },
  });
}

function prViewPayload(p: BriefFakePr, oid: string): string {
  return JSON.stringify({
    title: p.title,
    body: p.body,
    author: { login: p.author },
    state: "OPEN",
    isDraft: false,
    reviewDecision: "",
    reviewRequests: [],
    latestReviews: [],
    baseRefName: p.base,
    headRefName: p.head,
    headRefOid: oid,
  });
}

/**
 * Fake `gh`: GraphQL stacks + per-PR view + clone-by-mapping.
 * `cloneMap` maps `owner/name` to the local checkout `gh repo clone`
 * should copy (offline stand-in for the blobless GitHub clone).
 */
export function writeFakeGhBrief(
  binDir: string,
  logDir: string,
  cloneMap: Record<string, string>,
  realGit: string,
  oids: Record<number, string> = {},
): void {
  const byNumber: Record<string, string> = {};
  for (const prs of Object.values(BRIEF_FAKE_PRS)) {
    for (const p of prs) byNumber[String(p.number)] = prViewPayload(p, oids[p.number] ?? "");
  }
  const stackCases = Object.keys(BRIEF_FAKE_PRS)
    .map((key) => {
      const [owner, name] = key.split("/");
      return `    *owner=${owner}*name=${name}*) printf '%s' '${stacksPayload(key).replace(/'/g, "'\\''")}'; exit 0 ;;`;
    })
    .join("\n");
  const script = `#!/bin/sh
LOG="${logDir}"
mkdir -p "$LOG"
printf '%s\\n' "$*" >> "$LOG/calls.log"
if [ "$1" = "api" ] && [ "$2" = "graphql" ]; then
  case "$*" in
${stackCases}
  esac
  echo "fake gh: unexpected graphql: $*" >&2; exit 1
fi
if [ "$1" = "pr" ] && [ "$2" = "view" ]; then
  num="$3"
  case "$num" in
${Object.entries(byNumber)
  .map(([n, json]) => `    ${n}) printf '%s' '${json.replace(/'/g, "'\\''")}' ;;`)
  .join("\n")}
    *) echo "fake gh: unexpected pr number: $num ($*)" >&2; exit 1 ;;
  esac
  exit 0
fi
if [ "$1" = "api" ] && [ "$2" = "user" ]; then echo '{"login":"reviewer"}'; exit 0; fi
if [ "$1" = "auth" ] && [ "$2" = "status" ]; then echo "e2e stub: logged in as reviewer"; exit 0; fi
if [ "$1" = "repo" ] && [ "$2" = "clone" ]; then
  repo="$3"; dest="$4"
  case "$repo" in
${Object.entries(cloneMap)
  .map(([k, v]) => `    "${k}") src="${v}" ;;`)
  .join("\n")}
    *) echo "fake gh: unexpected clone source: $repo" >&2; exit 1 ;;
  esac
  shift 4
  __REALGIT__ clone "$src" "$dest"
  exit "$?"
fi
echo "fake gh: unexpected call: $*" >&2; exit 1
`;
  writeFileSync(path.join(binDir, "gh"), script.split("__REALGIT__").join(realGit), { mode: 0o755 });
}
