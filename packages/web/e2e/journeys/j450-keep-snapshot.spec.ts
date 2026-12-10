// covers: kept review snapshot on reopen — kept guide and PR title paint with no reviews-list fetch
/**
 * J450 — kept review snapshot on reopen (#450).
 *
 * The review page reads only the snapshot: the served identity (repo,
 * PR title, PR link, state) rides `GET /api/reviews/:id`, and a reopen
 * paints the kept snapshot at once while the fresh fetch loads in the
 * background. The test opens a seeded guided review (priming the kept
 * snapshot), then reloads with the snapshot held: the guide's cards and
 * the PR title (never the branch) are visible before the response lands,
 * and no `GET /api/reviews` is made at any point. Releasing the hold
 * updates the view in place.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import os from "node:os";
import path from "node:path";
import { expect, test } from "../network-guard.js";
import { cpuThrottleFromEnv } from "../cpu-throttle.js";
import { SERVICE_ENTRY, startService, type RunningService } from "../service-harness.js";
import {
  createSeededDemoReview,
  realGitPath,
  stampDataFormat,
  writeFakeGitOffline,
} from "./journey-helpers.js";

test.skip(!SERVICE_ENTRY, "needs `mise run build` first");

const PR_TITLE = "J450 kept title: pool the connections";

test.beforeEach(async ({ page }) => {
  await cpuThrottleFromEnv(page);
});

test.describe("J450 kept snapshot", () => {
  let svc: RunningService | null = null;
  let reviewId = "";
  const dirs: string[] = [];

  test.beforeAll(async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "unvibe-j450-data-"));
    dirs.push(dataDir);
    reviewId = createSeededDemoReview(dataDir, "j450-keep");
    // A real PR review stores its title at create time; the served
    // identity carries it. The root page keeps the default "Guide" title
    // so the guide heading resolves through the identity (title, else
    // branch) exactly like a review whose reader has not renamed it.
    const db = new DatabaseSync(path.join(dataDir, "unvibe.db"));
    try {
      db.prepare("UPDATE reviews SET data = ? WHERE id = ?").run(JSON.stringify({ title: PR_TITLE }), reviewId);
      const row = db.prepare("SELECT snapshot FROM review_snapshots WHERE review_id = ?").get(reviewId) as {
        snapshot: string;
      };
      const snap = JSON.parse(row.snapshot) as { pages: { id: string; title: string }[] };
      for (const p of snap.pages) if (p.id === "root") p.title = "Guide";
      db.prepare("UPDATE review_snapshots SET snapshot = ? WHERE review_id = ?").run(JSON.stringify(snap), reviewId);
      stampDataFormat(db);
    } finally {
      db.close();
    }
    const fakeBin = mkdtempSync(path.join(os.tmpdir(), "unvibe-j450-bin-"));
    dirs.push(fakeBin);
    writeFakeGitOffline(fakeBin, realGitPath());
    const fakeShell = path.join(fakeBin, "fakeshell");
    writeFileSync(fakeShell, `#!/bin/sh\nprintf "__UNVIBE_PATH_START__%s__UNVIBE_PATH_END__\\n" "${fakeBin}:$PATH"\n`, {
      mode: 0o755,
    });
    svc = await startService(dataDir, {
      agent: "replay",
      label: "j450keep",
      extraEnv: { SHELL: fakeShell, PATH: `${fakeBin}${path.delimiter}${process.env.PATH ?? ""}` },
    });
  });

  test.afterAll(async () => {
    await svc?.stop().catch(() => {});
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });

  test("reopen paints kept guide and PR title with no reviews-list fetch", async ({ page }) => {
    test.setTimeout(60_000);
    if (!svc) throw new Error("no service");
    const reviewUrl = `${svc.origin}/review/${reviewId}?token=${svc.token}`;
    let listFetches = 0;
    let snapshotFetches = 0;
    page.on("request", (req) => {
      if (req.method() !== "GET") return;
      const u = new URL(req.url());
      if (u.origin !== svc!.origin) return;
      if (u.pathname === "/api/reviews") listFetches += 1;
      else if (u.pathname === `/api/reviews/${reviewId}`) snapshotFetches += 1;
    });

    // Prime the kept snapshot (the served identity carries the PR title).
    await page.goto(reviewUrl);
    await expect(page.locator("h1.title", { hasText: PR_TITLE })).toBeVisible({ timeout: 60_000 });
    await expect(page.locator(".ui-card").first()).toBeVisible({ timeout: 60_000 });
    expect(listFetches).toBe(0);

    // Hold the snapshot fetch the reopen needs; the list is never fetched.
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    await page.route(`**/api/reviews/${reviewId}`, async (route) => {
      await gate;
      await route.continue();
    });

    await page.reload();
    // Before the held response lands: the PR title (never the branch)
    // and the guide's cards are already visible — no loading pane.
    await expect(page.locator("h1.title", { hasText: PR_TITLE })).toBeVisible({ timeout: 30_000 });
    await expect(page.locator(".ui-card").first()).toBeVisible({ timeout: 30_000 });
    await expect(page.locator("h1.title", { hasText: "main" })).toHaveCount(0);
    expect(await page.locator("text=Building the guide").count()).toBe(0);
    expect(listFetches).toBe(0);

    // Release: the fresh snapshot lands and the view stays put.
    release();
    await page.waitForTimeout(500);
    await expect(page.locator("h1.title", { hasText: PR_TITLE })).toBeVisible({ timeout: 30_000 });
    await expect(page.locator(".ui-card").first()).toBeVisible({ timeout: 30_000 });
    expect(listFetches).toBe(0);
    expect(snapshotFetches).toBeGreaterThanOrEqual(2);
    await page.unrouteAll();

    // Deleting the review drops the kept copy: reopening its URL shows
    // the same null state as an unknown review — no kept guide, no PR
    // title — and a second reload stays there too.
    await page.goto(`${svc.origin}/?token=${svc.token}`);
    const row = page.locator('[data-testid="session-j450-keep"]');
    await expect(row).toBeVisible({ timeout: 60_000 });
    // The Remove control reveals on hover (#274); hover first like a user would.
    await row.hover();
    await row.getByRole("button", { name: /Remove/ }).click();
    await expect(row.getByText("Confirm remove review")).toBeVisible();
    await row.getByRole("button", { name: "Confirm remove review" }).click();
    await expect(row.getByText("Confirmed")).toBeVisible();
    await expect(page.locator('[data-testid="session-j450-keep"]')).toHaveCount(0);
    // The start page above legitimately fetches the list for itself;
    // re-baseline so the reopen below must add none.
    listFetches = 0;
    snapshotFetches = 0;
    await page.goto(reviewUrl);
    await page.waitForResponse(
      (r) => r.url().includes(`/api/reviews/${reviewId}`) && r.status() === 404,
      { timeout: 30_000 },
    );
    await expect(page.locator("text=Building the guide")).toBeVisible({ timeout: 30_000 });
    expect(await page.locator(".ui-card").count()).toBe(0);
    expect(await page.locator("h1.title").count()).toBe(0);
    await page.reload();
    await page.waitForResponse(
      (r) => r.url().includes(`/api/reviews/${reviewId}`) && r.status() === 404,
      { timeout: 30_000 },
    );
    await expect(page.locator("text=Building the guide")).toBeVisible({ timeout: 30_000 });
    expect(await page.locator(".ui-card").count()).toBe(0);
    expect(listFetches).toBe(0);
  });
});
