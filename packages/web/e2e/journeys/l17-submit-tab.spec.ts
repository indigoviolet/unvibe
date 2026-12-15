// covers: Submit tab — comment box plus pending inline list, one APPROVE review per submit, failure path, empty state (Approve enabled, Comment/Request changes disabled with hint, issue #486), stable Guide toggle, Submit geometry
/**
 * L17 — Submit tab (issue #466): one comment box (the review body) over
 * the compact pending-inline list, then the Submit dropdown.
 *
 * Against the real service with the counting fake `gh` (submit
 * exactly-once): write a PR-level comment + 2 inline comments, open
 * Submit via the review-bar icon, Submit → Approve, and assert the fake
 * `gh` received exactly ONE review request with event APPROVE, the body
 * and both inline comments, and no issue-comment post. Plus: the
 * failure path (fake `gh` refuses → banner, nothing lost, Retry works);
 * the empty state (issue #486: Submit stays enabled, Approve always
 * enabled, Comment/Request changes disabled with the hint, and an
 * empty Approve posts cleanly); the Guide toggle's x is stable with 0
 * and N pending (fixed-width bar link); and the Submit geometry (box,
 * list and button alignment, no overlap).
 *
 * Boots: ONE scratch-PR service with the counting fake `gh`; ONE
 * scratch-PR service with the fail-first fake `gh`; ONE scratch-PR
 * service for the empty/geometry checks. Fresh reviews per
 * thread-mutating test so journeys never share mutable state.
 *
 * Security guards (same as L5): the fakes refuse any unexpected call
 * (`exit 1`) and log every call to `calls.log`; the submit tests assert
 * the log holds only the submit path and that the fake — not a real
 * `gh` — served them (the log exists and names the fake's calls).
 * `GITHUB_TOKEN` is stripped from every spawned service (PRD §15), so
 * no test can post as the user.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "../network-guard.js";
import { cpuThrottleFromEnv } from "../cpu-throttle.js";
import { SERVICE_ENTRY, startService, type RunningService } from "../service-harness.js";
import { fileKeyForPath } from "@unvibe/shared";
import {
  createScratchReview,
  makeScratchRepo,
  realGitPath,
  writeFakeGitOffline,
} from "./journey-helpers.js";

test.use({ channel: "chromium" });
test.beforeEach(async ({ page }) => {
  await cpuThrottleFromPage(page);
});
test.skip(!existsSync(SERVICE_ENTRY), "needs `mise run build` first");

async function cpuThrottleFromPage(page: Page): Promise<void> {
  await cpuThrottleFromEnv(page);
}

/** Fake-shell probe exactly as L5 uses it. */
function writeFakeShell(binDir: string): string {
  const fakeShell = path.join(binDir, "fakeshell");
  writeFileSync(fakeShell, `#!/bin/sh\nprintf "__UNVIBE_PATH_START__%s__UNVIBE_PATH_END__\\n" "${binDir}:$PATH"\n`, {
    mode: 0o755,
  });
  return fakeShell;
}

function postCount(logDir: string, pr: number | "any"): number {
  const calls = readFileSync(path.join(logDir, "calls.log"), "utf8");
  const re = pr === "any" ? /-X POST/g : new RegExp(`pulls/${pr}/reviews -X POST`, "g");
  return (calls.match(re) ?? []).length;
}

function loggedCalls(logDir: string): string {
  return readFileSync(path.join(logDir, "calls.log"), "utf8");
}

// ---------------------------------------------------------------------------
// The counting fake `gh` for the Submit tab: answers pr view/user, serves
// no existing comments, records the single reviews POST (event, body,
// inline comments). Refuses anything else, so a write outside the Submit
// path fails loudly. `failFirst` refuses the first POST (crash path:
// banner, nothing lost) and serves the retry.
// ---------------------------------------------------------------------------

function writeFakeGhSubmitTab(binDir: string, logDir: string, headSha: string, opts?: { failFirst?: boolean }): void {
  const script = `#!/bin/sh
LOG="${logDir}"
mkdir -p "$LOG"
printf '%s\\n' "$*" >> "$LOG/calls.log"
if [ "$1" = "pr" ] && [ "$2" = "view" ]; then
  cat <<EOF
{"title":"Journey PR","body":"First paragraph of the PR body.","author":{"login":"author"},"state":"OPEN","isDraft":false,"baseRefName":"main","headRefName":"feature","headRefOid":"${headSha}"}
EOF
  exit 0
fi
if [ "$1" = "api" ] && [ "$2" = "user" ]; then echo '{"login":"author"}'; exit 0; fi
case "$*" in *pulls/1/comments*) echo '[]'; exit 0 ;; esac
case "$*" in *"pulls/1/reviews -X POST"*)
  ${opts?.failFirst ? 'if [ ! -f "$LOG/failed-once" ]; then touch "$LOG/failed-once"; echo "fake gh: refusing first post" >&2; exit 1; fi' : ":"}
  cat > "$LOG/review-stdin.json"; echo '{"html_url":"https://example.invalid/pr/1"}'; exit 0 ;; esac
case "$*" in *pulls/1/reviews*) echo '[]'; exit 0 ;; esac
if [ "$1" = "pr" ] && [ "$2" = "edit" ]; then echo '{}'; exit 0; fi
echo "fake gh: unexpected call: $*" >&2; exit 1
`;
  writeFileSync(path.join(binDir, "gh"), script, { mode: 0o755 });
}

interface Scratch {
  repoDir: string;
  dataDir: string;
  logDir: string;
  fakeBin: string;
  svc: RunningService;
  reviewId: string;
}

async function bootScratch(failFirst: boolean): Promise<Scratch> {
  const repoDir = mkdtempSync(path.join(os.tmpdir(), "unvibe-l7-repo-"));
  const repo = await makeScratchRepo(repoDir);
  const dataDir = mkdtempSync(path.join(os.tmpdir(), "unvibe-l7-data-"));
  const logDir = mkdtempSync(path.join(os.tmpdir(), "unvibe-l7-gh-"));
  const fakeBin = mkdtempSync(path.join(os.tmpdir(), "unvibe-l7-bin-"));
  writeFakeGhSubmitTab(fakeBin, logDir, repo.headSha, failFirst ? { failFirst: true } : undefined);
  writeFakeGitOffline(fakeBin, realGitPath());
  const fakeShell = writeFakeShell(fakeBin);
  const svc = await startService(dataDir, {
    label: "l7submit",
    extraEnv: { SHELL: fakeShell, PATH: `${fakeBin}${path.delimiter}${process.env.PATH ?? ""}` },
  });
  const reviewId = await createScratchReview(svc, repoDir, { pr: 1 });
  return { repoDir, dataDir, logDir, fakeBin, svc, reviewId };
}

function dropScratch(s: Scratch): void {
  void s.svc.stop().catch(() => {});
  for (const d of [s.repoDir, s.dataDir, s.logDir, s.fakeBin]) rmSync(d, { recursive: true, force: true });
}

async function openReview(page: Page, s: Scratch): Promise<void> {
  await page.goto(`${s.svc.origin}/review/${s.reviewId}?token=${s.svc.token}`);
  await expect(page.locator(`[id="F-${APP_KEY}"]`)).toBeVisible({ timeout: 60_000 });
}

const APP_KEY = fileKeyForPath("src/app.py");

/** Write one inline comment on the given new-side line via the diff UI. */
async function addInlineComment(page: Page, line: number, text: string): Promise<void> {
  const key = fileKeyForPath("src/app.py");
  await page.locator(`[id="L-${key}-${line}"] td.n.new`).click();
  const slot = page.locator(`[id="F-${key}"] .ithread[data-pending-thread]`);
  await expect(slot).toBeVisible();
  await slot.locator("textarea").fill(text);
  await slot.getByRole("button", { name: "Save" }).click();
  await expect(page.locator(`[id="F-${key}"] .ithread[data-thread]`, { hasText: text })).toBeVisible({
    timeout: 10_000,
  });
}

async function openSubmitTab(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Open the Submit tab" }).click();
  await expect(page.locator('#right [role="tab"]', { hasText: /^Submit/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
}

test.describe("L17 Submit tab posts one approving review", () => {
  let s: Scratch;
  test.beforeAll(async () => {
    s = await bootScratch(false);
  });
  test.afterAll(() => dropScratch(s));

  test("box + 2 inline comments post as one APPROVE review, no issue-comment post", async ({ page }) => {
    await openReview(page, s);

    await test.step("the box draft survives a reload", async () => {
      await openSubmitTab(page);
      const saved = page.waitForResponse(
        (r) => r.url().includes("/submit-body") && r.request().method() === "PUT",
      );
      await page.locator("#submit textarea").fill("Overall this looks right — unfolding matches.");
      await saved;
      await page.reload();
      await expect(page.locator(`[id="F-${APP_KEY}"]`)).toBeVisible({ timeout: 30_000 });
      await openSubmitTab(page);
      await expect.soft(page.locator("#submit textarea")).toHaveValue("Overall this looks right — unfolding matches.");
    });

    await test.step("two inline comments land pending in the tab", async () => {
      await page.locator('#right [role="tab"]', { hasText: "Diff" }).click();
      await addInlineComment(page, 2, "Why 2 and not 3?");
      await addInlineComment(page, 5, "Helper looks good.");
      await openSubmitTab(page);
      await expect.soft(page.locator("#submit .ob-item")).toHaveCount(2);
      await expect.soft(page.locator('#right [role="tab"]', { hasText: /^Submit/ })).toContainText("Submit 2");
    });

    await test.step("Submit → Approve posts one review", async () => {
      await page.locator("#submit textarea").fill("Overall this looks right — unfolding matches.");
      await page.getByRole("button", { name: "Submit review" }).click();
      await page.getByRole("menuitem", { name: "Approve" }).click();
      await expect.soft(page.locator("#submit")).toContainText("Review posted", { timeout: 30_000 });
      await expect.soft(page.locator("#submit a", { hasText: "View on GitHub" })).toBeVisible();
    });

    await test.step("exactly one POST reached GitHub; reads don't count", async () => {
      const posted = JSON.parse(readFileSync(path.join(s.logDir, "review-stdin.json"), "utf8")) as {
        event: string;
        commit_id: string;
        body: string;
        comments: { path: string; body: string }[];
      };
      expect.soft(posted.event).toBe("APPROVE");
      expect.soft(posted.body).toContain("Overall this looks right");
      expect.soft(posted.comments).toHaveLength(2);
      expect.soft(posted.comments.map((c) => c.path).sort()).toEqual(["src/app.py", "src/app.py"]);
      expect.soft(posted.comments.map((c) => c.body).join("\n")).toContain("Why 2 and not 3?");
      // No top-level conversation comment was ever posted.
      expect.soft(loggedCalls(s.logDir)).not.toMatch(/issues.*-X POST/);
      expect.soft(loggedCalls(s.logDir)).toContain("pr view");
      expect.soft(postCount(s.logDir, 1)).toBe(1);
    });

    await test.step("a second submit posts nothing new", async () => {
      await page.getByRole("button", { name: "Back to the description" }).click();
      await openSubmitTab(page);
      // Box draft cleared, inline threads marked posted: the empty state.
      // Issue #486: the button stays enabled for an empty Approve, but
      // opening the menu posts nothing — Comment/Request changes are
      // disabled with the hint and only Approve is pickable.
      await expect.soft(page.locator("#submit textarea")).toHaveValue("");
      await expect.soft(page.locator("#submit .ob-item")).toHaveCount(0);
      const go = page.getByRole("button", { name: "Submit review" });
      await expect.soft(go).toBeEnabled();
      await go.click();
      await expect.soft(page.getByRole("menuitem", { name: "Approve" })).toBeEnabled();
      await expect.soft(page.getByRole("menuitem", { name: "Comment" })).toBeDisabled();
      await expect.soft(page.getByRole("menuitem", { name: "Comment" })).toHaveAttribute(
        "title",
        "Write a note or add an inline comment first",
      );
      await expect.soft(page.getByRole("menuitem", { name: "Request changes" })).toBeDisabled();
      await expect.soft(page.getByRole("menuitem", { name: "Request changes" })).toHaveAttribute(
        "title",
        "Write a note or add an inline comment first",
      );
      await page.keyboard.press("Escape");
      await expect.soft(page.getByRole("menu")).toHaveCount(0);
      expect.soft(postCount(s.logDir, 1)).toBe(1);
    });
  });
});

test.describe("L17 Submit tab failure path", () => {
  let s: Scratch;
  test.beforeAll(async () => {
    s = await bootScratch(true);
  });
  test.afterAll(() => dropScratch(s));

  test("refused post shows the banner, keeps everything, Retry works", async ({ page }) => {
    await openReview(page, s);
    await page.locator('#right [role="tab"]', { hasText: "Diff" }).click();
    await addInlineComment(page, 2, "Why 2 and not 3?");
    await addInlineComment(page, 5, "Helper looks good.");
    await openSubmitTab(page);
    await page.locator("#submit textarea").fill("Overall this looks right — unfolding matches.");
    await page.getByRole("button", { name: "Submit review" }).click();
    await page.getByRole("menuitem", { name: "Comment" }).click();
    await expect.soft(page.locator("#submit")).toContainText("Couldn't submit", { timeout: 30_000 });
    // Nothing lost: the box text and both inline rows are intact.
    await expect.soft(page.locator("#submit textarea")).toHaveValue("Overall this looks right — unfolding matches.");
    await expect.soft(page.locator("#submit .ob-item")).toHaveCount(2);
    // Retry is the same dropdown: re-pick the kind and it posts.
    await page.getByRole("button", { name: /Retry/ }).click();
    await page.getByRole("menuitem", { name: "Comment" }).click();
    await expect.soft(page.locator("#submit")).toContainText("Review posted", { timeout: 30_000 });
    const posted = JSON.parse(readFileSync(path.join(s.logDir, "review-stdin.json"), "utf8")) as {
      event: string;
      body: string;
      comments: unknown[];
    };
    expect.soft(posted.event).toBe("COMMENT");
    expect.soft(posted.body).toContain("Overall this looks right");
    expect.soft(posted.comments).toHaveLength(2);
    expect.soft(postCount(s.logDir, 1)).toBe(2);
  });
});

test.describe("L17 Submit tab empty state (empty Approve, #486), stable Guide toggle, geometry", () => {
  let s: Scratch;
  test.beforeAll(async () => {
    s = await bootScratch(false);
  });
  test.afterAll(() => dropScratch(s));

  test("empty Approve is enabled with the hint on the others, Guide x is stable, geometry has no overlap", async ({ page }) => {
    await openReview(page, s);
    const guide = page.getByRole("button", { name: "Guide", exact: true });
    const x0 = (await guide.boundingBox())?.x ?? -1;
    await openSubmitTab(page);
    // Issue #486: empty box + 0 pending still opens the menu — Approve
    // enabled, Comment/Request changes disabled with the hint.
    const go = page.getByRole("button", { name: "Submit review" });
    await expect.soft(go).toBeEnabled();
    await expect.soft(go).toHaveAttribute("title", "Submit as a review");
    await go.click();
    await expect.soft(page.getByRole("menuitem", { name: "Approve" })).toBeEnabled();
    for (const name of ["Comment", "Request changes"]) {
      await expect.soft(page.getByRole("menuitem", { name })).toBeDisabled();
      await expect.soft(page.getByRole("menuitem", { name })).toHaveAttribute(
        "title",
        "Write a note or add an inline comment first",
      );
    }
    await page.keyboard.press("Escape");
    await expect.soft(page.getByRole("menu")).toHaveCount(0);
    await expect.soft(page.locator('#right [role="tab"]', { hasText: /^Submit/ })).toHaveText("Submit");
    // Two pending inline comments: the count appears, Guide doesn't move.
    await page.locator('#right [role="tab"]', { hasText: "Diff" }).click();
    await addInlineComment(page, 2, "Why 2 and not 3?");
    await addInlineComment(page, 5, "Helper looks good.");
    const xN = (await guide.boundingBox())?.x ?? -2;
    expect.soft(xN).toBe(x0);
    await openSubmitTab(page);
    await expect.soft(page.locator('#right [role="tab"]', { hasText: /^Submit/ })).toContainText("Submit 2");
    await expect.soft(page.getByRole("button", { name: "Open the Submit tab, 2 pending" })).toBeVisible();
    await expect.soft(go).toBeEnabled();

    await test.step("mockup geometry: box, list and button alignment, no overlap", async () => {
      const right = await page.locator("#right").boundingBox();
      expect.soft(right).not.toBeNull();
      const box = await page.locator("#submit textarea").boundingBox();
      const rows = await page.locator("#submit .ob-item").all();
      const btn = await go.boundingBox();
      expect.soft(box).not.toBeNull();
      expect.soft(btn).not.toBeNull();
      expect.soft(rows).toHaveLength(2);
      if (box && btn && right) {
        // Everything stays inside the pane: no horizontal overflow.
        for (const el of [box, btn]) {
          expect.soft(el.x).toBeGreaterThanOrEqual(right.x - 1);
          expect.soft(el.x + el.width).toBeLessThanOrEqual(right.x + right.width + 1);
        }
        // Vertical order with no overlap: box, then rows, then the button.
        let top = box.y + box.height;
        for (const r of rows) {
          const b = await r.boundingBox();
          expect.soft(b).not.toBeNull();
          if (!b) continue;
          expect.soft(b.y).toBeGreaterThanOrEqual(top - 1);
          top = b.y + b.height;
        }
        expect.soft(btn.y).toBeGreaterThanOrEqual(top - 1);
      }
    });

    await test.step("the right pane and divider fill the viewport height", async () => {
      // Issue #466: CSS-only fill on every tab, even with short content
      // (this empty Submit tab is the shortest). Bottoms equal the
      // viewport bottom, never beyond it.
      const vh = await page.evaluate(() => window.innerHeight);
      const rb = await page.locator("#right").boundingBox();
      expect.soft(rb).not.toBeNull();
      if (rb) {
        expect.soft(rb.y + rb.height).toBeGreaterThanOrEqual(vh - 1);
        expect.soft(rb.y + rb.height).toBeLessThanOrEqual(vh + 1);
      }
      const hb = await page.locator("#handle").boundingBox();
      expect.soft(hb).not.toBeNull();
      if (hb) {
        expect.soft(hb.y + hb.height).toBeGreaterThanOrEqual(vh - 1);
        expect.soft(hb.y + hb.height).toBeLessThanOrEqual(vh + 1);
      }
    });
  });
});


test.describe("L17 opening the kind menu does not move the box", () => {
  let s: Scratch;
  test.beforeAll(async () => {
    s = await bootScratch(false);
  });
  test.afterAll(() => dropScratch(s));

  test("textarea y is identical with the menu closed and open", async ({ page }) => {
    await openReview(page, s);
    await addInlineComment(page, 2, "Why 2 and not 3?");
    await openSubmitTab(page);
    await page.locator("#submit textarea").fill("Overall this looks right.");
    const yOf = (sel: string): Promise<number | null> =>
      page.evaluate((s2) => {
        const el = document.querySelector(s2);
        if (!el) return null;
        return Math.round(el.getBoundingClientRect().y);
      }, sel);
    const before = await yOf("#submit textarea");
    await page.getByRole("button", { name: "Submit review" }).click();
    await expect(page.getByRole("menu")).toBeVisible();
    expect(await yOf("#submit textarea")).toBe(before);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
  });
});

test.describe("L17 kind menu items are reachable on a short tab", () => {
  let s: Scratch;
  test.beforeAll(async () => {
    s = await bootScratch(false);
  });
  test.afterAll(() => dropScratch(s));

  test("all three kinds visible and hit-test to themselves, box only", async ({ page }) => {
    await openReview(page, s);
    await openSubmitTab(page);
    // No inline rows: the shortest tab. The box alone enables Submit.
    await page.locator("#submit textarea").fill("Overall this looks right.");
    await page.getByRole("button", { name: "Submit review" }).click();
    for (const name of ["Comment", "Approve", "Request changes"]) {
      const item = page.getByRole("menuitem", { name });
      await expect.soft(item).toBeVisible();
      const hit = await item.evaluate((el) => {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return false;
        const t = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return !!t && (t === el || el.contains(t));
      });
      expect.soft(hit, `${name} hit-tests to itself`).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
  });
});

test.describe("L17 empty Approve submits cleanly (#486)", () => {
  let s: Scratch;
  test.beforeAll(async () => {
    s = await bootScratch(false);
  });
  test.afterAll(() => dropScratch(s));

  test("empty box + 0 pending: Approve posts one empty APPROVE review", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openReview(page, s);
    await openSubmitTab(page);
    await expect.soft(page.locator("#submit textarea")).toHaveValue("");
    await expect.soft(page.locator("#submit .ob-item")).toHaveCount(0);
    const go = page.getByRole("button", { name: "Submit review" });
    await expect.soft(go).toBeEnabled();
    await go.click();
    await expect.soft(page.getByRole("menu")).toBeVisible();
    await expect.soft(page.getByRole("menuitem", { name: "Approve" })).toBeEnabled();
    for (const name of ["Comment", "Request changes"]) {
      await expect.soft(page.getByRole("menuitem", { name }), name).toBeDisabled();
      await expect.soft(page.getByRole("menuitem", { name }), name).toHaveAttribute(
        "title",
        "Write a note or add an inline comment first",
      );
    }
    await expect.soft(page.getByRole("menu")).toContainText("Write a note or add an inline comment first");
    // Frame for the report (#486): set UNVIBE_486_FRAMES to a directory
    // to capture the open menu in this state at 1440px.
    const frameDir = process.env.UNVIBE_486_FRAMES;
    if (frameDir) {
      mkdirSync(frameDir, { recursive: true });
      await page.screenshot({ path: path.join(frameDir, "empty-approve-menu-1440.png") });
    }
    await page.getByRole("menuitem", { name: "Approve" }).click();
    await expect.soft(page.locator("#submit")).toContainText("Review posted", { timeout: 30_000 });
    await expect.soft(page.locator("#submit a", { hasText: "View on GitHub" })).toBeVisible();
    await expect.soft(page.locator("#submit")).toContainText("0 inline comments");
    const posted = JSON.parse(readFileSync(path.join(s.logDir, "review-stdin.json"), "utf8")) as {
      event: string;
      body: string;
      comments: unknown[];
    };
    expect.soft(posted.event).toBe("APPROVE");
    expect.soft(posted.body).toBe("");
    expect.soft(posted.comments).toEqual([]);
    expect.soft(loggedCalls(s.logDir)).not.toMatch(/issues.*-X POST/);
    expect.soft(postCount(s.logDir, 1)).toBe(1);
  });
});

