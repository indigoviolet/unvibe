// covers: comment Reply boxes — typing never loses characters, drafts survive reload, Discard clears
/**
 * J444 — typing in comment Reply boxes lags and drops characters (#444).
 *
 * The old code debounced every keystroke into a server PATCH of
 * `reply`/`followupDraft`, and an effect copied the echoed server value
 * back over newer local text typed during the round trip. On loopback the
 * round trip is too fast to hit reliably and CDP network emulation often
 * skips localhost, so the journey makes the round trip realistic
 * deterministically: it `page.route`s the draft PATCH and holds the first
 * save ~800 ms into the next typing chunk. The echo of the older save
 * then arrives while newer text is in the box — the reported failure.
 *
 * After the localStorage change there are no draft PATCHes at all: the
 * route finds none (asserted), and the same typing passes.
 *
 * Metrics recorded without source instrumentation: draft PATCH requests,
 * WebSocket frames received while typing (CDP — every old-code save
 * broadcast a snapshot patch replacing the whole snapshot object,
 * re-rendering every subscriber), and DOM mutations under `#page`.
 */
import { existsSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import type { CDPSession, Page, Route } from "@playwright/test";
import { expect, test } from "../network-guard.js";
import { cpuThrottleFromEnv } from "../cpu-throttle.js";
import { SERVICE_ENTRY, startService, type RunningService } from "../service-harness.js";
import { selectText } from "../select-text.js";
import { apiJson, createSeededDemoReview } from "./journey-helpers.js";

test.use({ channel: "chromium" });
test.beforeEach(async ({ page }) => {
  await cpuThrottleFromEnv(page);
});
test.skip(!existsSync(SERVICE_ENTRY), "needs `mise run build` first");

const FULL =
  "the quick brown fox jumps over the lazy dog near the riverbank 1234567890";

async function openReview(page: Page, svc: RunningService, reviewId: string): Promise<void> {
  await page.goto(`${svc.origin}/review/${reviewId}?token=${svc.token}`);
  await expect(page.locator("#C-central")).toBeVisible({ timeout: 30_000 });
}

/** A comment thread on guide text, opened so its Reply box is visible. */
async function commentThreadOnGuide(
  page: Page,
  svc: RunningService,
  reviewId: string,
  quote: string,
): Promise<{ threadId: string; box: ReturnType<Page["locator"]> }> {
  await selectText(page, "#C-central", quote);
  await page.locator('#selbar [data-act="note"]').click();
  const composer = page.locator("#C-central .ithread[data-pending-thread]");
  await expect(composer).toBeVisible({ timeout: 10_000 });
  await composer.locator("textarea").fill("seed note");
  const before = (
    (await apiJson(svc, "GET", `/api/reviews/${reviewId}`)).json as {
      annotations: { id: string }[];
    }
  ).annotations.map((a) => a.id);
  await composer.getByRole("button", { name: "Save" }).click();
  let threadId = "";
  await expect
    .poll(
      async () => {
        const res = await apiJson(svc, "GET", `/api/reviews/${reviewId}`);
        const ids = (
          res.json as { annotations: { id: string }[] }
        ).annotations.map((a) => a.id);
        threadId = ids.find((id) => !before.includes(id)) ?? "";
        return threadId;
      },
      { timeout: 30_000 },
    )
    .not.toBe("");
  // Guide threads start closed; open it so the Reply box renders.
  await apiJson(svc, "PATCH", `/api/reviews/${reviewId}/comments/${threadId}`, {
    open: true,
  });
  const thread = page.locator(
    `#C-central section.ithread[data-thread="${threadId}"]`,
  );
  await expect(thread).toBeVisible({ timeout: 30_000 });
  const box = thread.locator('textarea[aria-label="Reply"]');
  await expect(box).toBeVisible({ timeout: 15_000 });
  return { threadId, box };
}

/**
 * Hold the first draft PATCH (old-code `reply`/`followupDraft` saves).
 *
 * The hold only starts once the debounced save actually fires (the
 * `held()` promise), never on a fixed sleep: under CPU throttle the
 * 400 ms debounce can fire late, and releasing on a timer can miss the
 * save entirely. On the new code no draft PATCH ever comes, so `held()`
 * times out and the test proceeds (asserting zero patches at the end).
 */
async function holdFirstDraftPatch(page: Page): Promise<{
  draftPatches: () => number;
  held: () => Promise<Route | null>;
  releaseAll: () => Promise<void>;
}> {
  let count = 0;
  let heldResolve: ((r: Route) => void) | null = null;
  const heldPromise = new Promise<Route>((res) => {
    heldResolve = res;
  });
  const heldRoutes: Route[] = [];
  await page.route("**/api/reviews/*/comments/*", async (route) => {
    const req = route.request();
    if (req.method() === "PATCH") {
      let body: unknown = null;
      try {
        body = req.postDataJSON();
      } catch {
        body = null;
      }
      const b = (body ?? {}) as Record<string, unknown>;
      if ("reply" in b || "followupDraft" in b) {
        count += 1;
        if (count === 1) {
          heldRoutes.push(route);
          heldResolve?.(route);
          return; // hold: continue later
        }
      }
    }
    await route.continue();
  });
  return {
    draftPatches: () => count,
    held: () =>
      Promise.race([
        heldPromise,
        new Promise<null>((res) => setTimeout(() => res(null), 8000)),
      ]),
    releaseAll: async () => {
      for (const r of heldRoutes.splice(0)) await r.continue();
    },
  };
}

async function cdpNetwork(page: Page): Promise<{ cdp: CDPSession; wsFrames: () => number }> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  let ws = 0;
  cdp.on("Network.webSocketFrameReceived", () => {
    ws += 1;
  });
  return { cdp, wsFrames: () => ws };
}

async function startMetrics(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __j444: { mutations: number } };
    w.__j444 = { mutations: 0 };
    const target = document.querySelector("#page") ?? document.body;
    new MutationObserver((muts) => {
      w.__j444.mutations += muts.length;
    }).observe(target, { childList: true, subtree: true, characterData: true });
  });
}

test.describe("J444 typing never loses characters", () => {
  let dataDir = "";
  let svc: RunningService | null = null;

  test.beforeAll(async () => {
    dataDir = mkdtempSync(os.tmpdir() + "/unvibe-j444-data-");
    createSeededDemoReview(dataDir, "j444-typing");
    createSeededDemoReview(dataDir, "j444-race");
    svc = await startService(dataDir, { agent: "none", label: "j444" });
  });
  test.afterAll(async () => {
    await svc?.stop().catch(() => {});
    svc = null;
    rmSync(dataDir, { recursive: true, force: true });
  });

  function service(): RunningService {
    if (!svc) throw new Error("no service");
    return svc;
  }

  test("an older echo arriving after typing stops keeps every character", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const s = service();
    await openReview(page, s, "j444-typing");
    const { box } = await commentThreadOnGuide(page, s, "j444-typing", "spaces and tabs");
    const { wsFrames } = await cdpNetwork(page);
    const hold = await holdFirstDraftPatch(page);
    await startMetrics(page);
    const first = FULL.slice(0, 24);
    const rest = FULL.slice(24);
    await box.pressSequentially(first, { delay: 25 });
    // Wait until the debounced save actually fires and is held (old
    // code) — never a fixed sleep, so a late debounce under throttle
    // cannot slip past the release below. On the new code this times
    // out with null and there is nothing to hold.
    const heldRoute = await hold.held();
    // Type the rest, then STOP. The trailing debounced save carries the
    // full text and its echo is a no-op — the line is quiet. Releasing
    // the held older save now delivers its echo as the last write: the
    // old code copies it over the newer text and nothing repairs it
    // (no keystroke follows to mask it, no debounce is pending).
    await box.pressSequentially(rest, { delay: 25 });
    if (heldRoute) await page.waitForTimeout(2500);
    await hold.releaseAll();
    await page.waitForTimeout(1500);
    const mutations = await page.evaluate(
      () => (window as unknown as { __j444: { mutations: number } }).__j444.mutations,
    );
    console.log(
      `j444 echo-last: keystrokes=${FULL.length} draftPatches=${hold.draftPatches()} ws=${wsFrames()} mutations=${mutations}`,
    );
    // The failure that proves the race on the old code is this final
    // text (an older echo clobbering newer typing), not the PATCH count.
    await expect(box).toHaveValue(FULL);
    // New code persists nothing server-side while typing.
    expect(hold.draftPatches()).toBe(0);
  });

  test("a draft survives reload; Discard clears it", async ({ page }) => {
    const s = service();
    await openReview(page, s, "j444-race");
    const { box } = await commentThreadOnGuide(page, s, "j444-race", "spaces and tabs");
    const text = FULL.slice(0, 40);
    await box.pressSequentially(text, { delay: 25 });
    // Let any debounced persist fire, then reload: the draft must come back.
    await page.waitForTimeout(1200);
    await page.reload();
    await expect(page.locator("#C-central")).toBeVisible({ timeout: 30_000 });
    const thread = page.locator("#C-central section.ithread[data-thread]", { hasText: "seed note" });
    await expect(thread).toBeVisible({ timeout: 30_000 });
    await expect(thread.locator('textarea[aria-label="Reply"]')).toHaveValue(text, {
      timeout: 15_000,
    });
    // Discard clears the box, and it stays cleared across a reload.
    await thread.getByRole("button", { name: "Clear" }).click();
    await expect(thread.locator('textarea[aria-label="Reply"]')).toHaveValue("");
    await page.reload();
    await expect(page.locator("#C-central")).toBeVisible({ timeout: 30_000 });
    const thread2 = page.locator("#C-central section.ithread[data-thread]", { hasText: "seed note" });
    await expect(thread2).toBeVisible({ timeout: 30_000 });
    await expect(thread2.locator('textarea[aria-label="Reply"]')).toHaveValue("", {
      timeout: 15_000,
    });
  });
});
