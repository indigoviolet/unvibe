/**
 * Related PRs fetch (issue #443): at open (ingest) and on Pull
 * (refresh), with no background polling.
 *
 * Candidates are (a) this PR's own stack chain — resolved from the ONE
 * shared stack source (`fetchOpenPrs` + `resolveStacksForRepo`, the same
 * query and merge the start page's markers read) — plus (b) PRs
 * explicitly referenced in the description or diff
 * (`extractPrReferences`, pure in `@unvibe/shared`).
 *
 * For each candidate the full record (title, state, base/head, trimmed
 * body) comes from one `gh pr view`. What cannot be fetched — another
 * repo the user's gh cannot read, or an `#N` that is an issue rather
 * than a PR — is skipped quietly, with a debug log line. Best effort
 * throughout: any failure yields fewer (or no) related PRs, never an
 * ingest/refresh failure.
 */
import type {
  PrStackInfo,
  RelatedPr,
  Repo,
} from "@unvibe/shared";
import {
  extractPrReferences,
  MAX_RELATED_PRS,
  stackRelatedShells,
  trimRelatedDescription,
} from "@unvibe/shared";
import type { CommandRunner } from "../exec/index.js";
import { runGh } from "../exec/index.js";
import { fetchOpenPrs, resolveStacksForRepo } from "./stacks.js";

const PR_VIEW_FIELDS = "title,body,state,baseRefName,headRefName,url";

interface PrView {
  title: string;
  body: string;
  state: string;
  baseRefName: string;
  headRefName: string;
  url: string;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : null;
}

/** One `gh pr view` for a same- or cross-repo candidate. Null when unreadable. */
async function fetchPrView(
  runner: CommandRunner,
  cwd: string,
  owner: string,
  name: string,
  number: number,
  selfRepo: string,
): Promise<PrView | null> {
  const same = `${owner.toLowerCase()}/${name.toLowerCase()}` === selfRepo.toLowerCase();
  const args = same
    ? ["pr", "view", String(number), "--json", PR_VIEW_FIELDS]
    : ["pr", "view", String(number), "--repo", `${owner}/${name}`, "--json", PR_VIEW_FIELDS];
  try {
    const res = await runGh(runner, args, { args, cwd });
    if (res.code !== 0) {
      console.debug(`[related-prs] skipping ${owner}/${name}#${number}: gh pr view failed`);
      return null;
    }
    const json = asRecord(JSON.parse(res.stdout));
    if (!json) return null;
    return {
      title: typeof json.title === "string" && json.title ? json.title : `${owner}/${name}#${number}`,
      body: typeof json.body === "string" ? json.body : "",
      state: typeof json.state === "string" && json.state ? json.state : "OPEN",
      baseRefName: typeof json.baseRefName === "string" ? json.baseRefName : "",
      headRefName: typeof json.headRefName === "string" ? json.headRefName : "",
      url:
        typeof json.url === "string" && json.url
          ? json.url
          : `https://github.com/${owner}/${name}/pull/${number}`,
    };
  } catch {
    console.debug(`[related-prs] skipping ${owner}/${name}#${number}: gh pr view failed`);
    return null;
  }
}

/**
 * Rebuild a searchable text from stored files (the ingest diff is not
 * stored; hunk lines carry the content reference extraction needs).
 */
export function filesDiffText(files: { hunks: { lines: { kind: string; text: string }[] }[] }[]): string {
  const out: string[] = [];
  for (const f of files) {
    for (const h of f.hunks) {
      for (const l of h.lines) {
        out.push(`${l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "}${l.text}`);
      }
    }
  }
  return out.join("\n");
}

/**
 * Fetch this PR's related PRs: stack chain first (review order), then
 * explicitly referenced PRs in first-mention order. Capped at
 * `MAX_RELATED_PRS`. Never throws — failures yield fewer entries.
 */
export async function fetchRelatedPrs(
  runner: CommandRunner,
  repo: Repo,
  prNumber: number,
  descriptionMarkdown: string,
  diffText: string,
): Promise<RelatedPr[]> {
  if (repo.owner === "local") return [];
  const selfRepo = `${repo.owner}/${repo.name}`;
  let stackInfo: PrStackInfo | undefined;
  try {
    const open = await fetchOpenPrs(runner, repo);
    stackInfo = resolveStacksForRepo(open, selfRepo).get(prNumber);
  } catch {
    stackInfo = undefined;
  }
  const shells = stackRelatedShells(stackInfo, prNumber, selfRepo);
  const shellNumbers = new Set(shells.map((s) => `${s.repo.toLowerCase()}#${s.number}`));
  const refs = extractPrReferences({ body: descriptionMarkdown, diff: diffText, repo: selfRepo, selfNumber: prNumber })
    .filter((r) => !shellNumbers.has(`${r.owner.toLowerCase()}/${r.name.toLowerCase()}#${r.number}`));
  type Candidate = { owner: string; name: string; number: number; relation: RelatedPr["relation"]; position?: number; size?: number };
  const candidates: Candidate[] = [
    ...shells.map((s) => {
      const [owner, name] = s.repo.split("/");
      return { owner, name, number: s.number, relation: s.relation, position: s.position, size: s.size };
    }),
    ...refs.map((r) => ({ owner: r.owner, name: r.name, number: r.number, relation: "referenced" as const })),
  ].slice(0, MAX_RELATED_PRS);
  const out: RelatedPr[] = [];
  for (const c of candidates) {
    const view = await fetchPrView(runner, repo.localPath, c.owner, c.name, c.number, selfRepo);
    if (!view) continue;
    out.push({
      number: c.number,
      repo: `${c.owner}/${c.name}`,
      title: view.title,
      state: view.state,
      baseRefName: view.baseRefName,
      headRefName: view.headRefName,
      url: view.url,
      description: trimRelatedDescription(view.body),
      relation: c.relation,
      ...(c.position !== undefined ? { position: c.position } : {}),
      ...(c.size !== undefined ? { size: c.size } : {}),
    });
  }
  return out;
}
