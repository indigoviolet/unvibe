/**
 * Issue #446: the prompt budgets are user settings.
 *
 * `promptSizeLimitTokens` caps the whole base pack; `inlineBudgetTokens`
 * decides when L1 drops the full diff for summaries + tool fetches.
 * Every builder takes them explicitly (no global mutable state), so a
 * lower setting trims the pack the agents receive — and the Debug
 * shared-context view renders from the same settings.
 *
 * Fake data only; no agents, no GitHub.
 */
import { describe, expect, it } from "vitest";
import type { ReviewSnapshot } from "@unvibe/shared";
import { BASE_PROMPT_CAP_TOKENS } from "@unvibe/shared";
import {
  buildBasePack,
  buildLadder,
  charTokenEstimator,
  DEFAULT_INLINE_BUDGET_TOKENS,
  DEFAULT_LEFTOVER_FLOOR_TOKENS,
} from "../src/context/index.js";
import { toPromptSnapshot } from "../src/routes/prompts.js";
import { buildExplainVariables } from "../src/versions/explain.js";

const FILE_COUNT = 24;
const HUNKS_PER_FILE = 2;
/** Padding per hunk so the whole diff is ~60k tokens: whole at the defaults. */
const HUNK_PAD = "x ".repeat(2500).trim();

function reviewSnapshot(): ReviewSnapshot {
  const files: ReviewSnapshot["files"] = [];
  for (let f = 0; f < FILE_COUNT; f++) {
    const fileKey = `src-mod${f}-py`;
    const hunks: ReviewSnapshot["files"][number]["hunks"] = [];
    for (let h = 0; h < HUNKS_PER_FILE; h++) {
      hunks.push({
        contentHash: `s446-${f}-${h}`,
        header: `@@ -${h * 10 + 1},6 +${h * 10 + 1},7 @@ func${h}`,
        newStart: h * 10 + 1,
        newEnd: h * 10 + 7,
        oldStart: h * 10 + 1,
        oldEnd: h * 10 + 6,
        added: 2,
        removed: 1,
        lines: [
          { kind: "ctx", oldLine: h * 10 + 1, newLine: h * 10 + 1, text: `before ${f} ${h} ${HUNK_PAD}` },
          { kind: "del", oldLine: h * 10 + 2, text: `old ${f} ${h}` },
          { kind: "add", newLine: h * 10 + 2, text: `new ${f} ${h}` },
          { kind: "ctx", oldLine: h * 10 + 3, newLine: h * 10 + 4, text: `after ${f} ${h}` },
        ],
      });
    }
    files.push({ fileKey, path: `src/mod${f}.py`, category: "source", hunks });
  }
  return {
    review: {
      id: "rv-446",
      repoId: "demo",
      branch: "budgets",
      prNumber: 4460,
      versions: [],
      currentVersion: 1,
      guidePersonaId: "guide",
      createdAt: Date.now(),
    },
    version: {
      n: 1,
      headSha: "abc1234def5678abc1234def5678abc1234def5",
      mergeBaseSha: "0000000",
      baseRef: "main",
      fetchedAt: Date.now(),
      idMapping: {},
    },
    guideHead: { version: 1, sha: "abc1234def5678abc1234def5678abc1234def5" },
    files,
    ingest: { status: "ready" },
    pages: [{ id: "root", kind: "root", title: "Guide", cards: [] }],
    annotations: [],
    hunkStates: [],
    fileStates: [],
    viewPrefs: { showExistingComments: true, existingCommentsCollapsed: false, hideLevel: "uninteresting" },
    jobs: [],
    contributions: [],
    logTail: [],
    rev: 1,
  };
}

describe("budget settings plumbing (issue #446)", () => {
  it("the whole diff goes in at the defaults", () => {
    const snap = toPromptSnapshot(reviewSnapshot(), { model: "m" });
    const ladder = buildLadder(snap, {
      inlineBudgetTokens: DEFAULT_INLINE_BUDGET_TOKENS,
      baseCapTokens: BASE_PROMPT_CAP_TOKENS,
    });
    expect(ladder.text).not.toContain("over the inline budget");
    expect(ladder.overBudget).toBe(false);
  });

  it("a lower inline limit drops the full diff for summaries + fetches", () => {
    const snap = toPromptSnapshot(reviewSnapshot(), { model: "m" });
    const ladder = buildLadder(snap, {
      inlineBudgetTokens: 1000,
      baseCapTokens: BASE_PROMPT_CAP_TOKENS,
    });
    expect(ladder.overBudget).toBe(true);
    expect(ladder.text).toContain("over the inline budget");
  });

  it("a lower prompt cap trims the pack and stays in budget", () => {
    const snap = toPromptSnapshot(reviewSnapshot(), { model: "m" });
    const full = buildBasePack(snap, "instructions", {
      inlineBudgetTokens: DEFAULT_INLINE_BUDGET_TOKENS,
      baseCapTokens: BASE_PROMPT_CAP_TOKENS,
    });
    expect(full.overBudget).toBe(false);
    const trimmed = buildBasePack(snap, "instructions", {
      inlineBudgetTokens: DEFAULT_INLINE_BUDGET_TOKENS,
      baseCapTokens: 5000,
    });
    expect(trimmed.overBudget).toBe(true);
    expect(trimmed.tokens).toBeLessThanOrEqual(5000 + DEFAULT_LEFTOVER_FLOOR_TOKENS);
    expect(trimmed.user.length).toBeLessThan(full.user.length);
    // The trim is real budgeting, not an estimate wobble.
    expect(full.tokens).toBeGreaterThan(5000 + DEFAULT_LEFTOVER_FLOOR_TOKENS);
  });

  it("the explain pass caps x_hunks at the prompt limit", () => {
    const snap = reviewSnapshot();
    const since = {
      added: [] as string[],
      changed: snap.files.flatMap((f) => f.hunks.map((h) => `h:${f.fileKey}:${h.contentHash}`)),
    };
    const full = buildExplainVariables(snap, since, { capTokens: BASE_PROMPT_CAP_TOKENS });
    expect(full.x_hunks).not.toContain("omitted to fit");
    expect(full.x_hunks).toContain("h:src-mod0-py:s446-0-0");
    const trimmed = buildExplainVariables(snap, since, { capTokens: 2000 });
    expect(trimmed.x_hunks).toContain("omitted to fit the 2000-token prompt cap");
    // The trimmed text fits its own cap (the capper keeps room for the notice).
    expect(charTokenEstimator.estimateTokens(trimmed.x_hunks)).toBeLessThanOrEqual(2000);
  });
});
