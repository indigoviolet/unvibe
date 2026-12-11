// covers: design brief — gate, confirm expansion, confirm rows follow start-page row rules (#483: no owner/name prefix, stack badge inline in .rowbadges on the meta line, right side only Remove), companion clone, limits (counter absent under, red --warn at/over), build, brief row, five-section page, shared-row source pane (no Files tab), ask, no-submit, never-default routing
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
 * stack (rows follow the start-page rules, #483: no `owner/name ·`
 * prefix, stack badge inline on the meta line, only Remove on the
 * right) → companion paste clones + expands → remove → limits counter
 * (#481: absent under, red at/over) + API 400s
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
  // #481: two more stacked repos so the confirm screen can reach the
  // 3-repo limit in the UI (registered by path below).
  const repoExtraDir = tmp("repoExtra");
  makeStackRepo(repoExtraDir, ["ext-51", "ext-52"], [{ ...mkfile, path: "src/extra.py" }]);
  git(repoExtraDir, "remote", "add", "origin", "https://github.com/acme/extra.git");
  const repoMoreDir = tmp("repoMore");
  makeStackRepo(repoMoreDir, ["more-61", "more-62"], [{ ...mkfile, path: "src/more.py" }]);
  git(repoMoreDir, "remote", "add", "origin", "https://github.com/acme/more.git");
  const dataDir = tmp("data");
  const fakeBin = tmp("bin");
  const logDir = tmp("log");
  const oid = (dir: string, ref: string): string =>
    execSync(`git rev-parse ${ref}`, { cwd: dir, encoding: "utf8" }).trim();
  writeFakeGhBrief(
    fakeBin,
    logDir,
    { "acme/client": repoBDir, "acme/extra": repoExtraDir, "acme/more": repoMoreDir },
    realGitPath(),
    {
      11: oid(repoADir, "rel-11"),
      12: oid(repoADir, "rel-12"),
      41: oid(repoBDir, "cli-41"),
      42: oid(repoBDir, "cli-42"),
      51: oid(repoExtraDir, "ext-51"),
      52: oid(repoExtraDir, "ext-52"),
      61: oid(repoMoreDir, "more-61"),
      62: oid(repoMoreDir, "more-62"),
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
  for (const dir of [repoExtraDir, repoMoreDir]) {
    const reg = await apiJson(svc, "POST", "/api/repos", { path: dir });
    if (reg.status !== 200 && reg.status !== 201) throw new Error(`register ${dir}: ${reg.status}`);
  }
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

  test("limits counter appears in danger red only at or over a limit", async ({ page }) => {
    test.setTimeout(240_000);
    const s = service();
    const count = page.getByTestId("brief-confirm-count");
    const build = page.getByTestId("brief-confirm-build");
    const alert = page.locator('[data-testid="brief-confirm"] p[role="alert"]');
    const rows = page.locator('[data-testid="brief-confirm"] .ci');
    // Computed colours: counter and over-limit alert against a probe
    // element carrying the danger token itself (--warn: the danger
    // button / error-badge token), so no hex is hardcoded.
    const colours = async () =>
      page.evaluate(() => {
        const probe = document.createElement("span");
        probe.style.color = "var(--warn)";
        document.body.appendChild(probe);
        const warn = getComputedStyle(probe).color;
        probe.remove();
        const counter = document.querySelector('[data-testid="brief-confirm-count"]');
        const alertEl = document.querySelector('[data-testid="brief-confirm"] p[role="alert"]');
        return {
          warn,
          counter: counter ? getComputedStyle(counter).color : null,
          counterLive: counter?.getAttribute("aria-live") ?? null,
          alert: alertEl ? getComputedStyle(alertEl).color : null,
        };
      });
    const paste = async (url: string, expectedRows: number) => {
      await page.getByLabel("Paste a companion PR URL").fill(url);
      await page.getByRole("button", { name: "Add stack" }).click();
      await expect(rows).toHaveCount(expectedRows, { timeout: 60_000 });
    };
    await page.goto(`${s.origin}/brief/confirm?repo=${repoAId}&pr=12&token=${s.token}`);
    await expect(page.getByRole("heading", { name: "Build design brief" })).toBeVisible({ timeout: 30_000 });
    await expect(rows).toHaveCount(2, { timeout: 30_000 });
    // Under the limits (2 PRs · 1 repo): no counter, Build on, no alert.
    await expect(count).toHaveCount(0);
    await expect(build).toBeEnabled();
    await expect(alert).toHaveCount(0);
    // Still under (4 PRs · 2 repos): still no counter.
    await paste("https://github.com/acme/client/pull/42", 4);
    await expect(count).toHaveCount(0);
    // Exactly at the repos limit (6 PRs · 3 repos): the counter appears
    // in the danger token, Build stays enabled, and there is no alert.
    await paste("https://github.com/acme/extra/pull/52", 6);
    await expect(count).toHaveText("6 of 15 PRs · 3 of 3 repos");
    await expect(build).toBeEnabled();
    await expect(alert).toHaveCount(0);
    const at = await colours();
    expect(at.counter).toBe(at.warn);
    expect(at.counterLive).toBe("polite");
    expect(at.alert).toBeNull();
    // Over the repos limit (8 PRs · 4 repos): counter and alert share
    // the danger token, and Build is disabled.
    await paste("https://github.com/acme/more/pull/62", 8);
    await expect(count).toHaveText("8 of 15 PRs · 4 of 3 repos");
    await expect(build).toBeDisabled();
    await expect(alert).toContainText("Too many for one brief");
    const over = await colours();
    expect(over.counter).toBe(over.warn);
    expect(over.alert).toBe(over.warn);
    // Removing the fourth repo returns to exactly-at-limit: the red
    // counter stays, the alert goes, Build comes back.
    await page.getByRole("button", { name: "Remove acme/more#61 from the set" }).click();
    await expect(rows).toHaveCount(7);
    await page.getByRole("button", { name: "Remove acme/more#62 from the set" }).click();
    await expect(rows).toHaveCount(6);
    await expect(count).toHaveText("6 of 15 PRs · 3 of 3 repos");
    await expect(build).toBeEnabled();
    await expect(alert).toHaveCount(0);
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
    // #483: confirm rows follow the start-page row rules — no repeated
    // `owner/name · ` prefix (each group heading already names the
    // repo), the stack badge sits inline on the meta line inside
    // `.rowbadges` after the #N link (same line box, vertically
    // centred, overlapping neither the link text nor Remove), and the
    // right side of the row holds only Remove.
    const expectConfirmRowRules = async (expectBadges: boolean): Promise<void> => {
      const rules = await page.evaluate(() => {
        const hit = (a: DOMRect, b: DOMRect): boolean =>
          a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
        const centre = (r: DOMRect | undefined): number | null => (r ? (r.top + r.bottom) / 2 : null);
        return [...document.querySelectorAll('[data-testid="brief-confirm"] .ci')].map((row) => {
          const cw = row.querySelector(".cw");
          const link = cw?.querySelector("a");
          const badge = row.querySelector('[data-testid="stack-badge"]');
          const right = row.querySelector(":scope > .frow");
          const removeBtn = right
            ? [...right.querySelectorAll("button")].find((b) => b.textContent.trim() === "Remove")
            : null;
          const br = badge?.getBoundingClientRect();
          const lr = link?.getBoundingClientRect();
          const rr = removeBtn?.getBoundingClientRect();
          return {
            meta: cw ? cw.textContent.trim() : "",
            hasBadge: badge !== null,
            badgeInRowbadges: badge ? badge.closest(".rowbadges") !== null && badge.closest(".cw") !== null : false,
            sameLineBox: br && lr ? br.top < lr.bottom && br.bottom > lr.top : false,
            centreDelta:
              br && lr ? Math.round(Math.abs((centre(br) ?? 0) - (centre(lr) ?? 0)) * 10) / 10 : null,
            badgeAfterLink: br && lr ? br.left >= lr.right - 1 : false,
            badgeOverlapsLink: br && lr ? hit(br, lr) : false,
            badgeOverlapsRemove: br && rr ? hit(br, rr) : false,
            rightText: right ? (right.textContent ?? "").trim() : null,
            rightButtons: right ? [...right.querySelectorAll("button")].map((b) => b.textContent.trim()) : [],
            rightHasBadge: right ? right.querySelector('[data-testid="stack-badge"]') !== null : false,
          };
        });
      });
      expect(rules.length).toBeGreaterThan(0);
      for (const r of rules) {
        // No `owner/name · ` prefix: the meta line starts at `#N` and
        // names no repo at all (the group heading above does that).
        expect(r.meta.startsWith("#")).toBe(true);
        expect(r.meta).not.toContain("acme/");
        expect(r.rightText).toBe("Remove");
        expect(r.rightButtons).toEqual(["Remove"]);
        expect(r.rightHasBadge).toBe(false);
        if (expectBadges) expect(r.hasBadge).toBe(true);
        if (r.hasBadge) {
          expect(r.badgeInRowbadges).toBe(true);
          expect(r.sameLineBox).toBe(true);
          expect(r.centreDelta).not.toBeNull();
          expect(r.centreDelta ?? 99).toBeLessThanOrEqual(6);
          expect(r.badgeAfterLink).toBe(true);
          expect(r.badgeOverlapsLink).toBe(false);
          expect(r.badgeOverlapsRemove).toBe(false);
        }
      }
    };
    await expectConfirmRowRules(true);
    // A real stack keeps the expansion copy and both badges.
    await expect(page.locator('[data-testid="brief-confirm"]')).toContainText(
      "Stack expanded from #12",
    );
    await expect(page.getByTestId("stack-badge")).toHaveCount(2);
    // Under the limits the counter is absent (#481).
    await expect(page.getByTestId("brief-confirm-count")).toHaveCount(0);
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
    await expect(page.getByTestId("brief-confirm-count")).toHaveCount(0);
    // Companion authors come from `pr view` too.
    const rows4 = page.locator('[data-testid="brief-confirm"] .ci');
    await expect(rows4.nth(2)).toContainText("· teammate ·");
    await expect(rows4.nth(3)).toContainText("· you ·");
    await expect(page.locator('[data-testid="brief-confirm"]')).toContainText(
      "Stack expanded from the pasted PR",
    );
    await expect(page.getByTestId("stack-badge")).toHaveCount(4);
    // #483: the companion group's rows follow the same rules.
    await expectConfirmRowRules(true);
    // Remove one PR.
    await page.getByRole("button", { name: "Remove acme/related#11 from the set" }).click();
    await expect(page.locator('[data-testid="brief-confirm"] .ci')).toHaveCount(3);
    await expect(page.getByTestId("brief-confirm-count")).toHaveCount(0);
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
    // #483: the lone PR's collapsed badge wrapper leaves no prefix and
    // still only Remove on the right; the remaining stack keeps its
    // inline badges.
    await expectConfirmRowRules(false);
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
    // Reloading re-expands the related stack from scratch (the removal
    // above was in-page state only): paste the companion again and
    // build the full four-PR set, so the brief that gets built is
    // exactly the set the replay recording describes — every PR it
    // cites is pinned in the pane.
    await page.reload();
    await expect(page.getByRole("heading", { name: "Build design brief" })).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-testid="brief-confirm"] .ci')).toHaveCount(2, { timeout: 30_000 });
    await expect(page.locator('[data-testid="brief-confirm"]')).toContainText("Stack expanded from #12");
    await page.getByLabel("Paste a companion PR URL").fill("https://github.com/acme/client/pull/42");
    await page.getByRole("button", { name: "Add stack" }).click();
    await expect(page.locator('[data-testid="brief-confirm"] .ci')).toHaveCount(4, { timeout: 60_000 });
    await expect(page.getByTestId("brief-confirm-count")).toHaveCount(0);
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
    expect((snap["brief"] as { prs: unknown[] }).prs.length).toBe(4);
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
    // Header polish: no redundant tagline under the <h1>, and the
    // review bar keeps just the title + brief pill (no PR/repo count).
    const tagline = await page.evaluate(() =>
      [...document.querySelectorAll("#page p")].some((p) => p.textContent.trim().startsWith("Design brief ·")),
    );
    expect(tagline).toBe(false);
    await expect(page.locator("#reviewbar .briefid")).not.toContainText(/\d+ PRs · \d+ repos/);
    // Source pane: a plain PRs header, NO tab switcher and NO Files
    // tab, then the Start page's shared ChangeRow per pinned PR,
    // grouped under owner/name headings (this set spans two repos).
    await expect(page.locator("#right .brief-pane-head")).toHaveText("PRs");
    await expect(page.locator('#right [role="tablist"]')).toHaveCount(0);
    await expect(page.locator("#right").getByRole("button", { name: "Files" })).toHaveCount(0);
    await expect(page.locator("#right .brief-group-head")).toHaveCount(2);
    await expect(page.locator("#right .brief-group-head").nth(0)).toContainText("acme/related");
    await expect(page.locator("#right .brief-group-head").nth(1)).toContainText("acme/client");
    // The shared row: same testid/classes as Start-page PR rows, the
    // #N GitHub ref in the meta line, title primary, and an action
    // cell holding ONLY the action (no badge slots, no brief caret).
    const row12 = page.locator('#right [data-testid="change-pr-12"]');
    await expect(row12).toBeVisible();
    await expect(row12.locator(".cx2")).toHaveText("Bump folded value on top");
    const ref = row12.locator('.cw a[href*="/pull/12"]');
    await expect(ref).toHaveText("#12");
    await expect(ref).toHaveAttribute("href", "https://github.com/acme/related/pull/12");
    await expect(ref).toHaveAttribute("target", "_blank");
    await expect(row12.locator(".slot-badge, .slot-prbadges")).toHaveCount(0);
    await expect(page.locator('#right button[aria-haspopup="menu"]')).toHaveCount(0);
    await expect(page.locator('#right [data-testid="change-pr-42"] .cx2')).toHaveText(
      "Unfold continuation lines before the cookie jar ever sees them",
    );
    // Pane geometry (mockup): var(--space-4) of padding under the PRs
    // header, 1px hairline dividers between rows, and nothing in the
    // pane overflows it horizontally.
    const paneGeom = await page.evaluate(() => {
      const pane = document.querySelector("#right .brief-pane");
      const stick = document.querySelector("#right .rstick");
      const head = document.querySelector("#right .brief-group-head");
      const rows = [...document.querySelectorAll("#right .brief-pane .ci")];
      const right = document.querySelector("#right");
      const first = rows[0];
      const paneR = right?.getBoundingClientRect().right ?? 0;
      const paneL = right?.getBoundingClientRect().left ?? 0;
      const cw = first?.querySelector(".cw");
      const slotMain = first?.querySelector(".slot-main");
      const guideEl = document.querySelector("#page");
      return {
        // #479: the brief page defaults to an even split too (this
        // journey never drags the handle, so no stored width offsets it).
        splitDiff:
          guideEl && right
            ? Math.abs(guideEl.getBoundingClientRect().width - right.getBoundingClientRect().width)
            : -1,
        padTop: pane ? getComputedStyle(pane).paddingTop : null,
        gapTop:
          stick && head ? Math.round(head.getBoundingClientRect().top - stick.getBoundingClientRect().bottom) : -1,
        divider: rows.length > 1 ? getComputedStyle(rows[1]).borderTopWidth : null,
        scrollW: right?.scrollWidth ?? -1,
        clientW: right?.clientWidth ?? -1,
        rowOverflow: rows.some((r) => r.scrollWidth > r.clientWidth + 1),
        // Both row edges sit var(--space-4) inside the pane borders.
        leftInset: cw ? Math.round(cw.getBoundingClientRect().left - paneL) : -1,
        rightInset: slotMain ? Math.round(paneR - slotMain.getBoundingClientRect().right) : -1,
      };
    });
    expect(paneGeom.padTop).toBe("16px");
    expect(paneGeom.gapTop).toBeGreaterThanOrEqual(16);
    expect(paneGeom.divider).toBe("1px");
    expect(paneGeom.scrollW).toBeLessThanOrEqual(paneGeom.clientW + 1);
    expect(paneGeom.rowOverflow).toBe(false);
    expect(paneGeom.leftInset).toBe(16);
    expect(paneGeom.rightInset).toBe(16);
    expect(paneGeom.splitDiff).toBeLessThanOrEqual(2);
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

  test("PRs tab Build guide builds in the background; row click opens that PR's review", async ({ page }) => {
    test.setTimeout(300_000);
    const s = service();
    await page.goto(`${s.origin}/review/${briefId}?token=${s.token}`);
    await expect(page.locator("#reviewbar .briefid .t")).toBeVisible({ timeout: 30_000 });
    await expect(page.locator("#C-brief-problem")).toBeVisible({ timeout: 30_000 });
    // The shared row's Build guide builds that PR's own guide without
    // leaving the brief: Building… in the action cell, then the
    // review pill, page still on the brief.
    const row41 = page.locator('#right [data-testid="change-pr-41"]');
    await expect(row41).toBeVisible({ timeout: 30_000 });
    await expect(row41.locator('.cw a[href*="/pull/41"]')).toHaveAttribute(
      "href",
      "https://github.com/acme/client/pull/41",
    );
    await row41.hover();
    await row41.getByRole("button", { name: "Build guide" }).click();
    await expect(row41).toContainText("Building…", { timeout: 15_000 });
    await expect(row41.locator(".prtag")).toHaveText("review", { timeout: 180_000 });
    expect(page.url()).toContain(`/review/${briefId}`);
    await expect(page.locator("#C-brief-problem")).toBeVisible();
    // Clicking a row (not the GitHub ref) opens that PR's own review,
    // creating it as the Start page would.
    const row42 = page.locator('#right [data-testid="change-pr-42"]');
    await row42.locator(".cj-open").click();
    // The brief's own URL already matches /review/rv_…: wait for the
    // URL to actually leave it (the create is in flight meanwhile).
    await page.waitForURL((url) => url.pathname.startsWith("/review/") && !url.pathname.includes(briefId), {
      timeout: 60_000,
    });
    expect(page.url()).toMatch(/\/review\/rv_[0-9a-f]+/);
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
