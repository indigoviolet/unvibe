// covers: diff-vs-GitHub mismatch note — stale-base narrowed clone opens PR-sized with no note; forced stale base shows the note above the files toolbar with full-width, no-overlap geometry
/**
 * J470 — diff-mismatch note (#470).
 *
 * (a) A narrowed single-branch clone with a stale local base opens the
 * PR with the PR-sized diff and NO note: the explicit-destination base
 * fetch updates `origin/main` and the merge-base lands on the true tip.
 *
 * (b) With base fetches forced stale, the same shape opens with the
 * wrong (drift-swallowing) diff AND the note above the files toolbar:
 * "This diff doesn't match GitHub's: 3 files here, 1 on GitHub. It may
 * include changes that aren't part of this PR." Geometry: the note spans
 * the pane width, never overlaps the toolbar, and wraps cleanly at 960.
 *
 * Boots: one real service over scratch repos with a stub `gh` serving
 * PR 42 (with GitHub's counts) and a stub `git` that fails base fetches
 * once the flag file exists. No agents, no network.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "../network-guard.js";
import { cpuThrottleFromEnv } from "../cpu-throttle.js";
import { SERVICE_ENTRY, startService, type RunningService } from "../service-harness.js";
import {
  apiJson,
  createScratchReview,
  fakeServicePath,
  realGitPath,
  writeFakeShell,
} from "./journey-helpers.js";
import { makeDriftedSeed, makeNarrowClone, writeFakeGh470, writeFakeGit470 } from "./j470-diff-fakes.js";

test.use({ channel: "chromium" });
test.beforeEach(async ({ page }) => {
  await cpuThrottleFromEnv(page);
});
test.skip(!existsSync(SERVICE_ENTRY), "needs `mise run build` first");

const NOTE_MORE = "This diff doesn\u2019t match GitHub\u2019s: 3 files here, 1 on GitHub. It may include changes that aren\u2019t part of this PR.";

let dirs: string[] = [];
let svc: RunningService | null = null;
let m2 = "";
let workA = "";
let workB = "";
let flagDir = "";

test.beforeAll(async () => {
  const tmp = (tag: string): string => {
    const d = mkdtempSync(path.join(os.tmpdir(), `unvibe-j470-${tag}-`));
    dirs.push(d);
    return d;
  };
  const seed = makeDriftedSeed(tmp("seed"), tmp("origin"));
  m2 = seed.m2;
  const clonesParent = tmp("clones");
  workA = makeNarrowClone(seed.origin, clonesParent, "workA", seed.m0);
  workB = makeNarrowClone(seed.origin, clonesParent, "workB", seed.m0);
  const dataDir = tmp("data");
  const fakeBin = tmp("bin");
  flagDir = tmp("flag");
  writeFakeGh470(fakeBin, seed.head);
  writeFakeGit470(fakeBin, realGitPath(), flagDir);
  const fakeShell = writeFakeShell(fakeBin);
  svc = await startService(dataDir, {
    label: "j470",
    extraEnv: { SHELL: fakeShell, PATH: fakeServicePath(fakeBin) },
  });
});

test.afterAll(async () => {
  await svc?.stop().catch(() => {});
  svc = null;
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

function service(): RunningService {
  if (!svc) throw new Error("no service");
  return svc;
}

async function waitReady(id: string, timeoutMs = 90_000): Promise<void> {
  const s = service();
  const start = Date.now();
  for (;;) {
    const snap = await apiJson(s, "GET", `/api/reviews/${encodeURIComponent(id)}`);
    const got = snap.json as { ingest?: { status?: string }; version?: { n?: number }; ingestError?: unknown };
    if ((got.ingest?.status ?? "ready") === "ready" && (got.version?.n ?? 0) >= 1) return;
    if (Date.now() - start > timeoutMs) throw new Error(`review ${id} did not become ready: ${JSON.stringify(got).slice(0, 300)}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

async function openDiffTab(page: import("@playwright/test").Page, reviewId: string): Promise<void> {
  const s = service();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${s.origin}/review/${reviewId}?token=${s.token}`);
  await page.locator('#right [role="tab"]').getByText("Diff").click();
  await expect(page.locator("#right table.diff").first()).toBeVisible({ timeout: 60_000 });
}

test.describe("J470 diff-mismatch note", () => {
  test("stale-base narrowed clone opens PR-sized with no note", async ({ page }) => {
    test.setTimeout(180_000);
    const s = service();
    const reviewId = await createScratchReview(s, workA, { pr: 42 });
    await waitReady(reviewId);

    const snap = await apiJson(s, "GET", `/api/reviews/${encodeURIComponent(reviewId)}`);
    const got = snap.json as {
      version: { mergeBaseSha: string; diffMismatch?: unknown };
      files: { path: string }[];
    };
    expect(got.version.mergeBaseSha).toBe(m2);
    expect(got.files.map((f) => f.path).sort()).toEqual(["pr.txt"]);
    expect(got.version.diffMismatch).toBeUndefined();

    await openDiffTab(page, reviewId);
    await expect(page.getByTestId("diff-mismatch-note")).toHaveCount(0);
    await expect(page.locator("#right").getByText("pr.txt")).toBeVisible();
  });

  test("forced stale base shows the note above the files toolbar", async ({ page }) => {
    test.setTimeout(180_000);
    const s = service();
    writeFileSync(path.join(flagDir, "no-base-fetch"), "stale");
    const reviewId = await createScratchReview(s, workB, { pr: 42 });
    await waitReady(reviewId);

    const snap = await apiJson(s, "GET", `/api/reviews/${encodeURIComponent(reviewId)}`);
    const got = snap.json as {
      version: { diffMismatch?: unknown };
      files: { path: string }[];
    };
    expect(got.files.map((f) => f.path).sort()).toEqual(["drift1.txt", "drift2.txt", "pr.txt"]);
    expect(got.version.diffMismatch).toEqual({
      localFiles: 3,
      ghFiles: 1,
      localAdditions: 31,
      localDeletions: 0,
      ghAdditions: 1,
      ghDeletions: 0,
    });

    await openDiffTab(page, reviewId);
    const note = page.getByTestId("diff-mismatch-note");
    await expect(note).toBeVisible({ timeout: 30_000 });
    await expect(note).toHaveText(NOTE_MORE);

    // The note sits directly above the Files/filter toolbar: full pane
    // width, no overlap, and it wraps cleanly at 960.
    const toolBox = (await page.locator("#right .dtool").first().boundingBox())!;
    const noteBox = (await note.boundingBox())!;
    // Full pane width: same width and left edge as the toolbar.
    expect(Math.abs(noteBox.width - toolBox.width)).toBeLessThanOrEqual(4);
    expect(Math.abs(noteBox.x - toolBox.x)).toBeLessThanOrEqual(2);
    // No overlap: the note ends where the toolbar begins (1px shared border).
    expect(noteBox.y + noteBox.height).toBeLessThanOrEqual(toolBox.y + 1);

    // The Files list opens below the toolbar, under the note.
    await page.locator("#right .dtool").getByRole("button", { name: /file list/i }).click();
    const files = page.locator("#right .files");
    await expect(files).toBeVisible();
    const filesBox = (await files.boundingBox())!;
    expect(noteBox.y + noteBox.height).toBeLessThanOrEqual(filesBox.y + 1);

    // 960: the note wraps inside the narrower pane instead of overflowing.
    await page.setViewportSize({ width: 960, height: 900 });
    await expect(note).toBeVisible();
    const narrowBox = (await note.boundingBox())!;
    const narrowTool = (await page.locator("#right .dtool").boundingBox())!;
    expect(Math.abs(narrowBox.width - narrowTool.width)).toBeLessThanOrEqual(4);
    expect(narrowBox.height).toBeGreaterThan(30);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });
});
