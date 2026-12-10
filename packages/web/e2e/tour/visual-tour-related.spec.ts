// covers: Related PRs card frame (tour frame capture)
/**
 * Tour: Related PRs card (issue #443).
 *
 * On-demand only (`mise run visual-tour`): the owner reviews the guide's
 * Related PRs card on a stacked PR — stack progression plus referenced
 * PRs, each a plain external GitHub link. Behaviour lives in
 * `e2e/journeys/j443-related-prs.spec.ts`; this file keeps just enough
 * asserts to prove the framed state.
 *
 * Fixed 1440px light Default (new scenes default to the first combo).
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "../network-guard.js";
import { cpuThrottleFromEnv } from "../cpu-throttle.js";
import { checkLayout } from "../layout-check.js";
import { SERVICE_ENTRY, startService, type RunningService } from "../service-harness.js";
import {
  createScratchReview,
  fakeServicePath,
  realGitPath,
  writeFakeShell,
} from "../journeys/journey-helpers.js";
import {
  makeRelatedRepo,
  waitRelatedReaderDone,
  writeFakeGhRelated,
  writeFakeGitNoFetch,
} from "../journeys/j443-related-fakes.js";

test.skip(!existsSync(SERVICE_ENTRY), "needs `mise run build` first");
test.use({ channel: "chromium" });
test.beforeEach(async ({ page }) => {
  await cpuThrottleFromEnv(page);
});

const SHOTS = fileURLToPath(new URL("../../visual-tour", import.meta.url));

test.describe("related PRs frame", () => {
  let dirs: string[] = [];
  let svc: RunningService | null = null;
  let reviewId = "";

  test.beforeAll(async () => {
    test.setTimeout(240_000);
    mkdirSync(SHOTS, { recursive: true });
    const tmp = (tag: string): string => {
      const d = mkdtempSync(path.join(os.tmpdir(), `unvibe-tour443-${tag}-`));
      dirs.push(d);
      return d;
    };
    const repo = makeRelatedRepo(tmp("repo"));
    const dataDir = tmp("data");
    const fakeBin = tmp("bin");
    writeFakeGhRelated(fakeBin, repo.featureSha);
    writeFakeGitNoFetch(fakeBin, realGitPath());
    const fakeShell = writeFakeShell(fakeBin);
    svc = await startService(dataDir, {
      agent: "replay",
      label: "tour443",
      extraEnv: { SHELL: fakeShell, PATH: fakeServicePath(fakeBin) },
    });
    reviewId = await createScratchReview(svc, repo.dir, { pr: 12 });
    await waitRelatedReaderDone(svc, reviewId);
  });

  test.afterAll(async () => {
    await svc?.stop().catch(() => {});
    svc = null;
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
    dirs = [];
  });

  test("related PRs card (1440-light)", async ({ page }) => {
    if (!svc) throw new Error("service not running");
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${svc.origin}/review/${reviewId}?token=${svc.token}`);
    const card = page.locator("#C-related");
    await expect(card).toBeVisible({ timeout: 60_000 });
    await expect(card.getByRole("link", { name: "acme/related#11" })).toBeVisible();
    await card.scrollIntoViewIfNeeded();
    await checkLayout(page, "related-prs");
    await page.screenshot({ path: path.join(SHOTS, "related-prs-1440-light.png") });
  });
});
