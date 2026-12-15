// covers: personas frames — Settings, pickers, persona runs (tour frame capture)
/**
 * Tour: personas (package D re-adds the frames packages C removed
 * from the gate in #363).
 *
 * On-demand only (`mise run visual-tour`): the persona states the owner
 * reviews as frames — the personas list, the add/edit/delete forms and
 * confirm, and the persona dropdown/version states. Behaviour
 * for all of these lives in `e2e/journeys/l8-personas.spec.ts`; this
 * file keeps just enough asserts to prove each framed state.
 *
 * Slim set: 1440px light Default plus the `tour-matrix.ts` named keeps;
 * the full matrix runs with `UNVIBE_TOUR_MATRIX=full`.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "../network-guard.js";
import { cpuThrottleFromEnv } from "../cpu-throttle.js";
import { selectText } from "../select-text.js";
import { SERVICE_ENTRY, startService, type RunningService } from "../service-harness.js";
import { apiJson, createSeededDemoReview, makeScratchRepo } from "../journeys/journey-helpers.js";
import { checkLayout } from "../layout-check.js";

test.skip(!existsSync(SERVICE_ENTRY), "needs `mise run build` first");
test.beforeEach(async ({ page }) => {
  await cpuThrottleFromEnv(page);
});

const SHOTS = fileURLToPath(new URL("../../visual-tour", import.meta.url));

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
}

async function personas(svc: RunningService): Promise<PersonaBody[]> {
  const res = await apiJson(svc, "GET", "/api/settings");
  expect(res.status).toBe(200);
  return (res.json as { personas: PersonaBody[] }).personas;
}

async function gotoPersonas(
  page: import("@playwright/test").Page,
  svc: RunningService,
): Promise<void> {
  await page.goto(`${svc.origin}/settings?token=${svc.token}`);
  await expect(page.getByRole("tablist", { name: "Settings sections" })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("tab", { name: "Personas" }).click();
  await expect(page.getByTestId("personas-section")).toBeVisible();
}

test.describe("J349 personas settings", () => {
  let dataDir = "";
  let svc: RunningService | null = null;
  let repoDirs: string[] = [];

  test.beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    dataDir = mkdtempSync(path.join(os.tmpdir(), "unvibe-j349-data-"));
    svc = await startService(dataDir, { agent: "none" });
  });

  test.afterAll(async () => {
    await svc?.stop().catch(() => {});
    svc = null;
    rmSync(dataDir, { recursive: true, force: true });
    for (const d of repoDirs) rmSync(d, { recursive: true, force: true });
    repoDirs = [];
  });

  /** Repo id for a registered local path. */
  async function repoIdFor(s: RunningService, dir: string): Promise<string> {
    const res = await apiJson(s, "GET", "/api/repos");
    expect(res.status).toBe(200);
    const found = ((res.json as { repos: { id: string; localPath: string }[] }).repos ?? []).find(
      (r) => r.localPath === dir,
    );
    if (!found) throw new Error("repo not registered");
    return found.id;
  }

  async function waitReady(s: RunningService, reviewId: string): Promise<void> {
    await expect
      .poll(
        async () =>
          ((await apiJson(s, "GET", `/api/reviews/${reviewId}`)).json as { ingest?: { status?: string } })
            .ingest?.status,
        { timeout: 120_000 },
      )
      .toBe("ready");
  }

  test("built-ins are seeded and listed", async ({ page }) => {
    if (!svc) throw new Error("service not running");
    const list = await personas(svc);
    // Issue #423 removes the Clarity built-in (issue #405 removed Teach):
    // two seeds remain.
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({
      id: "guide",
      name: "Guide",
      followMain: false,
      enabled: true,
      cardInstruction: "",
      guideCapable: true,
      focus: "",
      emoji: "🧭",
    });
    expect(list[0].lens).toBe("");
    expect(list[1]).toMatchObject({
      id: "second-opinion",
      name: "Second opinion",
      followMain: false,
      provider: "codex",
      model: "gpt-6.1-sol",
      enabled: true,
      guideCapable: false,
      focus: "",
      emoji: "🔍",
    });
    expect(list[1].lens).toContain("second reader");
    expect(list[1].cardInstruction).toContain("check its claims against the code");
    // Issue #405: no Teach seed remains; issue #423: no Clarity seed.
    expect(list.map((p) => p.id)).toEqual(["guide", "second-opinion"]);

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoPersonas(page, svc);
    const row = page.getByTestId("persona-second-opinion");
    await expect(row).toBeVisible();
    await expect(row).toContainText("Second opinion");
    await expect(row).toContainText("codex/gpt-6.1-sol");
    // No colour dots anywhere: the row's colour is its left border.
    await expect(row.getByTestId("persona-second-opinion-swatch")).toHaveCount(0);
    await expect(page.getByTestId("persona-clarity")).toHaveCount(0);
    await expect(page.getByTestId("persona-teach")).toHaveCount(0);
    await checkLayout(page, "personas-1440-light");
    await page.screenshot({ path: path.join(SHOTS, "personas-1440-light.png") });
  });

  test("duplicate editor frame (issue #468)", async ({ page }) => {
    if (!svc) throw new Error("service not running");
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    // A prior duplicate with a filled Focus, as Settings would hold one.
    const FOCUS = "Concurrency and thread safety: shared state, locks, ordering";
    const seed = (await apiJson(svc, "GET", "/api/settings")).json as {
      personas: Record<string, unknown>[];
    };
    const added = await apiJson(svc, "PUT", "/api/settings", {
      personas: [
        ...seed.personas,
        {
          id: "guide-careful",
          name: "Guide (careful)",
          followMain: false,
          provider: "claude",
          model: "claude-opus-5-5",
          lens: "",
          cardInstruction: "",
          enabled: true,
          color: "#C2410C",
          guideCapable: true,
          focus: FOCUS,
          emoji: "🦉",
          effort: "",
        },
      ],
    });
    expect(added.status).toBe(200);
    await gotoPersonas(page, svc);
    // Duplicating the duplicate: fresh emoji + colour, copied fields.
    // 🦉 is taken by the source, so the fresh one is 🐢.
    await page.getByTestId("persona-guide-careful-duplicate").click();
    const row = page.getByTestId("persona-guide-careful-2");
    await expect(row.getByTestId("persona-guide-careful-2-name")).toBeVisible({ timeout: 15_000 });
    await expect(row.getByTestId("persona-guide-careful-2-focus")).toHaveValue(FOCUS);
    // 🦉 is taken by the source, so the fresh one is 🐢.
    await expect(row.getByTestId("persona-guide-careful-2-emoji")).toHaveValue("🐢");
    await expect(row.getByText("Writes guides")).toBeVisible();
    await page.mouse.move(720, 20);
    await checkLayout(page, "personas-duplicate-editor-1440-light");
    await page.screenshot({ path: path.join(SHOTS, "personas-duplicate-editor-1440-light.png") });
    // Restore the seeded pair.
    const restored = await apiJson(svc, "PUT", "/api/settings", { personas: seed.personas });
    expect(restored.status).toBe(200);
  });

  test("redo menu, two start-page rows and the alternate bar (issue #468)", async ({ page }) => {
    if (!svc) throw new Error("service not running");
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    // Self-contained: the careful duplicate lives only for this test.
    const seed = (await apiJson(svc, "GET", "/api/settings")).json as {
      personas: Record<string, unknown>[];
    };
    const added = await apiJson(svc, "PUT", "/api/settings", {
      personas: [
        ...seed.personas,
        {
          id: "careful",
          name: "Guide (careful)",
          followMain: false,
          provider: "claude",
          model: "claude-opus-5-5",
          lens: "",
          cardInstruction: "",
          enabled: true,
          color: "#C2410C",
          guideCapable: true,
          focus: "",
          emoji: "🦉",
          effort: "",
        },
      ],
    });
    expect(added.status).toBe(200);
    // A scratch branch review plus its careful redo (agent:none: the
    // ingest completes, no guide runs — the rows and bar are what these
    // frames prove).
    const repoDir = mkdtempSync(path.join(os.tmpdir(), "unvibe-tour468-repo-"));
    repoDirs.push(repoDir);
    const scratch = await makeScratchRepo(repoDir);
    const registered = await apiJson(svc, "POST", "/api/repos", { path: scratch.dir });
    expect(registered.status).toBe(200);
    const created = await apiJson(svc, "POST", "/api/reviews", { repoId: (await repoIdFor(svc, scratch.dir)), branch: "feature" });
    expect([200, 201, 202]).toContain(created.status);
    const defaultId = (created.json as { review: { id: string } }).review.id;
    await waitReady(svc, defaultId);
    const redo = await apiJson(svc, "POST", `/api/reviews/${defaultId}/redo`, { personaId: "careful" });
    expect(redo.status).toBe(202);
    const altId = (redo.json as { review: { id: string } }).review.id;
    await waitReady(svc, altId);

    // Re-do menu on the default review: the with-entry plus caption.
    await page.goto(`${svc.origin}/review/${defaultId}?token=${svc.token}`);
    await expect(page.locator("#reviewbar")).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: "Re-do guide" }).click();
    const menu = page.getByTestId("redo-menu");
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Re-do with Guide (careful)" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Re-do with Guide", exact: true })).toHaveCount(0);
    await page.mouse.move(1100, 300);
    await checkLayout(page, "personas-redo-menu-1440-light");
    await page.screenshot({ path: path.join(SHOTS, "personas-redo-menu-1440-light.png") });
    await page.keyboard.press("Escape");

    // Start page: two rows for the same branch, emoji only on the alternate.
    await page.goto(`${svc.origin}/?token=${svc.token}`);
    await expect(page.getByRole("heading", { name: "Reviews" })).toBeVisible({ timeout: 30_000 });
    const altRow = page.getByTestId(`session-${altId}`);
    await expect(altRow).toBeVisible({ timeout: 30_000 });
    await expect(altRow.getByRole("img", { name: "by Guide (careful)" })).toHaveText("🦉");
    await expect(page.getByTestId(`session-${defaultId}`).getByRole("img", { name: /by / })).toHaveCount(0);
    await page.mouse.move(720, 20);
    await checkLayout(page, "personas-start-two-rows-1440-light");
    await page.screenshot({ path: path.join(SHOTS, "personas-start-two-rows-1440-light.png") });

    // Alternate bar: the emoji after the PR link.
    await page.goto(`${svc.origin}/review/${altId}?token=${svc.token}`);
    await expect(page.locator("#reviewbar")).toBeVisible({ timeout: 30_000 });
    const mark = page.locator("#reviewbar").getByRole("img", { name: "by Guide (careful)" });
    await expect(mark).toHaveText("🦉");
    await page.mouse.move(1100, 300);
    await checkLayout(page, "personas-alternate-bar-1440-light");
    await page.screenshot({ path: path.join(SHOTS, "personas-alternate-bar-1440-light.png") });
    const restored = await apiJson(svc, "PUT", "/api/settings", { personas: seed.personas });
    expect(restored.status).toBe(200);
  });

  test("ghost rows, bar and delete confirm after a persona delete (issue #468)", async ({ page }) => {
    if (!svc) throw new Error("service not running");
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    // Self-contained: the careful duplicate lives only for this test.
    const seed = (await apiJson(svc, "GET", "/api/settings")).json as {
      personas: Record<string, unknown>[];
    };
    const added = await apiJson(svc, "PUT", "/api/settings", {
      personas: [
        ...seed.personas,
        {
          id: "careful",
          name: "Guide (careful)",
          followMain: false,
          provider: "claude",
          model: "claude-opus-5-5",
          lens: "",
          cardInstruction: "",
          enabled: true,
          color: "#C2410C",
          guideCapable: true,
          focus: "",
          emoji: "🦉",
          effort: "",
        },
      ],
    });
    expect(added.status).toBe(200);
    // The file shares one service: drop earlier tests' careful reviews
    // first, so this test's delete confirm always names exactly 1.
    const prior = (await apiJson(svc, "GET", "/api/reviews")).json as {
      reviews: { id: string; guidePersonaId: string }[];
    };
    for (const r of prior.reviews.filter((q) => q.guidePersonaId === "careful")) {
      const dropped = await apiJson(svc, "DELETE", `/api/reviews/${r.id}`);
      expect(dropped.status).toBe(200);
    }
    // A scratch branch review plus its careful redo, as in the frames above.
    const repoDir = mkdtempSync(path.join(os.tmpdir(), "unvibe-tour468-ghost-repo-"));
    repoDirs.push(repoDir);
    const scratch = await makeScratchRepo(repoDir);
    const registered = await apiJson(svc, "POST", "/api/repos", { path: scratch.dir });
    expect(registered.status).toBe(200);
    const created = await apiJson(svc, "POST", "/api/reviews", { repoId: (await repoIdFor(svc, scratch.dir)), branch: "feature" });
    expect([200, 201, 202]).toContain(created.status);
    const defaultId = (created.json as { review: { id: string } }).review.id;
    await waitReady(svc, defaultId);
    const redo = await apiJson(svc, "POST", `/api/reviews/${defaultId}/redo`, { personaId: "careful" });
    expect(redo.status).toBe(202);
    const altId = (redo.json as { review: { id: string } }).review.id;
    await waitReady(svc, altId);

    // The delete confirm names the staying review before it is gone.
    await gotoPersonas(page, svc);
    const row = page.getByTestId("persona-careful");
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "Delete Guide (careful)" }).click();
    await expect(row.getByText("Confirm delete the “Guide (careful)” persona")).toBeVisible();
    await expect(row.getByText("Its 1 review stays; it'll use the Guide from now on.")).toBeVisible();
    await page.mouse.move(720, 20);
    await checkLayout(page, "personas-ghost-delete-confirm-1440-light");
    await page.screenshot({ path: path.join(SHOTS, "personas-ghost-delete-confirm-1440-light.png") });
    // Confirm: the row goes, the review stays as a ghost.
    await row.getByRole("button", { name: "Confirm delete the “Guide (careful)” persona" }).click();
    await expect(row).toHaveCount(0);

    // Start page: the orphaned row stays, marked with the ghost.
    await page.goto(`${svc.origin}/?token=${svc.token}`);
    await expect(page.getByRole("heading", { name: "Reviews" })).toBeVisible({ timeout: 30_000 });
    const altRow = page.getByTestId(`session-${altId}`);
    await expect(altRow).toBeVisible({ timeout: 30_000 });
    await expect(altRow.getByRole("img", { name: "by a deleted persona" })).toHaveText("👻");
    await expect(page.getByTestId(`session-${defaultId}`).getByRole("img", { name: /by / })).toHaveCount(0);
    await page.mouse.move(720, 20);
    await checkLayout(page, "personas-ghost-start-1440-light");
    await page.screenshot({ path: path.join(SHOTS, "personas-ghost-start-1440-light.png") });

    // The ghost review bar carries the same mark.
    await page.goto(`${svc.origin}/review/${altId}?token=${svc.token}`);
    await expect(page.locator("#reviewbar")).toBeVisible({ timeout: 30_000 });
    const mark = page.locator("#reviewbar").getByRole("img", { name: "by a deleted persona" });
    await expect(mark).toHaveText("👻");
    await page.mouse.move(1100, 300);
    await checkLayout(page, "personas-ghost-bar-1440-light");
    await page.screenshot({ path: path.join(SHOTS, "personas-ghost-bar-1440-light.png") });
    const restoredGhost = await apiJson(svc, "PUT", "/api/settings", { personas: seed.personas });
    expect(restoredGhost.status).toBe(200);
  });

  test("edit form frame", async ({ page }) => {
    if (!svc) throw new Error("service not running");
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoPersonas(page, svc);
    const row = page.getByTestId("persona-second-opinion");
    await row.getByTestId("persona-second-opinion-edit").click();
    await expect(page.getByTestId("persona-second-opinion-lens")).toBeVisible();
    // Park the mouse away from the row so Close isn't caught in hover.
    await page.mouse.move(720, 20);
    await page.screenshot({ path: path.join(SHOTS, "personas-edit-form.png") });
    await row.getByTestId("persona-second-opinion-edit").click();
  });

  test("guide edit form frame", async ({ page }) => {
    if (!svc) throw new Error("service not running");
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoPersonas(page, svc);
    // Issue #379: the fixed Guide entry opened for editing — model
    // pickers plus the Writing style lens, with no delete, no disable
    // switch and no card instruction.
    const row = page.getByTestId("persona-guide");
    await expect(row).toBeVisible();
    await expect(page.getByTestId("persona-guide-swatch")).toHaveCount(0);
    await row.getByTestId("persona-guide-edit").click();
    await expect(page.getByTestId("persona-guide-lens")).toBeVisible();
    await expect(page.getByTestId("persona-guide-provider")).toBeVisible();
    await expect(page.getByTestId("persona-guide-model")).toBeVisible();
    await expect(page.getByTestId("persona-guide-emoji")).toBeVisible();
    await expect(page.getByTestId("persona-guide-focus")).toBeVisible();
    await expect(page.getByTestId("persona-guide-effort")).toBeVisible();
    await expect(page.getByTestId("persona-guide-card-instruction")).toHaveCount(0);
    await expect(page.getByTestId("persona-guide-follow-main")).toHaveCount(0);
    await expect(page.getByTestId("persona-guide-enabled")).toHaveCount(0);
    // Park the mouse away from the row so Close isn't caught in hover.
    await page.mouse.move(720, 20);
    await checkLayout(page, "personas-guide-edit-form");
    await page.screenshot({ path: path.join(SHOTS, "personas-guide-edit-form.png") });
    await row.getByTestId("persona-guide-edit").click();
  });

  test("add form frame", async ({ page }) => {
    if (!svc) throw new Error("service not running");
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoPersonas(page, svc);
    await page.getByTestId("persona-add").click();
    await expect(page.getByTestId("persona-new-lens")).toBeVisible();
    await page.screenshot({ path: path.join(SHOTS, "personas-add-form.png") });
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByTestId("persona-new-lens")).toHaveCount(0);
  });

  test("add, edit and delete a custom persona", async ({ page }) => {
    if (!svc) throw new Error("service not running");
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1440, height: 900 });

    // Add through the API (no agent CLIs on PATH, so the UI model
    // dropdown cannot list provider models here).
    const custom = {
      id: "perf-sceptic",
      name: "Performance sceptic",
      followMain: false,
      provider: "claude",
      model: "claude-opus-5-5",
      lens: "You are a performance sceptic: you read every card asking what it costs at scale.",
      cardInstruction: "",
      enabled: true,
      color: "#C2410C",
      guideCapable: false,
      focus: "",
      emoji: "🦉",
    };
    const seed = await personas(svc);
    const added = await apiJson(svc, "PUT", "/api/settings", { personas: [...seed, custom] });
    expect(added.status).toBe(200);
    // Issue #423 removes the Clarity built-in (issue #405 removed Teach):
    // two seeds plus the custom one.
    expect((added.json as { personas: PersonaBody[] }).personas).toHaveLength(3);

    await gotoPersonas(page, svc);
    const row = page.getByTestId("persona-perf-sceptic");
    await expect(row).toBeVisible({ timeout: 15_000 });
    await expect(row).toContainText("Performance sceptic");
    await expect(row).toContainText("claude/claude-opus-5-5");

    // Edit through the UI: rename + disable.
    await row.getByTestId("persona-perf-sceptic-edit").click();
    await expect(page.getByTestId("persona-perf-sceptic-name")).toBeVisible();
    await page.getByTestId("persona-perf-sceptic-name").fill("Perf sceptic");
    await page.getByTestId("persona-perf-sceptic-enabled").click();
    await page.getByTestId("persona-perf-sceptic-save").click();
    await expect(row).toContainText("Perf sceptic");
    await expect(row).toContainText("Off");
    const afterEdit = await personas(svc);
    expect(afterEdit.find((p) => p.id === "perf-sceptic")?.name).toBe("Perf sceptic");
    expect(afterEdit.find((p) => p.id === "perf-sceptic")?.enabled).toBe(false);

    // Delete through the shared inline confirm: Escape cancels first.
    await row.getByRole("button", { name: "Delete Perf sceptic" }).click();
    await expect(row.getByText("Confirm delete the “Perf sceptic” persona")).toBeVisible();
    // Let the entry animation settle (uic-drop, .16s): the settled pill
    // is the opaque dark one (#346 mid-fade capture).
    const pill = row.locator(".uic-pill");
    await expect
      .poll(() => pill.evaluate((el) => getComputedStyle(el).opacity), { timeout: 5_000 })
      .toBe("1");
    // While confirming the Edit button hides, so the row actions stay put.
    await expect(row.getByTestId("persona-perf-sceptic-edit")).toHaveCount(0);
    await page.screenshot({ path: path.join(SHOTS, "personas-delete-confirm.png") });
    await page.keyboard.press("Escape");
    await expect(row.getByText("Confirm delete the “Perf sceptic” persona")).toHaveCount(0);
    await expect(row).toBeVisible();
    // Confirm: the row goes and the API forgets it (the built-ins stay).
    await row.getByRole("button", { name: "Delete Perf sceptic" }).click();
    await row.getByRole("button", { name: "Confirm delete the “Perf sceptic” persona" }).click();
    await expect(row).toHaveCount(0);
    expect((await personas(svc)).map((p) => p.id)).toEqual(["guide", "second-opinion"]);
  });
});

// ---- j349b-personas-variants.spec.ts (frames re-added) ----
const PERSONA_ID = "second-opinion";
const PERSONA_RGB = "14, 124, 134";

interface VariantBody {
  personaId: string;
  blocks: unknown[];
  level: string;
  revision: number;
  sessionId?: string;
  working?: string | null;
  error?: string | null;
}

async function centralVariants(svc: RunningService, reviewId: string): Promise<Record<string, VariantBody>> {
  const res = await apiJson(svc, "GET", `/api/reviews/${reviewId}`);
  expect(res.status).toBe(200);
  const cards = ((res.json as { pages: { cards: { id: string; variants?: Record<string, VariantBody> }[] }[] }).pages ?? []).flatMap(
    (p) => p.cards,
  );
  return cards.find((c) => c.id === "central")?.variants ?? {};
}

test.describe("J349b persona versions", () => {
  let dataDir = "";
  let svc: RunningService | null = null;
  let reviewId = "";

  test.beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    dataDir = mkdtempSync(path.join(os.tmpdir(), "unvibe-j349b-data-"));
    reviewId = createSeededDemoReview(dataDir, "j349b-seed");
    svc = await startService(dataDir, { agent: "replay" });
    // Issue #422: the persona-run frame presses Simplify through the
    // #418 menu, so the Explain-terms gate goes on.
    const gate = await apiJson(svc, "PUT", "/api/settings", {
      experimental: { explainTerms: true, markdownDocs: false, designBrief: false },
    });
    expect(gate.status).toBe(200);
  });

  test.afterAll(async () => {
    await svc?.stop().catch(() => {});
    svc = null;
    rmSync(dataDir, { recursive: true, force: true });
  });

  test("persona run on a card, tabs, persona-tab Ask", async ({ page }) => {
    test.setTimeout(300_000);
    if (!svc) throw new Error("no service");
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${svc.origin}/review/${reviewId}?token=${svc.token}`);
    await expect(page.locator("#C-central")).toBeVisible({ timeout: 30_000 });

    // The toolbar carries the persona picker (second-opinion bubbles).
    const menuButton = page.locator('#C-central [data-persona-menu="central"]');
    await expect(menuButton).toBeVisible({ timeout: 15_000 });
    await menuButton.click();
    const menu = page.locator('[data-persona-menu-list="central"]');
    await expect(menu).toBeVisible();
    await expect(menu.locator(`[data-persona-option="${PERSONA_ID}"]`)).toContainText("Second opinion");
    // Park the mouse away so no hover state leaks into the frame.
    await page.mouse.move(720, 20);
    await checkLayout(page, "persona-dropdown-1440-light");
    await page.screenshot({ path: path.join(SHOTS, "persona-dropdown-1440-light.png") });
    await menu.locator(`[data-persona-option="${PERSONA_ID}"]`).click();

    // Two tabs: Guide + Second opinion. The API backs the UI.
    const tabs = page.locator('[data-testid="versions-central"]');
    await expect(tabs).toBeVisible({ timeout: 60_000 });
    await expect(tabs.locator('[data-version-tab="guide"]')).toContainText("Guide");
    await expect(tabs.locator(`[data-version-tab="${PERSONA_ID}"]`)).toContainText("Second opinion");
    {
      const deadline = Date.now() + 90_000;
      for (;;) {
        const variants = await centralVariants(svc, reviewId);
        if (variants[PERSONA_ID]?.blocks.length) break;
        if (Date.now() > deadline) throw new Error("persona variant never stored");
        await new Promise((r) => setTimeout(r, 500));
      }
    }
    const stored = (await centralVariants(svc, reviewId))[PERSONA_ID];
    expect(stored.revision).toBe(1);
    expect(stored.sessionId).toBeTruthy();
    expect(stored.error ?? null).toBeNull();

    // The persona tab shows its own text under its own colour border.
    await tabs.locator(`[data-version-tab="${PERSONA_ID}"]`).click();
    const card = page.locator("#C-central");
    await expect(card).toContainText("The card accurately describes the normal CRLF obs-fold path", { timeout: 15_000 });
    const ring = await card.evaluate((el) => getComputedStyle(el).boxShadow);
    expect(ring).toContain(PERSONA_RGB);

    // Help me understand on the persona tab: a slower rewrite of the
    // variant, never the Guide version. Issue #418: the button opens
    // the menu; Simplify is today's press.
    const variantTextBefore = await card.locator(".prose, .lst").first().innerText();
    await card.getByRole("button", { name: "Help me understand" }).click();
    await page.locator('[data-understand-menu-list="central"]').getByRole("menuitem", { name: "Simplify" }).click();
    {
      const deadline = Date.now() + 90_000;
      for (;;) {
        const variants = await centralVariants(svc, reviewId);
        if ((variants[PERSONA_ID]?.revision ?? 0) >= 2) break;
        if (Date.now() > deadline) throw new Error("persona rewrite never landed");
        await new Promise((r) => setTimeout(r, 500));
      }
    }
    const afterSlower = (await centralVariants(svc, reviewId))[PERSONA_ID];
    expect(afterSlower.revision).toBeGreaterThanOrEqual(2);
    await expect(card.locator(".prose, .lst").first()).not.toHaveText(variantTextBefore, { timeout: 15_000 });
    // Back on Guide: the variant rewrite left it untouched.
    await tabs.locator('[data-version-tab="guide"]').click();
    await expect(card.locator(".prose, .lst").first()).toContainText("Clean each folded sequence once", {
      timeout: 15_000,
    });
    await tabs.locator(`[data-version-tab="${PERSONA_ID}"]`).click();
    // The Simplify press rewrote the variant (slower-persona-central
    // recording) with more blocks than the guide card, so anchor the Ask
    // in a block id both share (b1): a variant-only id falls back to a
    // bare-id match on another card, which has no persona variant.
    await expect(card).toContainText("received header fields", { timeout: 15_000 });

    // Ask on the persona's text: the thread belongs to the persona and
    // the agent avatar wears its colour.
    await selectText(page, "#C-central", "received header fields");
    await page.locator('#selbar [data-act="ask"]').click();
    const composer = page.locator('#C-central .ithread[data-pending-thread]');
    await expect(composer).toBeVisible({ timeout: 10_000 });
    const beforeAsk = (
      (await apiJson(svc, "GET", `/api/reviews/${reviewId}`)).json as { annotations: { id: string }[] }
    ).annotations.map((a) => a.id);
    await composer.locator("textarea").fill("What does this cost at scale?");
    await composer.getByRole("button", { name: "Ask" }).click();
    let threadId: string | null = null;
    {
      const deadline = Date.now() + 90_000;
      for (;;) {
        const res = await apiJson(svc, "GET", `/api/reviews/${reviewId}`);
        const ids = ((res.json as { annotations: { id: string }[] }).annotations ?? []).map((a) => a.id);
        threadId = ids.find((id) => !beforeAsk.includes(id)) ?? null;
        if (threadId) break;
        if (Date.now() > deadline) throw new Error("persona ask thread never appeared");
        await new Promise((r) => setTimeout(r, 500));
      }
    }
    const thread = (
      ((await apiJson(svc, "GET", `/api/reviews/${reviewId}`)).json as {
        annotations: { id: string; personaId?: string; personaCardId?: string; replies: { blocks: unknown[] }[] }[];
      }).annotations ?? []
    ).find((a) => a.id === threadId);
    expect(thread?.personaId).toBe(PERSONA_ID);
    expect(thread?.personaCardId).toBe("central");
    expect((thread?.replies ?? [])[0]?.blocks.length ?? 0).toBeGreaterThan(0);
    const threadEl = page.locator(`#C-central section.ithread[data-thread="${threadId}"]`).first();
    await expect(threadEl).toBeVisible({ timeout: 30_000 });
    const avatar = threadEl.locator(".av.ai").first();
    await expect(avatar).toBeVisible({ timeout: 30_000 });
    const avatarBg = await avatar.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(avatarBg).toContain(PERSONA_RGB);

    // The persona version frames: tab active, coloured border, recoloured
    // avatar — 1440px light (#362 default).
    await page.mouse.move(720, 20);
    await checkLayout(page, "persona-version-1440-light");
    await page.screenshot({ path: path.join(SHOTS, "persona-version-1440-light.png") });
  });
});
