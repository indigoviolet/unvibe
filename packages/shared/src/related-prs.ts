/**
 * Related PRs (issue #443): which other PRs a review's guide should
 * explain itself against.
 *
 * - (a) This PR's stack: the members of its own chain (see `stacks.ts`).
 * - (b) PRs explicitly referenced in its description or diff.
 *
 * Explicitly NOT included: overlap or "related by files" PRs.
 *
 * Everything here is pure (no I/O): extraction from text, description
 * trimming, and the reader-prompt section renderer. Fetching (stack
 * query + `gh pr view` per candidate) lives in the service
 * (`packages/service/src/repos/related.ts`), which stores the result on
 * the review snapshot (`relatedPrs`).
 */

import type { PrStackInfo } from "./stacks.js";

/** A PR reference as extracted from text: owner/name + number. */
export interface PrRef {
  owner: string;
  name: string;
  number: number;
}

/**
 * One related PR as stored on the review snapshot and handed to the
 * reader. `description` is the PR body trimmed to `RELATED_DESC_CHARS`.
 */
export interface RelatedPr {
  number: number;
  /** `owner/name` of the PR's repo. */
  repo: string;
  title: string;
  /** gh `state`: OPEN, CLOSED or MERGED. */
  state: string;
  baseRefName: string;
  headRefName: string;
  url: string;
  /** Trimmed PR body (may be empty). */
  description: string;
  /**
   * Position relative to this PR: earlier/later in its stack, or
   * explicitly referenced from its description or diff.
   */
  relation: "earlier" | "later" | "referenced";
  /** 1-based stack position, when from the stack (earlier/later). */
  position?: number;
  /** Stack size, when from the stack (earlier/later). */
  size?: number;
}

/** Reader-prompt budget (#443): at most this many related PRs. */
export const MAX_RELATED_PRS = 10;

/** Reader-prompt budget (#443): at most this many description chars per PR (~6k total). */
export const RELATED_DESC_CHARS = 600;

const URL_RE = /https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/(\d+)(?![0-9])/g;
const QUALIFIED_RE = /(?:^|[\s(,"'[{:;])([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)#(\d+)(?![0-9])/g;
const BARE_RE = /(?:^|[^\w/#&;])(?:#)(\d+)(?![0-9])/g;

function sameRepo(aOwner: string, aName: string, bOwner: string, bName: string): boolean {
  return aOwner.toLowerCase() === bOwner.toLowerCase() && aName.toLowerCase() === bName.toLowerCase();
}

/**
 * Extract PR references from a description body and a diff, in
 * first-mention order (body first, then diff). Handles `#123`,
 * `owner/repo#123` and `https://github.com/owner/repo/pull/123`.
 * Dedupes, ignores self-references, and never throws.
 *
 * Whether an `#N` is an issue rather than a PR is decided after the
 * fetch (the service skips what `gh pr view` cannot read) — not here.
 */
export function extractPrReferences(args: {
  body?: string;
  diff?: string;
  /** `owner/name` of this PR's repo (bare `#N` resolves here). */
  repo: string;
  /** This PR's number (self-references are ignored). */
  selfNumber?: number;
}): PrRef[] {
  const [selfOwner = "", selfName = ""] = (args.repo ?? "").split("/");
  const out: PrRef[] = [];
  const seen = new Set<string>();
  const push = (owner: string, name: string, number: number): void => {
    if (!owner || !name || !Number.isSafeInteger(number) || number <= 0) return;
    if (args.selfNumber !== undefined && number === args.selfNumber && sameRepo(owner, name, selfOwner, selfName)) {
      return;
    }
    const key = `${owner.toLowerCase()}/${name.toLowerCase()}#${number}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ owner, name, number });
  };
  // URLs first per text (then stripped so the qualified pass below does
  // not re-read their `owner/name` without a `#` — it could not match
  // anyway, but stripping keeps the passes independent).
  for (const text of [args.body ?? "", args.diff ?? ""]) {
    const urls: { index: number; ref: PrRef }[] = [];
    for (const m of text.matchAll(URL_RE)) {
      urls.push({ index: m.index ?? 0, ref: { owner: m[1], name: m[2], number: Number(m[3]) } });
    }
    const stripped = text.replace(URL_RE, (s) => " ".repeat(s.length));
    const rest: { index: number; ref: PrRef }[] = [];
    for (const m of stripped.matchAll(QUALIFIED_RE)) {
      rest.push({ index: m.index ?? 0, ref: { owner: m[1], name: m[2], number: Number(m[3]) } });
    }
    for (const m of stripped.matchAll(BARE_RE)) {
      rest.push({ index: m.index ?? 0, ref: { owner: selfOwner, name: selfName, number: Number(m[1]) } });
    }
    // First-mention order within this text (the space-padded strip
    // keeps indexes aligned with the original). Body block before diff
    // block — callers read the result as first-mention order, body first.
    const all = [...urls, ...rest].sort((a, b) => a.index - b.index);
    for (const e of all) push(e.ref.owner, e.ref.name, e.ref.number);
  }
  return out;
}

/**
 * Trim a related PR's body to the reader budget. Collapses blank-line
 * runs, cuts at a word boundary, and marks the cut. Pure.
 */
export function trimRelatedDescription(body: string, budget: number = RELATED_DESC_CHARS): string {
  const collapsed = body
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (collapsed.length <= budget) return collapsed;
  const cut = collapsed.lastIndexOf(" ", budget);
  const end = cut > budget * 0.5 ? cut : budget;
  return `${collapsed.slice(0, end).trimEnd()}…`;
}

function stackPositionLine(r: RelatedPr): string {
  const pos = r.position !== undefined && r.size !== undefined ? ` (position ${r.position} of ${r.size})` : "";
  return `${r.relation === "earlier" ? "earlier" : "later"} in the stack${pos}`;
}

/**
 * Render the related-PRs context section for the reader prompt. Returns
 * `""` when there are no related PRs, so the template renders
 * byte-identical to a prompt without the section. The section carries
 * both the per-PR context and the "Related PRs" card instruction — both
 * appear ONLY when there are related PRs.
 */
export function formatRelatedPrsSection(related: RelatedPr[] | undefined): string {
  const list = (related ?? []).slice(0, MAX_RELATED_PRS);
  if (list.length === 0) return "";
  const lines: string[] = [
    "",
    "## Related PRs",
    "",
    "Besides this PR's own diff, the following PRs are related to it: some sit earlier or later in its stack, " +
      "others are explicitly referenced from its description or diff. Use them as context for understanding the change — " +
      "not for merge conflicts.",
    "",
  ];
  for (const r of list) {
    const where = r.relation === "referenced" ? "referenced" : stackPositionLine(r);
    lines.push(
      `- [${r.repo}#${r.number}](${r.url}) "${r.title}" — ${r.state}, base \`${r.baseRefName}\` ← head \`${r.headRefName}\`, ${where}`,
    );
    if (r.description) {
      const indented = r.description
        .split("\n")
        .map((l) => (l.trim() === "" ? "" : `  ${l}`))
        .join("\n");
      lines.push(indented);
    }
  }
  lines.push(
    "",
    "Write a \"Related PRs\" card and place it immediately after \"The central idea\" card (third in the guide). The card explains the progression: " +
      "where this PR sits in its stack, what the earlier PRs established, what this one adds on top, and what the later " +
      "ones build next. For each referenced PR, say what it does and how this PR relates to it " +
      "(depends on, completes, follows up on, replaces). This is context for understanding the change, not merge conflicts. " +
      "Follow the same writing rules as the other cards. Mention each PR with a plain external Markdown link " +
      `[owner/repo#N](url) (as listed above): the link opens the PR on GitHub in a new tab and must never open a review.`,
    "",
  );
  return lines.join("\n");
}

/**
 * Split stack members around this PR into earlier/later `RelatedPr`
 * shells (titles/descriptions are filled in after the fetch). Pure over
 * the shared stack source, so the card and the start page's markers read
 * the same data. `members` arrive in review order (bottom first).
 */
export function stackRelatedShells(
  info: PrStackInfo | undefined,
  selfNumber: number,
  repo: string,
): { number: number; relation: "earlier" | "later"; position: number; size: number; repo: string }[] {
  if (!info) return [];
  const selfIdx = info.members.findIndex((m) => m.number === selfNumber);
  if (selfIdx < 0) return [];
  return info.members
    .filter((m) => m.number !== selfNumber)
    .map((m) => {
      const idx = info.members.findIndex((x) => x.number === m.number);
      return {
        number: m.number,
        relation: idx < selfIdx ? ("earlier" as const) : ("later" as const),
        position: idx + 1,
        size: info.members.length,
        repo,
      };
    });
}
