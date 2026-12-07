/**
 * Related PR reference extraction + prompt section (issue #443). Pure.
 */
import { describe, expect, it } from "vitest";
import {
  extractPrReferences,
  formatRelatedPrsSection,
  stackRelatedShells,
  trimRelatedDescription,
  type RelatedPr,
} from "../src/index.js";

const REPO = "acme/app";

describe("extractPrReferences (#443)", () => {
  it("bare #N resolves to the same repo", () => {
    expect(extractPrReferences({ body: "Fixes #123", repo: REPO })).toEqual([
      { owner: "acme", name: "app", number: 123 },
    ]);
  });
  it("qualified owner/repo#N and PR URLs", () => {
    const refs = extractPrReferences({
      body: "See other/repo#45 and https://github.com/acme/other/pull/67 for context.",
      repo: REPO,
    });
    expect(refs).toEqual([
      { owner: "other", name: "repo", number: 45 },
      { owner: "acme", name: "other", number: 67 },
    ]);
  });
  it("diff references are found after body references, in order", () => {
    const refs = extractPrReferences({
      body: "Follows up on #30.",
      diff: "+// see #31 and other/repo#32",
      repo: REPO,
    });
    expect(refs.map((r) => r.number)).toEqual([30, 31, 32]);
  });
  it("dedupes repeats across description and diff", () => {
    const refs = extractPrReferences({
      body: "Fixes #123, see also https://github.com/acme/app/pull/123.",
      diff: "+// #123 again",
      repo: REPO,
    });
    expect(refs).toEqual([{ owner: "acme", name: "app", number: 123 }]);
  });
  it("ignores self-references in every form", () => {
    const refs = extractPrReferences({
      body: "This is #7. See acme/app#7 and https://github.com/acme/app/pull/7.",
      diff: "+// self #7",
      repo: REPO,
      selfNumber: 7,
    });
    expect(refs).toEqual([]);
  });
  it("self-number on another repo is kept", () => {
    const refs = extractPrReferences({ body: "See other/repo#7.", repo: REPO, selfNumber: 7 });
    expect(refs).toEqual([{ owner: "other", name: "repo", number: 7 }]);
  });
  it("ignores non-references", () => {
    expect(extractPrReferences({ body: "No refs here. C# code, issue# abc.", repo: REPO })).toEqual([]);
    expect(extractPrReferences({ body: "", diff: "", repo: REPO })).toEqual([]);
  });
});

describe("trimRelatedDescription (#443)", () => {
  it("short bodies pass through", () => {
    expect(trimRelatedDescription("A short body.")).toBe("A short body.");
  });
  it("long bodies cut at a word boundary with an ellipsis", () => {
    const body = `${"word ".repeat(200)}end`;
    const trimmed = trimRelatedDescription(body, 600);
    expect(trimmed.length).toBeLessThanOrEqual(601);
    expect(trimmed.endsWith("…")).toBe(true);
    // The cut lands on a space in the original (no mid-word cut).
    const cut = trimmed.slice(0, -1);
    expect(body.startsWith(cut)).toBe(true);
    expect(body[cut.length]).toBe(" ");
  });
});

function pr(n: number, relation: RelatedPr["relation"]): RelatedPr {
  return {
    number: n,
    repo: REPO,
    title: `PR ${n}`,
    state: "OPEN",
    baseRefName: "main",
    headRefName: `feat-${n}`,
    url: `https://github.com/${REPO}/pull/${n}`,
    description: `Body of ${n}.`,
    relation,
    ...(relation === "referenced" ? {} : { position: n, size: 3 }),
  };
}

describe("formatRelatedPrsSection (#443)", () => {
  it("empty renders as nothing (template stays byte-identical)", () => {
    expect(formatRelatedPrsSection(undefined)).toBe("");
    expect(formatRelatedPrsSection([])).toBe("");
  });
  it("lists each PR with an external link and the card instruction", () => {
    const section = formatRelatedPrsSection([pr(11, "earlier"), pr(13, "later"), pr(20, "referenced")]);
    expect(section).toContain("[acme/app#11](https://github.com/acme/app/pull/11)");
    expect(section).toContain("earlier in the stack (position 11 of 3)");
    expect(section).toContain("later in the stack");
    expect(section).toContain("referenced");
    expect(section).toContain('"Related PRs" card');
    expect(section).toContain("immediately after \"The central idea\" card");
    expect(section).toContain("[owner/repo#N](url)");
  });
});

describe("stackRelatedShells (#443)", () => {
  it("splits members into earlier/later around this PR", () => {
    const info = {
      position: 2,
      size: 3,
      rootNumber: 11,
      colorIndex: 0,
      source: "inferred" as const,
      members: [
        { number: 11, title: "base", headRefName: "a", baseRefName: "main" },
        { number: 12, title: "mid", headRefName: "b", baseRefName: "a" },
        { number: 13, title: "top", headRefName: "c", baseRefName: "b" },
      ],
      baseRefName: "main",
    };
    expect(stackRelatedShells(info, 12, REPO)).toEqual([
      { number: 11, relation: "earlier", position: 1, size: 3, repo: REPO },
      { number: 13, relation: "later", position: 3, size: 3, repo: REPO },
    ]);
    expect(stackRelatedShells(undefined, 12, REPO)).toEqual([]);
    expect(stackRelatedShells(info, 99, REPO)).toEqual([]);
  });
});
