// covers: guide personas — duplicate with fresh emoji/colour, Focus in guide prompts, separate reviews per guide persona, emoji-only rows/bars, redo-with replacement, default-review routing, deleted-persona ghost (row + bar ghost mark, Ask runs as the Guide), dotless rows with aligned action columns
/**
 * J468 — Guide personas (#468).
 *
 * Duplicate the Guide (fresh emoji + colour, copied fields), set a
 * Focus, Re-do with the duplicate (a second review of the same PR,
 * pinned to the original's commit; the original stays untouched), and
 * check the whole surface: two start-page rows (the alternate shows
 * only its emoji), PR-list opens still landing on the default review,
 * redo-with replacement (still two rows), the alternate bar's emoji
 * (absent on the default bar), and the Focus section in the
 * alternate's hunk-pass turn prompt (absent from the default's).
 *
 * Boots: ONE replay service over a scratch repo with a stub `gh`
 * (pr view serves the fixture head) and no-fetch `git`; the opened
 * review is PR 1. Replay fills both guides, so hunk jobs exist to
 * assert on.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "../network-guard.js";
import { cpuThrottleFromEnv } from "../cpu-throttle.js";
import { SERVICE_ENTRY, startService, type RunningService } from "../service-harness.js";
import {
  apiJson,
  createScratchReview,
  fakeServicePath,
  git,
  makeScratchRepo,
  realGitPath,
  writeFakeGh,
  writeFakeShell,
} from "./journey-helpers.js";
import { writeFakeGitNoFetch } from "./j443-related-fakes.js";

test.use({ channel: "chromium" });
test.beforeEach(async ({ page }) => {
  await cpuThrottleFromEnv(page);
});
test.skip(!existsSync(SERVICE_ENTRY), "needs `mise run build` first");

const FOCUS = "Concurrency and thread safety: shared state, locks, ordering";

interface PersonaBody {
  id: string;
  name: string;
  followMain: boolean;
  provider: string;
  model: string;
  lens: string;
  cardInstruction: string;
  enabled: boolean;
  color: string;
  guideCapable: boolean;
  focus: string;
  emoji: string;
}

async function personas(svc: RunningService): Promise<PersonaBody[]> {
  const res = await apiJson(svc, "GET", "/api/settings");
  expect(res.status).toBe(200);
  return (res.json as { personas: PersonaBody[] }).personas;
}

async function jobsFor(svc: RunningService, reviewId: string): Promise<{ id: string; kind: string; state: string }[]> {
  const res = await apiJson(svc, "GET", `/api/jobs?review=${reviewId}`);
  expect(res.status).toBe(200);
  return (res.json as { jobs: { id: string; kind: string; state: string }[] }).jobs;
}

async function jobPrompt(svc: RunningService, jobId: string): Promise<string> {
  const res = await apiJson(svc, "GET", `/api/jobs/${jobId}`);
  expect(res.status).toBe(200);
  return ((res.json as { job: { promptSnapshot?: string } }).job.promptSnapshot ?? "");
}

async function waitFor(
  check: () => Promise<boolean>,
  timeoutMs: number,
  what: string,
): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (await check()) return;
    if (Date.now() - start > timeoutMs) throw new Error(`${what} timed out`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}

async function waitCards(svc: RunningService, reviewId: string, timeoutMs = 120_000): Promise<void> {
  await waitFor(async () => {
    const res = await apiJson(svc, "GET", `/api/reviews/${reviewId}`);
    if (res.status !== 200) return false;
    const pages = ((res.json as { pages?: { cards?: { blocks?: unknown[] }[] }[] }).pages ?? []).flatMap((p) => p.cards ?? []);
    return pages.some((c) => (c.blocks ?? []).length > 0);
  }, timeoutMs, "guide fill");
}

async function waitHunkDone(svc: RunningService, reviewId: string, timeoutMs = 120_000): Promise<string> {
  // The replay fills hunk jobs with placeholder text (a parse error is
  // fine here): the prompt snapshot is recorded either way.
  let hunkId = "";
  await waitFor(async () => {
    const jobs = await jobsFor(svc, reviewId);
    const hunk = jobs.find((j) => j.kind === "hunk-pass");
    if (!hunk) return false;
    hunkId = hunk.id;
    return hunk.state === "done" || hunk.state === "error";
  }, timeoutMs, "hunk-pass terminal");
  return hunkId;
}

async function waitReady(svc: RunningService, reviewId: string, timeoutMs = 120_000): Promise<void> {
  await waitFor(async () => {
    const res = await apiJson(svc, "GET", `/api/reviews/${reviewId}`);
    if (res.status !== 200) return false;
    const snap = res.json as { ingest?: { status?: string }; version?: { n?: number } };
    return snap.ingest?.status === "ready" && (snap.version?.n ?? 0) >= 1;
  }, timeoutMs, "review ready");
}

async function reviewHead(svc: RunningService, reviewId: string): Promise<string> {
  const res = await apiJson(svc, "GET", `/api/reviews/${reviewId}`);
  expect(res.status).toBe(200);
  return (res.json as { version: { headSha: string } }).version.headSha;
}

async function reviewPersona(svc: RunningService, reviewId: string): Promise<string> {
  const res = await apiJson(svc, "GET", `/api/reviews/${reviewId}`);
  expect(res.status).toBe(200);
  return (res.json as { review: { guidePersonaId: string } }).review.guidePersonaId;
}

async function prRows(svc: RunningService, pr: number): Promise<{ id: string; guidePersonaId: string }[]> {
  const res = await apiJson(svc, "GET", "/api/reviews");
  expect(res.status).toBe(200);
  return ((res.json as { reviews: { id: string; prNumber?: number; guidePersonaId: string }[] }).reviews ?? []).filter(
    (r) => r.prNumber === pr,
  );
}

async function gotoPersonas(page: Page, svc: RunningService): Promise<void> {
  await page.goto(`${svc.origin}/settings?token=${svc.token}`);
  await expect(page.getByRole("tablist", { name: "Settings sections" })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("tab", { name: "Personas" }).click();
  await expect(page.getByTestId("personas-section")).toBeVisible();
}

async function gotoStart(page: Page, svc: RunningService): Promise<void> {
  await page.goto(`${svc.origin}/?token=${svc.token}`);
  await expect(page.getByRole("heading", { name: "Reviews" })).toBeVisible({ timeout: 30_000 });
}

test.describe("J468 guide personas", () => {
  let dirs: string[] = [];
  let svc: RunningService | null = null;
  let repoDir = "";
  let headC1 = "";
  let defaultId = "";
  let duplicateId = "";

  test.beforeAll(async () => {
    const tmp = (tag: string): string => {
      const d = mkdtempSync(path.join(os.tmpdir(), `unvibe-j468-${tag}-`));
      dirs.push(d);
      return d;
    };
    const scratch = await makeScratchRepo(tmp("repo"));
    repoDir = scratch.dir;
    headC1 = scratch.headSha;
    const dataDir = tmp("data");
    const fakeBin = tmp("bin");
    const logDir = tmp("ghlog");
    writeFakeGh(fakeBin, logDir, headC1);
    writeFakeGitNoFetch(fakeBin, realGitPath());
    const fakeShell = writeFakeShell(fakeBin);
    svc = await startService(dataDir, {
      agent: "replay",
      label: "j468",
      extraEnv: { SHELL: fakeShell, PATH: fakeServicePath(fakeBin) },
    });
    defaultId = await createScratchReview(svc, repoDir, { pr: 1 });
    const created = await apiJson(svc, "GET", `/api/reviews/${defaultId}`);
    expect((created.json as { review: { guidePersonaId: string } }).review.guidePersonaId).toBe("guide");
    await waitCards(svc, defaultId);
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

  test("duplicate the Guide and set a Focus", async ({ page }) => {
    test.setTimeout(120_000);
    const s = service();
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoPersonas(page, s);
    // Duplicate the Guide: the new row's editor opens at once.
    await page.getByTestId("persona-guide-duplicate").click();
    const editor = page.getByTestId("persona-guide-2");
    await expect(editor.getByTestId("persona-guide-2-name")).toBeVisible({ timeout: 15_000 });
    await editor.getByTestId("persona-guide-2-name").fill("Guide (careful)");
    await editor.getByTestId("persona-guide-2-focus").fill(FOCUS);
    await expect(editor.getByTestId("persona-guide-2-emoji")).toHaveValue("🦉");
    // Guide duplicates own their model: no follow-main checkbox. Their
    // card-instruction field stays (duplicates can still take cards).
    await expect(editor.getByTestId("persona-guide-2-follow-main")).toHaveCount(0);
    await expect(editor.getByTestId("persona-guide-2-card-instruction")).toBeVisible();
    await editor.getByTestId("persona-guide-2-save").click();
    await expect(editor.getByTestId("persona-guide-2-name")).toHaveCount(0, { timeout: 15_000 });

    // The copy keeps the Guide's fields under a new name, with the next
    // colour, a fresh emoji and the guide-capable marker.
    const list = await personas(s);
    const dup = list.find((p) => p.id === "guide-2");
    expect(dup).toMatchObject({
      name: "Guide (careful)",
      followMain: false,
      provider: "claude",
      model: "claude-opus-5-5",
      lens: "",
      focus: FOCUS,
      guideCapable: true,
      enabled: true,
      color: "#C2410C",
      emoji: "🦉",
    });
    duplicateId = "guide-2";
  });

  test("Re-do with the duplicate creates a second review of the PR", async () => {
    test.setTimeout(180_000);
    const s = service();
    // A new commit lands after the default review opened: the alternate
    // must pin the original's commit, not the new tip.
    writeFileSync(path.join(repoDir, "src", "later.py"), "LATER = 1\n");
    await git(repoDir, "add", ".");
    await git(repoDir, "commit", "-m", "later work");
    const redo = await apiJson(s, "POST", `/api/reviews/${defaultId}/redo`, { personaId: duplicateId });
    expect(redo.status).toBe(202);
    const altId = (redo.json as { review: { id: string; guidePersonaId: string } }).review.id;
    expect(altId).not.toBe(defaultId);
    expect((redo.json as { review: { guidePersonaId: string } }).review.guidePersonaId).toBe(duplicateId);
    await waitReady(s, altId);
    expect(await reviewHead(s, altId)).toBe(headC1);
    // Two rows for the same PR: the default's and the duplicate's.
    const rows = await prRows(s, 1);
    expect(rows.map((r) => r.id).sort()).toEqual([defaultId, altId].sort());
    expect(rows.map((r) => r.guidePersonaId).sort()).toEqual(["guide", duplicateId].sort());
    // The alternate's hunk pass carries the Focus section; the
    // default's (filled before Focus existed) does not.
    await waitCards(s, altId);
    const altHunk = await waitHunkDone(s, altId);
    expect(await jobPrompt(s, altHunk)).toContain(`# Focus — what this review prioritises\n\n${FOCUS}`);
    const defHunk = await waitHunkDone(s, defaultId);
    expect(await jobPrompt(s, defHunk)).not.toContain("# Focus");
  });

  test("the start page shows two rows; the alternate shows only its emoji", async ({ page }) => {
    const s = service();
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoStart(page, s);
    const rows = await prRows(s, 1);
    expect(rows).toHaveLength(2);
    const alt = rows.find((r) => r.guidePersonaId === duplicateId);
    if (!alt) throw new Error("no alternate row");
    const altRow = page.getByTestId(`session-${alt.id}`);
    await expect(altRow).toBeVisible({ timeout: 30_000 });
    const mark = altRow.getByRole("img", { name: "by Guide (careful)" });
    await expect(mark).toHaveText("🦉");
    await expect(mark).toHaveAttribute("title", "by Guide (careful)");
    // The default row carries no mark at all.
    const defRow = page.getByTestId(`session-${defaultId}`);
    await expect(defRow).toBeVisible();
    await expect(defRow.getByRole("img", { name: /by / })).toHaveCount(0);
    // Geometry: the emoji sits inside its row, clear of the Remove button.
    const rowBox = await altRow.boundingBox();
    const markBox = await mark.boundingBox();
    const removeBox = await altRow.getByRole("button", { name: "Remove this review" }).boundingBox();
    expect(rowBox).not.toBeNull();
    expect(markBox).not.toBeNull();
    expect(removeBox).not.toBeNull();
    if (!rowBox || !markBox || !removeBox) throw new Error("no boxes");
    expect(markBox.x).toBeGreaterThanOrEqual(rowBox.x);
    expect(markBox.x + markBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width);
    expect(
      markBox.x + markBox.width <= removeBox.x || removeBox.x + removeBox.width <= markBox.x,
    ).toBe(true);
  });

  test("opening the PR still lands on the default review", async () => {
    const s = service();
    const list = await apiJson(s, "GET", "/api/repos");
    const repoId = (
      (list.json as { repos: { id: string; localPath: string }[] }).repos.find((r) => r.localPath === repoDir)?.id ??
      ""
    );
    expect(repoId).not.toBe("");
    // The same call the PR-list row makes: reuse must return the Guide's
    // review, never an alternate.
    const opened = await apiJson(s, "POST", "/api/reviews", { repoId, pr: 1 });
    expect(opened.status).toBe(200);
    expect((opened.json as { review: { id: string } }).review.id).toBe(defaultId);
    expect((opened.json as { reused?: boolean }).reused).toBe(true);
  });

  test("Re-do with again replaces the alternate (still two rows)", async () => {
    const s = service();
    const before = (await prRows(s, 1)).find((r) => r.guidePersonaId === duplicateId);
    if (!before) throw new Error("no alternate row");
    const redo = await apiJson(s, "POST", `/api/reviews/${defaultId}/redo`, { personaId: duplicateId });
    expect(redo.status).toBe(202);
    const altId = (redo.json as { review: { id: string } }).review.id;
    expect(altId).not.toBe(before.id);
    expect(await reviewPersona(s, altId)).toBe(duplicateId);
    await waitReady(s, altId);
    expect(await reviewHead(s, altId)).toBe(headC1);
    const rows = await prRows(s, 1);
    expect(rows.map((r) => r.id).sort()).toEqual([defaultId, altId].sort());
    const gone = await apiJson(s, "GET", `/api/reviews/${before.id}`);
    expect(gone.status).toBe(404);
  });

  test("the alternate bar shows the emoji; the default bar shows none", async ({ page }) => {
    const s = service();
    const alt = (await prRows(s, 1)).find((r) => r.guidePersonaId === duplicateId);
    if (!alt) throw new Error("no alternate row");
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${s.origin}/review/${alt.id}?token=${s.token}`);
    await expect(page.locator("#reviewbar")).toBeVisible({ timeout: 30_000 });
    const mark = page.locator("#reviewbar").getByRole("img", { name: "by Guide (careful)" });
    await expect(mark).toHaveText("🦉");
    await expect(mark).toHaveAttribute("title", "by Guide (careful)");
    // Geometry at 960: the mark stays inside the bar, clear of the PR link.
    await page.setViewportSize({ width: 960, height: 900 });
    const barBox = await page.locator("#reviewbar").boundingBox();
    const markBox = await mark.boundingBox();
    const linkBox = await page.locator("#reviewbar").locator('a[title="Open PR on GitHub"]').boundingBox();
    expect(barBox).not.toBeNull();
    expect(markBox).not.toBeNull();
    expect(linkBox).not.toBeNull();
    if (!barBox || !markBox || !linkBox) throw new Error("no boxes");
    expect(markBox.x).toBeGreaterThanOrEqual(barBox.x);
    expect(markBox.x + markBox.width).toBeLessThanOrEqual(barBox.x + barBox.width);
    expect(
      markBox.x + markBox.width <= linkBox.x || linkBox.x + linkBox.width <= markBox.x,
    ).toBe(true);
    await page.goto(`${s.origin}/review/${defaultId}?token=${s.token}`);
    await expect(page.locator("#reviewbar")).toBeVisible({ timeout: 30_000 });
    await expect(page.locator("#reviewbar").getByRole("img", { name: /by / })).toHaveCount(0);
  });

  test("the Re-do menu lists the other guide persona with the caption", async ({ page }) => {
    const s = service();
    // A second alternate persona, so the menu has a with-entry on the
    // alternate review too.
    const seed = await personas(s);
    const added = await apiJson(s, "PUT", "/api/settings", {
      personas: [
        ...seed,
        {
          id: "edge",
          name: "Edge",
          followMain: false,
          provider: "codex",
          model: "gpt-6.1-sol",
          lens: "Edges.",
          cardInstruction: "",
          enabled: true,
          color: "#BE123C",
          guideCapable: true,
          focus: "",
          emoji: "🐢",
        },
      ],
    });
    expect(added.status).toBe(200);
    const alt = (await prRows(s, 1)).find((r) => r.guidePersonaId === duplicateId);
    if (!alt) throw new Error("no alternate row");
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${s.origin}/review/${alt.id}?token=${s.token}`);
    await expect(page.getByRole("button", { name: "Re-do guide" })).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: "Re-do guide" }).click();
    const menu = page.getByTestId("redo-menu");
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Re-do guide" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Re-do with Edge" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Re-do with Guide", exact: true })).toHaveCount(0);
    await expect(menu.getByRole("menuitem", { name: "Re-do with Guide (careful)", exact: true })).toHaveCount(0);
    await expect(menu).toContainText(
      "Re-do with … opens that persona's own review of this PR (replacing its earlier one). This one stays as it is.",
    );
  });

  test("deleting the persona keeps its review as a ghost running on the Guide", async ({ page }) => {
    test.setTimeout(240_000);
    const s = service();
    const alt = (await prRows(s, 1)).find((r) => r.guidePersonaId === duplicateId);
    if (!alt) throw new Error("no alternate row");
    // Deleting the duplicate: its review stays (still recorded under
    // the deleted id), the default lookups never see it.
    const seed = await personas(s);
    const pruned = await apiJson(s, "PUT", "/api/settings", {
      personas: seed.filter((p) => p.id !== duplicateId),
    });
    expect(pruned.status).toBe(200);
    expect((pruned.json as { personas: PersonaBody[] }).personas.some((p) => p.id === duplicateId)).toBe(false);
    const kept = await apiJson(s, "GET", `/api/reviews/${alt.id}`);
    expect(kept.status).toBe(200);
    expect((kept.json as { review: { guidePersonaId: string } }).review.guidePersonaId).toBe(duplicateId);
    expect(await reviewPersona(s, defaultId)).toBe("guide");
    // The default path still lands on the default review.
    const list = await apiJson(s, "GET", "/api/reviews");
    expect(list.status).toBe(200);
    const rows = ((list.json as { reviews: { id: string; guidePersonaId: string }[] }).reviews ?? []).filter(
      (r) => r.guidePersonaId === duplicateId,
    );
    expect(rows.map((r) => r.id)).toEqual([alt.id]);

    // The start-page row shows the ghost: 👻 with the deleted-persona
    // name. The default row still shows no mark.
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoStart(page, s);
    const altRow = page.getByTestId(`session-${alt.id}`);
    await expect(altRow).toBeVisible({ timeout: 30_000 });
    const ghost = altRow.getByRole("img", { name: "by a deleted persona" });
    await expect(ghost).toHaveText("\u{1F47B}");
    await expect(ghost).toHaveAttribute("title", "by a deleted persona");
    const defRow = page.getByTestId(`session-${defaultId}`);
    await expect(defRow).toBeVisible();
    await expect(defRow.getByRole("img", { name: /by / })).toHaveCount(0);

    // The review bar ghosts the same way.
    await page.goto(`${s.origin}/review/${alt.id}?token=${s.token}`);
    await expect(page.locator("#reviewbar")).toBeVisible({ timeout: 30_000 });
    const barGhost = page.locator("#reviewbar").getByRole("img", { name: "by a deleted persona" });
    await expect(barGhost).toHaveText("\u{1F47B}");
    await expect(barGhost).toHaveAttribute("title", "by a deleted persona");

    // An Ask on the ghost runs as the Guide: the Guide's model and no
    // Focus section in the recorded prompt (the deleted persona's Focus
    // would have ridden along). First a real card block to anchor on.
    await waitCards(s, alt.id);
    const snap = await apiJson(s, "GET", `/api/reviews/${alt.id}`);
    expect(snap.status).toBe(200);
    const cards = ((snap.json as { pages?: { cards?: { id: string; blocks?: { id: string }[] }[] }[] }).pages ?? []).flatMap(
      (p) => p.cards ?? [],
    );
    const card = cards.find((c) => (c.blocks ?? []).length > 0);
    if (!card?.blocks?.length) throw new Error("no card block to anchor the Ask on");
    const asked = await apiJson(s, "POST", `/api/reviews/${alt.id}/actions`, {
      kind: "ask",
      quote: "concurrency",
      anchor: { where: "block", blockId: `${card.id}#${card.blocks[0].id}` },
      message: "Ghost ask: what does this cost at scale?",
    });
    expect(asked.status).toBe(200);
    let askId = "";
    await waitFor(async () => {
      const jobs = await jobsFor(s, alt.id);
      const ask = jobs.find((j) => j.kind === "ask");
      if (!ask) return false;
      askId = ask.id;
      return ask.state === "done" || ask.state === "error";
    }, 180_000, "ghost ask terminal");
    const prompt = await jobPrompt(s, askId);
    // The real Ask prompt (quote + question present), with no Focus
    // section: the deleted persona's Focus would have ridden along.
    expect(prompt).toContain("Ghost ask: what does this cost at scale?");
    expect(prompt).toContain("concurrency");
    expect(prompt).not.toContain("# Focus");
    const job = await apiJson(s, "GET", `/api/jobs/${askId}`);
    expect(job.status).toBe(200);
    const guide = (await personas(s)).find((p) => p.id === "guide");
    if (!guide) throw new Error("no Guide persona");
    expect((job.json as { job: { provider: string; model: string } }).job.provider).toBe(guide.provider);
    expect((job.json as { job: { provider: string; model: string } }).job.model).toBe(guide.model);

    // The Re-do with menu on the ghost lists the remaining guide
    // personas as normal (the deleted one can't appear).
    await page.getByRole("button", { name: "Re-do guide" }).click();
    const menu = page.getByTestId("redo-menu");
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Re-do with Edge" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: /careful/ })).toHaveCount(0);
  });

  test("personas rows have no dots, kept borders and aligned action columns", async ({ page }) => {
    const s = service();
    // All three row kinds: the Guide, a card persona and a duplicated
    // guide persona (guide-2 was deleted above; edge remains).
    const kinds = [
      { id: "guide", name: "Guide" },
      { id: "second-opinion", name: "Second opinion" },
      { id: "edge", name: "Edge" },
    ];
    const hexToRgb = (hex: string): string => {
      const v = hex.replace("#", "");
      const n = parseInt(v.length === 3 ? v.split("").map((c) => c + c).join("") : v, 16);
      return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
    };
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoPersonas(page, s);
    // No dot elements anywhere in the list (or the editor header).
    await expect(page.getByTestId(/persona-.*-swatch/)).toHaveCount(0);
    // The colour cue survives as the row's left border.
    const settingsPersonas = await personas(s);
    const stored = new Map(settingsPersonas.map((p) => [p.id, p.color] as const));
    const emojiById = new Map(settingsPersonas.map((p) => [p.id, p.emoji] as const));
    for (const { id } of kinds) {
      if (id === "guide") continue;
      const border = await page.getByTestId(`persona-${id}`).evaluate((el) => getComputedStyle(el).borderLeftColor);
      expect(border).toBe(hexToRgb(stored.get(id) ?? ""));
    }
    // Geometry: every action sits in its own fixed column, and the
    // emoji starts at the same x on all three rows (≤ 1px tolerance).
    // (The name follows its row's emoji, whose glyph widths differ.)
    const boxes = new Map<string, { x: number }>();
    const box = async (locator: import("@playwright/test").Locator, key: string): Promise<void> => {
      const b = await locator.boundingBox();
      if (!b) throw new Error(`no box for ${key}`);
      boxes.set(key, { x: b.x });
    };
    for (const { id, name } of kinds) {
      const row = page.getByTestId(`persona-${id}`);
      await expect(row).toBeVisible();
      await box(row.getByTestId(`persona-${id}-edit`), `${id}:edit`);
      if ((await row.getByTestId(`persona-${id}-duplicate`).count()) > 0) {
        await box(row.getByTestId(`persona-${id}-duplicate`), `${id}:duplicate`);
      }
      if ((await row.getByRole("button", { name: `Delete ${name}` }).count()) > 0) {
        await box(row.getByRole("button", { name: `Delete ${name}` }), `${id}:delete`);
      }
      await box(row.getByText(emojiById.get(id) ?? "", { exact: true }), `${id}:name`);
    }
    const xs = (suffix: string): number[] =>
      kinds.map(({ id }) => boxes.get(`${id}:${suffix}`)?.x ?? NaN).filter((x) => !Number.isNaN(x));
    for (const [suffix, want] of [["edit", 3], ["duplicate", 2], ["delete", 2], ["name", 3]] as const) {
      const found = xs(suffix);
      expect(found).toHaveLength(want);
      for (const x of found) expect(Math.abs(x - found[0])).toBeLessThanOrEqual(1);
    }
  });
});
