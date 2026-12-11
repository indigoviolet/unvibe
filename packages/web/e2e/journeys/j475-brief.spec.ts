// covers: design brief — gate, confirm expansion, companion clone, limits, build, brief row, five-section page, ask, no-submit, never-default routing
/**
 * J475 — Design brief, phase 1 (#475).
 *
 * Boots ONE replay service over two stacked scratch repos
 * (`acme/related` registered by path; `acme/client` unregistered) with
 * a fake `gh` serving native stacks, per-PR metadata with local heads
 * (no fetch needed), and `gh repo clone` mapped onto the local
 * companion checkout. The brief pipeline answers from the shared
 * `brief` replay recording.
 *
 * Flow: gate off hides the confirm flow → gate on → confirm expands the
 * stack → companion paste clones + expands → remove → limits (API 400s)
 * → Build → brief row (tag + title only) → five-section page with no
 * diff, no Submit, no Re-do → Ask works on a brief card → opening a
 * covered PR still makes its own default review.
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync } from "node:child_process";
import { expect, test } from "../network-guard.js";
import { cpuThrottleFromEnv } from "../cpu-throttle.js";
import { selectText } from "../select-text.js";
import { SERVICE_ENTRY, startService, type RunningService } from "../service-harness.js";
import {
  apiJson,
  fakeServicePath,
  realGitPath,
  writeFakeShell,
} from "./journey-helpers.js";
import { writeFakeGitBrief } from "./j475-brief-fakes.js";
import { makeStackRepo, writeFakeGhBrief } from "./j475-brief-fakes.js";

test.use({ channel: "chromium" });
test.beforeEach(async ({ page }) => {
  await cpuThrottleFromEnv(page);
});
test.skip(!existsSync(SERVICE_ENTRY), "needs `mise run build` first");

let dirs: string[] = [];
let svc: RunningService | null = null;
let repoAId = "";
let briefId = "";

function service(): RunningService {
  if (!svc) throw new Error("no service");
  return svc;
}

function git(dir: string, ...args: string[]): string {
  return execSync(`git ${args.map((a) => `'${a}'`).join(" ")}`, {
    cwd: dir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

test.beforeAll(async () => {
  const tmp = (tag: string): string => {
    const d = mkdtempSync(path.join(os.tmpdir(), `unvibe-j475-${tag}-`));
    dirs.push(d);
    return d;
  };
  const mkfile = { path: "src/app.py", base: "def alpha():\n    return 1\n", head: "\ndef beta():\n    return 2\n", top: "\ndef gamma():\n    return 3\n" };
  const repoADir = tmp("repoA");
  makeStackRepo(repoADir, ["rel-11", "rel-12"], [mkfile]);
  git(repoADir, "remote", "add", "origin", "https://github.com/acme/related.git");
  const repoBDir = tmp("repoB");
  makeStackRepo(repoBDir, ["cli-41", "cli-42"], [{ ...mkfile, path: "src/client.py" }]);
  git(repoBDir, "remote", "add", "origin", "https://github.com/acme/client.git");
  const dataDir = tmp("data");
  const fakeBin = tmp("bin");
  const logDir = tmp("log");
  const oid = (dir: string, ref: string): string =>
    execSync(`git rev-parse ${ref}`, { cwd: dir, encoding: "utf8" }).trim();
  writeFakeGhBrief(
    fakeBin,
    logDir,
    { "acme/client": repoBDir },
    realGitPath(),
    {
      11: oid(repoADir, "rel-11"),
      12: oid(repoADir, "rel-12"),
      41: oid(repoBDir, "cli-41"),
      42: oid(repoBDir, "cli-42"),
    },
  );
  writeFakeGitBrief(fakeBin, realGitPath(), execSync("git rev-parse main", { cwd: repoADir, encoding: "utf8" }).trim());
  const fakeShell = writeFakeShell(fakeBin);
  svc = await startService(dataDir, {
    agent: "replay",
    label: "j475",
    testBinDir: fakeBin,
    extraEnv: { SHELL: fakeShell, PATH: fakeServicePath(fakeBin) },
  });
  const repos = await apiJson(svc, "POST", "/api/repos", { path: repoADir });
  if (repos.status !== 200 && repos.status !== 201) throw new Error(`register repoA: ${repos.status}`);
  const found = (repos.json as { repos: { id: string; localPath: string }[] }).repos.find(
    (r) => r.localPath === repoADir,
  );
  if (!found) throw new Error("repoA not registered");
  repoAId = found.id;
});

test.afterAll(async () => {
  await svc?.stop().catch(() => {});
  svc = null;
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

async function waitBriefDone(id: string, timeoutMs = 120_000): Promise<Record<string, unknown>> {
  const start = Date.now();
  for (;;) {
    const snap = await apiJson(service(), "GET", `/api/reviews/${id}`);
    if (snap.status !== 200) throw new Error(`review fetch failed: ${snap.status}`);
    const s = snap.json as {
      ingest?: { status?: string };
      brief?: { prs: unknown[] };
      pages?: { id: string; cards: { title: string | null }[] }[];
    };
    const root = (s.pages ?? []).find((p) => p.id === "root");
    if (s.ingest?.status === "ready" && (root?.cards.length ?? 0) >= 5) return snap.json as Record<string, unknown>;
    if (s.ingest?.status === "failed" || s.ingest?.status === "empty") {
      throw new Error(`brief ingest failed: ${JSON.stringify(s.ingest)}`);
    }
    if (Date.now() - start > timeoutMs) throw new Error("brief did not build in time");
    await new Promise((r) => setTimeout(r, 1000));
  }
}

test.describe("J475 design brief", () => {
  test("gate off hides the confirm flow", async ({ page }) => {
    const s = service();
    await apiJson(s, "PUT", "/api/settings", {
      experimental: { explainTerms: false, markdownDocs: false, designBrief: false },
    });
    await page.goto(`${s.origin}/brief/confirm?repo=${repoAId}&pr=11&token=${s.token}`);
    await expect(page.getByText("Design brief is experimental and currently off", { exact: false })).toBeVisible({
      timeout: 30_000,
    });
    await apiJson(s, "PUT", "/api/settings", {
      experimental: { explainTerms: false, markdownDocs: false, designBrief: true },
    });
    await page.reload();
    await expect(page.getByRole("heading", { name: "Build design brief" })).toBeVisible({ timeout: 30_000 });
  });

  test("expand endpoint resolves the real stack", async () => {
    const s = service();
    const res = await apiJson(s, "POST", "/api/briefs/expand", { repoId: repoAId, pr: 12 });
    expect(res.status).toBe(200);
    const body = res.json as { repo: { owner: string; name: string }; prs: { pr: number; title: string }[] };
    expect(body.repo).toMatchObject({ owner: "acme", name: "related" });
    expect(body.prs.map((p) => p.pr)).toEqual([11, 12]);
    expect(body.prs[0].title).toBe("Folded base value");
  });

  test("confirm screen expands, pastes a cloned companion, removes, enforces limits, builds", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const s = service();
    await page.goto(`${s.origin}/brief/confirm?repo=${repoAId}&pr=12&token=${s.token}`);
    await expect(page.getByRole("heading", { name: "Build design brief" })).toBeVisible({ timeout: 30_000 });
    // Stack expanded in order, base first, with the entry marked.
    const rows = page.locator('[data-testid="brief-confirm"] .ci');
    await expect(rows).toHaveCount(2, { timeout: 30_000 });
    await expect(rows.nth(0)).toContainText("#11");
    await expect(rows.nth(0)).toContainText("1/2");
    await expect(rows.nth(1)).toContainText("#12");
    await expect(rows.nth(1)).toContainText("started here");
    // Authors come from `pr view`, matching the list fixtures.
    await expect(rows.nth(0)).toContainText("· you ·");
    await expect(rows.nth(1)).toContainText("· teammate ·");
    // A real stack keeps the expansion copy and both badges.
    await expect(page.locator('[data-testid="brief-confirm"]')).toContainText(
      "Stack expanded from #12",
    );
    await expect(page.getByTestId("stack-badge")).toHaveCount(2);
    await expect(page.getByText("2 of 15 PRs · 1 of 3 repos", { exact: true })).toBeVisible();
    // The badge popover lists the stack as static text: its rows link
    // out already, so popover members are not dead buttons.
    await rows.nth(0).getByTestId("stack-badge").click();
    const pop = page.getByTestId("stack-popover");
    await expect(pop.getByTestId("stack-entry-11")).toBeVisible({ timeout: 10_000 });
    await expect(pop.locator("button")).toHaveCount(0);
    await page.keyboard.press("Escape");
    // Companion paste clones the unregistered repo, then expands it.
    await page.getByLabel("Paste a companion PR URL").fill("https://github.com/acme/client/pull/42");
    await page.getByRole("button", { name: "Add stack" }).click();
    await expect(page.locator('[data-testid="brief-confirm"] .ci')).toHaveCount(4, { timeout: 60_000 });
    await expect(page.getByText("Accept folded lines").first()).toBeVisible();
    await expect(page.getByText("4 of 15 PRs · 2 of 3 repos", { exact: true })).toBeVisible();
    // Companion authors come from `pr view` too.
    const rows4 = page.locator('[data-testid="brief-confirm"] .ci');
    await expect(rows4.nth(2)).toContainText("· teammate ·");
    await expect(rows4.nth(3)).toContainText("· you ·");
    await expect(page.locator('[data-testid="brief-confirm"]')).toContainText(
      "Stack expanded from the pasted PR",
    );
    await expect(page.getByTestId("stack-badge")).toHaveCount(4);
    // Remove one PR.
    await page.getByRole("button", { name: "Remove acme/related#11 from the set" }).click();
    await expect(page.locator('[data-testid="brief-confirm"] .ci')).toHaveCount(3);
    await expect(page.getByText("3 of 15 PRs · 2 of 3 repos", { exact: true })).toBeVisible();
    // The related group is down to a lone PR: no expansion claim, no
    // badge. The companion stack keeps both.
    await expect(page.locator('[data-testid="brief-confirm"]')).toContainText("From #12.");
    // The sub-line names just the origin; "started here" lives on the
    // row itself (mockup), not duplicated in the sub-line.
    await expect(page.locator('[data-testid="brief-confirm"]')).not.toContainText("From #12 · started here");
    await expect(page.locator('[data-testid="brief-confirm"]')).not.toContainText("Stack expanded from #12");
    await expect(page.locator('[data-testid="brief-confirm"]')).toContainText(
      "Stack expanded from the pasted PR",
    );
    await expect(page.getByTestId("stack-badge")).toHaveCount(2);
    // Limits are enforced server-side.
    const tooMany = await apiJson(s, "POST", "/api/briefs", {
      prs: Array.from({ length: 16 }, (_, i) => ({ repoId: repoAId, pr: 100 + i })),
    });
    expect(tooMany.status).toBe(400);
    // Four repos: register three tiny checkouts first (nothing is built).
    const extraIds: string[] = [];
    for (const tag of ["repoC", "repoD", "repoE"]) {
      const dir = mkdtempSync(path.join(os.tmpdir(), `unvibe-j475-${tag}-`));
      dirs.push(dir);
      execSync("git init -b main", { cwd: dir, stdio: "ignore" });
      execSync('git config user.email t@example.com && git config user.name T && git commit --allow-empty -m base', {
        cwd: dir,
        stdio: "ignore",
      });
      const reg = await apiJson(s, "POST", "/api/repos", { path: dir });
      expect([200, 201]).toContain(reg.status);
      const found = (reg.json as { repos: { id: string; localPath: string }[] }).repos.find(
        (r) => r.localPath === dir,
      );
      if (!found) throw new Error(`scratch repo not registered: ${dir}`);
      extraIds.push(found.id);
    }
    const tooManyRepos = await apiJson(s, "POST", "/api/briefs", {
      prs: [repoAId, ...extraIds].map((repoId, i) => ({ repoId, pr: 200 + i })),
    });
    expect(tooManyRepos.status).toBe(400);
    // Build navigates to the new brief review.
    await page.getByTestId("brief-confirm-build").click();
    await page.waitForURL(/\/review\/rv_[0-9a-f]+/, { timeout: 60_000 });
    briefId = page.url().split("/review/")[1]!.split(/[/?#]/)[0]!;
    expect(briefId).toMatch(/^rv_/);
  });

  test("brief row shows tag and title only; page has five sections, no diff, no Submit, no Re-do", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const s = service();
    const snap = await waitBriefDone(briefId);
    expect((snap["brief"] as { prs: unknown[] }).prs.length).toBe(3);
    // Start page: brief row with tag + title only (repoA pre-selected).
    await page.addInitScript((id) => {
      try {
        localStorage.setItem("unvibe.start.repoId", id);
      } catch {
        // Start page falls back to no selection; asserts below fail.
      }
    }, repoAId);
    await page.goto(`${s.origin}/?token=${s.token}`);
    await expect(page.getByRole("heading", { name: "Reviews" })).toBeVisible({ timeout: 30_000 });
    const row = page.locator(`.ci[data-testid="session-${briefId}"]`);
    await expect(row).toBeVisible({ timeout: 30_000 });
    await expect(row.locator(".prtag")).toHaveText("brief");
    await expect(row.locator(".cx2")).toHaveText("Folded response headers, end to end");
    await expect(row).not.toContainText("Covers");
    // Review page: bar identity, no Submit/Pull/Re-do; guide cards.
    await page.goto(`${s.origin}/review/${briefId}?token=${s.token}`);
    await expect(page.locator('#reviewbar .briefid .t')).toHaveText("Folded response headers, end to end");
    await expect(page.locator('#reviewbar .briefid .prtag')).toHaveText("brief");
    await expect(page.locator('#reviewbar [data-submitlink]')).toHaveCount(0);
    await expect(page.locator('#reviewbar [aria-label="Pull new commits from GitHub"]')).toHaveCount(0);
    await expect(page.locator('#reviewbar [aria-label="Re-do guide"]')).toHaveCount(0);
    for (const title of [
      "The problem",
      "The proposed solution",
      "Decisions made along the way",
      "User-facing consequences",
      "The arc of the PRs",
    ]) {
      await expect(page.locator(".chead .ct", { hasText: title })).toBeVisible({ timeout: 30_000 });
    }
    // Source pane: PRs|Files tabs, no Diff or Submit tabs.
    await expect(page.locator('#right [role="tablist"]')).toContainText("PRs");
    await expect(page.locator('#right [role="tablist"]')).toContainText("Files");
    await expect(page.locator('#right [role="tablist"]')).not.toContainText("Diff");
    await expect(page.locator('#right [role="tablist"]')).not.toContainText("Submit");
    await expect(page.locator('#right a[href*="/pull/12"]')).toBeVisible();
    // PR states read lowercase everywhere briefs show them (mockup).
    const paneText = await page.locator("#right").textContent();
    expect(paneText ?? "").toContain("open");
    expect(paneText ?? "").not.toMatch(/OPEN|MERGED|CLOSED/);
    // Pinned list is inset like the tabs (mockup geometry): the first
    // pinned link lines up with the first tab's label.
    const inset = await page.evaluate(() => {
      const tab = document.querySelector('#right .tabs .tab');
      const first = document.querySelector('#right a[href*="/pull/"]');
      if (!tab || !first) return null;
      return {
        tabs: Math.round(tab.getBoundingClientRect().left),
        link: Math.round(first.getBoundingClientRect().left),
      };
    });
    expect(inset).not.toBeNull();
    expect(Math.abs((inset?.link ?? 0) - (inset?.tabs ?? 0))).toBeLessThanOrEqual(4);
    // Ask works on a brief card.
    await selectText(page, "#C-brief-problem", "obsolete fold");
    await page.locator('#selbar [data-act="ask"]').click();
    const composer = page.locator('#C-brief-problem .ithread[data-pending-thread]');
    await expect(composer).toBeVisible({ timeout: 10_000 });
    await composer.locator("textarea").fill("What does the brief say about unfolding?");
    await composer.getByRole("button", { name: "Ask" }).click();
    await expect(page.locator("#C-brief-problem section.ithread[data-thread]").first()).toBeVisible({
      timeout: 120_000,
    });
    // Personas apply as-is: the card persona menu is present.
    await expect(page.locator('#C-brief-problem [data-persona-menu="brief-problem"]')).toBeVisible();
  });

  test("a brief never becomes a PR's default review", async () => {
    const s = service();
    const created = await apiJson(s, "POST", "/api/reviews", { repoId: repoAId, pr: 12 });
    expect([200, 201, 202]).toContain(created.status);
    const id = (created.json as { review: { id: string } }).review.id;
    expect(id).not.toBe(briefId);
    const snap = await apiJson(s, "GET", `/api/reviews/${id}`);
    expect((snap.json as { brief?: unknown }).brief).toBeUndefined();
  });
});
