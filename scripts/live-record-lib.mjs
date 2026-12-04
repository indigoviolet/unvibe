// Pure helpers for scripts/live-record-demo.mjs (issue #432, option A),
// kept here so they are unit-testable without booting a service.
// No Node APIs beyond imports; no agent calls; no spend.
import { costOf } from "./live-pi-lib.mjs";

/**
 * Auto-gate predicate: the pipeline is settled when the guide has its
 * cards and no job is busy. Findings are deliberately NOT required —
 * the run continues with 0 findings when the critic failed (#433 leaves
 * it retryable rather than repaired; finding-dependent ondemand actions
 * are skipped downstream).
 */
export function isAutoSettled(cards, busy) {
  return cards >= 2 && !busy;
}

/**
 * Split Explain-terms presses into the ones to fire. Option A: with 0
 * findings there are no finding-page cards, so the finding-dependent
 * presses (terms on finding cards) are skipped and logged, never fired.
 * Pure: findingIds come from the live snapshot.
 */
export function partitionTermsPresses(termsPresses, findingIds) {
  const ids = findingIds ?? [];
  const findingTerms = (termsPresses ?? []).filter((t) => ids.includes(t.card));
  const rootTerms = (termsPresses ?? []).filter((t) => !ids.includes(t.card));
  const skipped = [];
  if (ids.length === 0) {
    skipped.push(`finding-dependent terms: 0 finding cards, skipped ${findingTerms.length} finding presses`);
  }
  return { firedTerms: [...rootTerms, ...findingTerms], skipped };
}

/**
 * Failure-path spend: the failed run's report carries the real tracked
 * spend, never $0. Jobs-table usage wins (authoritative, single-counted);
 * when it is all zero (service unreachable) fall back to the in-loop
 * tracker totals. Pure.
 */
export function failureReportSpend({ jobsUsage, trackedTotals, rates }) {
  const zero = { inputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0, outputTokens: 0 };
  const jobs = { ...zero, ...(jobsUsage ?? {}) };
  const tracked = { ...zero, ...(trackedTotals ?? {}) };
  const hasJobs = Object.values(jobs).some((v) => v > 0);
  const totals = hasJobs ? jobs : tracked;
  const spendUsd = Math.round(costOf(totals, rates) * 10000) / 10000;
  return { totals, spendUsd };
}
