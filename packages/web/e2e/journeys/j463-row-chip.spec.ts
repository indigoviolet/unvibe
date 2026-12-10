// covers: start-page review row live running/queued job chip tracking the review bar chip, clearing at done with no reload
/**
 * J463 — start-page row live job chip (#463).
 *
 * The row shows the same `running · queued` chip as the review bar,
 * counted from the same job-queue source: while the demo guide builds,
 * the row chip text/aria matches the bar chip as it changes, and both
 * disappear at done — with no reload anywhere.
 *
 * Boots: ONE real service in replay with a stretched chunk delay (live
 * at once, done at ~65 s measured); the bundled demo review is created
 * over the API so the guide builds while both pages watch. No gh/git,
 * no network beyond loopback.
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "../network-guard.js";
import { cpuThrottleFromEnv } from "../cpu-throttle.js";
import { SERVICE_ENTRY, startService, type RunningService } from "../service-harness.js";
import { apiJson } from "./journey-helpers.js";

test.use({ channel: "chromium" });
test.beforeEach(async ({ page }) => {
  await cpuThrottleFromEnv(page);
});
test.skip(!existsSync(SERVICE_ENTRY), "needs `mise run build` first");

let dirs: string[] = [];
let svc: RunningService | null = null;

test.beforeAll(async () => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), "unvibe-j463-data-"));
  dirs.push(dataDir);
  svc = await startService(dataDir, {
    agent: "replay",
    label: "j463",
    // Stretch the replay chunk delay so the building phase lasts long
    // enough to compare live (~65 s measured); the done phase lands after.
    extraEnv: { UNVIBE_REPLAY_DELAY_MS: "250" },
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

test.describe("J463 row job chip", () => {
  test("row chip matches the bar chip live and clears at done, no reload", async ({ page }) => {
    // Sized to need: the stretched demo build runs ~65 s; the waits
    // below carry their own shorter timeouts.
    test.setTimeout(240_000);
    const s = service();
    // Create first so both pages first-paint the row; the live channel
    // (not another fetch) carries every counts change after that.
    const created = await apiJson(s, "POST", "/api/reviews", { repoId: "demo" });
    if (created.status !== 201 && created.status !== 200 && created.status !== 202) {
      throw new Error(`demo create failed: ${created.status}`);
    }
    const reviewId = (created.json as { review: { id: string } }).review.id;

    await page.goto(`${s.origin}/?token=${s.token}`);
    await expect(page.getByRole("heading", { name: "Reviews" })).toBeVisible({ timeout: 30_000 });
    // Reloads after this point fail the test (the chip must go live and
    // clear through the channel, never through a fetch).
    let loads = 0;
    page.on("load", () => {
      loads += 1;
    });

    const reviewPage = await page.context().newPage();
    await reviewPage.goto(`${s.origin}/review/${reviewId}?token=${s.token}`);
    await expect(reviewPage.locator("#reviewbar")).toBeVisible({ timeout: 60_000 });

    const row = page.locator(`[data-testid="session-${reviewId}"]`);
    const rowProgress = row.locator('[data-testid="row-progress"]');
    const rowChip = rowProgress.locator(".jcount");
    const barChip = reviewPage.locator("#reviewbar .jcount");

    await test.step("running: row chip appears, tracks the bar, sits on the hunks line", async () => {
      await expect.soft(rowChip).toBeVisible({ timeout: 60_000 });
      // The two pages learn through different channels (list fetch +
      // global counts vs snapshot + job events); poll the pair until one
      // reading agrees instead of asserting a single instant.
      let rowText = "";
      let barText = "";
      const deadline = Date.now() + 30_000;
      for (;;) {
        rowText = ((await rowChip.textContent()) ?? "").trim();
        barText = ((await barChip.textContent()) ?? "").trim();
        if (rowText !== "" && rowText === barText) break;
        if (Date.now() > deadline) break;
        await new Promise((r) => setTimeout(r, 250));
      }
      expect.soft(rowText).not.toBe("");
      expect.soft(barText).toBe(rowText);
      // Same component, same accessible name.
      const [rowAria, barAria] = await Promise.all([
        rowChip.getAttribute("aria-label"),
        barChip.getAttribute("aria-label"),
      ]);
      expect.soft(rowAria).toBe(barAria);
      expect.soft(rowAria).toMatch(/^\d+ running, \d+ queued$/);
      // Mockup geometry (docs/mockups/463): the chip sits on the hunks
      // line, one space after the count, never moving the title.
      const hunksBox = await rowProgress.locator(".pw").boundingBox();
      const chipBox = await rowChip.boundingBox();
      expect.soft(hunksBox).not.toBeNull();
      expect.soft(chipBox).not.toBeNull();
      if (hunksBox && chipBox) {
        expect.soft(chipBox.x).toBeGreaterThanOrEqual(hunksBox.x + hunksBox.width);
        expect.soft(chipBox.y).toBeLessThan(hunksBox.y + hunksBox.height);
        expect.soft(chipBox.y + chipBox.height).toBeGreaterThan(hunksBox.y);
      }
    });

    await test.step("done: both chips clear with no reload", async () => {
      await expect.soft(rowChip).toHaveCount(0, { timeout: 120_000 });
      await expect.soft(barChip).toHaveCount(0, { timeout: 30_000 });
      expect.soft(loads).toBe(0);
      await expect.soft(rowProgress).toContainText("hunks reviewed");
    });

    await reviewPage.close();
  });
});
