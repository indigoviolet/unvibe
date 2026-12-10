// covers: history menu after a rebase — honest line for the rebased-away guide commit, no made-up counts
/**
 * J459 — history menu after a rebase (#459).
 *
 * When the guide's commit is no longer on the branch (amended/rebased
 * away), the history button must not claim "N new commits": it shows the
 * honest "The branch was rebased or its base changed since the guide was
 * written" line, with no dot and no guide/new hints in the menu.
 *
 * Boots: one replay service over a scratch repo. The guide lands at the
 * head, the head is amended (new sha), then Pull refreshes and the menu
 * is opened.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "path";
import { expect, test } from "../network-guard.js";
import { cpuThrottleFromEnv } from "../cpu-throttle.js";
import { SERVICE_ENTRY, startService, type RunningService } from "../service-harness.js";
import { apiJson, createScratchReview, git } from "./journey-helpers.js";

test.use({ channel: "chromium" });
test.beforeEach(async ({ page }) => {
  await cpuThrottleFromEnv(page);
});
test.skip(!existsSync(SERVICE_ENTRY), "needs `mise run build` first");

const HONEST_LINE = "The branch was rebased or its base changed since the guide was written";

async function initRepo(): Promise<string> {
  const repoDir = mkdtempSync(path.join(os.tmpdir(), "unvibe-j459-repo-"));
  await git(repoDir, "init", "-b", "main");
  await git(repoDir, "config", "user.email", "t@example.com");
  await git(repoDir, "config", "user.name", "T");
  writeFileSync(path.join(repoDir, "app.py"), "x = 1\n");
  await git(repoDir, "add", ".");
  await git(repoDir, "commit", "-m", "base");
  await git(repoDir, "checkout", "-b", "feature");
  for (let i = 0; i < 3; i++) {
    writeFileSync(path.join(repoDir, "app.py"), `x = 1\ny = ${i}\n`);
    await git(repoDir, "add", "app.py");
    await git(repoDir, "commit", "-m", `feature piece ${i}`);
  }
  return repoDir;
}

async function waitForGuideCards(svc: RunningService, reviewId: string, timeoutMs = 90_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const snap = await apiJson(svc, "GET", `/api/reviews/${reviewId}`);
    const pages = (snap.json as { pages?: { cards: unknown[] }[] }).pages ?? [];
    if (pages.some((p) => p.cards.length > 0)) return;
    if (Date.now() - deadline > 0) throw new Error("guide cards did not appear on the scratch review");
    await new Promise((r) => setTimeout(r, 500));
  }
}

test.describe("J459 rebased-away guide commit", () => {
  let repoDir = "", dataDir = "";
  let svc: RunningService | null = null;
  let reviewId = "";

  test.beforeAll(async () => {
    repoDir = await initRepo();
    dataDir = mkdtempSync(path.join(os.tmpdir(), "unvibe-j459-data-"));
    svc = await startService(dataDir, { agent: "replay", label: "j459rebased" });
    reviewId = await createScratchReview(svc, repoDir);
    await waitForGuideCards(svc, reviewId);
  });
  test.afterAll(async () => {
    await svc?.stop().catch(() => {});
    rmSync(repoDir, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  });

  test("menu shows the honest line, not a made-up count", async ({ page }) => {
    test.setTimeout(240_000);
    if (!svc) throw new Error("no service");

    // The guide was stamped at the pre-amend head.
    const before = await apiJson(svc, "GET", `/api/reviews/${reviewId}`);
    const guideSha = (before.json as { guideHead: { sha: string } }).guideHead.sha;
    expect(guideSha).toMatch(/^[0-9a-f]{40}$/);

    // Rewrite the head: the guide's commit leaves the branch.
    writeFileSync(path.join(repoDir, "app.py"), "x = 1\ny = reworked\n");
    await git(repoDir, "add", "app.py");
    await git(repoDir, "commit", "--amend", "-m", "feature reworked");
    const newHead = await git(repoDir, "rev-parse", "HEAD");
    expect(newHead).not.toBe(guideSha);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${svc.origin}/review/${reviewId}?token=${svc.token}`);
    await expect(page.locator("#page .doc").first()).toBeVisible({ timeout: 60_000 });

    await page.locator("#reviewbar").getByRole("button", { name: "Pull new commits from GitHub", exact: true }).click();
    const menuBtn = page.locator('#reviewbar [data-testid="explain-menu-button"]');
    await expect(menuBtn).toHaveAttribute("aria-label", HONEST_LINE, { timeout: 60_000 });
    await expect(menuBtn.locator("[data-new-commits]")).toHaveCount(0);

    await menuBtn.click();
    const menu = page.getByTestId("explain-menu");
    await expect(menu).toBeVisible();
    // No guide entry and no guide/new hints: the count is unknowable.
    await expect(menu.locator("[data-explain-guide]")).toHaveCount(0);
    const hints = menu.locator("[data-explain-commit] .cnt");
    for (let i = 0; i < (await hints.count()); i++) {
      await expect(hints.nth(i)).not.toHaveText(/^(guide|new)$/);
    }
    // The rebased-away commit is gone from the rows entirely.
    await expect(menu.locator(`[data-explain-commit="${guideSha}"]`)).toHaveCount(0);
    await page.keyboard.press("Escape");
  });
});
