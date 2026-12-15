// covers: start-page Build guide action — hover reveal, background builds, split caret menu, fixed-column alignment
/**
 * J474 — start page "Build guide" action (#474).
 *
 * PR rows without a review grow a hover-revealed "Build guide" action in
 * a fixed [main][caret] action cell (the stack/PR badges sit inline on
 * the meta line). Clicking it creates the
 * review exactly as opening the PR would (same ingest path, default
 * Guide persona, automatic pipeline start) but stays on the start page:
 * the row reads "Building…" while the review is opening, then shows its
 * review tag. With Settings → Experimental → Design brief on, the action
 * becomes a split button whose caret opens a one-item menu, and reviewed
 * rows get the same caret menu; the menu calls back out (wired by #475).
 *
 * Boots: ONE real service (agent:none — ingestion runs, no guide jobs)
 * over a scratch repo with a union fake `gh` (list searches, pr view,
 * stack + status queries) and an offline fake `git` (fetch fails,
 * ls-remote answers the readiness probe). The UI observes the whole
 * ingest through the session's loading state, so no sleeps are needed.
 * No network beyond loopback.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "../network-guard.js";
import type { Page } from "@playwright/test";
import { cpuThrottleFromEnv } from "../cpu-throttle.js";
import { SERVICE_ENTRY, startService, type RunningService } from "../service-harness.js";
import { apiJson, git, makeScratchRepo, realGitPath } from "./journey-helpers.js";

test.use({ channel: "chromium" });
test.beforeEach(async ({ page }) => {
  await cpuThrottleFromEnv(page);
});
test.skip(!existsSync(SERVICE_ENTRY), "needs `mise run build` first");

import { settleLists, writeFakeGh474, writeFakeGit474 } from "./j474-fakes.js";

let repoDir = "";
let dataDir = "";
let fakeBin = "";
let logDir = "";
let svc: RunningService | null = null;
let repoId = "";
let headSha = "";

function service(): RunningService {
  if (!svc) throw new Error("no service");
  return svc;
}

async function serviceStart(page: Page, repo: string): Promise<void> {
  const s = service();
  await page.addInitScript((id) => {
    try {
      localStorage.setItem("unvibe.start.repoId", id);
    } catch {
      // Start page falls back to no selection; asserts below fail.
    }
  }, repo);
  await page.goto(`${s.origin}/?token=${s.token}`);
  await expect(page.getByRole("heading", { name: "Reviews" })).toBeVisible({ timeout: 30000 });
  await expect(page.getByLabel("Repo", { exact: true })).toContainText("acme/app", { timeout: 15000 });
}

test.beforeAll(async () => {
  repoDir = mkdtempSync(path.join(os.tmpdir(), "unvibe-j474-repo-"));
  headSha = (await makeScratchRepo(repoDir)).headSha;
  await git(repoDir, "remote", "add", "origin", "https://github.com/acme/app.git");
  await git(repoDir, "checkout", "-b", "experiment/headers");
  await git(repoDir, "checkout", "feature");
  dataDir = mkdtempSync(path.join(os.tmpdir(), "unvibe-j474-data-"));
  logDir = mkdtempSync(path.join(os.tmpdir(), "unvibe-j474-gh-"));
  fakeBin = mkdtempSync(path.join(os.tmpdir(), "unvibe-j474-bin-"));
  writeFakeGh474(fakeBin, logDir, headSha);
  writeFakeGit474(fakeBin, realGitPath(), headSha);
  const fakeShell = path.join(fakeBin, "fakeshell");
  writeFileSync(fakeShell, `#!/bin/sh\nprintf "__UNVIBE_PATH_START__%s__UNVIBE_PATH_END__\\n" "${fakeBin}${path.delimiter}${process.env.PATH ?? ""}"\n`, {
    mode: 0o755,
  });
  svc = await startService(dataDir, {
    agent: "none",
    label: "j474",
    extraEnv: { SHELL: fakeShell, PATH: `${fakeBin}${path.delimiter}${process.env.PATH ?? ""}` },
  });
  const repos = await apiJson(svc, "POST", "/api/repos", { path: repoDir });
  const list = (repos.json as { repos: { id: string; localPath: string }[] }).repos;
  const registered = list.find((r) => r.localPath === repoDir);
  if (!registered) throw new Error(`repo not registered: ${JSON.stringify(list)}`);
  repoId = registered.id;
  // #23 already has a review: its row shows the tag (and, with the flag
  // on, the compact caret). Wait for ingest to settle first.
  const created = await apiJson(svc, "POST", "/api/reviews", { repoId, pr: 23, title: "Already has a review" });
  if (![200, 201, 202].includes(created.status)) throw new Error(`setup create failed: ${created.status}`);
  const rid = (created.json as { review: { id: string } }).review.id;
  const deadline = Date.now() + 90000;
  for (;;) {
    const listRes = await apiJson(svc, "GET", "/api/reviews");
    const found = (listRes.json as { reviews: { id: string; ingestStatus: string }[] }).reviews.find((r) => r.id === rid);
    if (found && found.ingestStatus !== "loading") break;
    if (Date.now() > deadline) throw new Error("setup review never settled");
    await new Promise((r) => setTimeout(r, 500));
  }
});

test.afterAll(async () => {
  await svc?.stop().catch(() => {});
  svc = null;
  for (const d of [repoDir, dataDir, logDir, fakeBin]) rmSync(d, { recursive: true, force: true });
});

/** Which start-page group a PR row sits under: the nearest preceding `.subhead`, or the section divider. */
async function groupOf(page: Page, testId: string): Promise<string | null> {
  return page.evaluate((id) => {
    const row = document.querySelector(`[data-testid="${id}"]`);
    if (!row) return null;
    let el: Element | null = row.previousElementSibling;
    while (el) {
      if (el.classList.contains("subhead") || el.classList.contains("divider")) return el.textContent;
      el = el.previousElementSibling;
    }
    return null;
  }, testId);
}

/** Right-edge geometry over the action cell: every row's RIGHTMOST
 * control (split button, plain button, reserved chevron slot, review
 * tag or Building… text) shares one right edge (spread ≤1px). Flag on:
 * every row carries exactly one caret (split half or standalone
 * chevron), the split halves are flush (≤1px) with a 23–27px chevron
 * segment (standalone chevron the same), and the review tag sits
 * 4–8px left of its chevron. Branch rows carry no action cell. */
async function actionCellGeometry(page: Page): Promise<Record<string, number>> {
  return page.evaluate(() => {
    const box = (el: { getBoundingClientRect: () => { left: number; right: number } }): { l: number; r: number } => {
      const b = el.getBoundingClientRect();
      return { l: b.left, r: b.right };
    };
    const rows = [...document.querySelectorAll('[data-testid="pr-block"] .ci')].filter((r) =>
      r.querySelector(":scope > .frow.action-cell"),
    );
    const rightmost = (r: Element): Element =>
      r.querySelector(".slot-caret") ??
      r.querySelector(".splitbtn") ??
      r.querySelector(".slot-main .ui-btn") ??
      r.querySelector(".slot-main .prtag") ??
      r.querySelector(".slot-main .hint") ??
      r;
    const rights = rows.map((r) => box(rightmost(r)).r);
    const carets = [...document.querySelectorAll('[data-testid="pr-block"] button[aria-haspopup="menu"]')].map(box);
    const splits = [...document.querySelectorAll('[data-testid="pr-block"] .splitbtn')];
    const splitAdj = splits.map((s) => {
      const m = box(s.querySelector(".splitbtn-main")!);
      const c = box(s.querySelector(".splitbtn-caret")!);
      return { adj: Math.abs(c.l - m.r), w: c.r - c.l };
    });
    const caretBtns = [...document.querySelectorAll('[data-testid="pr-block"] .caretbtn')].map(box);
    const gaps = rows.flatMap((r) => {
      const tag = r.querySelector(".slot-main .prtag");
      const btn = r.querySelector(".caretbtn");
      return tag && btn ? [box(btn).l - box(tag).r] : [];
    });
    const spread = (vs: number[]): number => (vs.length ? Math.max(...vs) - Math.min(...vs) : 0);
    const branchClean = [...document.querySelectorAll('[data-testid="pr-block"] .cj-branch')].every(
      (cj) => !cj.parentElement?.querySelector(":scope > .frow"),
    );
    return {
      rows: rows.length,
      splitRows: splits.length,
      caretSlotRows: rows.filter((r) => r.querySelector(".slot-caret")).length,
      rightSpread: spread(rights),
      caretCount: carets.length,
      caretRightSpread: spread(carets.map((b) => b.r)),
      splitAdjMax: splitAdj.length ? Math.max(...splitAdj.map((s) => s.adj)) : 0,
      caretHalfWMin: splitAdj.length ? Math.min(...splitAdj.map((s) => s.w)) : 0,
      caretHalfWMax: splitAdj.length ? Math.max(...splitAdj.map((s) => s.w)) : 0,
      caretBtnWMin: caretBtns.length ? Math.min(...caretBtns.map((b) => b.r - b.l)) : 0,
      caretBtnWMax: caretBtns.length ? Math.max(...caretBtns.map((b) => b.r - b.l)) : 0,
      reviewCaretGapMin: gaps.length ? Math.min(...gaps) : 0,
      reviewCaretGapMax: gaps.length ? Math.max(...gaps) : 0,
      branchClean: branchClean ? 1 : 0,
    };
  });
}
/** Pairwise overlaps between a row's stack badge, PR badges, its main
 * slot (which holds the Build guide button, the review tag or
 * "Building…"), caret slot and title. The badges sit inline on the
 * meta line, so no pair may intersect — the #474 overlap regression
 * put the PR icons on top of the stack badge. */
async function badgeOverlaps(page: Page, testId: string): Promise<string[]> {
  return page.evaluate((id) => {
    const row = document.querySelector(`[data-testid="${id}"]`);
    if (!row) return [`row ${id} missing`];
    const parts: [string, Element | null][] = [
      ["stack", row.querySelector('[data-testid="stack-badge"]')],
      ["pr", row.querySelector('[data-testid="pr-badges"]')],
      ["slot-main", row.querySelector(".slot-main")],
      ["caret-slot", row.querySelector(".slot-caret")],
      ["title", row.querySelector(".cx2")],
    ];
    const present = parts.filter((p): p is [string, Element] => p[1] !== null);
    const overlaps: string[] = [];
    for (let i = 0; i < present.length; i++) {
      for (let j = i + 1; j < present.length; j++) {
        const a = present[i][1].getBoundingClientRect();
        const b = present[j][1].getBoundingClientRect();
        if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) {
          overlaps.push(`${present[i][0]} overlaps ${present[j][0]} on ${id}`);
        }
      }
    }
    return overlaps;
  }, testId);
}

/** #475: badges sit on the row's top metadata line — inside `.cw`,
 * vertically centred in its line box, never overlapping the title or
 * the right-side action, and never inside the action cell. */
async function badgeMetaProblems(page: Page, testId: string): Promise<string[]> {
  return page.evaluate((id) => {
    const row = document.querySelector(`[data-testid="${id}"]`);
    if (!row) return [`row ${id} missing`];
    const problems: string[] = [];
    const cw = row.querySelector(".cw");
    const badges = [...row.querySelectorAll('[data-testid="stack-badge"], [data-testid="pr-badges"]')];
    const intersects = (a: DOMRect, b: DOMRect): boolean =>
      a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    for (const b of badges) {
      if (!cw || !cw.contains(b)) {
        problems.push(`${id}: badge outside the meta line`);
        continue;
      }
      const bb = b.getBoundingClientRect();
      const cb = cw.getBoundingClientRect();
      const cy = bb.top + bb.height / 2;
      if (cy < cb.top - 1 || cy > cb.bottom + 1) problems.push(`${id}: badge off the meta line box`);
      for (const sel of [".slot-main", ".slot-caret", ".cx2"]) {
        const other = row.querySelector(sel);
        if (other && intersects(bb, other.getBoundingClientRect())) problems.push(`${id}: badge overlaps ${sel}`);
      }
      const cell = row.querySelector(".frow.action-cell");
      if (cell && cell.contains(b)) problems.push(`${id}: badge inside the action cell`);
    }
    return problems;
  }, testId);
}

/** Assert one geometry reading (an empty row set is 0 rows, never a pass). */
function expectGeometry(g: Record<string, number>, onState: boolean): void {
  expect(g.rows).toBeGreaterThan(0);
  expect(g.rightSpread).toBeLessThanOrEqual(1);
  if (onState) {
    // Every row: split button (unreviewed) or reserved chevron slot
    // (reviewed/building), exactly one caret whose right edge is the
    // row's shared right edge; split halves flush, chevron ~24px.
    expect(g.splitRows).toBeGreaterThan(0);
    expect(g.caretSlotRows).toBeGreaterThan(0);
    expect(g.splitRows + g.caretSlotRows).toBe(g.rows);
    expect(g.caretCount).toBe(g.rows);
    expect(g.caretRightSpread).toBeLessThanOrEqual(1);
    expect(g.splitAdjMax).toBeLessThanOrEqual(1);
    expect(g.caretHalfWMin).toBeGreaterThanOrEqual(23);
    expect(g.caretHalfWMax).toBeLessThanOrEqual(27);
    expect(g.caretBtnWMin).toBeGreaterThanOrEqual(23);
    expect(g.caretBtnWMax).toBeLessThanOrEqual(27);
    expect(g.reviewCaretGapMax).toBeLessThanOrEqual(8);
    expect(g.reviewCaretGapMin).toBeGreaterThanOrEqual(4);
  } else {
    expect(g.splitRows).toBe(0);
    expect(g.caretSlotRows).toBe(0);
    expect(g.caretCount).toBe(0);
  }
  expect(g.branchClean).toBe(1);
}


test.describe("J474 build guide (flag off)", () => {
  test("stacked rows with PR badges do not overlap the hovered Build guide", async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await serviceStart(page, repoId);
    // 21: stack badge + Approved. 22: stack badge + Draft + Approved.
    const row21 = page.locator('[data-testid="change-pr-21"]');
    const row22 = page.locator('[data-testid="change-pr-22"]');
    await expect(row21).toBeVisible({ timeout: 30000 });
    await expect(row21.locator('[data-testid="stack-badge"]')).toContainText("1/2");
    await expect(row21.locator('[data-testid="pr-badges"]').getByRole("img", { name: "Approved" })).toBeVisible();
    await expect(row21.locator('[data-testid="pr-badges"]').getByRole("img", { name: "Draft" })).toHaveCount(0);
    await expect(row22.locator('[data-testid="stack-badge"]')).toContainText("2/2");
    await expect(row22.locator('[data-testid="pr-badges"]').getByRole("img", { name: "Draft" })).toBeVisible();
    await expect(row22.locator('[data-testid="pr-badges"]').getByRole("img", { name: "Approved" })).toBeVisible();
    // 23: badges with no stack badge (reviewed row). 25: neither badge.
    const row23 = page.locator('[data-testid="change-pr-23"]');
    await expect(row23.locator('[data-testid="stack-badge"]')).toHaveCount(0);
    await expect(row23.locator('[data-testid="pr-badges"]').getByRole("img", { name: "Approved" })).toBeVisible();
    const row25 = page.locator('[data-testid="change-pr-25"]');
    await expect(row25.locator('[data-testid="stack-badge"]')).toHaveCount(0);
    await expect(row25.locator('[data-testid="pr-badges"]')).toHaveCount(0);
    // Hovered Build guide on the stacked + Approved row: the button,
    // the stack badge and the PR badges pairwise do not intersect, and
    // the main slot's right edge still lines up with every other row.
    await row21.hover();
    await expect(row21.getByRole("button", { name: "Build guide" })).toBeVisible({ timeout: 10000 });
    // Brief OFF: the plain BORDERED button (1px border), at the same
    // height as any secondary sm control (the session row's Remove).
    const plain = await page.evaluate(() => {
      const btn = document.querySelector('[data-testid="change-pr-21"] .slot-main .ui-btn');
      const remove = document.querySelector('[data-testid^="session-"] button[aria-label="Remove this review"]');
      return {
        border: btn ? getComputedStyle(btn).borderTopWidth : "",
        h: btn?.getBoundingClientRect().height ?? 0,
        rh: remove?.getBoundingClientRect().height ?? 0,
      };
    });
    expect(plain.border).toBe("1px");
    expect(Math.abs(plain.h - plain.rh)).toBeLessThanOrEqual(1);
    for (const id of ["change-pr-21", "change-pr-22", "change-pr-23", "change-pr-25"]) {
      expect(await badgeOverlaps(page, id), id).toEqual([]);
      expect(await badgeMetaProblems(page, id), id).toEqual([]);
    }
    expectGeometry(await actionCellGeometry(page), false);
  });

  test("rows group correctly and the action reveals on hover, with no caret", async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await serviceStart(page, repoId);
    await expect(page.locator('[data-testid="change-pr-21"]')).toBeVisible({ timeout: 30000 });
    await expect(await groupOf(page, "change-pr-21")).toContain("Your PRs");
    await expect(await groupOf(page, "change-pr-22")).toContain("Requested of you");
    await expect(await groupOf(page, "change-pr-25")).toContain("Requested of your team");
    // The author combobox (#474 select fix): no nested bordered box.
    const comboBorder = await page.locator(".author-combo > input").evaluate((el) => getComputedStyle(el).borderTopWidth);
    expect(comboBorder).toBe("0px");
    // Branch rows carry no action.
    await expect(page.locator('[data-testid="pr-block"] .cj-branch').first()).toBeVisible();
    await expect(page.locator('[data-testid="pr-block"] .cj-branch').getByRole("button", { name: "Build guide" })).toHaveCount(0);
    await expect(page.locator('[data-testid="pr-block"] button[aria-haspopup="menu"]')).toHaveCount(0);
    // Hover reveals the bordered action; the reviewed row keeps its tag.
    const row = page.locator('[data-testid="change-pr-21"]');
    await row.hover();
    await expect(row.getByRole("button", { name: "Build guide" })).toBeVisible({ timeout: 10000 });
    await expect(page.locator('[data-testid="change-pr-23"] .prtag')).toBeVisible();
    expectGeometry(await actionCellGeometry(page), false);
  });

  test("two builds in a row stay on the page, then show tags", async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await serviceStart(page, repoId);
    const row21 = page.locator('[data-testid="change-pr-21"]');
    const row22 = page.locator('[data-testid="change-pr-22"]');
    await expect(row21).toBeVisible({ timeout: 30000 });
    await row21.hover();
    await row21.getByRole("button", { name: "Build guide" }).click();
    // Building… while the create is in flight; the page never navigates.
    // The stacked + Approved badges stay clear of the Building… slot.
    await expect(row21).toContainText("Building…", { timeout: 15000 });
    expect(await badgeOverlaps(page, "change-pr-21")).toEqual([]);
    await expect.poll(async () => page.url(), { timeout: 15000 }).not.toContain("/review/");
    await row22.hover();
    await row22.getByRole("button", { name: "Build guide" }).click();
    await expect(row22).toContainText("Building…", { timeout: 15000 });
    // Both reviews appear with the Opening line (no job chip: agent:none).
    const reviews = page.locator('[data-testid^="session-"]');
    await expect(reviews.filter({ hasText: "Build the first guide" })).toBeVisible({ timeout: 60000 });
    await expect(reviews.filter({ hasText: "Please review this" })).toBeVisible({ timeout: 60000 });
    const opening = page.locator('[data-testid^="session-"]', { hasText: "Build the first guide" }).locator('[data-testid="row-progress"]');
    await expect(opening).toContainText(/Opening ·/, { timeout: 30000 });
    await expect(opening.locator(".jcount")).toHaveCount(0);
    // Ingest settles: both rows swap Building… for their tag.
    await expect(row21.locator(".prtag")).toBeVisible({ timeout: 150000 });
    await expect(row22.locator(".prtag")).toBeVisible({ timeout: 150000 });
    await expect(page).toHaveURL(/\/(\?|$)/);
  });

  test("a failed open shows Retry on its row and the tag on its PR row; retry builds again", async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await serviceStart(page, repoId);
    const row = page.locator('[data-testid="change-pr-24"]');
    await expect(row).toBeVisible({ timeout: 30000 });
    await row.hover();
    await row.getByRole("button", { name: "Build guide" }).click();
    const failed = page.locator('[data-testid^="session-"]', { hasText: "Fails to open" });
    await expect(failed).toBeVisible({ timeout: 60000 });
    const progress = failed.locator('[data-testid="row-progress"]');
    await expect(progress).toContainText("Couldn't open this review", { timeout: 30000 });
    // Retry is hover-revealed, like any failed open.
    await failed.hover();
    await expect(failed.getByRole("button", { name: "Retry" })).toBeVisible({ timeout: 10000 });
    // The PR row carries its review tag.
    await expect(row.locator(".prtag")).toBeVisible({ timeout: 30000 });
    // Retry re-runs the failed ingest: the PR row reads Building… again,
    // then the tag returns when it fails the same way.
    await failed.getByRole("button", { name: "Retry" }).click();
    await expect(row).toContainText("Building…", { timeout: 15000 });
    await expect(progress).toContainText("Couldn't open this review", { timeout: 150000 });
    await expect(row.locator(".prtag")).toBeVisible({ timeout: 15000 });
  });
});

/** Wait until reviews are no longer ingesting (readiness, not just row
 * presence: tags attach as soon as the row exists, so tag assertions
 * must follow a settled ingest, never a fresh create). */
async function awaitSettled(prs: number[], timeoutMs = 180_000): Promise<void> {
  const s = service();
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const list = await apiJson(s, "GET", "/api/reviews");
    const reviews = (list.json as { reviews: { prNumber?: number; ingestStatus: string }[] }).reviews;
    const pending = prs.filter((n) => {
      const found = reviews.find((r) => r.prNumber === n);
      return !found || found.ingestStatus === "loading";
    });
    if (pending.length === 0) return;
    if (Date.now() > deadline) throw new Error(`reviews never settled: ${pending.join(",")}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}

test.describe("J474 build guide (flag on)", () => {
  test("split button plus caret menu, and a caret on every reviewed row", async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await serviceStart(page, repoId);
    // Flip the Design brief gate on through the API, then reload.
    const put = await apiJson(service(), "PUT", "/api/settings", {
      experimental: { explainTerms: false, markdownDocs: false, designBrief: true },
    });
    expect(put.status).toBe(200);
    await page.reload();
    await expect(page.getByRole("heading", { name: "Reviews" })).toBeVisible({ timeout: 30000 });
    await expect(page.locator('[data-testid="change-pr-25"]')).toBeVisible({ timeout: 30000 });
    // Reviews for 21 and 22 exist regardless of test order (create is idempotent: existing reviews are reused).
    for (const [n, title] of [[21, "Build the first guide"], [22, "Please review this"]] as const) {
      await apiJson(service(), "POST", "/api/reviews", { repoId, pr: n, title });
    }
    // Settle first: tags attach at creation, so only a settled ingest proves the end state.
    await awaitSettled([21, 22, 23]);
    await page.reload();
    await expect(page.getByRole("heading", { name: "Reviews" })).toBeVisible({ timeout: 30000 });
    for (const n of [21, 22, 23]) {
      await expect(page.locator(`[data-testid="change-pr-${n}"] .prtag`)).toBeVisible({ timeout: 150000 });
    }
    // Reviewed rows (21, 22 and 23 all have reviews by now) carry carets.
    await settleLists(page);
    for (const n of [21, 22, 23]) {
      const r = page.locator(`[data-testid="change-pr-${n}"]`);
      await r.hover();
      await expect(r.locator(".prtag")).toBeVisible({ timeout: 10000 });
      await expect(r.getByRole("button", { name: "More build options" })).toBeVisible({ timeout: 10000 });
    }
    // Full action-cell geometry at 1440, then 960 (shared right edge,
    // split halves flush, chevron widths, review→caret gap, branch
    // rows). Runs on the start page: the menu click below navigates
    // away to the confirm screen, which has no pr-block rows.
    for (const width of [1440, 960] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(500);
      expectGeometry(await actionCellGeometry(page), true);
      for (const id of ["change-pr-21", "change-pr-22", "change-pr-23"]) {
        expect(await badgeMetaProblems(page, id), `${id} @${width}`).toEqual([]);
        expect(await badgeOverlaps(page, id), `${id} @${width}`).toEqual([]);
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    // The tight split button on the unreviewed row: both halves are
    // real, keyboard-focusable buttons; a 1px divider borders the
    // caret half; the whole button is sm-control height.
    const row = page.locator('[data-testid="change-pr-25"]');
    await row.hover();
    await expect(row.locator(".splitbtn")).toBeVisible({ timeout: 10000 });
    const buildHalf = row.getByRole("button", { name: "Build guide" });
    const caretHalf = row.getByRole("button", { name: "More build options" });
    await expect(buildHalf).toBeVisible();
    await expect(caretHalf).toBeVisible();
    const splitStyle = await row.locator(".splitbtn").evaluate((wrap) => {
      const caret = wrap.querySelector(".splitbtn-caret")!;
      const remove = document.querySelector('[data-testid^="session-"] button[aria-label="Remove this review"]');
      return {
        divider: getComputedStyle(caret).borderLeftWidth,
        h: wrap.getBoundingClientRect().height,
        rh: remove?.getBoundingClientRect().height ?? 0,
        font: getComputedStyle(wrap.querySelector(".splitbtn-main")!).fontSize,
        caretFont: getComputedStyle(caret).fontSize,
      };
    });
    expect(splitStyle.divider).toBe("1px");
    expect(Math.abs(splitStyle.h - splitStyle.rh)).toBeLessThanOrEqual(1);
    expect(splitStyle.caretFont).toBe(splitStyle.font);
    await buildHalf.focus();
    await expect(buildHalf).toBeFocused();
    await caretHalf.focus();
    await expect(caretHalf).toBeFocused();
    // The split caret opens the one-item menu anchored tightly under
    // the button (menu right edge == caret right edge, a few px
    // below), at the same compact font size; Escape closes it.
    await caretHalf.click();
    const menuItem = page.getByRole("menuitem", { name: "Build design brief" });
    await expect(menuItem).toBeVisible({ timeout: 10000 });
    // The menu CONTAINER's right edge aligns to the caret's (the
    // menuitem inside it sits 5px inset: 1px border + 4px padding).
    const [menuBox, caretBox] = await Promise.all([
      page.getByRole("menu", { name: "Build options" }).boundingBox(),
      caretHalf.boundingBox(),
    ]);
    expect(menuBox).not.toBeNull();
    expect(caretBox).not.toBeNull();
    expect(Math.abs(menuBox!.x + menuBox!.width - (caretBox!.x + caretBox!.width))).toBeLessThanOrEqual(2);
    expect(menuBox!.y - (caretBox!.y + caretBox!.height)).toBeGreaterThanOrEqual(0);
    expect(menuBox!.y - (caretBox!.y + caretBox!.height)).toBeLessThanOrEqual(6);
    const menuFont = await menuItem.evaluate((el) => getComputedStyle(el).fontSize);
    expect(menuFont).toBe(splitStyle.font);
    await page.keyboard.press("Escape");
    await expect(menuItem).toHaveCount(0);
    await expect(caretHalf).toHaveAttribute("aria-expanded", "false");
    // Reopen and pick it: the menu calls through to the confirm screen.
    await caretHalf.click();
    await expect(page.getByRole("menuitem", { name: "Build design brief" })).toBeVisible({ timeout: 10000 });
    await page.getByRole("menuitem", { name: "Build design brief" }).click();
    // The real #475 handler: the menu item opens the brief confirm
    // screen for that PR, stack-expanded.
    await page.waitForURL(/\/brief\/confirm\?repo=.*&pr=25/, { timeout: 30_000 });
    await expect(page.getByRole("heading", { name: "Build design brief" })).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-testid="brief-confirm"]')).toContainText("#25");
    // #25 has no stack: a lone-PR set with the list's author and no
    // expansion claim or badge.
    await expect(page.locator('[data-testid="brief-confirm"]')).toContainText("From #25");
    await expect(page.locator('[data-testid="brief-confirm"]')).toContainText("· teammate ·");
    await expect(page.getByTestId("stack-badge")).toHaveCount(0);
  });
});
