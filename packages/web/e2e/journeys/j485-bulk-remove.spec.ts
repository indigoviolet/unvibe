// covers: start page — Reviews heading bulk-remove of merged/closed reviews (visibility, labels, geometry, concurrent removal, one failing DELETE)
/**
 * J485 — "remove all merged + closed" from the Reviews heading (#485).
 *
 * Seeded reviews (service-owned seeder, demo fixture content): the
 * selected repo ("example-org/example-client") holds one open review,
 * two merged, two closed, and one merged *document* review; a second
 * repo holds one merged review; the demo holds one merged review.
 * Only the selected repo's merged/closed change reviews count.
 *
 * Covered, against the real service:
 * - hidden at zero (an all-open repo shows no heading action at all);
 * - the other repo's merged review neither counts nor is touched, and
 *   its label is its own "Remove merged (1)"; the demo and document
 *   merged reviews never count on the main repo ("(4)", not "(6)");
 * - mockup geometry at 1440 and 960: the action is flush right on the
 *   heading row, its vertical centre lines up with the heading text,
 *   and it never overlaps the text (measured on the text rect, not the
 *   h1 flex box);
 * - confirm-cancel removes nothing; the open pill reads
 *   "Confirm remove 4 reviews";
 * - one run with c1's DELETE held and m1's DELETE failing (500 via
 *   `page.route`): m2/c2 are removed while c1 is still in flight, the
 *   open row stays usable mid-run, then c1 goes, m1 stays with one
 *   inline heading error and no stray row pill, and the label drops
 *   to "Remove merged (1)";
 * - a second run (failure route cleared) removes m1 and the action
 *   hides; the server agrees throughout.
 *
 * Frames land in `test-results/485-build/` for eyeballing.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, test } from "../network-guard.js";
import { cpuThrottleFromEnv } from "../cpu-throttle.js";
import { SERVICE_ENTRY, startService, type RunningService } from "../service-harness.js";
import type { ReviewSnapshot } from "@unvibe/shared";
import {
  apiJson,
  createSeededDemoReview,
  realGitPath,
  seedSnapshotReview,
  stampDataFormat,
  writeFakeGitOffline,
} from "./journey-helpers.js";

test.skip(!existsSync(SERVICE_ENTRY), "needs `mise run build` first");

test.beforeEach(async ({ page }) => {
  await cpuThrottleFromEnv(page);
});

const MAIN_REPO = "repo485main";
const OTHER_REPO = "repo485other";
const EMPTY_REPO = "repo485empty";
const ID_OPEN = "rv485-open";
const ID_M1 = "rv485-m1";
const ID_M2 = "rv485-m2";
const ID_C1 = "rv485-c1";
const ID_C2 = "rv485-c2";
const ID_DOC = "rv485-doc";
const ID_OTHER_M = "rv485-other-m";
const ID_EMPTY_OPEN = "rv485-empty-open";
const ID_DEMO = "rv485-demo";
const FRAMES_DIR = fileURLToPath(new URL("../../../../test-results/485-build/", import.meta.url));
const FIXTURE_DIR = fileURLToPath(new URL("../../../../fixtures/urllib3-5020/", import.meta.url));

type SeedSpec = {
  reviewId: string;
  repoId: string;
  prState?: "open" | "merged" | "closed";
  kind?: "document";
  title: string;
};

/** Seed one repo-scoped review from the bundled demo fixture (same
 *  content the demo seeder replays), stamped with its PR state. */
function seedReview(dataDir: string, spec: SeedSpec): void {
  const snapshot = JSON.parse(readFileSync(path.join(FIXTURE_DIR, "snapshot.json"), "utf8")) as {
    rev: number;
    review: { id: string };
  };
  const meta = JSON.parse(readFileSync(path.join(FIXTURE_DIR, "meta.json"), "utf8")) as {
    keyAliases: Record<string, string>;
  };
  let json = JSON.stringify(snapshot);
  for (const [alias, real] of Object.entries(meta.keyAliases)) {
    json = json.split(`diff:${alias}:`).join(`diff:${real}:`);
  }
  const seeded = JSON.parse(json) as typeof snapshot & {
    review: { repoId: string; prState?: string };
    document?: unknown;
  };
  seeded.review.id = spec.reviewId;
  seeded.review.repoId = spec.repoId;
  // The summary kind derives from the top-level `document` field
  // (shared `isDocumentReview`), not from `review.kind`.
  if (spec.kind === "document") seeded.document = {};
  if (spec.prState) seeded.review.prState = spec.prState;
  seedSnapshotReview({
    dataDir,
    reviewId: spec.reviewId,
    repoId: spec.repoId,
    repoOwner: "example-org",
    repoName: spec.repoId === MAIN_REPO ? "example-client" : spec.repoId === OTHER_REPO ? "other-app" : "empty-app",
    localPath: FIXTURE_DIR,
    snapshot: seeded as unknown as ReviewSnapshot,
  });
  const db = new DatabaseSync(path.join(dataDir, "unvibe.db"));
  try {
    db.prepare("UPDATE reviews SET data = ?, title = ?, pr_state = ? WHERE id = ?").run(
      JSON.stringify({ title: spec.title }),
      spec.title,
      spec.prState ?? null,
      spec.reviewId,
    );
  } finally {
    db.close();
  }
}

/** Mockup geometry (#485): flush right, centred on the heading text,
 *  no overlap with the text, no horizontal overflow. */
async function headingGeometry(page: Page): Promise<{
  flushRight: number;
  centreDelta: number;
  overlapsText: boolean;
  pageOverflow: number;
}> {
  return page.getByTestId("reviews-heading").evaluate((h1) => {
    const head = h1.parentElement;
    const action = head?.querySelector('[data-testid="bulk-remove-settled"]');
    const box = (el: Element | null | undefined) => {
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, cy: b.top + b.height / 2 };
    };
    const hb = box(head);
    const target = action?.querySelector(".uic-pill") ?? action?.querySelector(".ui-btn");
    const ab = box(target);
    const textRect = (() => {
      if (!h1.firstChild) return null;
      const r = document.createRange();
      r.selectNodeContents(h1);
      const b = r.getBoundingClientRect();
      return { left: b.left, right: b.right, cy: b.top + b.height / 2 };
    })();
    return {
      flushRight: hb && ab ? Math.abs(hb.right - ab.right) : -1,
      centreDelta: textRect && ab ? Math.abs(textRect.cy - ab.cy) : -1,
      overlapsText: textRect && ab ? ab.left < textRect.right - 1 && ab.right > textRect.left : true,
      pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
}

async function expectHeadingGeometry(page: Page, where: string): Promise<void> {
  const g = await headingGeometry(page);
  expect.soft(g.flushRight, `${where}: action flush right (${JSON.stringify(g)})`).toBeLessThanOrEqual(1);
  expect.soft(g.centreDelta, `${where}: action centred on heading text`).toBeLessThanOrEqual(2);
  expect.soft(g.overlapsText, `${where}: action does not overlap heading text`).toBe(false);
  expect.soft(g.pageOverflow, `${where}: no horizontal page overflow`).toBeLessThanOrEqual(1);
}

test.describe("J485 bulk-remove merged & closed from the Reviews heading", () => {
  let svc: RunningService | null = null;
  const dirs: string[] = [];

  test.beforeAll(async () => {
    mkdirSync(FRAMES_DIR, { recursive: true });
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "unvibe-j485-data-"));
    dirs.push(dataDir);
    seedReview(dataDir, { reviewId: ID_OPEN, repoId: MAIN_REPO, title: "485 open review" });
    seedReview(dataDir, { reviewId: ID_M1, repoId: MAIN_REPO, prState: "merged", title: "485 merged one" });
    seedReview(dataDir, { reviewId: ID_M2, repoId: MAIN_REPO, prState: "merged", title: "485 merged two" });
    seedReview(dataDir, { reviewId: ID_C1, repoId: MAIN_REPO, prState: "closed", title: "485 closed one" });
    seedReview(dataDir, { reviewId: ID_C2, repoId: MAIN_REPO, prState: "closed", title: "485 closed two" });
    seedReview(dataDir, { reviewId: ID_DOC, repoId: MAIN_REPO, prState: "merged", kind: "document", title: "485 merged document" });
    seedReview(dataDir, { reviewId: ID_OTHER_M, repoId: OTHER_REPO, prState: "merged", title: "485 other repo merged" });
    seedReview(dataDir, { reviewId: ID_EMPTY_OPEN, repoId: EMPTY_REPO, title: "485 empty repo open" });
    createSeededDemoReview(dataDir, ID_DEMO);
    const db = new DatabaseSync(path.join(dataDir, "unvibe.db"));
    try {
      // The demo review reads merged too — it must never count here.
      db.prepare("UPDATE reviews SET pr_state = 'merged' WHERE id = ?").run(ID_DEMO);
      stampDataFormat(db);
    } finally {
      db.close();
    }
    const fakeBin = mkdtempSync(path.join(os.tmpdir(), "unvibe-j485-bin-"));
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
      label: "j485bulk",
      extraEnv: { SHELL: fakeShell, PATH: `${fakeBin}${path.delimiter}${process.env.PATH ?? ""}` },
    });
  });

  test.afterAll(async () => {
    await svc?.stop().catch(() => {});
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });

  test("heading action counts only this repo's merged/closed change reviews, then removes them concurrently", async ({ page }) => {
    test.setTimeout(240_000);
    if (!svc) throw new Error("no service");
    const running: RunningService = svc;
    const bulk = page.getByTestId("bulk-remove-settled");
    const rowOf = (id: string) => page.locator(`[data-testid="session-${id}"]`);

    // DELETE interception for the whole test: ids in `failIds` fail
    // with a 500, `holdId`'s DELETE is gated until released — no sleeps.
    const failIds = new Set<string>();
    let holdId: string | null = null;
    let releaseHold!: () => void;
    let seenHold!: () => void;
    const holdGate = new Promise<void>((r) => (releaseHold = r));
    const holdSeen = new Promise<void>((r) => (seenHold = r));
    await page.route("**/api/reviews/*", async (route) => {
      if (route.request().method() !== "DELETE") {
        await route.continue();
        return;
      }
      const id = decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop() ?? "");
      if (failIds.has(id)) {
        await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "485 injected delete failure" }) });
        return;
      }
      if (id === holdId) {
        seenHold();
        await holdGate;
      }
      await route.continue().catch(() => {});
    });

    const selectRepo = async (repoId: string): Promise<void> => {
      await page.evaluate((rid) => localStorage.setItem("unvibe.start.repoId", rid), repoId);
      await page.reload({ waitUntil: "load" });
      await expect(page.getByTestId("reviews-heading")).toBeVisible({ timeout: 30_000 });
    };

    await test.step("hidden at zero; the other repo counts only its own merged review", async () => {
      await page.setViewportSize({ width: 1440, height: 900 });
      // Initial selection only: the init script re-runs on reload, so
      // it must not overwrite a later `selectRepo` switch.
      await page.addInitScript((rid) => {
        if (!localStorage.getItem("unvibe.start.repoId")) localStorage.setItem("unvibe.start.repoId", rid);
      }, EMPTY_REPO);
      await page.goto(`${running.origin}/?token=${running.token}`);
      await expect(page.getByTestId("reviews-heading")).toBeVisible({ timeout: 30_000 });
      await expect(rowOf(ID_EMPTY_OPEN)).toBeVisible({ timeout: 30_000 });
      await expect.soft(bulk, "no heading action when nothing merged/closed matches").toHaveCount(0);

      await selectRepo(OTHER_REPO);
      await expect(rowOf(ID_OTHER_M)).toBeVisible({ timeout: 30_000 });
      await expect.soft(bulk.getByRole("button", { name: "Remove merged (1)" })).toBeVisible({ timeout: 30_000 });
      await expect.soft(bulk).not.toContainText("(4)");
    });

    await test.step("main repo: label counts 2 merged + 2 closed (demo/document merged reviews excluded), geometry at 1440 and 960", async () => {
      await selectRepo(MAIN_REPO);
      for (const id of [ID_OPEN, ID_M1, ID_M2, ID_C1, ID_C2, ID_DEMO]) {
        await expect(rowOf(id), `row ${id} shown`).toBeVisible({ timeout: 30_000 });
      }
      await expect.soft(rowOf(ID_DOC), "document review never renders in Reviews").toHaveCount(0);
      const idle = bulk.getByRole("button", { name: "Remove merged & closed (4)" });
      await expect(idle).toBeVisible({ timeout: 30_000 });
      // The seeded states really are on the summaries.
      const summaries = await apiJson(running, "GET", "/api/reviews");
      const list = (summaries.json as { reviews: { id: string; prState?: string }[] }).reviews;
      expect.soft(list.find((r) => r.id === ID_M1)?.prState).toBe("merged");
      expect.soft(list.find((r) => r.id === ID_C1)?.prState).toBe("closed");

      await expectHeadingGeometry(page, "1440 rest");
      await page.screenshot({ path: path.join(FRAMES_DIR, "485-rest-1440.png") });

      await page.setViewportSize({ width: 960, height: 900 });
      await expectHeadingGeometry(page, "960 rest");
      await page.screenshot({ path: path.join(FRAMES_DIR, "485-rest-960.png") });
      await idle.click();
      await expect(bulk.locator(".uic-pill")).toContainText("Confirm remove 4 reviews");
      await expectHeadingGeometry(page, "960 confirm open");
      await page.screenshot({ path: path.join(FRAMES_DIR, "485-confirm-960.png") });
      await bulk.locator(".uic-pill").getByRole("button", { name: "Cancel" }).click();
      await expect.soft(bulk.locator(".uic-pill")).toHaveCount(0);
      await page.setViewportSize({ width: 1440, height: 900 });
    });

    await test.step("confirm open reads the count; cancel removes nothing", async () => {
      await bulk.getByRole("button", { name: "Remove merged & closed (4)" }).click();
      const pill = bulk.locator(".uic-pill");
      await expect(pill).toContainText("Confirm remove 4 reviews");
      await expectHeadingGeometry(page, "1440 confirm open");
      await page.screenshot({ path: path.join(FRAMES_DIR, "485-confirm-1440.png") });
      await pill.getByRole("button", { name: "Cancel" }).click();
      await expect.soft(bulk.locator(".uic-pill")).toHaveCount(0);
      for (const id of [ID_M1, ID_M2, ID_C1, ID_C2]) await expect(rowOf(id)).toBeVisible();
    });

    await test.step("one run: c1 held, m1 fails — the rest go, the open row stays usable, one heading error", async () => {
      failIds.add(ID_M1);
      holdId = ID_C1;
      await bulk.getByRole("button", { name: "Remove merged & closed (4)" }).click();
      await bulk.locator(".uic-pill").getByRole("button", { name: "Confirm remove 4 reviews" }).click();
      await holdSeen; // c1's DELETE is in flight and held — deterministic, no sleep.
      const pill = bulk.locator(".uic-pill");
      await expect.soft(pill).toContainText("Removing…");
      // m2/c2 settled and were removed while c1 is still held.
      await expect.soft(rowOf(ID_M2)).toHaveCount(0, { timeout: 30_000 });
      await expect.soft(rowOf(ID_C2)).toHaveCount(0);
      await expect(rowOf(ID_C1)).toBeVisible();
      // The held row's own pill never opens: its delete started from
      // the heading, not from its ✓, so no stray Confirm pill pops.
      await expect.soft(rowOf(ID_C1).locator(".uic-pill"), "no stray row pill on a bulk-deleting row").toHaveCount(0);
      // Other rows stay usable mid-run (#484's per-row path).
      await expect.soft(rowOf(ID_OPEN).locator(".cj-open"), "open review still openable mid-run").toBeEnabled();
      await page.screenshot({ path: path.join(FRAMES_DIR, "485-mid-run-1440.png") });

      releaseHold();
      holdId = null;
      // m1 failed: it stays, with the one heading error and no stray
      // row pill; the settled rows are gone.
      const err = page.getByTestId("bulk-remove-error");
      await expect(err).toContainText("Couldn't remove 1 of 4 reviews", { timeout: 30_000 });
      await expect(err).toContainText("485 injected delete failure");
      await expect(rowOf(ID_C1)).toHaveCount(0);
      await expect(rowOf(ID_M1)).toBeVisible();
      await expect(rowOf(ID_M1).locator(".uic-pill"), "no stray row pill after bulk failure").toHaveCount(0);
      await expect(rowOf(ID_OPEN)).toBeVisible();
      await expect(rowOf(ID_DEMO)).toBeVisible();
      await page.screenshot({ path: path.join(FRAMES_DIR, "485-error-1440.png") });
      // The label now counts only the survivor.
      await expect(bulk.getByRole("button", { name: "Remove merged (1)" })).toBeVisible({ timeout: 30_000 });
    });

    await test.step("second run (failure cleared) removes the survivor and the action hides; server agrees", async () => {
      failIds.delete(ID_M1);
      await bulk.getByRole("button", { name: "Remove merged (1)" }).click();
      await bulk.locator(".uic-pill").getByRole("button", { name: "Confirm remove 1 review" }).click();
      await expect(rowOf(ID_M1)).toHaveCount(0, { timeout: 30_000 });
      await expect.soft(bulk, "action hides once no merged/closed review remains").toHaveCount(0);
      await expect.soft(page.getByTestId("bulk-remove-error")).toHaveCount(0);

      const after = await apiJson(running, "GET", "/api/reviews");
      const remaining = ((after.json as { reviews: { id: string }[] }).reviews ?? []).map((r) => r.id);
      for (const gone of [ID_M1, ID_M2, ID_C1, ID_C2]) expect.soft(remaining, `${gone} deleted server-side`).not.toContain(gone);
      for (const kept of [ID_OPEN, ID_OTHER_M, ID_DEMO]) expect.soft(remaining, `${kept} untouched`).toContain(kept);
    });
  });
});
