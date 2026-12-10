// covers: refresh failure on open — failing automatic checks stay silent, manual Pull reports the reason
/**
 * J449 — refresh failure on open (#449).
 *
 * A PR review whose `gh` goes down after the open: the automatic
 * check-on-open fails silently (no toast), while a manual Pull press
 * reports the real reason ("Couldn't reach GitHub").
 *
 * Boots: ONE real service over a scratch repo with a stub `gh` serving
 * PR 7; the flag file flips `gh pr view` to offline-style failure once
 * the review is open (so the open itself succeeds). No agents, no network.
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
import { makePrRepo, writeFakeGh449, writeFakeGit449 } from "./j449-refresh-fakes.js";

test.use({ channel: "chromium" });
test.beforeEach(async ({ page }) => {
  await cpuThrottleFromEnv(page);
});
test.skip(!existsSync(SERVICE_ENTRY), "needs `mise run build` first");

let dirs: string[] = [];
let svc: RunningService | null = null;
let reviewId = "";
let flagDir = "";

test.beforeAll(async () => {
  const tmp = (tag: string): string => {
    const d = mkdtempSync(path.join(os.tmpdir(), `unvibe-j449-${tag}-`));
    dirs.push(d);
    return d;
  };
  const repo = makePrRepo(tmp("repo"));
  const dataDir = tmp("data");
  const fakeBin = tmp("bin");
  flagDir = tmp("flag");
  writeFakeGh449(fakeBin, flagDir, repo.headSha);
  writeFakeGit449(fakeBin, realGitPath());
  const fakeShell = writeFakeShell(fakeBin);
  svc = await startService(dataDir, {
    label: "j449",
    extraEnv: { SHELL: fakeShell, PATH: fakeServicePath(fakeBin) },
  });
  reviewId = await createScratchReview(svc, repo.dir, { pr: 7 });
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

async function waitReady(id: string, timeoutMs = 60_000): Promise<void> {
  const s = service();
  const start = Date.now();
  for (;;) {
    const snap = await apiJson(s, "GET", `/api/reviews/${encodeURIComponent(id)}`);
    const got = snap.json as { ingest?: { status?: string }; version?: { n?: number } };
    if ((got.ingest?.status ?? "ready") === "ready" && (got.version?.n ?? 0) >= 1) return;
    if (Date.now() - start > timeoutMs) throw new Error("review did not become ready");
    await new Promise((r) => setTimeout(r, 250));
  }
}


test.describe("J449 refresh failure", () => {
  test("a failing automatic check stays silent", async ({ page }) => {
    test.setTimeout(60_000);
    const s = service();
    // GitHub goes down after a successful open: the check-on-open fails.
    await waitReady(reviewId);
    writeFileSync(path.join(flagDir, "gh-down"), "down");
    const responded = page.waitForResponse(
      (r) => r.url().includes("/refresh") && r.request().method() === "POST",
      { timeout: 60_000 },
    );
    await page.goto(`${s.origin}/review/${reviewId}?token=${s.token}`);
    // The automatic check runs and fails (gh is down): wait on its
    // request finishing, not a sleep.
    const resp = await responded;
    expect(resp.status()).toBe(502);
    // The page is open (Debug shows) while any toast from that failure
    // would still be on screen — invert an appearance wait, since a
    // transient toast always passes a hidden-assertion eventually.
    await expect(page.getByRole("link", { name: "Debug" })).toBeVisible({ timeout: 60_000 });
    const appeared = await page
      .waitForSelector("#toast:not([hidden])", { timeout: 5_000 })
      .then(
        () => true,
        () => false,
      );
    expect(appeared).toBe(false);
  });

  test("a manual Pull reports the real reason", async ({ page }) => {
    test.setTimeout(60_000);
    const s = service();
    await waitReady(reviewId);
    // Independent of test order: the flag may already be set.
    writeFileSync(path.join(flagDir, "gh-down"), "down");
    await page.goto(`${s.origin}/review/${reviewId}?token=${s.token}`);
    await expect(page.getByRole("link", { name: "Debug" })).toBeVisible({ timeout: 60_000 });
    const responded = page.waitForResponse(
      (r) => r.url().includes("/refresh") && r.request().method() === "POST",
      { timeout: 60_000 },
    );
    await page.locator("#reviewbar").getByRole("button", { name: "Pull new commits from GitHub", exact: true }).click();
    const resp = await responded;
    expect(resp.status()).toBe(502);
    await expect(page.locator("#toast")).toContainText("Couldn't reach GitHub (gh: unable to access", { timeout: 15_000 });
  });
});
