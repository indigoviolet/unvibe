// covers: brief confirm screen and brief guide page (tour frame capture)
/**
 * Tour: design brief (issue #475), 1440px light Default theme only.
 *
 * Boots ONE replay service over a scratch repo with a fake `gh`
 * serving a native two-PR stack; builds a brief through the real
 * confirm screen, then frames the confirm screen and the brief's
 * guide page. No spend (replay agent + fake gh + local git only).
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test } from "../network-guard.js";
import { cpuThrottleFromEnv } from "../cpu-throttle.js";
import { checkLayout } from "../layout-check.js";
import { SERVICE_ENTRY, startService, type RunningService } from "../service-harness.js";
import { apiJson, fakeServicePath, realGitPath, writeFakeShell } from "../journeys/journey-helpers.js";
import { writeFakeGitBrief } from "../journeys/j475-brief-fakes.js";
import { makeStackRepo, writeFakeGhBrief } from "../journeys/j475-brief-fakes.js";

const SHOTS = fileURLToPath(new URL("../../visual-tour", import.meta.url));

test.skip(!existsSync(SERVICE_ENTRY), "needs `mise run build` first");
test.use({ channel: "chromium" });
test.beforeEach(async ({ page }) => {
  await cpuThrottleFromEnv(page);
});

let dirs: string[] = [];
let svc: RunningService | null = null;
let repoId = "";
let briefId = "";

function git(dir: string, ...args: string[]): string {
  return execSync(`git ${args.map((a) => `'${a}'`).join(" ")}`, {
    cwd: dir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function oid(dir: string, ref: string): string {
  return execSync(`git rev-parse ${ref}`, { cwd: dir, encoding: "utf8" }).trim();
}

test.beforeAll(async () => {
  const tmp = (tag: string): string => {
    const d = mkdtempSync(path.join(os.tmpdir(), `unvibe-tour-brief-${tag}-`));
    dirs.push(d);
    return d;
  };
  const repoDir = tmp("repo");
  makeStackRepo(repoDir, ["rel-11", "rel-12"], [
    { path: "src/app.py", base: "def alpha():\n    return 1\n", head: "\ndef beta():\n    return 2\n", top: "\ndef gamma():\n    return 3\n" },
  ]);
  git(repoDir, "remote", "add", "origin", "https://github.com/acme/related.git");
  const dataDir = tmp("data");
  const fakeBin = tmp("bin");
  writeFakeGhBrief(fakeBin, tmp("log"), {}, realGitPath(), {
    11: oid(repoDir, "rel-11"),
    12: oid(repoDir, "rel-12"),
  });
  writeFakeGitBrief(fakeBin, realGitPath(), git(repoDir, "rev-parse", "main").trim());
  const fakeShell = writeFakeShell(fakeBin);
  svc = await startService(dataDir, {
    agent: "replay",
    label: "tour-brief",
    testBinDir: fakeBin,
    extraEnv: { SHELL: fakeShell, PATH: fakeServicePath(fakeBin) },
  });
  const repos = await apiJson(svc, "POST", "/api/repos", { path: repoDir });
  if (repos.status !== 200 && repos.status !== 201) throw new Error("repo register failed");
  repoId = (repos.json as { repos: { id: string; localPath: string }[] }).repos.find(
    (r) => r.localPath === repoDir,
  )!.id;
  await apiJson(svc, "PUT", "/api/settings", {
    experimental: { explainTerms: false, markdownDocs: false, designBrief: true },
  });
  const created = await apiJson(svc, "POST", "/api/briefs", {
    prs: [
      { repoId, pr: 11 },
      { repoId, pr: 12 },
    ],
  });
  if (created.status !== 200 && created.status !== 201 && created.status !== 202) {
    throw new Error(`brief create failed: ${created.status} ${JSON.stringify(created.json).slice(0, 300)}`);
  }
  briefId = (created.json as { review: { id: string } }).review.id;
  const deadline = Date.now() + 120_000;
  for (;;) {
    const snap = await apiJson(svc, "GET", `/api/reviews/${briefId}`);
    const s = snap.json as { pages?: { id: string; cards: unknown[] }[] };
    if ((s.pages ?? []).some((p) => p.id === "root" && p.cards.length >= 5)) break;
    if (Date.now() > deadline) throw new Error("brief did not build in time");
    await new Promise((r) => setTimeout(r, 1000));
  }
});

test.afterAll(async () => {
  await svc?.stop().catch(() => {});
  svc = null;
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

test("brief confirm screen (1440-light)", async ({ page }) => {
  if (!svc) throw new Error("no service");
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${svc.origin}/brief/confirm?repo=${repoId}&pr=12&token=${svc.token}`);
  await expect(page.getByRole("heading", { name: "Build design brief" })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-testid="brief-confirm"] .ci')).toHaveCount(2, { timeout: 30_000 });
  await checkLayout(page, "brief-confirm");
  await page.screenshot({ path: path.join(SHOTS, "brief-confirm-1440-light.png") });
});

test("brief guide page (1440-light)", async ({ page }) => {
  if (!svc) throw new Error("no service");
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${svc.origin}/review/${briefId}?token=${svc.token}`);
  await expect(page.locator("#C-brief-problem")).toBeVisible({ timeout: 60_000 });
  await checkLayout(page, "brief-page");
  await page.screenshot({ path: path.join(SHOTS, "brief-page-1440-light.png"), fullPage: true });
});
