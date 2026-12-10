// covers: start-page review rows — row title pushes one history entry, Back paints the kept rows on the first frame
/**
 * J464 — one click opens one history entry; Back paints kept rows at once.
 *
 * 1. Clicking a start-page review row pushed the same `/review/<id>`
 *    entry twice (the title button sits inside the row's `.cj`, so the
 *    click bubbled and onOpen ran twice): the first Back popped to the
 *    identical URL and showed nothing. One click must add exactly one
 *    entry, so one Back returns to the start page with rows visible.
 * 2. A full-page Back briefly showed "Loading reviews…": the kept
 *    reviews were stamped before the viewer was known, so the next load
 *    dropped them and the first frame had no rows. Kept rows (#447) must
 *    paint on the first frame after a full load.
 *
 * Boots: one replay service (bundled demo, no gh/git, no network beyond
 * loopback). The demo review row is the same SessionRow as every review
 * row, so the title-button click is the exact path from the issue.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "../network-guard.js";
import { cpuThrottleFromEnv } from "../cpu-throttle.js";
import { SERVICE_ENTRY, startService, type RunningService } from "../service-harness.js";
import { apiJson, fakeServicePath, realGitPath, writeFakeGitOffline, writeFakeShell } from "./journey-helpers.js";

test.use({ channel: "chromium" });
test.beforeEach(async ({ page }) => {
  await cpuThrottleFromEnv(page);
});
test.skip(!existsSync(SERVICE_ENTRY), "needs `mise run build` first");

/** History + first-paint probes, installed before every navigation. */
const PROBES = `(() => {
  window.__pushes = [];
  for (const m of ["pushState", "replaceState"]) {
    const orig = window.history[m].bind(window.history);
    window.history[m] = (...a) => {
      try {
        window.__pushes.push({ m, url: String(a[2] ?? window.location.href) });
      } catch { /* Probes never break the app. */ }
      return orig(...a);
    };
  }
  window.__loadingSeen = false;
  const mark = () => { window.__loadingSeen = true; };
  const scan = (root) => {
    if (root && (root.textContent ?? "").includes("Loading reviews")) mark();
  };
  // Observe the document itself: at document_start documentElement may
  // not exist yet, and scanning it unguarded throws and kills the rest
  // of the probe (this exact bug made every Loading assert vacuous).
  const target = window.document;
  scan(target);
  new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === "characterData") {
        if ((m.target.textContent ?? "").includes("Loading reviews")) mark();
      } else {
        for (const n of m.addedNodes) {
          if (n.nodeType === 1) scan(n);
          else if ((n.textContent ?? "").includes("Loading reviews")) mark();
        }
      }
    }
  }).observe(target, { childList: true, subtree: true, characterData: true });
})();`;

declare global {
  interface Window {
    __pushes: { m: string; url: string }[];
    __loadingSeen: boolean;
  }
}

let dirs: string[] = [];
let svc: RunningService | null = null;
let reviewId = "";

/** Fake `gh`: known viewer login, empty PR lists. No real `gh`, no network. */
function writeFakeGh464(binDir: string): void {
  const script = `#!/bin/sh
if [ "$1" = "api" ] && [ "$2" = "user" ]; then echo '{"login":"e2e-reviewer"}'; exit 0; fi
if [ "$1" = "auth" ] && [ "$2" = "status" ]; then echo "e2e stub: Logged in to github.com account e2e-reviewer"; exit 0; fi
if [ "$1" = "pr" ] && [ "$2" = "list" ]; then echo '[]'; exit 0; fi
echo "fake gh j464: unexpected call: $*" >&2; exit 1
`;
  writeFileSync(path.join(binDir, "gh"), script, { mode: 0o755 });
}

function service(): RunningService {
  if (!svc) throw new Error("no service");
  return svc;
}

test.beforeAll(async () => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), "unvibe-j464-data-"));
  dirs.push(dataDir);
  // Hermetic login (AGENTS.md: never hit real GitHub): the start page
  // learns a known viewer, which is exactly the case that dropped the
  // kept reviews before the #464 stamp fix (null stamp vs known viewer).
  const fakeBin = mkdtempSync(path.join(os.tmpdir(), "unvibe-j464-bin-"));
  dirs.push(fakeBin);
  writeFakeGh464(fakeBin);
  writeFakeGitOffline(fakeBin, realGitPath());
  const fakeShell = writeFakeShell(fakeBin);
  svc = await startService(dataDir, {
    agent: "replay",
    label: "j464",
    extraEnv: { SHELL: fakeShell, PATH: fakeServicePath(fakeBin) },
  });
  // The Reviews list shows it as a demo row; no guide wait needed — the
  // open path under test navigates directly, no review is created.
  const created = await apiJson(svc, "POST", "/api/reviews", { repoId: "demo" });
  if (created.status !== 201 && created.status !== 200 && created.status !== 202) {
    throw new Error(`demo create failed: ${created.status}`);
  }
  reviewId = (created.json as { review: { id: string } }).review.id;
});

test.afterAll(async () => {
  await svc?.stop().catch(() => {});
  svc = null;
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

test.describe("J464 Back once", () => {
  test("clicking the row title pushes one entry; one Back shows the rows", async ({ page }) => {
    // Sized to need: a cold service boot plus a handful of fast local
    // navigations; every wait below carries its own shorter timeout.
    test.setTimeout(120_000);
    const s = service();
    await page.addInitScript(PROBES);
    await page.goto(`${s.origin}/?token=${s.token}`);
    await expect(page.getByRole("heading", { name: "Reviews" })).toBeVisible({ timeout: 30_000 });
    const row = page.locator(`[data-testid="session-${reviewId}"]`);
    await expect(row).toBeVisible({ timeout: 30_000 });
    // Baseline after the first paint: the cold load legitimately shows
    // "Loading reviews…" (nothing kept yet), and the boot replaces `/`.
    await page.evaluate(() => {
      window.__loadingSeen = false;
      window.__pushes = [];
    });

    const before = await page.evaluate(() => window.history.length);
    // The exact path from the issue trace: the click lands on the row
    // title (the `.cj-open` button inside the row's `.cj`).
    await row.locator(".cj-open").click();
    await page.waitForURL(new RegExp(`/review/${reviewId}`), { timeout: 30_000 });
    await expect(page.locator("#reviewbar")).toBeVisible({ timeout: 30_000 });
    const after = await page.evaluate(() => window.history.length);
    expect(after - before, "one click pushes exactly one history entry").toBe(1);
    const reviewPushes = await page.evaluate(() =>
      window.__pushes.filter((p) => p.m === "pushState" && p.url.includes("/review/")),
    );
    expect(reviewPushes, "one click pushes the review URL exactly once").toHaveLength(1);

    await page.goBack();
    // The app keeps the token out of the URL after client-side routing
    // (it arrives via the query only on the first load).
    await expect(page).toHaveURL(`${s.origin}/`, { timeout: 30_000 });
    // The single Back lands on the start page with rows at once: kept
    // rows from the same document paint on the remount, no reload, no
    // "Loading reviews…" frame.
    await expect(page.locator(`[data-testid="session-${reviewId}"]`)).toBeVisible({ timeout: 30_000 });
    expect(await page.evaluate(() => window.__loadingSeen), "no Loading reviews frame after Back").toBe(false);
  });

  test("full-page Back paints the kept rows on the first frame", async ({ page }) => {
    // Sized to need: three full document loads over loopback plus the
    // background refresh the kept rows never wait on.
    test.setTimeout(120_000);
    const s = service();
    await page.addInitScript(PROBES);
    // The traversal below must be a full document load (never a bfcache
    // restore, which would not exercise first paint): `no-store` keeps
    // the start document out of the cache.
    await page.route(
      (url) => url.pathname === "/" && url.searchParams.has("token"),
      async (route) => {
        const res = await route.fetch();
        await route.fulfill({
          response: res,
          headers: { ...res.headers(), "cache-control": "no-store" },
        });
      },
    );
    // Full load of the start page seeds the kept rows. The first Reviews
    // fetch stores them before `gh api user` answers (null stamp); the
    // viewer learn then adopts the stamp (#464) — or, unfixed, a later
    // refresh drops them via the stamp check. Either way the re-store
    // below must not paper over the hole, so only the first Reviews GET
    // reaches the service.
    let reviewsGets = 0;
    const reviewsRoute = (url: URL): boolean => url.pathname === "/api/reviews";
    await page.route(reviewsRoute, async (route) => {
      if (route.request().method() !== "GET") {
        await route.fallback();
        return;
      }
      reviewsGets += 1;
      if (reviewsGets === 1) await route.fallback();
      else await route.abort();
    });
    await page.goto(`${s.origin}/?token=${s.token}`);
    await expect(page.getByRole("heading", { name: "Reviews" })).toBeVisible({ timeout: 30_000 });
    const row = page.locator(`[data-testid="session-${reviewId}"]`);
    await expect(row).toBeVisible({ timeout: 30_000 });
    // Quiescence, not a sleep: the viewer is known and the kept entry has
    // settled to either shape — adopted stamp (fixed) or dropped by the
    // stamp check (unfixed). Both settle within a second of the rows.
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            try {
              const doc = JSON.parse(
                window.localStorage.getItem("unvibe.start.keptChanges.v3") ?? "null",
              ) as { viewer: unknown; reviews: { viewer: unknown } | null };
              if (doc.viewer === null || typeof doc.viewer !== "string") return "waiting-viewer";
              if (doc.reviews === null) return "dropped";
              return doc.reviews.viewer === doc.viewer ? "adopted" : "mismatch";
            } catch {
              return "unreadable";
            }
          }),
        { timeout: 30_000 },
      )
      .toMatch(/^(adopted|dropped)$/);
    // Fresh-document proof for the assert below: this marker dies with
    // the document, so its absence after Back means a real first paint.
    await page.evaluate(() => {
      (window as unknown as { __step1: boolean }).__step1 = true;
      window.__loadingSeen = false;
    });
    // Full load of the review by URL, then Back. The unroute waits for
    // commit: the start document is dead before its Reviews GETs flow
    // again, so no background re-store can paper over the hole after the
    // quiescence above (any earlier attempt hit the abort route).
    await page.goto(`${s.origin}/review/${reviewId}?token=${s.token}`, { waitUntil: "commit" });
    await page.unroute(reviewsRoute);
    await expect(page.locator("#reviewbar")).toBeVisible({ timeout: 30_000 });
    await page.goBack();
    await expect(page.locator(`[data-testid="session-${reviewId}"]`)).toBeVisible({ timeout: 30_000 });
    expect(
      await page.evaluate(() => (window as unknown as { __step1?: boolean }).__step1),
      "Back served a fresh document, not a bfcache restore",
    ).toBeUndefined();
    expect(await page.evaluate(() => window.__loadingSeen), "no Loading reviews frame on full-page Back").toBe(false);
  });
});
