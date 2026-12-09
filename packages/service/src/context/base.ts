/**
 * Base session assembly (PRD §9.2).
 *
 * The base is L0 (system instructions) plus one user message containing
 * L1 + L1b + L2, to which the agent answers "ready". Keyed by
 * (version, guide revision, model). Each conversation is `fork(base)` plus
 * one L4 message; small-model jobs never fork the base and build their
 * own smaller contexts.
 */
import { buildHunkSummaries, buildL1bPinned, buildL1Source, buildL2Ladder } from "./layers.js";
import type { L1Result } from "./layers.js";
import {
  charTokenEstimator,
  DEFAULT_BASE_PROMPT_CAP_TOKENS,
  DEFAULT_LEFTOVER_FLOOR_TOKENS,
  DEFAULT_MIN_L1_TOKENS,
  type TokenEstimator,
} from "./tokens.js";
import type { PromptReviewSnapshot } from "./types.js";

export interface BasePackOptions {
  estimator?: TokenEstimator;
  inlineBudgetTokens?: number;
  /** Hard cap for the L1 text (issue #107); defaults to the ladder's cap. */
  baseCapTokens?: number;
  pinnedHunkHashes?: ReadonlySet<string>;
}

export interface BasePack {
  /** (version, guide revision, model) key. */
  key: string;
  /** The L0 system text (instructions template, rendered). */
  system: string;
  /** One message containing L1 + L1b + L2. */
  user: string;
  l1: string;
  l1b: string;
  l2: string;
  hunkSummaries: string;
  /** True when any layer stepped down from full to stay in budget. */
  overBudget: boolean;
  tokens: number;
}

/** Base key: `<version>/<guideRevision>/<model>`. */
export function baseKey(snapshot: PromptReviewSnapshot): string {
  return `${snapshot.version}/${snapshot.guideRevision}/${snapshot.model}`;
}

/**
 * Build the base pack. Byte-identical for identical inputs: layer builders
 * are pure and concatenated with fixed separators.
 *
 * The whole pack is budgeted (issue #445): L1b + L2 are measured first,
 * then L1 gets what's left, so it steps down its existing rungs (full →
 * files-only → counts-only) as needed. When L1b and L2 alone exceed the
 * cap, they trim by their own rules first — L2's deepest content
 * (finding bodies, then later cards to titles), then pins by recency —
 * each with the same "left out to fit" notice style the other layers
 * use. The hunk summaries keep getting only what is left of the cap
 * after L1 + L1b + L2 (issue #107): the `base_pack` template assembles
 * all of these into one message, so two sections near their own caps
 * could otherwise pass the provider's window. The floor keeps the counts
 * line and its notice.
 *
 * The assembled total is asserted: unreachable by construction (every
 * layer is built to its share of the cap), kept as defence in depth — a
 * plain error beats the provider's "Prompt is too long". The throw below
 * survives only for the genuinely impossible case: fixed content (source
 * head, description, commits) that alone exceeds the budget, so even the
 * cheapest tier of every layer cannot fit.
 */
export function buildBasePack(
  snapshot: PromptReviewSnapshot,
  instructions: string,
  opts: BasePackOptions = {},
): BasePack {
  const estimator = opts.estimator ?? charTokenEstimator;
  const cap = opts.baseCapTokens ?? DEFAULT_BASE_PROMPT_CAP_TOKENS;
  // Measure L1b + L2 first, leaving room for L1's cheapest tier and the
  // summaries floor; trim them when they alone exceed the cap (L2 first —
  // later guide cards are the least central — then pins by recency).
  const fullL1b = buildL1bPinned(snapshot.pinnedCode, { estimator });
  const reserve = DEFAULT_MIN_L1_TOKENS + DEFAULT_LEFTOVER_FLOOR_TOKENS;
  const l2Budget = Math.max(
    DEFAULT_LEFTOVER_FLOOR_TOKENS,
    cap - estimator.estimateTokens(fullL1b) - reserve,
  );
  const l2Ladder = buildL2Ladder(snapshot, { estimator, baseCapTokens: l2Budget });
  const l2 = l2Ladder.text;
  const l1bBudget = Math.max(
    DEFAULT_LEFTOVER_FLOOR_TOKENS,
    cap - estimator.estimateTokens(l2) - reserve,
  );
  const l1b =
    estimator.estimateTokens(fullL1b) <= l1bBudget
      ? fullL1b
      : buildL1bPinned(snapshot.pinnedCode, { estimator, baseCapTokens: l1bBudget });
  // L1 gets what's left and steps down its existing rungs as needed.
  const l1Cap = Math.max(
    DEFAULT_LEFTOVER_FLOOR_TOKENS,
    cap - estimator.estimateTokens(l1b) - estimator.estimateTokens(l2),
  );
  let l1: L1Result;
  try {
    l1 = buildL1Source(snapshot, { ...opts, baseCapTokens: l1Cap });
  } catch {
    throw new Error(
      `Review too large for a guide prompt: ${snapshot.files.length} files ` +
        `(over the ${cap}-token prompt cap even after budgeting each section).`,
    );
  }
  const used =
    estimator.estimateTokens(l1.text) + estimator.estimateTokens(l1b) + estimator.estimateTokens(l2);
  const summariesCap = Math.max(DEFAULT_LEFTOVER_FLOOR_TOKENS, cap - used);
  const hunkSummaries = buildHunkSummaries(snapshot, { ...opts, baseCapTokens: summariesCap });
  const user = [l1.text, l1b, l2].join("\n");
  const total = estimator.estimateTokens(user) + estimator.estimateTokens(hunkSummaries);
  if (total > cap + DEFAULT_LEFTOVER_FLOOR_TOKENS) {
    throw new Error(
      `Review too large for a guide prompt: ${snapshot.files.length} files ` +
        `(over the ${cap}-token prompt cap even after budgeting each section).`,
    );
  }
  return {
    key: baseKey(snapshot),
    system: instructions,
    user,
    l1: l1.text,
    l1b,
    l2,
    hunkSummaries,
    overBudget: l1.overBudget || l2Ladder.overBudget || l1b !== fullL1b,
    tokens: estimator.estimateTokens(user),
  };
}
