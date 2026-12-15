// covers: start page — concurrent review removals (one in flight never blocks another row's remove/open), faded merged row actions at full opacity
/**
 * J484 — removing one review must not block other removals or opening
 * reviews (#484).
 *
 * The DELETE for review A is held in flight with `page.route` (a gate
 * promise released by the test — never a sleep). While A is held:
 * A's own Remove/open stay disabled, but review B's confirm opens and
 * runs, review C opens, and B's Retry neighbour (the faded, failed
 * row F) stays enabled. Releasing A flashes A's own "✓ Confirmed" and
 * removes only A — B's already-open confirm is not closed by A's
 * finish, and each row flashes on its own. Frames (both mid-removal
 * states and the faded row with its confirm open) land in
 * `test-results/484-build/` for eyeballing.
 *
 * Also the owner-spotted fade defect: on a merged (faded) row the
 * 0.55 fade sits on the content column only — the open confirm pill,
 * its ✓ and the Retry button keep effective opacity 1 (walked up
 * through every ancestor, so an ancestor fade cannot hide). And on
 * failed rows (rows F and G) the open pill fully covers Retry:
 * Retry hides while the pill is open, and hit-testing at the pill's
 * centre/label resolves inside the pill, never to Retry.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../network-guard.js";
import { cpuThrottleFromEnv } from "../cpu-throttle.js";
import { SERVICE_ENTRY, startService, type RunningService } from "../service-harness.js";
import { apiJson, createSeededDemoReview, realGitPath, writeFakeGitOffline } from "./journey-helpers.js";

test.skip(!existsSync(SERVICE_ENTRY), "needs `mise run build` first");

test.beforeEach(async ({ page }) => {
  await cpuThrottleFromEnv(page);
});

const ID_A = "rv484-a";
const ID_B = "rv484-b";
const ID_C = "rv484-c";
const ID_D = "rv484-d";
const ID_F = "rv484-f";
const ID_G = "rv484-g";
const ALL_IDS = [ID_A, ID_B, ID_C, ID_D, ID_F, ID_G];
const FRAMES_DIR = fileURLToPath(new URL("../../../../test-results/484-build/", import.meta.url));

/**
 * Geometry guard for the open pill: `elementFromPoint` at the pill's
 * centre and at its label's midpoint must resolve inside the pill —
 * never to the row's Retry button, which sits under the pill's
 * leftward expansion on failed rows.
 */
async function hitInsidePill(row: Locator): Promise<{ centre: boolean; label: boolean }> {
  return row.evaluate((r) => {
    const pill = r.querySelector(".uic-pill");
    const label = pill?.querySelector(".uic-label");
    const inside = (el: Element | null | undefined): boolean => {
      if (!el || !pill) return false;
      const b = el.getBoundingClientRect();
      const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      return hit !== null && (hit === pill || pill.contains(hit));
    };
    return { centre: inside(pill), label: inside(label) };
  });
}

/** Open a row's remove confirm through the real hover/click path. */
async function openConfirm(row: Locator): Promise<Locator> {
  await row.hover();
  await row.getByRole("button", { name: "Remove this review" }).click();
  const pill = row.locator(".uic-pill");
  await expect(pill).toContainText("Confirm remove review");
  return pill;
}

interface DeleteGate {
  /** Resolves once the DELETE request has been intercepted and held. */
  seen: Promise<void>;
  release: () => void;
}

/** Hold one review's DELETE response until `release()` — no sleeps. */
async function holdDelete(page: Page, id: string): Promise<DeleteGate> {
  let releaseFn!: () => void;
  let seenFn!: () => void;
  const gate = new Promise<void>((r) => {
    releaseFn = r;
  });
  const seen = new Promise<void>((r) => {
    seenFn = r;
  });
  await page.route(`**/api/reviews/${id}`, async (route) => {
    if (route.request().method() !== "DELETE") {
      await route.continue();
      return;
    }
    seenFn();
    await gate;
    await route.continue().catch(() => {});
  });
  return { seen, release: releaseFn };
}

test.describe("J484 concurrent removals on the start page", () => {
  let svc: RunningService | null = null;
  const dirs: string[] = [];

  test.beforeAll(async () => {
    mkdirSync(FRAMES_DIR, { recursive: true });
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "unvibe-j484-data-"));
    dirs.push(dataDir);
    for (const id of ALL_IDS) createSeededDemoReview(dataDir, id);
    const db = new DatabaseSync(path.join(dataDir, "unvibe.db"));
    try {
      for (const id of ALL_IDS) {
        const label = `484 review ${id.slice(-1)}`;
        db.prepare("UPDATE reviews SET data = ?, title = ? WHERE id = ?").run(JSON.stringify({ title: label }), label, id);
      }
      // Row F: merged (faded) and failed-ingest (offers Retry) — the
      // fade defect's row, seeded through the same columns the
      // service's own status writes maintain.
      db.prepare("UPDATE reviews SET pr_state = 'merged', ingest_status = 'failed', ingest_error = ? WHERE id = ?").run(
        "484 seeded ingest failure",
        ID_F,
      );
      // Row G: failed-ingest but NOT faded — the same Retry-under-pill
      // geometry on an ordinary row.
      db.prepare("UPDATE reviews SET ingest_status = 'failed', ingest_error = ? WHERE id = ?").run(
        "484 seeded ingest failure",
        ID_G,
      );
    } finally {
      db.close();
    }
    const fakeBin = mkdtempSync(path.join(os.tmpdir(), "unvibe-j484-bin-"));
    dirs.push(fakeBin);
    writeFakeGitOffline(fakeBin, realGitPath());
    const fakeShell = path.join(fakeBin, "fakeshell");
    writeFileSync(
      fakeShell,
      `#!/bin/sh\nprintf "__UNVIBE_PATH_START__%s__UNVIBE_PATH_END__\\n" "${fakeBin}:$PATH"\n`,
      { mode: 0o755 },
    );
    svc = await startService(dataDir, {
      agent: "replay",
      label: "j484async",
      extraEnv: { SHELL: fakeShell, PATH: `${fakeBin}${path.delimiter}${process.env.PATH ?? ""}` },
    });
  });

  test.afterAll(async () => {
    await svc?.stop().catch(() => {});
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });

  test("two removals in flight at once; a third row opens mid-delete; faded row actions stay opaque", async ({ page }) => {
    test.setTimeout(180_000);
    if (!svc) throw new Error("no service");
    const running: RunningService = svc;
    await page.setViewportSize({ width: 1440, height: 900 });
    const rowOf = (id: string): Locator => page.locator(`[data-testid="session-${id}"]`);
    const reviewsList = page.locator('[aria-label="Reviews"]');

    await page.goto(`${running.origin}/?token=${running.token}`);
    await expect(page.getByRole("heading", { name: "Reviews" })).toBeVisible({ timeout: 30_000 });
    for (const id of ALL_IDS) await expect.soft(rowOf(id), `row ${id} shown`).toBeVisible({ timeout: 30_000 });
    // The seeded merged state really is on row F's summary.
    const summaries = await apiJson(running, "GET", "/api/reviews");
    const list = (summaries.json as { reviews: { id: string; prState?: string }[] }).reviews;
    expect.soft(list.find((r) => r.id === ID_F)?.prState).toBe("merged");

    // Effective opacity = the product of every ancestor's computed
    // opacity, so an ancestor fade cannot hide. The row's
    // hover-reveal transition (.15s) is still settling right after
    // hover/open, so reads are polled until the reveal lands — a
    // poll on rendered state, never a sleep. The idle Remove
    // button is read BEFORE opening: while its pill is open it is
    // disabled (and visibility-hidden), which sets its own opacity
    // by design and says nothing about the fade.
    const readOpacities = (rowEl: Locator): Promise<{
      pillPresent: boolean;
      pill: number;
      yes: number;
      retry: number;
      remove: number;
      content: number;
    }> =>
      rowEl.evaluate((row) => {
        const effective = (el: Element | null | undefined): number => {
          let product = 1;
          let cur: Element | null | undefined = el;
          while (cur) {
            product *= Number.parseFloat(getComputedStyle(cur).opacity);
            cur = cur.parentElement;
          }
          return product;
        };
        const pill = row.querySelector(".uic-pill");
        const yes = pill?.querySelector(".uic-yes");
        const retry = row.querySelector('[data-testid="row-retry"] button');
        const removeIdle = row.querySelector('button[aria-label="Remove this review"]');
        const content = row.querySelector(".cj");
        return {
          pillPresent: pill !== null,
          pill: effective(pill),
          yes: effective(yes),
          retry: effective(retry),
          remove: effective(removeIdle),
          content: content ? Number.parseFloat(getComputedStyle(content).opacity) : -1,
        };
      });
    const pollUntil = async (rowEl: Locator, want: Record<string, number | boolean>): Promise<void> => {
      await expect.poll(() => readOpacities(rowEl), { timeout: 10_000 }).toMatchObject(want);
    };

    await test.step("faded merged row: content column fades, pill/✓/Retry/Remove keep effective opacity 1", async () => {
      const rowF = rowOf(ID_F);
      // Reveal the actions with keyboard focus (:focus-within shows
      // the same hover/focus actions), not a stationary mouse hover:
      // the start page's background refreshes can shift the rows out
      // from under a parked cursor between polls.
      await rowF.locator('button[aria-label="Remove this review"]').focus();
      await pollUntil(rowF, { remove: 1, retry: 1 });
      const idle = await readOpacities(rowF);
      expect.soft(idle.remove, "Remove button effective opacity (idle, focused)").toBe(1);
      expect.soft(idle.retry, "Retry effective opacity (idle, focused)").toBe(1);
      expect.soft(idle.content, "content column opacity").toBeCloseTo(0.55);

      const pillF = await openConfirm(rowF);
      await pollUntil(rowF, { pillPresent: true, pill: 1, yes: 1, retry: 1 });
      const open = await readOpacities(rowF);
      expect.soft(open.pillPresent, "confirm pill present").toBe(true);
      expect.soft(open.pill, "confirm pill effective opacity").toBe(1);
      expect.soft(open.yes, "confirm ✓ effective opacity").toBe(1);
      expect.soft(open.retry, "Retry effective opacity (pill open)").toBe(1);
      expect.soft(open.content, "content column opacity (pill open)").toBeCloseTo(0.55);
      // The pill expands left over Retry's slot: Retry hides while
      // the pill is open, and hit-testing at the pill centre/label
      // resolves inside the pill — never to Retry.
      const retryVisibility = await rowF.evaluate((row) => {
        const span = row.querySelector('[data-testid="row-retry"]');
        return span ? getComputedStyle(span).visibility : "missing";
      });
      expect(retryVisibility, "Retry hidden while the confirm pill is open").toBe("hidden");
      const hits = await hitInsidePill(rowF);
      expect(hits.centre, "elementFromPoint at pill centre is inside the pill").toBe(true);
      expect(hits.label, "elementFromPoint at pill label midpoint is inside the pill").toBe(true);
      await reviewsList.screenshot({ path: path.join(FRAMES_DIR, "484-faded-confirm-open.png") });
      await pillF.getByRole("button", { name: "Cancel" }).click();
      await expect.soft(rowF.locator(".uic-pill")).toHaveCount(0);
    });

    await test.step("failed non-faded row: open pill fully covers Retry too", async () => {
      const rowG = rowOf(ID_G);
      await rowG.locator('button[aria-label="Remove this review"]').focus();
      await expect
        .poll(() => readOpacities(rowG), { timeout: 10_000 })
        .toMatchObject({ remove: 1, retry: 1, content: 1 });
      const pillG = await openConfirm(rowG);
      await pollUntil(rowG, { pillPresent: true, pill: 1, yes: 1, retry: 1 });
      const hits = await hitInsidePill(rowG);
      expect(hits.centre, "elementFromPoint at pill centre is inside the pill (failed row)").toBe(true);
      expect(hits.label, "elementFromPoint at pill label midpoint is inside the pill (failed row)").toBe(true);
      await reviewsList.screenshot({ path: path.join(FRAMES_DIR, "484-failed-confirm-open.png") });
      await pillG.getByRole("button", { name: "Cancel" }).click();
      await expect.soft(rowG.locator(".uic-pill")).toHaveCount(0);
    });

    await test.step("A held in flight: B's confirm opens beside it; releasing A flashes A without closing B", async () => {
      const rowA = rowOf(ID_A);
      const rowB = rowOf(ID_B);
      const gateA = await holdDelete(page, ID_A);

      const pillA = await openConfirm(rowA);
      await pillA.getByRole("button", { name: "Confirm remove review" }).click();
      await gateA.seen; // A's DELETE is intercepted and held — deterministic, no sleep.
      await expect.soft(pillA).toContainText("Removing…");

      // A's own row is disabled; every other row is not.
      await expect.soft(rowA.locator(".cj-open")).toBeDisabled();
      // The idle Remove button leaves the accessibility tree while its
      // pill is open (visibility:hidden holder), so match it by CSS.
      await expect.soft(rowA.locator('button[aria-label="Remove this review"]')).toBeDisabled();
      await expect.soft(rowB.locator(".cj-open")).toBeEnabled();
      await expect.soft(rowB.getByRole("button", { name: "Remove this review" })).toBeEnabled();
      await expect.soft(rowOf(ID_F).getByRole("button", { name: /^Retry/ })).toBeEnabled();

      // B's confirm opens while A is mid-delete, and A's pill survives it.
      const pillB = await openConfirm(rowB);
      await expect.soft(pillA).toContainText("Removing…");
      await reviewsList.screenshot({ path: path.join(FRAMES_DIR, "484-a-removing-b-confirm-open.png") });

      // Release A: its flash shows beside B's still-open confirm.
      gateA.release();
      await expect.soft(rowA.getByText("Confirmed")).toBeVisible({ timeout: 10_000 });
      await reviewsList.screenshot({ path: path.join(FRAMES_DIR, "484-a-flashing-b-confirm-open.png") });
      await expect.soft(rowA).toHaveCount(0);
      // A's finish must not close B's confirm (the #484 clear-only-if-own rule).
      await expect.soft(pillB).toContainText("Confirm remove review");

      // B runs its own DELETE and flashes on its own.
      await pillB.getByRole("button", { name: "Confirm remove review" }).click();
      await expect.soft(rowB.getByText("Confirmed")).toBeVisible({ timeout: 10_000 });
      await expect.soft(rowB).toHaveCount(0);
    });

    await test.step("another row opens while D's delete is held; D ends up gone", async () => {
      const rowD = rowOf(ID_D);
      const rowC = rowOf(ID_C);
      const gateD = await holdDelete(page, ID_D);
      const pillD = await openConfirm(rowD);
      await pillD.getByRole("button", { name: "Confirm remove review" }).click();
      await gateD.seen;
      await expect.soft(pillD).toContainText("Removing…");
      await expect.soft(rowD.locator(".cj-open")).toBeDisabled();
      await expect.soft(rowC.locator(".cj-open")).toBeEnabled();

      await rowC.locator(".cj-open").click();
      await expect(page).toHaveURL(new RegExp(`/review/${ID_C}([?#]|$)`), { timeout: 30_000 });
      await expect(page.locator(".ui-card").first()).toBeVisible({ timeout: 60_000 });

      gateD.release();
      await page.goto(`${running.origin}/?token=${running.token}`);
      await expect(page.getByRole("heading", { name: "Reviews" })).toBeVisible({ timeout: 30_000 });
      await expect.soft(rowD).toHaveCount(0);
      await expect.soft(rowC).toBeVisible({ timeout: 30_000 });
      await expect.soft(rowOf(ID_F)).toBeVisible({ timeout: 30_000 });
    });

    await test.step("the server agrees: A, B and D are gone; C and F remain", async () => {
      const after = await apiJson(running, "GET", "/api/reviews");
      const remaining = ((after.json as { reviews: { id: string }[] }).reviews ?? []).map((r) => r.id);
      for (const gone of [ID_A, ID_B, ID_D]) expect.soft(remaining, `${gone} deleted server-side`).not.toContain(gone);
      for (const kept of [ID_C, ID_F, ID_G]) expect.soft(remaining, `${kept} still listed`).toContain(kept);
    });
  });
});
