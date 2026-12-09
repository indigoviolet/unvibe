/**
 * Prompt and pipeline budgets shared by the service and the web.
 * Single source of truth: both sides import these instead of
 * duplicating the numbers.
 *
 * Hunk summaries are capped by the `hunkSummaryLimit` setting (issue
 * #376, default 50) instead of a fixed fan-out constant: at most N
 * hunks per review version are summarised automatically, picked
 * source-first (see `hunk-summary.ts`).
 */

/**
 * Plotline assign-step cap (issue #169): when the reader lands on a
 * degraded rung (files-only or counts-only) with more unassigned hunks
 * than this, the follow-up assign step is skipped and the rest read as
 * "other" — classifying thousands of hunks would cost a second hunk
 * pass. At or under it one small-model job assigns the rest.
 */
export const PLOTLINE_ASSIGN_CAP = 200;

/**
 * Default hard cap for one prompt text in tokens (issues #107, #446).
 * Sized for the 1M-window models Unvibe targets (Opus 5.5, Sonnet 5.5,
 * muse spark, muse wonder): 400k leaves ~600k of the window for the system
 * prompt, tool specs, fetched tool results and long Ask conversations.
 * Models with a 272K window (such as GPT 6.x) can overflow on large reviews
 * at this limit; users on them lower it in Settings. (It was 80k before #446.)
 */
export const BASE_PROMPT_CAP_TOKENS = 400_000;

/**
 * Issue #458: the provider window the fork/resume budget check assumes.
 * The models Unvibe targets have 1M-token windows (Opus/Sonnet 5.5,
 * muse spark/wonder — see above); there is no per-model table (#446),
 * so this single constant stands in. Users on smaller windows lower
 * the pack cap; the headroom below still guards their budget.
 */
export const CONTEXT_WINDOW_TOKENS = 1_000_000;

/**
 * Issue #458: headroom kept clear of the window when forking or
 * resuming. Covers the new prompt, the turn's tool results and reply,
 * and the adapter's own system/tools overhead. The usable budget is
 * `CONTEXT_WINDOW_TOKENS - CONTEXT_HEADROOM_TOKENS`.
 */
export const CONTEXT_HEADROOM_TOKENS = 150_000;
