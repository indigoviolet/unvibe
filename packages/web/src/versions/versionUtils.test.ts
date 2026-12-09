/**
 * Pure-part tests (M8): layer splitting of expanded prompts, token /
 * cache-rate formatting, job list reduction from WS events.
 */
import { describe, expect, it } from "vitest";
import type { Job } from "@unvibe/shared";
import {
  formatCacheRate,
  formatDurationMs,
  formatLocalTime,
  formatRetryIn,
  formatTokens,
  formatUsageLine,
  isLongRunning,
  pooledCacheRate,
  pooledTokens,
  reduceJobs,
  refreshErrorNotice,
  splitLayers,
} from "./versionUtils.js";

function job(over: Partial<Job> = {}): Job {
  return {
    id: "j1",
    kind: "ask",
    model: "m",
    effort: "",
    priority: 10,
    state: "running",
    ...over,
  };
}

describe("formatTokens", () => {
  it("compacts thousands and millions", () => {
    expect(formatTokens(0)).toBe("0");
    expect(formatTokens(412)).toBe("412");
    expect(formatTokens(1200)).toBe("1.2k");
    expect(formatTokens(42500)).toBe("42.5k");
    expect(formatTokens(250000)).toBe("250k");
    expect(formatTokens(1_200_000)).toBe("1.2M");
    expect(formatTokens(NaN)).toBe("—");
  });
});

describe("formatCacheRate", () => {
  it("prints one decimal or a dash", () => {
    expect(formatCacheRate(0.915)).toBe("91.5%");
    expect(formatCacheRate(0)).toBe("0.0%");
    expect(formatCacheRate(undefined)).toBe("—");
    expect(formatCacheRate(NaN)).toBe("—");
  });
});

describe("pooled usage", () => {
  it("sums tokens and shows the read share as the hit rate", () => {
    const jobs = [
      job({ usage: { inputTokens: 40000, cachedReadTokens: 36000, cachedWriteTokens: 4000, outputTokens: 1000 } }),
      job({ id: "j2", usage: { inputTokens: 10000, cachedReadTokens: 0, cachedWriteTokens: 0, outputTokens: 500 } }),
      job({ id: "j3" }),
    ];
    expect(pooledTokens(jobs)).toEqual({ input: 50000, output: 1500, read: 36000, written: 4000 });
    expect(pooledCacheRate(jobs)).toBeCloseTo(0.4);
    expect(pooledCacheRate([job({ id: "j3" })])).toBeUndefined();
  });

  it("writes without reads show 0 % (#125)", () => {
    const jobs = [
      job({ usage: { inputTokens: 100, cachedReadTokens: 0, cachedWriteTokens: 900, outputTokens: 10 } }),
    ];
    expect(pooledCacheRate(jobs)).toBe(0);
  });

  it("owner #209 fixture: 787,812 read + 6,607 written shows ~99% hit, read and written split", () => {
    const jobs = [
      job({
        usage: { inputTokens: 2, cachedReadTokens: 787812, cachedWriteTokens: 6607, outputTokens: 119 },
      }),
    ];
    expect(pooledTokens(jobs)).toEqual({ input: 2, output: 119, read: 787812, written: 6607 });
    expect(pooledCacheRate(jobs)).toBeCloseTo(787812 / (2 + 787812 + 6607), 6);
    expect(formatTokens(787812)).toBe("788k");
    expect(formatTokens(6607)).toBe("6.6k");
  });
});

describe("formatRetryIn", () => {
  it("counts down in seconds then minutes", () => {
    expect(formatRetryIn(100_045, 100_000)).toBe("retry in 0s");
    expect(formatRetryIn(145_000, 100_000)).toBe("retry in 45s");
    expect(formatRetryIn(220_000, 100_000)).toBe("retry in 2m");
    expect(formatRetryIn(undefined)).toBe("—");
  });
});

describe("reduceJobs", () => {
  it("upserts on job events and ignores the rest", () => {
    const a = job({ id: "a" });
    const b = job({ id: "b", state: "queued" });
    expect(reduceJobs([a], { type: "job", job: b })).toEqual([a, b]);
    const b2 = { ...b, state: "running" as const };
    const next = reduceJobs([a, b], { type: "job", job: b2 });
    expect(next).toEqual([a, b2]);
    expect(reduceJobs([a], { type: "text", jobId: "a", delta: "hi" })).toEqual([a]);
    expect(reduceJobs([a], { type: "error", message: "x" })).toEqual([a]);
  });
});

describe("splitLayers", () => {
  const expanded = [
    "<!-- layer:L0 label:instructions tokens:120 cached:yes -->",
    "Be helpful.",
    "<!-- /layer:L0 -->",
    "",
    "<!-- layer:L1 label:source tokens:4300 cached:yes -->",
    "PR #5020",
    "Diff: 8 hunks",
    "<!-- /layer:L1 -->",
    "",
    "<!-- layer:L4 label:explain tokens:40 cached:no -->",
    "(no text selected)",
    "<!-- /layer:L4 -->",
  ].join("\n");

  it("splits marked spans with flags", () => {
    const sections = splitLayers(expanded);
    expect(sections.map((s) => s.layer)).toEqual(["L0", "L1", "L4"]);
    expect(sections[0]).toMatchObject({ label: "instructions", tokens: 120, cached: true, text: "Be helpful." });
    expect(sections[1].text).toBe("PR #5020\nDiff: 8 hunks");
    expect(sections[2]).toMatchObject({ cached: false, text: "(no text selected)" });
  });

  it("never drops unmarked text", () => {
    expect(splitLayers("plain text")).toEqual([
      { layer: "", label: "text", tokens: 0, cached: false, text: "plain text" },
    ]);
    const mixed = `lead-in\n${expanded}\ntrail-out`;
    const sections = splitLayers(mixed);
    expect(sections[0]).toMatchObject({ layer: "", text: "lead-in" });
    expect(sections[sections.length - 1]).toMatchObject({ layer: "", text: "trail-out" });
    expect(splitLayers("")).toEqual([]);
  });
});

describe("timing helpers (#194)", () => {
  it("formats durations", () => {
    expect(formatDurationMs(400)).toBe("0.4s");
    expect(formatDurationMs(12_000)).toBe("12s");
    expect(formatDurationMs(125_000)).toBe("2m 05s");
    expect(formatDurationMs(undefined)).toBe("—");
    expect(formatLocalTime(undefined)).toBe("—");
    expect(formatLocalTime(0)).toMatch(/\d/);
  });

  it("refresh errors name the real reason (#449)", () => {
    const fail = (status: number, body: unknown): Error =>
      new Error(`POST /api/reviews/r1/refresh: ${status} ${JSON.stringify(body)}`);
    // The review is still opening: say to wait, not that commits failed.
    expect(refreshErrorNotice(fail(409, { error: "the review is still opening", code: "review-opening" }))).toMatch(
      /still opening/i,
    );
    // Unreachable GitHub: gh's own line says how to fix it.
    expect(
      refreshErrorNotice(
        fail(502, { error: "couldn't reach GitHub", code: "github-unreachable", detail: "Could not resolve host" }),
      ),
    ).toBe("Couldn't reach GitHub (gh: Could not resolve host) — showing the last fetched version.");
    // Older services send no detail: the paren-less copy stays.
    expect(refreshErrorNotice(fail(502, { error: "couldn't reach GitHub", code: "github-unreachable" }))).toBe(
      "Couldn't reach GitHub — showing the last fetched version.",
    );
    // Exit-0 garbage names itself.
    expect(
      refreshErrorNotice(
        fail(502, { error: "couldn't reach GitHub", code: "github-unreachable", detail: "returned unexpected output" }),
      ),
    ).toBe("Couldn't reach GitHub (gh: returned unexpected output) — showing the last fetched version.");
    // Deleted branch: plain words.
    expect(
      refreshErrorNotice(
        fail(502, { error: 'the PR\'s branch "feature" isn\'t available — it may have been deleted', code: "branch-deleted" }),
      ),
    ).toMatch(/branch.*deleted/i);
  });

  it("refresh fallback carries the service's message (#449)", () => {
    const fail = (status: number, body: unknown): Error =>
      new Error(`POST /api/reviews/r1/refresh: ${status} ${JSON.stringify(body)}`);
    // A 409 the codes don't cover still says what failed.
    expect(refreshErrorNotice(fail(409, { error: "the review couldn't be opened", code: "review-not-ready" }))).toMatch(
      /couldn't be opened/,
    );
    // An uncoded 500 still says what the service reported.
    expect(refreshErrorNotice(fail(500, { error: "refresh failed: git diff failed for abc123" }))).toMatch(/git diff failed/);
  });

  it("marks a running job over 3x its kind's median", () => {
    const finished = [1000, 2000, 3000].map((d, i) =>
      job({ id: `f${i}`, state: "done", startedAt: 0, finishedAt: d }),
    );
    const slow = job({ id: "slow", state: "running", startedAt: 0, queuedAt: 0 });
    expect(isLongRunning(slow, [...finished, slow], 6001)).toBe(true);
    expect(isLongRunning(slow, [...finished, slow], 5999)).toBe(false);
    // Fewer than 3 samples never marks.
    expect(isLongRunning(slow, [finished[0]!, slow], 999_999)).toBe(false);
  });
});

describe("formatUsageLine (#456)", () => {
  it("leads with the total input: uncached + cache read + cache write", () => {
    expect(formatUsageLine({ input: 16, read: 704_000, written: 24_000, output: 3_000 })).toBe(
      "728k in (96.7% cached: 704k read · 24k written · 16 new) · 3k out",
    );
  });

  it("uses the read share of the same total as the hit rate (writes never count as hits)", () => {
    expect(formatUsageLine({ input: 0, read: 0, written: 10_000, output: 5 })).toBe(
      "10k in (0.0% cached: 0 read · 10k written · 0 new) · 5 out",
    );
  });

  it("drops the parenthetical when there is no cache traffic", () => {
    expect(formatUsageLine({ input: 1_200, output: 300 })).toBe("1.2k in · 300 out");
  });

  it("treats missing counts as zero", () => {
    expect(formatUsageLine({})).toBe("0 in · 0 out");
  });
});
