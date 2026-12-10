// covers: Related PRs card — stored stack chain plus references, reader prompt section, card order and links
/**
 * J443 — Related PRs card (#443).
 *
 * A stacked PR whose description references one PR and whose diff
 * references another: the reader prompt carries the related-PRs section
 * (stack chain from the ONE shared stack source plus the references),
 * the stored snapshot keeps it, and the guide shows a Related PRs card
 * right after "The problem" with plain external GitHub links in order.
 *
 * Boots: ONE replay service over a scratch repo with a stub `gh` serving
 * a 3-PR implicit stack (11/12/13); the opened review is PR 12. The
 * reader answers from the journey-only `related-prs` replay recording
 * (matched by the `related-prs-marker` in the diff).
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "../network-guard.js";
import { cpuThrottleFromEnv } from "../cpu-throttle.js";
import { SERVICE_ENTRY, startService, type RunningService } from "../service-harness.js";
import {
  apiJson,
  createScratchReview,
  fakeServicePath,
  realGitPath,
  writeFakeShell,
} from "./journey-helpers.js";
import {
  makeRelatedRepo,
  waitRelatedReaderDone,
  writeFakeGhRelated,
  writeFakeGitNoFetch,
} from "./j443-related-fakes.js";

test.use({ channel: "chromium" });
test.beforeEach(async ({ page }) => {
  await cpuThrottleFromEnv(page);
});
test.skip(!existsSync(SERVICE_ENTRY), "needs `mise run build` first");

let dirs: string[] = [];
let svc: RunningService | null = null;
let reviewId = "";

test.beforeAll(async () => {
  const tmp = (tag: string): string => {
    const d = mkdtempSync(path.join(os.tmpdir(), `unvibe-j443-${tag}-`));
    dirs.push(d);
    return d;
  };
  const repo = makeRelatedRepo(tmp("repo"));
  const dataDir = tmp("data");
  const fakeBin = tmp("bin");
  writeFakeGhRelated(fakeBin, repo.featureSha);
  writeFakeGitNoFetch(fakeBin, realGitPath());
  const fakeShell = writeFakeShell(fakeBin);
  svc = await startService(dataDir, {
    agent: "replay",
    label: "j443",
    extraEnv: { SHELL: fakeShell, PATH: fakeServicePath(fakeBin) },
  });
  reviewId = await createScratchReview(svc, repo.dir, { pr: 12 });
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

test.describe("J443 related PRs card", () => {
  test("stored related PRs and the reader prompt section", async () => {
    test.setTimeout(120_000); // Reader-job settle (measured ~1 s).
    const s = service();
    await waitRelatedReaderDone(s, reviewId);
    await test.step("snapshot stores the stack chain plus both references in order", async () => {
      const snap = await apiJson(s, "GET", `/api/reviews/${reviewId}`);
      expect(snap.status).toBe(200);
      const related = (snap.json as { relatedPrs?: { number: number; relation: string }[] }).relatedPrs ?? [];
      expect(related.map((r) => [r.number, r.relation])).toEqual([
        [11, "earlier"],
        [13, "later"],
        [20, "referenced"],
        [21, "referenced"],
      ]);
    });
    await test.step("reader prompt carries the section only (stored data drives it)", async () => {
      const jobs = await apiJson(s, "GET", `/api/jobs?review=${encodeURIComponent(reviewId)}`);
      const reader = ((jobs.json as { jobs: { kind: string; id: string }[] }).jobs ?? [])
        .filter((j) => j.kind === "reader")
        .at(-1);
      const full = await apiJson(s, "GET", `/api/jobs/${encodeURIComponent(reader!.id)}`);
      expect(full.status).toBe(200);
      const prompt = ((full.json as { job: { promptSnapshot?: string } }).job.promptSnapshot ?? "");
      expect.soft(prompt).toContain("## Related PRs");
      expect.soft(prompt).toContain("[acme/related#11](https://github.com/acme/related/pull/11)");
      expect.soft(prompt).toContain("[acme/related#13](https://github.com/acme/related/pull/13)");
      expect.soft(prompt).toContain("[acme/related#20](https://github.com/acme/related/pull/20)");
      expect.soft(prompt).toContain("[acme/related#21](https://github.com/acme/related/pull/21)");
    });
  });

  test("guide shows the Related PRs card with GitHub links in order", async ({ page }) => {
    test.setTimeout(120_000); // Reader-job settle (measured ~1 s).
    const s = service();
    await waitRelatedReaderDone(s, reviewId);
    await test.step("card sits right after The problem with links in stack-then-reference order", async () => {
      const snap = await apiJson(s, "GET", `/api/reviews/${reviewId}`);
      expect(snap.status).toBe(200);
      const pages = (snap.json as { pages: { id: string; cards: { id: string; title: string | null; blocks: { type: string; text?: string }[] }[] }[] }).pages;
      const root = pages.find((p) => p.id === "root")!;
      const titles = root.cards.map((c) => c.title);
      expect(titles.slice(0, 3)).toEqual(["The problem", "Related PRs", "The central idea"]);
      const card = root.cards.find((c) => c.title === "Related PRs")!;
      const html = card.blocks.map((b) => b.text ?? "").join("\n");
      const order = [11, 13, 20, 21].map((n) => html.indexOf(`https://github.com/acme/related/pull/${n}`));
      expect(order.every((i) => i >= 0)).toBe(true);
      expect([...order].sort((a, b) => a - b)).toEqual(order);
      expect.soft(html).toContain('target="_blank"');
      expect.soft(html).not.toContain('class="cx"');
    });
    await test.step("card renders on the guide page", async () => {
      await page.goto(`${s.origin}/review/${reviewId}?token=${s.token}`);
      const card = page.locator("#C-related");
      await expect(card).toBeVisible({ timeout: 60_000 });
      await expect(card.getByRole("link", { name: "acme/related#11" })).toHaveAttribute("href", "https://github.com/acme/related/pull/11");
      await expect(card.getByRole("link", { name: "acme/related#13" })).toHaveAttribute("href", "https://github.com/acme/related/pull/13");
      await expect(card).not.toContainText("[replay placeholder");
    });
  });
});
