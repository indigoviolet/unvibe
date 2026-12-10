// covers: prompt budget settings — inline limit changes the shared context, over-limit values rejected inline
/**
 * J446 — prompt budget settings (#446).
 *
 * The prompt budgets are user settings: changing a limit in Settings →
 * Limits is reflected in the Debug view's shared context (the same base
 * pack the agents receive). A low inline limit drops the full diff for
 * the budget notice; an inconsistent pair (diff limit above the prompt
 * limit) is rejected inline like every other invalid setting.
 *
 * Boots: ONE agent:none service over a scratch branch review (no agent
 * spend — the pack is built and rendered without any agent call).
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "../network-guard.js";
import { cpuThrottleFromEnv } from "../cpu-throttle.js";
import { SERVICE_ENTRY, startService, type RunningService } from "../service-harness.js";
import { apiJson, createScratchReview, makeScratchRepo } from "./journey-helpers.js";

test.use({ channel: "chromium" });
test.beforeEach(async ({ page }) => {
  await cpuThrottleFromEnv(page);
});
test.skip(!existsSync(SERVICE_ENTRY), "needs `mise run build` first");

test.describe("J446 budget limits", () => {
  let dataDir = "";
  let repoDir = "";
  let svc: RunningService | null = null;
  let reviewId = "";

  test.beforeAll(async () => {
    repoDir = mkdtempSync(path.join(os.tmpdir(), "unvibe-j446-repo-"));
    await makeScratchRepo(repoDir);
    dataDir = mkdtempSync(path.join(os.tmpdir(), "unvibe-j446-data-"));
    svc = await startService(dataDir, { agent: "none", label: "j446budgets" });
    reviewId = await createScratchReview(svc, repoDir);
    // The ingest lands asynchronously; the shared-context route 409s
    // while it is still opening, so wait for ready first.
    const deadline = Date.now() + 60_000;
    for (;;) {
      const snap = (await apiJson(svc, "GET", `/api/reviews/${reviewId}`)).json as {
        ingest?: { status?: string };
      };
      if (snap.ingest?.status === "ready") break;
      if (Date.now() > deadline) throw new Error("scratch review never became ready");
      await new Promise((r) => setTimeout(r, 500));
    }
  });
  test.afterAll(async () => {
    await svc?.stop().catch(() => {});
    for (const d of [repoDir, dataDir]) rmSync(d, { recursive: true, force: true });
  });

  function service(): RunningService {
    if (!svc) throw new Error("no service");
    return svc;
  }

  async function gotoSharedContext(page: import("@playwright/test").Page): Promise<void> {
    const s = service();
    await page.goto(`${s.origin}/review/${reviewId}/debug?tab=context&token=${s.token}`);
    await expect(page.getByRole("tabpanel", { name: "Shared context" })).toBeVisible({ timeout: 30_000 });
  }

  test("lowering the inline limit drops the full diff from the shared context", async ({ page }) => {
    const s = service();
    // The scratch diff is small: at the defaults it goes in whole.
    await gotoSharedContext(page);
    const panel = page.getByRole("tabpanel", { name: "Shared context" });
    await expect(panel.locator('section[aria-label="Base"]')).not.toBeEmpty();
    await expect(panel).not.toContainText("over the inline budget");

    // Both budget rows live in Limits, with their help text.
    await page.goto(`${s.origin}/settings?tab=limits&token=${s.token}`);
    await expect(page.getByRole("tablist", { name: "Settings sections" })).toBeVisible({ timeout: 30_000 });
    await expect(page.locator("#limit-promptSizeLimitTokens")).toBeVisible();
    await expect(page.locator("#limit-inlineBudgetTokens")).toBeVisible();
    await expect(page.getByText("Sized for 1M-window models", { exact: false })).toBeVisible();
    await expect(page.getByText("the agent fetches code with its tools", { exact: false })).toBeVisible();
    await expect(page.locator("#limit-promptSizeLimitTokens")).toHaveValue("400000");
    await expect(page.locator("#limit-inlineBudgetTokens")).toHaveValue("200000");

    // Lower only the inline limit, far below the scratch diff size.
    await page.locator("#limit-inlineBudgetTokens").fill("5");
    await page.getByRole("button", { name: "Save limits" }).click();
    await expect(page.getByText("Saved")).toBeVisible({ timeout: 15_000 });
    await page.reload();
    await expect(page.getByRole("tablist", { name: "Settings sections" })).toBeVisible({ timeout: 30_000 });
    await page.getByRole("tab", { name: "Limits" }).click();
    await expect(page.locator("#limit-inlineBudgetTokens")).toHaveValue("5");

    // The Debug view renders the same budgeted pack the agents get: the
    // full diff is gone, replaced by the over-budget notice.
    await gotoSharedContext(page);
    await expect(page.getByRole("tabpanel", { name: "Shared context" })).toContainText(
      "over the inline budget",
      { timeout: 30_000 },
    );
  });

  test("a diff limit above the prompt limit is rejected inline", async ({ page }) => {
    const s = service();
    await page.goto(`${s.origin}/settings?tab=limits&token=${s.token}`);
    await expect(page.getByRole("tablist", { name: "Settings sections" })).toBeVisible({ timeout: 30_000 });
    // The previous test left inline at 5; a prompt limit below it fails.
    await page.locator("#limit-promptSizeLimitTokens").fill("4");
    await page.getByRole("button", { name: "Save limits" }).click();
    await expect(page.getByText("Include full diff up to", { exact: false }).first()).toBeVisible();
    await expect(page.getByText("must not exceed", { exact: false })).toBeVisible({ timeout: 15_000 });
    // A consistent pair saves.
    await page.locator("#limit-promptSizeLimitTokens").fill("400000");
    await page.locator("#limit-inlineBudgetTokens").fill("200000");
    await page.getByRole("button", { name: "Save limits" }).click();
    await expect(page.getByText("Saved")).toBeVisible({ timeout: 15_000 });
  });
});
