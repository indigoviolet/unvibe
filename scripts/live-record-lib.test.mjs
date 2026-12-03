// Unit tests for scripts/live-record-lib.mjs (issue #432, option A).
// Run: node --test scripts/live-record-lib.test.mjs (stdlib only, no
// service, no agents, no spend).
import test from "node:test";
import assert from "node:assert/strict";
import { failureReportSpend, isAutoSettled, partitionTermsPresses } from "./live-record-lib.mjs";

test("auto gate: cards present and idle settles even with 0 findings", () => {
  // Findings are not an input: 7 root cards, no busy job, 0 findings.
  assert.equal(isAutoSettled(7, false), true);
});

test("auto gate: fewer than 2 cards never settles", () => {
  assert.equal(isAutoSettled(0, false), false);
  assert.equal(isAutoSettled(1, false), false);
});

test("auto gate: a busy job blocks settling", () => {
  assert.equal(isAutoSettled(7, true), false);
  assert.equal(isAutoSettled(3, true), false);
});

const RATES = { input: 0.1, output: 0.2, cacheRead: 0.002, cacheWrite: 0 };
const ZERO = { inputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0, outputTokens: 0 };

test("failure spend: jobs-table usage wins when present", () => {
  const jobsUsage = { inputTokens: 10350, cachedReadTokens: 0, cachedWriteTokens: 0, outputTokens: 5545 };
  const { totals, spendUsd } = failureReportSpend({ jobsUsage, trackedTotals: ZERO, rates: RATES });
  assert.deepEqual(totals, jobsUsage);
  // 10350/1e6*0.1 + 5545/1e6*0.2 = 0.002144 → $0.0021.
  assert.equal(spendUsd, 0.0021);
});

test("failure spend: falls back to the in-loop tracker when jobs are empty", () => {
  const trackedTotals = { inputTokens: 15579, cachedReadTokens: 43091, cachedWriteTokens: 0, outputTokens: 4211 };
  const { totals, spendUsd } = failureReportSpend({ jobsUsage: ZERO, trackedTotals, rates: RATES });
  assert.deepEqual(totals, trackedTotals);
  assert.ok(spendUsd > 0, `expected real spend, got ${spendUsd}`);
});

test("terms partition: 0 finding cards skips the finding-dependent presses", () => {
  const termsPresses = [
    { card: "problem", terms: ["a"] },
    { card: "central", terms: ["b"] },
  ];
  const { firedTerms, skipped } = partitionTermsPresses(termsPresses, []);
  assert.deepEqual(firedTerms, termsPresses);
  assert.equal(skipped.length, 1);
  assert.match(skipped[0], /0 finding cards/);
});

test("terms partition: finding cards present fires everything, skips nothing", () => {
  const termsPresses = [
    { card: "problem", terms: ["a"] },
    { card: "f1-evidence", terms: ["c"] },
  ];
  const { firedTerms, skipped } = partitionTermsPresses(termsPresses, ["f1-evidence"]);
  assert.deepEqual(firedTerms, termsPresses);
  assert.deepEqual(skipped, []);
});

test("failure spend: zero everywhere stays zero, never NaN", () => {
  const { totals, spendUsd } = failureReportSpend({ jobsUsage: ZERO, trackedTotals: ZERO, rates: RATES });
  assert.deepEqual(totals, ZERO);
  assert.equal(spendUsd, 0);
});
