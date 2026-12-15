// covers: threads — Explain/Ask streaming, follow-ups, Help-me-understand rewrites, close/reopen/delete, copy as Markdown, no-agent state
/**
 * L4 — Threads: Explain and Ask (#363 package C).
 *
 * The thread area in usage order: explain/ask/follow-up/nested-explain/
 * slower rewrites on guide cards, Ask + comment sharing one diff line,
 * diff threads pinned inline with the Reply-box quote chip,
 * streamed-patch answers with citations, the writing state,
 * flat threads (ask/explain-inside/Reply/link/collapse-all, avatars,
 * reply counts, reply chrome), multi-turn threads across restart and
 * access-mode change, suggested questions/comments, thread polish
 * (per-reply delete tombstone + Undelete, margin icon, reverse link,
 * turn bands, one composer), and the no-agent state.
 *
 * Boots: ONE fast replay service for every demo-backed step (seeded
 * reviews for scroll-free flows, fresh demo reviews per thread-mutating
 * test so journeys never share mutable state); ONE slow replay service
 * for the writing/recovery steps (pending, retry, closed, draft-kept);
 * ONE agent:none service for the no-agent state. Restarts in the
 * recovery steps reuse the slow service's data dir.
 *
 * Absorbs: `j2-explain-ask` (all 9 tests), `j214-explain-in-comment`
 * (both), `j270-ask-retry`, `j271-ask-pending` (both), `j272-ask-closed`,
 * `j15-multi-turn` (both), `j273-flat-threads` (all 3), `j10-suggested`,
 * `j364-thread-polish`, the ask-inside-appends test left in
 * `diff-pinned.spec.ts` (as a diff-pane chip step on the real service),
 * and the tour's ask-trio behaviour (writing state #203, retry #270,
 * pending #271, ask-thread #293 — behaviour without frames).
 *
 * Guards kept: #204 (pinned threads open inline, never overlaying, no
 * pin control, persisted pinned); #293 (question as reviewer entry,
 * answer directly under it, no muted heading, no gap); #315 (no kind
 * chips — avatar only — with accessible names); #331 (later lines wrap
 * back; #457 replaced the float layout with a grid: one top-aligned
 * avatar column, full-width first lines, the bar floating above);
 * #336 (reply toolbar reveals on hover only, never overlaps text,
 * second line spans full width); #364 (per-reply "Delete reply" vs
 * thread "Delete thread", tombstone + Undelete, margin icon, turn
 * bands, one composer with a removable quote chip; #457 moved the
 * reverse link onto the quote line); #457 (quote line, hover bar,
 * arrow follow-ups); #270/#271/#272 (failed follow-up banner +
 * Retry, pending box keeps its draft, closed mid-answer records the
 * failure); #147 (app-initiated scroll keeps the toolbar, a later scroll
 * hides it); #203 (while writing: no toolbar, no reply box); #46 (no
 * streamed agent text — fixed label only); #301 (Hunk-toolbar Summarize
 * cycle lives in the L5 polish test).
 *
 * Brittleness fixed here (#363 §4): the `j2:282/285` 150/600 ms toolbar
 * grace sleeps (B2 — a scroll then a `toBeHidden` poll, no fixed
 * window); the `j2:670` 2 s Generate-loop sleep (B2 — poll the pending
 * count down instead); the `j273:516-554` 300/400 ms hover/scroll
 * settles (B2 — hover then assert the toolbar visible before the atomic
 * read; drops the screenshot-positioning scrolls); the
 * `j270:64`/`j271:136`/`j272:78` 500 ms post-kill sleeps (B2 — dropped:
 * `startService` resolves on listening, the goto + visible asserts are
 * the gate); the `j3:142` 1 s post-submit sleep lives in L5.
 *
 * Frames removed (tour owns them; package D re-adds): j273's
 * thread/collapsed/expanded/replylink shots, j336's thread-light and
 * citations shots, j270's failed shot, j364's six /tmp frames
 * (reply-chip, turns, margin-icon, reverse-flash, tombstone,
 * after-delete), and the tour's writing/ask-retry/ask-pending/ask-thread
 * scenes. No `shot()`/`screenshot` lines remain in the gate.
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../network-guard.js";
import { cpuThrottleFromEnv } from "../cpu-throttle.js";
import { SERVICE_ENTRY, startService, type RunningService } from "../service-harness.js";
import { selectAndClick, selectText } from "../select-text.js";
import { apiJson, createDemoReview, createSeededDemoReview } from "./journey-helpers.js";

test.use({ channel: "chromium" });
test.beforeEach(async ({ page }) => {
  await cpuThrottleFromEnv(page);
});
test.skip(!existsSync(SERVICE_ENTRY), "needs `mise run build` first");

/** Slow replay: answers fill over chunks so pending/writing states are observable. */
const SLOW_ENV = { UNVIBE_REPLAY_DELAY_MS: "50", UNVIBE_REPLAY_CHUNK_CHARS: "20" };

/**
 * Click a reply-toolbar button (#336: the toolbar reveals on hover or
 * keyboard focus, and is opacity 0 otherwise — still in the tab order
 * (#457), so focus() lands without a hover. Hover first anyway so the
 * reveal survives the click's scroll-into-view, then focus, then click
 * with full actionability checks on).
 */
async function clickReplyControl(reply: Locator, label: string): Promise<void> {
  const btn = reply.locator(`.ctl button[aria-label="${label}"]`);
  await reply.hover();
  await btn.evaluate((el) => (el as HTMLElement).focus());
  await btn.click();
}

async function waitForNewThread(
  svc: RunningService,
  reviewId: string,
  before: string[],
  timeoutMs = 60_000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const res = await apiJson(svc, "GET", `/api/reviews/${reviewId}`);
    const ids = ((res.json as { annotations: { id: string }[] }).annotations ?? []).map((a) => a.id);
    const fresh = ids.find((id) => !before.includes(id));
    if (fresh) return fresh;
    if (Date.now() > deadline) throw new Error("new thread did not appear");
    await new Promise((r) => setTimeout(r, 500));
  }
}

async function threadIds(svc: RunningService, reviewId: string): Promise<string[]> {
  const res = await apiJson(svc, "GET", `/api/reviews/${reviewId}`);
  return ((res.json as { annotations: { id: string }[] }).annotations ?? []).map((a) => a.id);
}

/** First text line vs the floated avatar (#331): top alignment, first-line
 * indent past the avatar, and wrap-back of the paragraph box to the thread
 * padding (later lines start left of the avatar's right edge). The box edge
 * — not the last line's rect, which inline markers can shift — proves the
 * wrap-back. One synchronous evaluate (atomic, #363 B1). */
async function firstLineGeometry(reply: Locator): Promise<{
  lines: number;
  dTop: number;
  firstLeft: number;
  avRight: number;
  pLeft: number;
} | null> {
  return reply.evaluate((el) => {
    const av = el.querySelector(":scope > .av");
    const p = el.querySelector(":scope > p, :scope > .exp-b .blk:first-child > p");
    if (!(av instanceof HTMLElement) || !(p instanceof HTMLElement)) return null;
    const a = av.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(p);
    const rects = Array.from(range.getClientRects());
    if (rects.length === 0) return null;
    const first = rects[0]!;
    return {
      lines: rects.length,
      dTop: first.top - a.top,
      firstLeft: first.left,
      avRight: a.right,
      pLeft: p.getBoundingClientRect().left,
    };
  });
}

/** Reply chrome geometry (#457): avatar top/left vs first-line top, and
 * the hover bar vs the first text line. The bar is absolutely positioned
 * above the reply, so its rect is measurable even while hidden; hover
 * only changes opacity. Every message is a two-column grid (avatar |
 * content), so wrapped lines stay in the content column. An agent reply
 * is prose-first or list-first — both flow in the content column now
 * (no #331 float fallback). One synchronous evaluate (atomic, #363 B1). */
async function replyChrome(reply: Locator): Promise<{
  avCenter: number;
  avTop: number;
  avLeft: number;
  avBottom: number;
  firstCenter: number;
  firstTop: number;
  inline: boolean;
  lineCount: number;
  secondLeft: number | null;
  secondRight: number | null;
  secondTop: number | null;
  bands: { top: number; left: number; bottom: number; right: number }[];
  replyRight: number;
  ctl: { top: number; left: number; bottom: number; right: number } | null;
  first: { top: number; left: number; bottom: number; right: number };
} | null> {
  return reply.evaluate((el) => {
    const av = el.querySelector(":scope > .av");
    const text =
      el.querySelector(":scope > .qband > p") ??
      el.querySelector(":scope > p") ??
      el.querySelector(
        ":scope > .exp-b .blk:first-child > p.prose, :scope > .exp-b .blk:first-child > h3.subhead",
      ) ??
      el.querySelector(":scope > .exp-b .blk:first-child li");
    if (!(av instanceof HTMLElement) || !(text instanceof HTMLElement)) return null;
    const a = av.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(text);
    const rects = Array.from(range.getClientRects());
    if (rects.length === 0) return null;
    const box = (r: DOMRect): { top: number; left: number; bottom: number; right: number } => ({
      top: r.top,
      left: r.left,
      bottom: r.bottom,
      right: r.right,
    });
    const ctl = el.querySelector(":scope > .ctl");
    // Range rects fragment at inline elements (code, links, chips), so
    // group them into visual lines by vertical overlap (fragment tops
    // on one line spread several px across mixed fonts) before
    // measuring line spans.
    const bands: DOMRect[][] = [];
    for (const r of rects) {
      const band = bands.find((b) => {
        const top = Math.min(...b.map((x) => x.top));
        const bottom = Math.max(...b.map((x) => x.bottom));
        return r.top <= bottom - 2 && r.bottom >= top + 2;
      });
      if (band) band.push(r);
      else bands.push([r]);
    }
    const merged = bands.map((b) => ({
      top: Math.min(...b.map((r) => r.top)),
      left: Math.min(...b.map((r) => r.left)),
      bottom: Math.max(...b.map((r) => r.bottom)),
      right: Math.max(...b.map((r) => r.right)),
    }));
    const firstLine = merged[0]!;
    return {
      avCenter: (a.top + a.bottom) / 2,
      avTop: a.top,
      avLeft: a.left,
      avBottom: a.bottom,
      firstCenter: (firstLine.top + firstLine.bottom) / 2,
      firstTop: firstLine.top,
      inline: text.tagName !== "LI",
      lineCount: merged.length,
      secondLeft: merged.length >= 2 ? merged[1]!.left : null,
      secondRight: merged.length >= 2 ? merged[1]!.right : null,
      secondTop: merged.length >= 2 ? merged[1]!.top : null,
      bands: merged,
      replyRight: (el as HTMLElement).getBoundingClientRect().right,
      ctl: ctl instanceof HTMLElement ? box(ctl.getBoundingClientRect()) : null,
      first: firstLine,
    };
  });
}

interface Reply {
  id: string;
  kind: string;
  question: string | null;
  linkTo?: string;
  blocks: unknown[];
  error?: string | null;
  /** Issue #364: soft-delete tombstone (epoch ms). */
  deletedAt?: number;
}

interface Thread {
  id: string;
  type: string;
  anchor: { quotedText?: string; host: { kind: string } };
  open: boolean;
  pinned?: boolean;
  post?: boolean;
  replies: Reply[];
}

async function threads(svc: RunningService, reviewId: string): Promise<Thread[]> {
  const snap = await apiJson(svc, "GET", `/api/reviews/${reviewId}`);
  return ((snap.json as { annotations?: Thread[] }).annotations ?? []) as Thread[];
}

// ---------------------------------------------------------------------------
// Fast replay service: every demo-backed step below.
// ---------------------------------------------------------------------------

test.describe("L4 threads on the demo (fast replay)", () => {
  let dataDir = "";
  let svc: RunningService | null = null;

  test.beforeAll(async () => {
    dataDir = mkdtempSync(path.join(os.tmpdir(), "unvibe-l4-data-"));
    createSeededDemoReview(dataDir, "l4-explain");
    createSeededDemoReview(dataDir, "l4-diff");
    createSeededDemoReview(dataDir, "l4-slower-page");
    createSeededDemoReview(dataDir, "l4-slower-conv");
    createSeededDemoReview(dataDir, "l4-nesting");
    createSeededDemoReview(dataDir, "l4-declutter");
    svc = await startService(dataDir, { agent: "replay", label: "l4demo" });
    // These journeys assert auto-written go-deeper cards, which need the
    // setting on (off by default since #389); the Simplify press needs
    // the Explain-terms gate on (issue #422).
    await apiJson(svc, "PUT", "/api/settings", {
      autoGoDeeper: true,
      experimental: { explainTerms: true, markdownDocs: false, designBrief: false },
    });
  });
  test.afterAll(async () => {
    await svc?.stop().catch(() => {});
    svc = null;
    rmSync(dataDir, { recursive: true, force: true });
  });

  function service(): RunningService {
    if (!svc) throw new Error("no service");
    return svc;
  }

  async function openReview(page: Page, reviewId: string): Promise<void> {
    const s = service();
    await page.goto(`${s.origin}/review/${reviewId}?token=${s.token}`);
    await expect(page.locator("#C-central")).toBeVisible({ timeout: 30_000 });
  }

  /** Ask on guide text; returns the thread locator and id. */
  async function askOnGuide(page: Page, host: string, quote: string, question: string): Promise<{ thread: Locator; threadId: string }> {
    const s = service();
    const reviewId = page.url().split("/review/")[1]!.split(/[/?#]/)[0]!;
    await selectText(page, host, quote);
    await page.locator('#selbar [data-act="ask"]').click();
    const composer = page.locator(`${host} .ithread[data-pending-thread]`);
    await expect(composer).toBeVisible({ timeout: 10_000 });
    await composer.locator("textarea").fill(question);
    const before = await threadIds(s, reviewId);
    await composer.getByRole("button", { name: "Ask" }).click();
    const threadId = await waitForNewThread(s, reviewId, before);
    const thread = page.locator(`${host} section.ithread[data-thread="${threadId}"]`).first();
    await expect(thread).toBeVisible({ timeout: 30_000 });
    return { thread, threadId };
  }

  test("explain, ask, follow-up and nested explain stay flat; slower rewrites", async ({ page, context }) => {
    test.setTimeout(60_000);
    const s = service();
    // Our explain thread's id, captured at creation (the replay pipeline
    // can append suggestion threads between steps, so "last" is not ours).
    let explainId = "";
    await openReview(page, "l4-explain");

    await test.step("a partial selection snaps to whole words", async () => {
      // Moved from comments.spec.ts (#258): a partial selection snaps to
      // whole words (the toolbar quotes "spaces", not "paces").
      const snapped = await selectText(page, "#C-central", "paces", 0, 5);
      expect.soft(snapped).toBe("spaces");
      await page.keyboard.press("Escape");
    });

    await test.step("Explain opens a thread that streams exactly one working indicator", async () => {
      // ("spaces and tabs" is card-only, so a fresh thread opens.)
      const before = await threadIds(s, "l4-explain");
      await selectText(page, "#C-central", "spaces and tabs");
      await page.locator('#selbar [data-act="explain"]').click();
      const expId = await waitForNewThread(s, "l4-explain", before);
      explainId = expId;
      const exp = page.locator(`#C-central section.ithread[data-thread="${expId}"]`).first();
      await expect.soft(exp).toBeVisible({ timeout: 15_000 });
      await expect.soft(exp.locator(".exp-b")).toContainText(/fold|helper|space/i, { timeout: 60_000 });
      await expect.soft(exp.locator(".working")).toHaveCount(0, { timeout: 30_000 });
    });

    await test.step("copy on the answer copies it as Markdown (#377)", async () => {
      await context.grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => {});
      const exp = page.locator(`#C-central section.ithread[data-thread="${explainId}"]`).first();
      await exp.hover();
      await exp.locator("[data-copy-reply]").first().click();
      await expect.soft(page.locator("#toast")).toContainText("Copied as Markdown", { timeout: 10_000 });
      const clip = await page.evaluate(() => navigator.clipboard.readText()).catch(() => "");
      expect.soft(clip.startsWith("## ")).toBe(true);
      expect.soft(clip).toMatch(/fold|helper|space/i);
      expect.soft(clip).not.toContain("[[");
    });

    await test.step("in-thread Explain appends a reply in the same thread, with a source link", async () => {
      const threadId = explainId;
      const exp = page.locator(`#C-central section.ithread[data-thread="${threadId}"]`).first();
      // First plain word outside links and code: the answer opens with
      // a code span whose text would swallow the toolbar.
      const word = await exp.locator(".exp-b").first().evaluate((el) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if ((node as Text).parentElement?.closest?.("button, a, code")) continue;
          const m = (node as Text).data.match(/[A-Za-z]{4,}/);
          if (m) return m[0];
        }
        return "";
      });
      expect(word).not.toBe("");
      await selectText(page, `#C-central section.ithread[data-thread="${threadId}"] .exp-b`, word);
      await page.locator('#selbar [data-act="explain"]').click();
      // Same thread gains a second agent reply (flat, never nested boxes).
      await expect
        .soft.poll(async () => exp.locator('[data-reply][data-kind="explain"], [data-reply][data-kind="ask"]').count(), { timeout: 60_000 })
        .toBeGreaterThanOrEqual(2);
      await expect.soft(exp.locator('[data-reply] .exp-b').nth(1)).not.toBeEmpty({ timeout: 60_000 });
      // The source reply hyperlinks to the new reply.
      await expect.soft(exp.locator('button.rlink[data-replylink]').first()).toBeVisible({ timeout: 30_000 });
      await expect.soft(page.locator(`#C-central section.ithread[data-thread="${threadId}"]`)).toHaveCount(1);
    });

    await test.step("Help me understand rewrites the parent answer", async () => {
      const threadId = explainId;
      const exp = page.locator(`#C-central section.ithread[data-thread="${threadId}"]`).first();
      const beforeSlower = await exp.locator(".exp-b").first().innerText();
      await clickReplyControl(exp.locator("[data-reply]").first(), "Help me understand");
      await expect.soft.poll(async () => exp.locator(".exp-b").first().innerText(), { timeout: 60_000 }).not.toBe(beforeSlower);
    });

    await test.step("Ask opens a pinned thread; the question is a reviewer entry", async () => {
      const { thread: card, threadId: cardId } = await askOnGuide(page, "#C-problem", "folded", "What is line folding?");
      await expect.soft(card.locator('[data-reply][data-kind="ask"] .exp-b').first()).not.toBeEmpty({ timeout: 60_000 });
      // Issue #293: the question shows as a reviewer entry, not a muted heading.
      await expect.soft(card.locator("[data-ask-question]").first()).toContainText("What is line folding?", { timeout: 30_000 });
      await expect.soft(card.locator("[data-ask-answer] .ans-q")).toHaveCount(0);
      // #204: the Ask card opened pinned inline — no floating class, no
      // pin/unpin control — and its persisted state says pinned.
      await expect.soft(card).not.toHaveClass(/floating/);
      await expect.soft(card.getByRole("button", { name: /Pin into the page|Unpin/ })).toHaveCount(0);
      const snapRes = await apiJson(s, "GET", "/api/reviews/l4-explain");
      const anns = (snapRes.json as { annotations?: { id: string; pinned?: boolean }[] }).annotations ?? [];
      expect.soft(anns.find((a) => a.id === cardId)?.pinned).toBe(true);
    });

    await test.step("a follow-up appends in the same card via the Reply box", async () => {
      const card = page.locator('#C-problem section.ithread[data-thread]:has([data-kind="ask"])', { hasText: "What is line folding?" });
      const replyBox = card.locator("textarea").first();
      await expect.soft(replyBox).toBeVisible({ timeout: 15_000 });
      await replyBox.fill("Should a bare LF not followed by whitespace also be normalized, or is leaving it correct?");
      // Issue #364: per-reply Delete buttons also match /reply/i — the
      // send is the Reply box's own button, matched exactly.
      const send = card.getByRole("button", { name: "Reply", exact: true });
      await send.click();
      await expect.soft(card.locator(".exp-b").last()).not.toBeEmpty({ timeout: 60_000 });
      // Issue #369: stripped citations must not leave empty brackets behind.
      await expect.soft(card.locator(".exp-b").last()).not.toContainText(/\(\s*[,;]?\s*\)/);
    });

    await test.step("close collapses to a mark; the mark previews and reopens; delete removes both", async () => {
      const card = page.locator('#C-problem section.ithread[data-thread]:has([data-kind="ask"])', { hasText: "What is line folding?" });
      const snap = await threads(s, "l4-explain");
      const cardId = snap.find((t) => t.replies.some((r) => r.kind === "ask"))?.id;
      expect(cardId).toBeTruthy();
      await card.getByRole("button", { name: "Close" }).click();
      await expect.soft(card).toHaveCount(0, { timeout: 15_000 });
      const mark = page.locator(`#C-problem mark.anc.exl[data-jump="${cardId}"]:not(.fnote)`);
      await expect.soft(mark).toBeVisible({ timeout: 15_000 });
      await mark.hover();
      await expect.soft(page.locator("#pop")).toBeVisible({ timeout: 10_000 });
      await expect.soft(page.locator("#pop")).toContainText(/fold/i);
      await page.locator(`#pop [data-open-expansion="${cardId}"]`).click();
      await expect.soft(card).toBeVisible({ timeout: 15_000 });
      await expect.soft(card).not.toHaveClass(/floating/);
      // Delete removes both the card and its mark, across a reload.
      await card.getByRole("button", { name: "Delete thread" }).click();
      await expect.soft(card).toHaveCount(0, { timeout: 15_000 });
      await expect.soft(mark).toHaveCount(0, { timeout: 15_000 });
      await page.reload();
      await expect.soft(page.locator("#C-problem")).toBeVisible({ timeout: 30_000 });
      await expect.soft(page.locator(`#C-problem mark.anc.exl[data-jump="${cardId}"]:not(.fnote)`)).toHaveCount(0);
    });
  });

  test("adding a thread never moves the card text (#380)", async ({ page }) => {
    test.setTimeout(60_000);
    const s = service();
    // A fresh demo review: the first Explain on a card used to reserve the
    // margin-pill gutter on the spot, jumping the heading and body right.
    // The gutter is reserved on every card now, so nothing may move.
    const reviewId = await createDemoReview(s);
    await page.goto(`${s.origin}/review/${reviewId}?token=${s.token}`);
    await expect(page.locator("#C-central")).toBeVisible({ timeout: 30_000 });
    await expect(page.locator("#C-problem")).toBeVisible({ timeout: 30_000 });

    const para = page.locator("#C-central .blk p.prose").first();
    // Issue #432: the problem card opens with an inset aside, so measure
    // its first plain paragraph (b3), not the aside text.
    const neighbour = page.locator('#C-problem p.prose[data-top="b3"]').first();
    await expect(para).toBeVisible({ timeout: 15_000 });
    await expect(neighbour).toBeVisible({ timeout: 15_000 });
    const before = await para.boundingBox();
    const neighbourBefore = await neighbour.boundingBox();
    expect(before).not.toBeNull();
    expect(neighbourBefore).not.toBeNull();

    await test.step("Explain keeps both cards' body offsets within 1px", async () => {
      await selectText(page, "#C-central", "spaces and tabs");
      await page.locator('#selbar [data-act="explain"]').click();
      const threads = page.locator("#C-central section.ithread[data-thread]");
      await expect.soft(threads.first()).toBeVisible({ timeout: 15_000 });
      // The margin pill proves the thread landed in this card.
      await expect.soft(page.locator("#C-central [data-thr-margin]").first()).toBeVisible({ timeout: 15_000 });
      // The answer lands so the card is fully settled before measuring.
      await expect.soft(threads.first().locator(".exp-b")).not.toBeEmpty({ timeout: 60_000 });
      await expect.soft(threads.first().locator(".working")).toHaveCount(0, { timeout: 30_000 });
      // One synchronous read per element (#363 B1): the gutter was already
      // reserved, so neither this card's body nor its neighbour's moved —
      // and both share the same indent.
      const after = await para.boundingBox();
      const neighbourAfter = await neighbour.boundingBox();
      expect(after).not.toBeNull();
      expect(neighbourAfter).not.toBeNull();
      if (before && after && neighbourBefore && neighbourAfter) {
        expect.soft(Math.abs(after.x - before.x)).toBeLessThanOrEqual(1);
        expect.soft(Math.abs(neighbourAfter.x - neighbourBefore.x)).toBeLessThanOrEqual(1);
        expect.soft(Math.abs(after.x - neighbourAfter.x)).toBeLessThanOrEqual(1);
      }
    });
  });

  test("an Ask thread and a comment share one diff line", async ({ page }) => {
    test.setTimeout(60_000);
    const s = service();
    // Plain first paint (?nohl=1) keeps code text in whole nodes so the
    // single-range selection helper works on diff code.
    await page.goto(`${s.origin}/review/l4-explain?nohl=1&token=${s.token}`);
    await expect(page.locator("#C-central")).toBeVisible({ timeout: 30_000 });
    await page.locator('#right [role="tab"]').getByText("Diff").click();
    const snap = (await apiJson(s, "GET", "/api/reviews/l4-explain")).json as { files: { fileKey: string; path: string }[] };
    const conn = (snap.files ?? []).find((f) => f.path.includes("conn")) ?? (snap.files ?? [])[0];
    const file = `[id="F-${conn.fileKey}"]`;
    await expect(page.locator(`${file} table.diff`).first()).toBeVisible({ timeout: 15_000 });

    await test.step("Ask on the line opens a thread", async () => {
      await selectText(page, `${file} table.diff`, "_OBSOLETE_FOLD_RE");
      await page.locator('#selbar [data-act="ask"]').click();
      const composer = page.locator(`${file} .ithread[data-pending-thread]`);
      await expect.soft(composer).toBeVisible({ timeout: 10_000 });
      await composer.locator("textarea").fill("Why here?");
      await composer.getByRole("button", { name: "Ask" }).click();
      const thread = page.locator(`${file} section.ithread[data-thread]`, { hasText: "Why here?" });
      await expect.soft(thread).toBeVisible({ timeout: 30_000 });
      await expect.soft(thread.locator(".exp-b").first()).not.toBeEmpty({ timeout: 60_000 });
    });

    await test.step("a Comment on the same selection renders beside it", async () => {
      await selectText(page, `${file} table.diff`, "_OBSOLETE_FOLD_RE");
      await page.locator('#selbar [data-act="note"]').click();
      const noteComposer = page.locator(`${file} .ithread[data-pending-thread]`);
      await expect.soft(noteComposer).toBeVisible({ timeout: 10_000 });
      await noteComposer.locator("textarea").fill("A note here.");
      await noteComposer.getByRole("button", { name: "Save" }).click();
      const note = page.locator(`${file} .ithread[data-thread]`, { hasText: "A note here." });
      await expect.soft(note).toBeVisible({ timeout: 30_000 });
      // Issue #457: no reserved band in reviewer threads either — the
      // measure runs divider bottom to the comment's first text line
      // (~18px normal: divider margin + reply padding + text offset).
      const noteGap = await note.evaluate((sec) => {
        const head = sec.querySelector(":scope > .thd");
        const text = sec.querySelector(":scope > .turn > .spike-reply > p");
        if (!(head instanceof HTMLElement) || !(text instanceof HTMLElement)) return null;
        const range = document.createRange();
        range.selectNodeContents(text);
        const first = range.getClientRects()[0];
        if (!first) return null;
        return first.top - head.getBoundingClientRect().bottom;
      });
      expect(noteGap).not.toBeNull();
      expect.soft(noteGap!, "reviewer thread a normal gap under the divider").toBeLessThanOrEqual(22);
      const thread = page.locator(`${file} section.ithread[data-thread]`, { hasText: "Why here?" });
      await expect.soft(thread).toBeVisible();
      await expect.soft(thread.locator('[data-reply][data-kind="ask"]')).toHaveCount(1);
      await expect.soft(note.locator('[data-reply][data-kind="comment"]')).toHaveCount(1);
    });
  });

  test("app-initiated scroll keeps the toolbar; a later scroll hides it (#147)", async ({ page }) => {
    await openReview(page, "l4-explain");
    await selectText(page, "#C-central", "spaces and tabs");
    const bar = page.locator("#selbar");
    await expect(bar).toBeVisible({ timeout: 10_000 });
    await test.step("an app-initiated scroll right after selection keeps the bar", async () => {
      await page.locator("#page").evaluate((el) => el.scrollBy(0, 200));
      await expect.soft(bar).toBeVisible();
    });
    await test.step("past the grace window a scroll hides it", async () => {
      // No fixed sleep (#363 B2): keep scrolling until the bar hides —
      // the first scrolls land inside the grace window and keep it, the
      // scroll after the grace expires hides it.
      await expect
        .soft.poll(
          async () => {
            await page.locator("#page").evaluate((el) => el.scrollBy(0, 200));
            return await bar.isHidden();
          },
          { timeout: 10_000 },
        )
        .toBe(true);
    });
  });

  test("ask answers cite through the streamed patch path, never streamed text", async ({ page }) => {
    test.setTimeout(60_000);
    await openReview(page, "l4-explain");
    await page.evaluate(() => {
      (window as unknown as { __m4seen?: { working: boolean; stream: boolean } }).__m4seen = {
        working: false,
        stream: false,
      };
      const root = document.querySelector("#C-central");
      if (!root) return;
      new MutationObserver(() => {
        const seen = (window as unknown as { __m4seen: { working: boolean; stream: boolean } }).__m4seen;
        if (root.querySelector('section.ithread[data-thread] .working')) seen.working = true;
        // "stream" is the raw streamed-text dump (never rendered; answers
        // arrive via patches). Provisional completed paragraphs use
        // `.streaming`/`.stream-live` and do not count here.
        if (root.querySelector('section.ithread[data-thread] .stream')) seen.stream = true;
      }).observe(root, { childList: true, subtree: true, characterData: true });
    });
    const { thread: card } = await askOnGuide(
      page,
      "#C-central",
      "spaces and tabs",
      "Should a bare LF not followed by whitespace also be normalized, or is leaving it correct?",
    );
    await test.step("the answer arrives as blocks with citation markers", async () => {
      await expect.soft(card.locator("[data-ask-question]").first()).toContainText("Should a bare LF not followed by whitespace", {
        timeout: 30_000,
      });
      await expect.soft(card.locator("[data-ask-answer] .ans-q")).toHaveCount(0);
      const marker = card.locator(".lk[data-refs]");
      await expect.soft(marker.first()).toBeVisible({ timeout: 30_000 });
      await expect.soft(marker.first()).toHaveAttribute("data-refs", /diff:/);
      await expect.soft(card.locator(".working")).toHaveCount(0);
    });
    await test.step("a working indicator showed, raw streamed text never did", async () => {
      const seen = await page.evaluate(
        () => (window as unknown as { __m4seen?: { working: boolean; stream: boolean } }).__m4seen,
      );
      expect.soft(seen?.working).toBe(true);
      expect.soft(seen?.stream).toBe(false);
    });
  });

  test("page card: Help me understand rewrites twice, then undo steps back", async ({ page }) => {
    test.setTimeout(60_000);
    // Fresh seeded review: other tests in this file leave cards behind
    // whose own slower buttons would capture the unscoped clicks.
    await openReview(page, "l4-slower-page");
    const card = page.locator("#C-central");
    const s = service();
    const paraText = async (): Promise<string> => {
      const cur = await apiJson(s, "GET", "/api/reviews/l4-slower-page");
      const cards = ((cur.json as { pages: { id: string; cards: { id: string; blocks: { type: string; text?: string }[] }[] }[] }).pages ?? [])
        .find((p) => p.id === "root")?.cards ?? [];
      const central = cards.find((c) => c.id === "central");
      return (central?.blocks ?? []).filter((b) => b.type === "paragraph").map((b) => b.text ?? "").join("\n\n");
    };
    const before = await paraText();
    expect.soft(before).toContain("cleaned list");

    // The toolbar carries one icon button with the tooltip, no pips.
    await card.hover();
    const help = card.locator("> .chead .ctl").getByRole("button", { name: "Help me understand" });
    await expect.soft(help).toBeVisible({ timeout: 15_000 });
    expect.soft(await help.getAttribute("data-tip")).toBe("Help me understand");
    await expect.soft(card.locator(".pips")).toHaveCount(0);

    // Issue #418: the button opens the menu; Simplify is today's press.
    const pressSimplify = async (): Promise<void> => {
      await card.locator("> .chead .ctl").getByRole("button", { name: "Help me understand" }).click();
      await page.locator('[data-understand-menu-list="central"]').getByRole("menuitem", { name: "Simplify" }).click();
    };

    await test.step("two presses rewrite further each time", async () => {
      await pressSimplify();
      await expect.soft.poll(async () => paraText(), { timeout: 60_000 }).toContain("A response arrives as bytes on a socket");
      const afterFirst = await paraText();
      expect.soft(afterFirst).not.toBe(before);
      await card.hover();
      await pressSimplify();
      await expect.soft.poll(async () => paraText(), { timeout: 60_000 }).toContain("raw network bytes that have not yet been interpreted");
      expect.soft(await paraText()).not.toBe(afterFirst);
    });

    await test.step("undo steps back through the presses", async () => {
      await card.hover();
      await card.locator("> .chead .ctl").getByRole("button", { name: "Undo" }).click();
      await expect.soft.poll(async () => paraText(), { timeout: 60_000 }).toContain("A response arrives as bytes on a socket");
      await expect.soft(card).not.toContainText("raw network bytes that have not yet been interpreted", { timeout: 15_000 });
    });
  });

  test("conversation card: slower rewrites the reply, undo restores", async ({ page }) => {
    test.setTimeout(60_000);
    const s = service();
    await openReview(page, "l4-slower-conv");

    const snap = await apiJson(s, "GET", "/api/reviews/l4-slower-conv");
    const central = ((snap.json as { pages: { id: string; cards: { id: string; blocks: { id: string; type: string; text?: string }[] }[] }[] }).pages ?? [])
      .find((p) => p.id === "root")?.cards.find((c) => c.id === "central");
    const paras = (central?.blocks ?? []).filter((b) => b.type === "paragraph" && b.text);
    const host = paras.find((b) => b.text!.includes("agree")) ?? paras[0];
    if (!host?.text) throw new Error("central has no paragraph blocks");
    const quote = host.text.includes("agree")
      ? "so the message and urllib3's HTTPHeaderDict agree"
      : host.text.slice(0, 12);
    const created = await apiJson(s, "POST", "/api/reviews/l4-slower-conv/actions", {
      kind: "explain",
      quote,
      anchor: { where: "block", blockId: `central#${host.id}` },
    });
    const annId = (created.json as { annotationId: string; jobId?: string }).annotationId;
    if ((created.json as { jobId?: string }).jobId) {
      const deadline = Date.now() + 60_000;
      for (;;) {
        const cur = await apiJson(s, "GET", "/api/reviews/l4-slower-conv");
        const ann = ((cur.json as { annotations: { id: string; replies?: { blocks: unknown[] }[] }[] }).annotations ?? []).find(
          (a) => a.id === annId,
        );
        if ((ann?.replies?.[0]?.blocks.length ?? 0) > 0) break;
        if (Date.now() > deadline) throw new Error("conversation did not fill in time");
        await new Promise((r) => setTimeout(r, 100));
      }
    }

    await page.reload();
    await expect(page.locator("#C-central")).toBeVisible({ timeout: 30_000 });
    const exp = page.locator(`#C-central [data-thread="${annId}"]`).first();
    await expect(exp).toBeVisible({ timeout: 30_000 });

    const replyText = async (): Promise<string> => {
      const cur = await apiJson(s, "GET", "/api/reviews/l4-slower-conv");
      const ann = ((cur.json as { annotations: { id: string; replies?: { blocks: { type: string; text?: string }[] }[] }[] }).annotations ?? []).find(
        (a) => a.id === annId,
      );
      const blocks = ann?.replies?.[0]?.blocks ?? [];
      return blocks.filter((b) => b.type === "paragraph").map((b) => b.text ?? "").join("\n\n");
    };
    const beforeReply = await replyText();
    await test.step("one press rewrites the reply more slowly, undo restores it", async () => {
      await clickReplyControl(exp.locator("[data-reply]").first(), "Help me understand");
      await expect.soft.poll(async () => replyText(), { timeout: 60_000 }).toContain("First, what the four names mean");
      expect.soft(await replyText()).not.toBe(beforeReply);
      await expect.soft(exp.locator(".exp-b").first()).toContainText("First, what the four names mean", { timeout: 15_000 });
      await clickReplyControl(exp.locator("[data-reply]").first(), "Undo");
      await expect.soft.poll(async () => replyText(), { timeout: 60_000 }).toBe(beforeReply);
    });
  });

  test("in-thread explanation survives reload with its highlight", async ({ page }) => {
    test.setTimeout(60_000);
    const s = service();
    let nestingId = "";
    await openReview(page, "l4-nesting");
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(String(err)));

    await test.step("Explain on card-unique text, then Explain inside its reply", async () => {
      const before = await threadIds(s, "l4-nesting");
      await selectText(page, "#C-central", "spaces and tabs");
      await page.locator('#selbar [data-act="explain"]').click();
      const parentId = await waitForNewThread(s, "l4-nesting", before);
      nestingId = parentId;
      const parent = page.locator(`#C-central section.ithread[data-thread="${parentId}"]`).first();
      await expect.soft(parent).toBeVisible({ timeout: 15_000 });
      await expect.soft(parent.locator(".exp-b")).not.toBeEmpty({ timeout: 60_000 });
      // First plain word outside links and code (the answer opens with
      // a code span whose text would swallow the toolbar).
      const word = await parent.locator(".exp-b").first().evaluate((el) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if ((node as Text).parentElement?.closest?.("button, a, code")) continue;
          const m = (node as Text).data.match(/[A-Za-z]{4,}/);
          if (m) return m[0];
        }
        return "";
      });
      expect(word).not.toBe("");
      await selectText(page, `#C-central section.ithread[data-thread="${parentId}"] .exp-b`, word);
      // …and Explain appends a reply in the same thread (flat, never nested).
      await page.locator('#selbar [data-act="explain"]').click();
      await expect
        .soft.poll(async () => parent.locator('[data-reply][data-kind="explain"]').count(), { timeout: 60_000 })
        .toBeGreaterThanOrEqual(2);
      await expect.soft(parent.locator('[data-reply] .exp-b').nth(1)).not.toBeEmpty({ timeout: 60_000 });
    });

    await test.step("reload keeps both replies and the highlight, with no page errors", async () => {
      const parentId = nestingId;
      await page.reload();
      await expect.soft(page.locator("#C-central")).toBeVisible({ timeout: 30_000 });
      const parentAfter = page.locator(`#C-central section.ithread[data-thread="${parentId}"]`).first();
      await expect.soft(parentAfter).toBeVisible({ timeout: 15_000 });
      await expect.soft(parentAfter.locator('[data-reply][data-kind="explain"]')).toHaveCount(2, { timeout: 30_000 });
      await expect.soft(parentAfter.locator('[data-reply] .exp-b').nth(1)).not.toBeEmpty({ timeout: 30_000 });
      await expect.soft(page.locator(`#C-central mark.anc.ex[data-jump="${parentId}"]`).first()).toBeVisible({ timeout: 10_000 });
      expect.soft(errors).toEqual([]);
    });
  });

  test("reader journey: slower rewrites, examples, undo, open as page, ask, go-deeper, contents", async ({ page }) => {
    test.setTimeout(180_000); // Slow-replay rewrites + pending-count drain (measured ~20 s).
    const s = service();
    // Replay (#257): asserts the pipeline's auto-written go-deeper cards
    // (collapsed until opened) and a pending Generate, which only the
    // live pipeline produces.
    const reviewId = await createDemoReview(s);
    await page.goto(`${s.origin}/review/${reviewId}?token=${s.token}`);
    await expect(page.locator("#page .doc h1.title")).toContainText("Unfold obsolete folded response headers", {
      timeout: 30_000,
    });
    await expect(page.locator("#C-central")).toBeVisible({ timeout: 30_000 });

    await test.step("Explain, Help me understand twice, examples, undo", async () => {
      await selectText(page, "#C-central", "spaces and tabs");
      await page.locator('#selbar [data-act="explain"]').click();
      const exp = page.locator("#C-central section.ithread[data-thread]").first();
      await expect.soft(exp).toBeVisible({ timeout: 15_000 });
      await expect.soft(exp.locator(".exp-b")).toContainText(/fold|helper|space/i, { timeout: 60_000 });
      const expBody = exp.locator(".exp-b");
      const explained = await expBody.innerText();
      await clickReplyControl(exp.locator("[data-reply]").first(), "Help me understand");
      await expect.soft.poll(async () => expBody.innerText(), { timeout: 60_000 }).not.toBe(explained);
      await expect.soft(exp.locator(".working")).toHaveCount(0, { timeout: 60_000 });
      await expect.soft(expBody).not.toBeEmpty({ timeout: 10_000 });
      const slowedOnce = await expBody.innerText();
      await clickReplyControl(exp.locator("[data-reply]").first(), "Help me understand");
      await expect.soft.poll(async () => expBody.innerText(), { timeout: 60_000 }).not.toBe(slowedOnce);
      await expect.soft(expBody).not.toBeEmpty();
      // Use examples on the guide card (the thread answers carry no Example
      // asides in this recording), then Undo removes the inserted aside.
      // .first(): the card's own controls precede the nested thread's.
      const centralCard = page.locator("#C-central");
      await centralCard.getByRole("button", { name: "Use examples" }).first().click();
      // The reader's own Example aside (central#b3) shares the .gen-aside
      // class, so scope to the generated ids (b-ex-*): the re-recorded
      // examples insert one new aside (the cleaned-list example duplicates
      // the reader's and is skipped).
      const guideAside = centralCard.locator('.gen-aside[id^="B-b-ex-"]').first();
      await expect.soft(guideAside).toBeVisible({ timeout: 60_000 });
      // Issue #432: the re-recorded examples contrast the cleaned list
      // with the early-return passthrough.
      await expect.soft(guideAside).toContainText(/pass through untouched|both holders/i, { timeout: 10_000 });
      // Let the examples job settle before undoing.
      await expect.soft.poll(
        async () => {
          const snap = await apiJson(s, "GET", `/api/reviews/${reviewId}`);
          const jobs = (snap.json as { jobs?: { state?: string }[] }).jobs ?? [];
          return jobs.filter((j) => ["queued", "running", "backing-off"].includes(j.state ?? "")).length;
        },
        { timeout: 120_000 },
      ).toBe(0);
      const undoCard = (): Locator =>
        centralCard.locator("> .chead .ctl").getByRole("button", { name: "Undo" });
      await undoCard().click();
      await expect.soft(centralCard.locator('.gen-aside[id^="B-b-ex-"]')).toHaveCount(0, { timeout: 30_000 });
      // Undo reverts the second press: the first rewrite returns.
      await clickReplyControl(exp.locator("[data-reply]").first(), "Undo");
      await expect.soft.poll(async () => expBody.innerText(), { timeout: 30_000 }).toBe(slowedOnce);
    });

    await test.step("close, preview, reopen, open as page, back", async () => {
      const exp = page.locator("#C-central section.ithread[data-thread]").first();
      await exp.getByRole("button", { name: "Close" }).click();
      await expect.soft(page.locator("#C-central section.ithread[data-thread]").first()).toHaveCount(0, { timeout: 10_000 });
      const mark = page.locator("#C-central mark.anc.exl").first();
      await expect.soft(mark).toBeVisible({ timeout: 10_000 });
      await mark.hover();
      await expect.soft(page.locator("#pop")).toBeVisible({ timeout: 5000 });
      await page.keyboard.press("Escape");
      await mark.click();
      await expect.soft(page.locator("#C-central section.ithread[data-thread]").first()).toBeVisible({ timeout: 10_000 });
      await page.locator("#C-central section.ithread[data-thread]").first().getByRole("button", { name: "Open as page" }).click();
      await expect.soft(page).toHaveURL(/\/page\/p-/, { timeout: 15_000 });
      await expect.soft(page.locator("#page nav.crumbs")).toContainText("Unfold obsolete", { timeout: 10_000 });
      await page.goBack();
      await expect.soft(page.locator("#C-central")).toBeVisible({ timeout: 15_000 });
    });

    await test.step("Ask with citations; the citation reveals the diff", async () => {
      await selectText(page, "#C-problem", "re-emit the raw line break");
      await page.locator('#selbar [data-act="ask"]').click();
      const composer = page.locator("#C-problem .ithread[data-pending-thread]");
      await expect.soft(composer).toBeVisible({ timeout: 10_000 });
      await composer.locator("textarea").fill("Which downstream consumer re-emits the raw CRLF, and how does the fix stop it?");
      await composer.getByRole("button", { name: "Ask" }).click();
      const card = page.locator('#C-problem section.ithread[data-thread]:has([data-kind="ask"])', { hasText: "Which downstream consumer re-emits" });
      await expect.soft(card.first()).toBeVisible({ timeout: 30_000 });
      await expect.soft(card.locator(".exp-b").first()).not.toBeEmpty({ timeout: 60_000 });
      const marker = card.locator('.lk[data-refs*="diff:"]');
      await expect.soft(marker.first()).toBeVisible({ timeout: 30_000 });
      await marker.first().click();
      await expect.soft(page.locator('#right [role="tab"][aria-selected="true"]')).toContainText("Diff", { timeout: 10_000 });
      // The Ask card floats above the content below it — close it before
      // reaching under it, as a reader would.
      await card.first().getByRole("button", { name: "Close" }).click();
    });

    await test.step("go-deeper generates, follow-ups consume, collapse keeps Contents", async () => {
      const pendings = page.locator("#page .ui-card.pend");
      let before = await pendings.count();
      for (let i = 0; i < 6 && before > 0; i++) {
        await pendings.first().getByRole("button", { name: "Generate" }).click();
        // No fixed sleep (#363 B2): the Generate click starts a job; the
        // pending count dropping is the settled state.
        await expect.soft.poll(() => pendings.count(), { timeout: 120_000 }).toBeLessThan(before);
        before = await pendings.count();
      }
      await expect.soft(pendings).toHaveCount(0, { timeout: 120_000 });
      const flow = page.locator("#C-g-pattern");
      await flow.scrollIntoViewIfNeeded();
      await expect.soft(flow).toBeVisible({ timeout: 120_000 });
      if (await flow.evaluate((el) => el.classList.contains("collapsed"))) {
        await flow.getByRole("button", { name: "Expand" }).click();
      }
      const follow = page.locator("#C-g-pattern .follow button").first();
      await expect.soft(follow).toBeVisible({ timeout: 15_000 });
      const label = await follow.innerText();
      await follow.click();
      await expect.soft(page.locator("#page .follow", { hasText: label })).toHaveCount(0, { timeout: 30_000 });
      await page.locator("#C-central > .chead").getByRole("button", { name: "Collapse" }).click();
      await expect.soft(page.locator("#C-central")).toHaveClass(/collapsed/, { timeout: 10_000 });
      await expect.soft(page.locator('nav.toc li [data-tocard="central"]')).toBeVisible();
    });
  });

  test("diff pane: explain opens pinned; close, mark, reopen, delete (#204)", async ({ page }) => {
    test.setTimeout(60_000);
    const s = service();
    // Our thread's id, captured at creation: never re-derived from the
    // annotation list (the replay pipeline can append suggestion threads
    // between steps, so "last" is not ours).
    let diffCardId = "";
    await openReview(page, "l4-diff");
    await page.locator('#right [role="tab"]').getByText("Diff").click();
    await expect(page.locator("#right table.diff").first()).toBeVisible({ timeout: 15_000 });

    await test.step("Explain via API pins the thread inline in the diff", async () => {
      // Create via API (avoids quote ambiguity with the seeded suggestion
      // on the same line; the UI pinned/close/mark/reopen/delete flow below
      // is what this test covers, and the toolbar path is covered elsewhere).
      const snap0 = (await apiJson(s, "GET", "/api/reviews/l4-diff")).json as { files: { fileKey: string; path: string }[] };
      const connFile = (snap0.files ?? []).find((f) => f.path.includes("conn")) ?? (snap0.files ?? [])[0];
      const mk = await apiJson(s, "POST", "/api/reviews/l4-diff/actions", {
        kind: "explain",
        quote: "_OBSOLETE_FOLD_RE",
        anchor: { where: "diff-line", fileKey: connFile.fileKey, line: 82 },
      });
      const cardId: string = (mk.json as { annotationId: string }).annotationId;
      expect(cardId).toBeTruthy();
      diffCardId = cardId;
      const deadline = Date.now() + 60_000;
      for (;;) {
        const res = await apiJson(s, "GET", "/api/reviews/l4-diff");
        const anns = ((res.json as { annotations: { id: string; replies: { blocks: unknown[] }[] }[] }).annotations ?? []);
        const mine = anns.find((a) => a.id === cardId);
        if ((mine?.replies?.[0]?.blocks.length ?? 0) > 0 || Date.now() > deadline) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      const card = page.locator(`.dhunk section.ithread[data-thread="${cardId}"]`).first();
      await expect.soft(card).toBeVisible({ timeout: 15_000 });
      await expect.soft(card.locator(".exp-b")).not.toBeEmpty({ timeout: 60_000 });
      // Pinned inline in the diff too: no floating overlay, no pin control.
      await expect.soft(card).not.toHaveClass(/floating/);
      await expect.soft(page.locator(".dhunk .exp-float")).toHaveCount(0);
      await expect.soft(card.getByRole("button", { name: /Pin into the page|Unpin/ })).toHaveCount(0);
    });

    await test.step("close collapses to the diff-row mark; the mark reopens pinned", async () => {
      const cardId = diffCardId;
      const card = page.locator(`.dhunk section.ithread[data-thread="${cardId}"]`).first();
      await card.getByRole("button", { name: "Close" }).click();
      await expect.soft(card).toHaveCount(0, { timeout: 15_000 });
      const mark = page.locator(`#right mark.anc.exl[data-jump="${cardId}"]:not(.fnote)`);
      await expect.soft(mark).toBeVisible({ timeout: 15_000 });
      await mark.click();
      await expect.soft(card).toBeVisible({ timeout: 15_000 });
      await expect.soft(card).not.toHaveClass(/floating/);
    });

    await test.step("delete removes the card and its mark", async () => {
      const cardId = diffCardId;
      const card = page.locator(`.dhunk section.ithread[data-thread="${cardId}"]`).first();
      const mark = page.locator(`#right mark.anc.exl[data-jump="${cardId}"]:not(.fnote)`);
      await card.getByRole("button", { name: "Delete thread" }).click();
      await expect.soft(card).toHaveCount(0, { timeout: 15_000 });
      await expect.soft(mark).toHaveCount(0, { timeout: 15_000 });
    });

    await test.step("pinned threads sit inline under their row in both modes", async () => {
      // Ported from diff-pinned.spec.ts (mock): unified and split open
      // pinned inline under the anchored row — the thread takes space in
      // the flow, never overlays the code.
      for (const mode of ["unified", "split"] as const) {
        if (mode === "split") await page.getByRole("button", { name: "Split", exact: true }).click();
        const scope = '[id="F-test-with_dummyserver-test_socketlevel.py"]';
        await expect.soft(page.locator(`${scope} table.diff`).first()).toBeVisible({ timeout: 15_000 });
        await selectText(page, scope, 'msg["fold-mixed-repeated"]');
        await page.locator('#selbar [data-act="explain"]').click();
        const thread = page.locator('.dhunk section.ithread[data-thread]:has([data-reply][data-kind="explain"])').first();
        await expect.soft(thread).toBeVisible({ timeout: 30_000 });
        await expect.soft(thread).not.toHaveClass(/floating/);
        await expect.soft(page.locator(".dhunk .exp-float, .dhunk .dhunk-float")).toHaveCount(0);
        await expect.soft(thread.getByRole("button", { name: /Pin into the page|Unpin/ })).toHaveCount(0);
        // One synchronous read (#363 B1): the row below the thread must
        // start at or after the thread's bottom.
        const layout = await page.evaluate(() => {
          const threadEl = document.querySelector('.dhunk section.ithread[data-thread]:has([data-reply][data-kind="explain"])');
          if (!threadEl) return { ok: false, why: "no pinned thread" };
          const srows = [...document.querySelectorAll('tr[id^="L-test-with_dummyserver-test_socketlevel.py-"]')];
          const row = srows.find((tr) => (tr.textContent ?? "").includes('msg["fold-mixed-repeated"]'));
          if (!row) return { ok: false, why: "no anchored row" };
          const cr = threadEl.getBoundingClientRect();
          const rr = (row as Element).getBoundingClientRect();
          return {
            ok: cr.top >= rr.top && cr.bottom > cr.top,
            why: `threadTop=${Math.round(cr.top)} rowTop=${Math.round(rr.top)} threadBottom=${Math.round(cr.bottom)}`,
          };
        });
        expect.soft(layout.ok, layout.why).toBe(true);
        await thread.getByRole("button", { name: "Close" }).click();
        await expect.soft(thread).toHaveCount(0, { timeout: 15_000 });
      }
    });

    await test.step("Ask inside a diff thread uses the Reply box chip, never a second composer", async () => {
      // Ported from diff-pinned.spec.ts's ask-inside-appends: select the
      // thread's answer text and Ask — the quote arrives as a removable
      // chip in the thread's own Reply box (#364).
      const scope = '[id="F-test-with_dummyserver-test_socketlevel.py"]';
      if (await page.getByRole("button", { name: "Unified", exact: true }).count()) {
        await page.getByRole("button", { name: "Unified", exact: true }).click();
      }
      await selectText(page, scope, 'msg["fold-mixed-repeated"]');
      await page.locator('#selbar [data-act="explain"]').click();
      const parent = page.locator('.dhunk section.ithread[data-thread]:has([data-reply][data-kind="explain"])').first();
      await expect.soft(parent).toBeVisible({ timeout: 30_000 });
      await expect.soft(parent.locator(".exp-b").first()).not.toBeEmpty({ timeout: 60_000 });
      const askWord = await parent.locator(".exp-b").first().evaluate((el) => (el.textContent ?? "").match(/[A-Za-z]{5,}/)?.[0] ?? "");
      await selectText(page, '.dhunk section.ithread[data-thread] [data-reply][data-kind="explain"] .exp-b', askWord);
      await page.locator('#selbar [data-act="ask"]').click();
      // Issue #364: Ask inside a thread uses the thread's own Reply box —
      // the quote arrives as a removable chip, never a second composer.
      await expect.soft(page.locator(".dhunk .ithread[data-pending-thread]")).toHaveCount(0);
      const chip = parent.locator("[data-quote-chip]");
      await expect.soft(chip).toBeVisible({ timeout: 10_000 });
      await parent.locator('textarea[aria-label="Reply"]').fill("Why is this here?");
      await parent.getByRole("button", { name: "Reply", exact: true }).click();
      await expect
        .soft.poll(async () => parent.locator('[data-reply][data-kind="ask"]').count(), { timeout: 60_000 })
        .toBeGreaterThanOrEqual(1);
      await expect.soft(parent).not.toHaveClass(/floating/);
      await parent.getByRole("button", { name: "Close" }).click();
      await expect.soft(parent).toHaveCount(0, { timeout: 15_000 });
    });
  });

  test("flat threads: ask, explain-inside, Reply, link, collapse-all", async ({ page }) => {
    test.setTimeout(60_000);
    const s = service();
    const reviewId = await createDemoReview(s);
    await page.goto(`${s.origin}/review/${reviewId}?token=${s.token}`);
    await expect(page.locator("#C-problem")).toBeVisible({ timeout: 30_000 });

    let threadId = "";
    await test.step("Ask starts a thread whose question is a reviewer entry", async () => {
      await selectText(page, "#C-problem", "folded");
      await page.locator('#selbar [data-act="ask"]').click();
      const composer = page.locator("#C-problem .ithread[data-pending-thread]");
      await expect.soft(composer).toBeVisible({ timeout: 10_000 });
      await composer.locator("textarea").fill("What is line folding?");
      await composer.getByRole("button", { name: "Ask" }).click();
      const thread = page.locator('#C-problem section.ithread[data-thread]').first();
      await expect.soft(thread).toBeVisible({ timeout: 30_000 });
      await expect.soft(thread.locator('[data-reply][data-kind="ask"]').first()).toBeVisible({ timeout: 60_000 });
      // Issue #315: no kind chip on Ask entries — the AI avatar says who's speaking.
      await expect.soft(thread.locator('[data-ask-answer] .av.ai').first()).toBeVisible();
      threadId = (await thread.getAttribute("data-thread")) ?? "";
      expect(threadId).toBeTruthy();
      // Issue #293: the question shows as a reviewer comment with the
      // answer as the reply directly under it — no muted heading, no gap.
      const q1 = thread.locator('[data-ask-question]').first();
      await expect.soft(q1).toContainText("What is line folding?", { timeout: 30_000 });
      await expect.soft(q1.locator(".av.you")).toBeVisible();
      // Issue #315: no comment chip, no "Reviewer comment" label — the
      // entries keep accessible names so screen readers still tell them apart.
      await expect.soft(q1).toHaveAttribute("aria-label", "Your question");
      await expect.soft(q1.locator(".kind")).toHaveCount(0);
      await expect.soft(q1).not.toContainText("Reviewer comment");
      const a1 = thread.locator('[data-ask-answer]').first();
      await expect.soft(a1).toBeVisible({ timeout: 30_000 });
      await expect.soft(a1.locator(".av.ai")).toBeVisible();
      await expect.soft(a1).toHaveAttribute("aria-label", "Agent answer");
      await expect.soft(a1.locator(".kind")).toHaveCount(0);
      await expect.soft(a1.locator(".ans-q")).toHaveCount(0);
      // The question never enters the Outbox: stored replies stay ask-only.
      const snapAsk = await threads(s, reviewId);
      const askThread = snapAsk.find((t) => t.id === threadId);
      expect.soft(askThread).toBeTruthy();
      expect.soft(askThread!.replies.map((r) => r.kind)).not.toContain("comment");
      expect.soft(askThread!.post).toBe(false);
      // Exactly one thread for this anchor (flat, never nested boxes).
      await expect.soft(page.locator('#C-problem section.ithread[data-thread] [data-expansion]')).toHaveCount(0);
    });

    await test.step("Explain inside appends a reply in the same thread", async () => {
      const thread = page.locator(`#C-problem section.ithread[data-thread="${threadId}"]`);
      const askBody = thread.locator('[data-reply][data-kind="ask"] .exp-b').first();
      await expect.soft(askBody).not.toBeEmpty({ timeout: 60_000 });
      const word = await askBody.evaluate((el) => (el.textContent ?? "").match(/[A-Za-z]{5,}/)?.[0] ?? "");
      expect(word).not.toBe("");
      await selectText(page, `#C-problem [data-thread="${threadId}"] [data-reply][data-kind="ask"] .exp-b`, word);
      await page.locator('#selbar [data-act="explain"]').click();
      await expect
        .soft.poll(async () => (await threads(s, reviewId)).find((t) => t.id === threadId)?.replies.length ?? 0, {
          timeout: 60_000,
        })
        .toBeGreaterThanOrEqual(2);
      await expect.soft(thread.locator('[data-reply][data-kind="explain"]').first()).toBeVisible({ timeout: 30_000 });
      // Still one thread, now with ask + explain replies (flat).
      const snap1 = await threads(s, reviewId);
      const mine = snap1.find((t) => t.id === threadId);
      expect.soft(mine).toBeTruthy();
      expect.soft(mine!.replies.map((r) => r.kind)).toContain("ask");
      expect.soft(mine!.replies.map((r) => r.kind)).toContain("explain");
      await expect.soft(page.locator(`#C-problem section.ithread[data-thread="${threadId}"]`)).toHaveCount(1);
    });

    await test.step("the source reply links to the new reply and the link scrolls to it", async () => {
      const thread = page.locator(`#C-problem section.ithread[data-thread="${threadId}"]`);
      const link = thread.locator('button.rlink[data-replylink]').first();
      await expect.soft(link).toBeVisible({ timeout: 30_000 });
      const targetId = await link.getAttribute("data-replylink");
      expect(targetId).toBeTruthy();
      await link.click();
      const target = page.locator(`[data-reply="${targetId}"]`);
      await expect.soft(target).toBeVisible({ timeout: 15_000 });
      await expect.soft(target).toHaveClass(/flash/, { timeout: 15_000 });
    });

    await test.step("the single Reply box asks again; follow-ups pair question with answer", async () => {
      const thread = page.locator(`#C-problem section.ithread[data-thread="${threadId}"]`);
      // Only one box — the comment-reply box is gone from agent threads;
      // reviewer comments are written elsewhere (covered by L5's j9).
      await expect.soft(thread.locator("textarea")).toHaveCount(1);
      await thread.locator('textarea[aria-label="Reply"]').fill("Does a cookie header change this?");
      await thread.getByRole("button", { name: "Reply", exact: true }).click();
      await expect
        .soft.poll(async () => (await threads(s, reviewId)).find((t) => t.id === threadId)?.replies.length ?? 0, {
          timeout: 60_000,
        })
        .toBeGreaterThanOrEqual(3);
      await expect.soft(thread.locator('[data-reply][data-kind="ask"]')).toHaveCount(2, { timeout: 60_000 });
      // Issue #293 follow-up: each question is a comment, each answer a reply.
      await expect.soft(thread.locator("[data-ask-question]")).toHaveCount(2, { timeout: 30_000 });
      await expect.soft(thread.locator("[data-ask-answer]")).toHaveCount(2, { timeout: 30_000 });
      await expect.soft(thread.locator("[data-ask-question]").nth(1)).toContainText("Does a cookie header change this?", { timeout: 30_000 });
      await expect.soft(thread.locator("[data-ask-answer] .ans-q")).toHaveCount(0);
      // Explain is avatar-only too (#315 follow-up): no kind chip, no heading.
      await expect.soft(thread.locator('[data-reply][data-kind="explain"] .kind')).toHaveCount(0);
      await expect.soft(thread.locator('[data-reply][data-kind="explain"] .ans-q')).toHaveCount(0);
      await expect.soft(thread.locator('[data-reply][data-kind="explain"]').first()).toHaveAttribute("aria-label", "Agent explanation");
      const order2 = await thread.evaluate((el) =>
        [...el.querySelectorAll("[data-ask-question],[data-ask-answer]")].map((n) =>
          n.getAttribute("data-ask-question") ? `q:${n.getAttribute("data-ask-question")}` : `a:${n.getAttribute("data-ask-answer")}`,
        ),
      );
      expect.soft(order2.length).toBe(4);
      for (let i = 0; i < order2.length; i += 2) {
        expect.soft(order2[i]!.slice(0, 2)).toBe("q:");
        expect.soft(order2[i + 1]!.slice(0, 2)).toBe("a:");
        expect.soft(order2[i]!.slice(2)).toBe(order2[i + 1]!.slice(2));
      }
      const snapFollow = await threads(s, reviewId);
      const followThread = snapFollow.find((t) => t.id === threadId);
      expect.soft(followThread).toBeTruthy();
      expect.soft(followThread!.replies.filter((r) => r.kind === "comment")).toHaveLength(0);
      expect.soft(followThread!.post).toBe(false);
    });

    await test.step("collapse-all turns threads into rows; expanding restores this one", async () => {
      const thread = page.locator(`#C-problem section.ithread[data-thread="${threadId}"]`);
      // #326: the control is an icon button in the review top bar.
      await page.getByRole("button", { name: "Collapse threads" }).click();
      const row = page.locator(`button.spike-row[data-row="${threadId}"]`);
      await expect.soft(row).toBeVisible({ timeout: 15_000 });
      await expect.soft(row).toContainText(/1 reply|2 replies|3 replies/);
      await expect.soft(page.locator(`#C-problem section.ithread[data-thread="${threadId}"]`)).toHaveCount(0);
      await row.click();
      await expect.soft(page.locator(`#C-problem section.ithread[data-thread="${threadId}"]`)).toBeVisible({
        timeout: 15_000,
      });
      await expect.soft(page.locator(`#C-problem [data-thread="${threadId}"] [data-reply]`).first()).toBeVisible();
      void thread;
    });
  });

  test("inline avatars and replies-after-first counts (#331, #315, #457)", async ({ page }) => {
    test.setTimeout(60_000);
    const s = service();
    const reviewId = await createDemoReview(s);
    await page.goto(`${s.origin}/review/${reviewId}?token=${s.token}`);
    await expect(page.locator("#C-problem")).toBeVisible({ timeout: 30_000 });
    await page.setViewportSize({ width: 1440, height: 900 });

    let loneId = "";
    await test.step("a lone reviewer comment shows no chips, no mark, no reply count", async () => {
      // Issue #442: select and click atomically — a late scroll on a
      // slow runner can dismiss the bar between the two.
      await selectAndClick(page, "#C-problem", "obsolete", '[data-act="note"]');
      const composer = page.locator("#C-problem .ithread[data-pending-thread]");
      await expect.soft(composer).toBeVisible({ timeout: 10_000 });
      const loneText =
        "This fold handling reads like a quiet compatibility shim: it keeps every downstream consumer working without knowing the wire format ever allowed a split line, and it does so without changing the order or the duplicates anyone already depends on.";
      await composer.locator("textarea").fill(loneText);
      await composer.getByRole("button", { name: "Save" }).click();
      const lone = page.locator("#C-problem section.ithread[data-thread]", { hasText: loneText.slice(0, 40) });
      await expect.soft(lone).toBeVisible({ timeout: 15_000 });
      loneId = (await lone.getAttribute("data-thread")) ?? "";
      expect(loneId).toBeTruthy();
      const loneReply = lone.locator('[data-reply][data-kind="comment"]').first();
      await expect.soft(loneReply.locator(":scope > .av.you")).toBeVisible();
      await expect.soft(loneReply.locator(".kind")).toHaveCount(0);
      await expect.soft(loneReply.locator(".ans-q")).toHaveCount(0);
      await expect.soft(loneReply).toHaveAttribute("aria-label", "Reviewer comment");
      await expect.soft(loneReply.locator(".outbox-mark")).toHaveCount(0);
      // A lone opening comment shows no reply count.
      await expect.soft(lone.locator("[data-count]")).toHaveCount(0);
      // The comment's first line starts on the avatar's line; later lines
      // stay in the content column (grid, never under the avatar).
      const loneGeo = await firstLineGeometry(loneReply);
      expect(loneGeo).not.toBeNull();
      expect.soft(Math.abs(loneGeo!.dTop)).toBeLessThanOrEqual(6);
      expect.soft(loneGeo!.firstLeft).toBeGreaterThanOrEqual(loneGeo!.avRight - 2);
      expect.soft(loneGeo!.lines).toBeGreaterThan(1);
      expect.soft(Math.abs(loneGeo!.pLeft - loneGeo!.firstLeft), "later lines stay in the content column").toBeLessThanOrEqual(2);
    });

    let commentId = "";
    await test.step("a comment plus one answer shows '1 reply' with a top-aligned avatar", async () => {
      await selectAndClick(page, "#C-problem", "server", '[data-act="note"]');
      const composer2 = page.locator("#C-problem .ithread[data-pending-thread]");
      await expect.soft(composer2).toBeVisible({ timeout: 10_000 });
      const shortText = "A short note on the fold handling.";
      await composer2.locator("textarea").fill(shortText);
      await composer2.getByRole("button", { name: "Save" }).click();
      const comment = page.locator("#C-problem section.ithread[data-thread]", { hasText: shortText });
      await expect.soft(comment).toBeVisible({ timeout: 15_000 });
      commentId = (await comment.getAttribute("data-thread")) ?? "";
      expect(commentId).toBeTruthy();
      await expect.soft(comment.locator("[data-count]")).toHaveCount(0);
      await comment.locator('textarea[aria-label="Reply"]').fill("Does a cookie header change this?");
      await comment.getByRole("button", { name: "Reply", exact: true }).click();
      await expect
        .soft.poll(async () => (await threads(s, reviewId)).find((t) => t.id === commentId)?.replies.length ?? 0, {
          timeout: 60_000,
        })
        .toBe(2);
      await expect.soft(comment.locator("[data-count]")).toHaveText("1 reply");
      const answer = comment.locator("[data-ask-answer]").first();
      await expect.soft(answer.locator(".exp-b")).not.toBeEmpty({ timeout: 60_000 });
      await expect.soft(answer.locator(":scope > .av.ai")).toBeVisible();
      await expect.soft(answer.locator(".kind")).toHaveCount(0);
      await expect.soft(answer.locator(".ans-q")).toHaveCount(0);
      await expect.soft(answer).toHaveAttribute("aria-label", "Agent answer");
      const ansGeo = await firstLineGeometry(answer);
      expect(ansGeo).not.toBeNull();
      expect.soft(Math.abs(ansGeo!.dTop)).toBeLessThanOrEqual(6);
      expect.soft(ansGeo!.firstLeft).toBeGreaterThanOrEqual(ansGeo!.avRight - 2);
      if (ansGeo!.lines > 1) {
        expect.soft(Math.abs(ansGeo!.pLeft - ansGeo!.firstLeft), "later lines stay in the content column").toBeLessThanOrEqual(2);
      }
    });

    await test.step("collapse-all: lone threads show no count pill, the answered one shows '1 reply'", async () => {
      await page.getByRole("button", { name: "Collapse threads" }).click();
      const loneRow = page.locator(`button.spike-row[data-row="${loneId}"]`);
      await expect.soft(loneRow).toBeVisible({ timeout: 15_000 });
      await expect.soft(loneRow.locator(".spike-row-count")).toHaveCount(0);
      await expect.soft(page.locator(`button.spike-row[data-row="${commentId}"]`)).toContainText("1 reply");
    });
  });

  test("reply chrome: controls never overlap, chips never empty, avatars top-aligned (#336, #457)", async ({ page }) => {
    test.setTimeout(60_000);
    const s = service();
    const reviewId = await createDemoReview(s);
    await page.goto(`${s.origin}/review/${reviewId}?token=${s.token}`);
    await expect(page.locator("#C-problem")).toBeVisible({ timeout: 30_000 });
    await page.setViewportSize({ width: 1440, height: 900 });

    let threadId = "";
    await test.step("one thread: a one-line comment, an agent answer, an explain reply", async () => {
      await selectText(page, "#C-problem", "folded");
      await page.locator('#selbar [data-act="note"]').click();
      const composer = page.locator("#C-problem .ithread[data-pending-thread]");
      await expect.soft(composer).toBeVisible({ timeout: 10_000 });
      const humanText = "Fold handling looks right.";
      await composer.locator("textarea").fill(humanText);
      await composer.getByRole("button", { name: "Save" }).click();
      const thread = page.locator("#C-problem section.ithread[data-thread]", { hasText: humanText });
      await expect.soft(thread).toBeVisible({ timeout: 15_000 });
      threadId = (await thread.getAttribute("data-thread")) ?? "";
      expect(threadId).toBeTruthy();
      await thread.locator('textarea[aria-label="Reply"]').fill("Does a cookie header change this?");
      await thread.getByRole("button", { name: "Reply", exact: true }).click();
      await expect
        .soft.poll(async () => (await threads(s, reviewId)).find((t) => t.id === threadId)?.replies.length ?? 0, {
          timeout: 60_000,
        })
        .toBe(2);
      // Explain "Fold" inside the thread appends a prose-first explain reply
      // in the same thread (flat): its recording is deterministic, so the
      // agent-avatar-centring assertion always has an inline case.
      await selectText(page, `#C-problem section.ithread[data-thread="${threadId}"]`, "Fold");
      await page.locator('#selbar [data-act="explain"]').click();
      await expect
        .soft.poll(async () => (await threads(s, reviewId)).find((t) => t.id === threadId)?.replies.length ?? 0, {
          timeout: 60_000,
        })
        .toBe(3);
      const expl = thread.locator('[data-reply][data-kind="explain"]').first();
      await expect.soft(expl.locator(".exp-b")).not.toBeEmpty({ timeout: 60_000 });
      // No citation chip in the thread renders with empty text.
      const chips = thread.locator(".lk[data-refs]");
      const chipCount = await chips.count();
      for (let i = 0; i < chipCount; i++) {
        expect.soft(((await chips.nth(i).textContent()) ?? "").trim()).not.toBe("");
      }
    });

    await test.step("avatars top-align with their first line; the hovered toolbar clears the text", async () => {
      const thread = page.locator(`#C-problem section.ithread[data-thread="${threadId}"]`);
      const human = thread.locator('[data-reply][data-kind="comment"]').first();
      const answer = thread.locator("[data-ask-answer]").first();
      const expl = thread.locator('[data-reply][data-kind="explain"]').first();
      await expect.soft(answer.locator(".exp-b")).not.toBeEmpty({ timeout: 60_000 });
      await thread.evaluate((el) => el.scrollIntoView({ block: "start", inline: "nearest" }));

      const expectFullSecondLine = (
        geo: NonNullable<Awaited<ReturnType<typeof replyChrome>>>,
        what: string,
      ): void => {
        // The float must not reach the second line at all.
        if (geo.lineCount >= 2 && geo.ctl && geo.secondTop !== null) {
          expect.soft(
            geo.ctl.bottom,
            `toolbar stays clear of the second line (${what})`,
          ).toBeLessThanOrEqual(geo.secondTop + 1);
        }
        // So the second line spans nearly the full width. The slack is
        // word-wrap leftover (a long word left ~80px in dark mode);
        // the defect left a toolbar-wide ~250px gap, which this
        // still catches comfortably.
        if (geo.lineCount >= 3) {
          expect.soft(
            geo.secondRight,
            `second line spans full width (${what})`,
          ).toBeGreaterThanOrEqual(geo.replyRight - 128);
        }
      };

      // Issue #457: one shared avatar column — every message's avatar
      // sits at the same x; wrapped lines stay in the content column
      // (never under the avatar); the first line uses the full width
      // (no reserved gap); the bar floats above the first line.
      const expectSharedColumn = (
        geo: NonNullable<Awaited<ReturnType<typeof replyChrome>>>,
        what: string,
      ): void => {
        if (geo.lineCount >= 2 && geo.secondLeft !== null) {
          expect.soft(
            Math.abs(geo.secondLeft - geo.first.left),
            `${what}: wrapped lines start at the content column`,
          ).toBeLessThanOrEqual(4);
          // The regression reserved ~250px beside the first line;
          // word-wrap slack past the second line is far smaller.
          expect.soft(
            geo.first.right,
            `${what}: first line as wide as the second`,
          ).toBeGreaterThanOrEqual(geo.secondRight! - 64);
        }
        if (geo.ctl) {
          expect.soft(
            geo.ctl.bottom,
            `${what}: bar floats above the first line`,
          ).toBeLessThanOrEqual(geo.first.top + 1);
        }
      };

      const humanGeo = await replyChrome(human);
      expect(humanGeo, "human chrome measurable").not.toBeNull();
      expect.soft(humanGeo!.inline, "human comment flows inline").toBe(true);
      // Issue #457: one avatar column — avatar top aligns with the
      // first text line's top (no per-kind centring offsets).
      expect.soft(
        Math.abs(humanGeo!.avTop - humanGeo!.firstTop),
        "human avatar top-aligned",
      ).toBeLessThanOrEqual(3);
      expectSharedColumn(humanGeo!, "human comment");
      const ansGeo = await replyChrome(answer);
      expect(ansGeo, "agent chrome measurable").not.toBeNull();
      if (ansGeo!.inline) {
        expect.soft(
          Math.abs(ansGeo!.avTop - ansGeo!.firstTop),
          "agent avatar top-aligned",
        ).toBeLessThanOrEqual(3);
        expectFullSecondLine(ansGeo!, "agent answer");
      } else {
        // Lists flow in the content column too (grid, never the old
        // float fallback below the avatar).
        expect.soft(
          Math.abs(ansGeo!.avTop - ansGeo!.firstTop),
          "agent avatar top-aligned (list-first)",
        ).toBeLessThanOrEqual(4);
      }
      expectSharedColumn(ansGeo!, "agent answer");
      // Every avatar in the thread shares one gutter column.
      expect.soft(
        Math.abs(humanGeo!.avLeft - ansGeo!.avLeft),
        "avatars share one column",
      ).toBeLessThanOrEqual(1);
      // Hover, then assert the toolbar is revealed before measuring —
      // no fixed sleep (#363 B2).
      await answer.hover();
      await expect.soft(answer.locator(":scope > .ctl")).toBeVisible({ timeout: 10_000 });
      const hovered = await replyChrome(answer);
      expect(hovered?.ctl, "toolbar present").not.toBeNull();
      expect.soft(
        hovered!.ctl!.bottom,
        "hovered bar floats above the first line",
      ).toBeLessThanOrEqual(hovered!.first.top + 1);
      // The explain reply is prose-first by its recording: the agent
      // avatar top-aligns with its first line.
      const explGeo = await replyChrome(expl);
      expect(explGeo, "explain chrome measurable").not.toBeNull();
      expect.soft(explGeo!.inline, "explain reply flows inline").toBe(true);
      expect.soft(
        Math.abs(explGeo!.avTop - explGeo!.firstTop),
        "explain avatar top-aligned",
      ).toBeLessThanOrEqual(3);
      expect.soft(
        Math.abs(explGeo!.avLeft - ansGeo!.avLeft),
        "explain avatar shares the column",
      ).toBeLessThanOrEqual(1);
      expectSharedColumn(explGeo!, "explain reply");
      expectFullSecondLine(explGeo!, "explain reply");
    });
  });

  test("follow-ups stay in one thread across a restart and an access-mode change", async ({ page }) => {
    test.setTimeout(60_000);
    let s = service();
    const reviewId = await createDemoReview(s);
    await page.goto(`${s.origin}/review/${reviewId}?token=${s.token}`);
    await expect(page.locator("#C-problem")).toBeVisible({ timeout: 30_000 });

    const followUp = async (question: string): Promise<void> => {
      const thread = page.locator('#C-problem section.ithread[data-thread]', { hasText: "What is line folding?" }).first();
      const box = thread.getByPlaceholder(/Ask a follow-up/);
      await expect.soft(box).toBeVisible({ timeout: 15_000 });
      const answersBefore = await thread.locator('[data-reply][data-kind="ask"], [data-reply][data-kind="explain"]').count();
      await box.fill(question);
      await thread.getByRole("button", { name: "Reply" }).last().click();
      await expect
        .soft.poll(async () => thread.locator('[data-reply][data-kind="ask"], [data-reply][data-kind="explain"]').count(), { timeout: 60_000 })
        .toBeGreaterThan(answersBefore);
      await expect.soft(thread.locator('[data-reply] .exp-b').last()).not.toBeEmpty({ timeout: 60_000 });
      // Still the same single thread for this conversation.
      await expect.soft(page.locator('#C-problem section.ithread[data-thread]', { hasText: "What is line folding?" })).toHaveCount(1);
    };

    await test.step("Ask starts the thread; a follow-up appends", async () => {
      await selectText(page, "#C-problem", "folded");
      await page.locator('#selbar [data-act="ask"]').click();
      const composer = page.locator("#C-problem .ithread[data-pending-thread]");
      await expect.soft(composer).toBeVisible({ timeout: 10_000 });
      await composer.locator("textarea").fill("What is line folding?");
      await composer.getByRole("button", { name: "Ask" }).click();
      const thread = page.locator('#C-problem section.ithread[data-thread]', { hasText: "What is line folding?" }).first();
      await expect.soft(thread).toBeVisible({ timeout: 30_000 });
      await expect.soft(thread.locator('[data-reply][data-kind="ask"] .exp-b').first()).not.toBeEmpty({ timeout: 60_000 });
      await followUp("Does a cookie header change this?");
    });

    await test.step("restart keeps the thread with both replies, still pinned", async () => {
      await s.stop();
      s = await startService(dataDir, { agent: "replay", label: "l4demo" });
      svc = s;
      await page.goto(`${s.origin}/review/${reviewId}?token=${s.token}`);
      await expect(page.locator("#C-problem")).toBeVisible({ timeout: 60_000 });
      const thread = page.locator('#C-problem section.ithread[data-thread]', { hasText: "What is line folding?" }).first();
      await expect.soft(thread).toBeVisible({ timeout: 30_000 });
      await expect.soft(thread.locator('[data-reply] .exp-b').first()).not.toBeEmpty({ timeout: 30_000 });
      // #204: the thread survives the restart pinned inline, with no
      // pin/unpin control.
      await expect.soft(thread).not.toHaveClass(/floating/);
      await expect.soft(thread.getByRole("button", { name: /Pin into the page|Unpin/ })).toHaveCount(0);
      // Both earlier replies are still in the one thread after the restart.
      await expect.soft(thread.locator('[data-reply][data-kind="ask"], [data-reply][data-kind="explain"]')).toHaveCount(2, { timeout: 30_000 });
      await expect.soft(thread).toContainText("What is line folding?");
      await expect.soft(thread).toContainText("Does a cookie header change this?");
    });

    await test.step("a post-restart follow-up reaches the agent with the earlier replies", async () => {
      await followUp("What about ordering?");
      const thread = page.locator('#C-problem section.ithread[data-thread]', { hasText: "What is line folding?" }).first();
      await expect.soft(thread.locator('[data-reply][data-kind="ask"], [data-reply][data-kind="explain"]')).toHaveCount(3, { timeout: 30_000 });
      const jobsRes = await apiJson(s, "GET", `/api/jobs?review=${reviewId}`);
      const askJobs = ((jobsRes.json as { jobs?: { id: string; kind: string }[] }).jobs ?? []).filter((j) => j.kind === "ask");
      expect(askJobs.length).toBeGreaterThanOrEqual(3);
      const lastAsk = askJobs[askJobs.length - 1]!;
      const promptRes = await apiJson(s, "GET", `/api/jobs/${lastAsk.id}`);
      const promptText = (promptRes.json as { job?: { promptSnapshot?: string } }).job?.promptSnapshot ?? "";
      expect.soft(promptText).toContain("What is line folding?");
      await page.goto(`${s.origin}/review/${reviewId}/debug?token=${s.token}`);
      await expect.soft(page.getByRole("tab", { name: "Jobs" })).toBeVisible({ timeout: 30_000 });
      await expect.soft(page.locator("body")).toContainText(/ask/i, { timeout: 30_000 });
      await page.goto(`${s.origin}/review/${reviewId}?token=${s.token}`);
      await expect.soft(page.locator('#C-problem section.ithread[data-thread]', { hasText: "What is line folding?" }).first()).toBeVisible({ timeout: 60_000 });
    });

    await test.step("turning full access on keeps the thread answering (#160 opt-in)", async () => {
      await page.goto(`${s.origin}/settings?token=${s.token}`);
      await page.getByRole("tab", { name: "Access" }).click();
      await page.getByRole("button", { name: "Turn on full access" }).click();
      await page.getByRole("button", { name: "Confirm full access" }).click();
      await expect.soft(page.locator('[data-testid="access-state"]')).toContainText("Full access is on", { timeout: 15_000 });
      await page.goto(`${s.origin}/review/${reviewId}?token=${s.token}`);
      const thread = page.locator('#C-problem section.ithread[data-thread]', { hasText: "What is line folding?" }).first();
      await expect.soft(thread).toBeVisible({ timeout: 60_000 });
      await followUp("And does the regex stay fast?");
    });
  });

  test("a sent follow-up stays sent across a reload", async ({ page }) => {
    test.setTimeout(60_000);
    const s = service();
    const reviewId = await createDemoReview(s);
    await page.goto(`${s.origin}/review/${reviewId}?token=${s.token}`);
    await expect(page.locator("#C-central")).toBeVisible({ timeout: 30_000 });

    await test.step("ask, clear the box, then ask the recorded follow-up", async () => {
      // Issue #432: the re-recorded central card has no "fast path"
      // text; "spaces and tabs" anchors the thread instead.
      await selectText(page, "#C-central", "spaces and tabs");
      await page.locator('#selbar [data-act="ask"]').click();
      const composer = page.locator("#C-central .ithread[data-pending-thread]");
      await expect.soft(composer).toBeVisible();
      await composer.locator("textarea").fill("Does the fast path still catch a fold that uses a bare LF?");
      await composer.getByRole("button", { name: "Ask" }).click();
      const thread = page.locator('#C-central section.ithread[data-thread]', {
        hasText: "Does the fast path still catch a fold",
      });
      await expect.soft(thread.first()).toBeVisible({ timeout: 30_000 });
      await expect.soft(thread.locator("[data-reply] .exp-b").first()).not.toBeEmpty({ timeout: 30_000 });
      const box = thread.locator('textarea[aria-label="Reply"]');
      await box.fill("never mind");
      await thread.getByRole("button", { name: "Clear" }).click();
      await expect.soft(box).toHaveValue("");
      // Issue #432: ask the recorded two-spaces question. Its answer
      // carries no fused narration, so no repair turn replaces it
      // with the kind fallback (every narrated ask answer is repaired
      // to unfold-scope on replay since #441) — the thread keeps the
      // recorded answer about the double space.
      await box.fill("Is the double space here intended?");
      await thread.getByRole("button", { name: "Reply" }).last().click();
      await expect.soft(box).toHaveValue("", { timeout: 5000 });
      // The Ask question renders as its own reviewer-styled entry (#293),
      // so the follow-up answer is the thread's last reply, not nth(1).
      await expect.soft(thread.locator("[data-reply]").last()).toContainText("two spaces is the contract", { timeout: 30_000 });
      await expect.soft(box).toHaveValue("");
    });

    await test.step("reload keeps the sent follow-up and an empty box", async () => {
      await page.reload();
      await expect.soft(page.locator("#page .doc h1.title")).toContainText("Unfold obsolete", { timeout: 30_000 });
      const again = page.locator('#C-central section.ithread[data-thread]', {
        hasText: "Does the fast path still catch a fold",
      });
      await expect.soft(again.first()).toBeVisible({ timeout: 30_000 });
      await expect.soft(again.locator("[data-reply]").last()).toContainText("two spaces is the contract", { timeout: 30_000 });
      await expect.soft(again.locator('textarea[aria-label="Reply"]')).toHaveValue("");
    });
  });

  test("suggested question and comment: accept, edit and dismiss", async ({ page }) => {
    test.setTimeout(60_000);
    const s = service();
    const reviewId = await createDemoReview(s);
    // Wait until the critics' suggested comments have landed.
    const deadline = Date.now() + 60_000;
    for (;;) {
      const snap = await apiJson(s, "GET", `/api/reviews/${reviewId}`);
      const anns = (snap.json as { annotations?: { replies?: { suggested?: boolean }[] }[] }).annotations ?? [];
      if (anns.some((a) => (a.replies ?? []).some((r) => r.suggested))) break;
      if (Date.now() > deadline) throw new Error("no suggested comment landed");
      await new Promise((r) => setTimeout(r, 500));
    }
    await page.goto(`${s.origin}/review/${reviewId}?token=${s.token}`);
    await expect(page.locator("#C-central")).toBeVisible({ timeout: 30_000 });

    await test.step("a suggested question asks from its follow-up chip", async () => {
      // A follow-up chip in an auto-written go-deeper card, which stays
      // collapsed until opened (#217). Clicking asks it.
      // (Issue #432: g-pattern is the re-recorded guide's first go-deeper card.)
      const flow = page.locator("#C-g-pattern");
      await flow.scrollIntoViewIfNeeded();
      await expect.soft(flow).toHaveClass(/collapsed/, { timeout: 120_000 });
      await flow.getByRole("button", { name: "Expand" }).click();
      const follow = page.locator("#page .follow button").first();
      await expect.soft(follow).toBeVisible({ timeout: 30_000 });
      const label = (await follow.innerText()).trim();
      expect(label).not.toBe("");
      await follow.click();
      // The chip is consumed once asked (interaction-service pattern).
      await expect.soft(page.locator("#page .follow", { hasText: label })).toHaveCount(0, { timeout: 60_000 });
    });

    await test.step("a suggested diff comment asks inside via the Reply chip, then accepts", async () => {
      const snapRes = await apiJson(s, "GET", `/api/reviews/${reviewId}`);
      const sugHit = (
        (snapRes.json as {
          annotations?: {
            id: string;
            anchor?: { host?: { kind: string } };
            replies?: { suggested?: boolean; blocks?: { type: string; text?: string }[] }[];
          }[];
        }).annotations ?? []
      )
        .filter((a) => a.anchor?.host?.kind === "diff-line")
        .flatMap((a) => (a.replies ?? []).map((r) => ({ a, r })))
        .find(({ r }) => r.suggested);
      if (!sugHit) throw new Error("no suggested diff comment found");
      const sugText = (sugHit.r.blocks ?? [])
        .map((b) => (b.type === "paragraph" ? (b.text ?? "") : ""))
        .join(" ")
        .replace(/<[^>]*>/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 40);
      expect(sugText).not.toBe("");
      await page.locator('#right [role="tab"]').getByText("Diff").click();
      const thread = page.locator(`.ithread[data-thread="${sugHit.a.id}"]`).first();
      await expect.soft(thread).toBeVisible({ timeout: 60_000 });
      expect.soft(await thread.textContent()).toContain(sugText.slice(0, 20));
      await expect.soft(thread.locator("textarea")).toHaveCount(0);
      // Issue #301: selecting in the suggestion summons the toolbar and
      // Ask opens the composer inside the thread; the Ask reply lands in
      // the same thread.
      const askWord = sugText.split(/\s+/).find((w) => w.length > 5) ?? sugText.slice(0, 12);
      await selectText(page, `.ithread[data-thread="${sugHit.a.id}"]`, askWord);
      await expect.soft(page.locator("#selbar")).toBeVisible();
      await page.locator('#selbar [data-act="ask"]').click();
      // Issue #364: Ask inside a thread uses the thread's own Reply box —
      // the quote arrives as a removable chip, never a second composer.
      await expect.soft(page.locator('#right .ithread[data-pending-thread]')).toHaveCount(0);
      const chip = thread.locator("[data-quote-chip]");
      await expect.soft(chip).toBeVisible({ timeout: 10_000 });
      await thread.locator('textarea[aria-label="Reply"]').fill("Why this suggestion?");
      await thread.getByRole("button", { name: "Reply", exact: true }).click();
      const askReply = thread.locator('[data-reply][data-kind="ask"]');
      await expect.soft(askReply).toBeVisible({ timeout: 30_000 });
      await expect.soft(askReply.locator(".exp-b")).not.toBeEmpty({ timeout: 60_000 });
      // Accept: mark it for the PR.
      const markBtn = thread.getByRole("button", { name: "Add to Outbox" });
      if ((await markBtn.count()) > 0) {
        await markBtn.click();
        await expect.soft(thread.getByRole("button", { name: /Remove from the Outbox/ })).toBeVisible({ timeout: 10_000 });
      }
      // Edit its draft through the comments API; the Submit tab's
      // compact list renders the draft's first line, so the row shows
      // the edit (drafts are stored server-side).
      const patched = await apiJson(s, "PATCH", `/api/reviews/${reviewId}/comments/${sugHit.a.id}`, {
        draft: "Edited suggestion for the PR.",
      });
      expect(patched.status).toBe(200);
      await page.getByRole("button", { name: "Open the Submit tab" }).click();
      await expect.soft(page.locator("#submit .ob-item", { hasText: "Edited suggestion for the PR." })).toBeVisible({
        timeout: 10_000,
      });
      // Back on the Diff tab: the Submit tab unmounts the diff threads.
      await page.locator('#right [role="tab"]').getByText("Diff").click();
      // Dismiss: delete this suggestion (others may remain); it stays gone.
      await expect.soft(thread).toBeVisible({ timeout: 10_000 });
      const threadId = await thread.getAttribute("data-thread");
      expect(threadId).toBeTruthy();
      await thread.getByRole("button", { name: "Delete thread" }).click();
      await expect.soft(page.locator(`.ithread[data-thread="${threadId}"]`)).toHaveCount(0, { timeout: 10_000 });
      await page.reload();
      await expect.soft(page.locator("#right")).toBeVisible({ timeout: 30_000 });
    });
  });

  test("explain inside guide and diff threads appends in place", async ({ page }) => {
    test.setTimeout(60_000);
    const s = service();
    const reviewId = await createDemoReview(s);
    const deadline = Date.now() + 60_000;
    for (;;) {
      const snap = await apiJson(s, "GET", `/api/reviews/${reviewId}`);
      const anns = (snap.json as { annotations?: { id: string; openQuestion?: unknown; replies?: { suggested?: boolean }[] }[] }).annotations ?? [];
      const ai = anns.find((a) => (a.replies ?? []).some((r) => (r as { suggested?: boolean }).suggested === true));
      const ready = (snap.json as { pages?: { cards?: { id: string }[] }[] }).pages
        ?.find((p) => (p.cards ?? []).some((c) => c.id === "g-pattern"));
      if (ready && ai) break;
      if (Date.now() > deadline) throw new Error("guide/suggestion did not land");
      await new Promise((r) => setTimeout(r, 500));
    }
    await page.goto(`${s.origin}/review/${reviewId}?token=${s.token}`);
    await expect(page.locator("#C-problem")).toBeVisible({ timeout: 30_000 });

    await test.step("guide: explain inside a suggested-question thread appends a reply", async () => {
      // Issue #432: the re-recorded pipeline emits no open-question
      // contributions, so no suggested-question annotation lands. Ask
      // the go-deeper card's first suggested follow-up chip instead —
      // a suggested question on the guide all the same.
      const beforeQ = await threadIds(s, reviewId);
      const flow = page.locator("#C-g-pattern");
      await flow.scrollIntoViewIfNeeded();
      if (await flow.evaluate((el) => el.classList.contains("collapsed"))) {
        await flow.getByRole("button", { name: "Expand" }).click();
      }
      const chip = flow.locator(".follow button").first();
      await expect.soft(chip).toBeVisible({ timeout: 60_000 });
      await chip.click();
      const qid = await waitForNewThread(s, reviewId, beforeQ);
      const thread = page.locator(`section.ithread[data-thread="${qid}"]`);
      await expect.soft(thread).toBeVisible({ timeout: 60_000 });
      // The chip's own answer streams first; selecting mid-stream
      // loses the selection on re-render, so wait for it to land.
      await expect.soft(thread.locator("[data-reply] .exp-b").first()).not.toBeEmpty({ timeout: 60_000 });
      await expect.soft(thread.locator(".working")).toHaveCount(0, { timeout: 60_000 });
      // The chip's question entry carries no comment anchor, so the
      // toolbar does not answer there (like any Ask question entry);
      // explain inside the landed answer instead — its blocks anchor.
      // (Selecting inside an Ask question summons nothing: new issue.)
      const body = thread.locator('[data-reply][data-kind="ask"]').first();
      const word = await body.evaluate((el) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if ((node as Text).parentElement?.closest?.("button, a")) continue;
          const m = (node as Text).data.match(/[A-Za-z]{4,}/);
          if (m) return m[0];
        }
        return "folded";
      });
      await selectText(page, `[data-thread="${qid}"] [data-reply][data-kind="ask"]`, word);
      await page.locator('#selbar [data-act="explain"]').click();
      const repliesOf = async (): Promise<{ kind: string }[]> => {
        const cur = await apiJson(s, "GET", `/api/reviews/${reviewId}`);
        return (((cur.json as { annotations?: { id: string; replies?: { kind: string }[] }[] }).annotations ?? []).find((a) => a.id === qid)?.replies ?? []) as { kind: string }[];
      };
      // No nested box: the same thread gains an Explain reply.
      await expect.soft.poll(async () => (await repliesOf()).length, { timeout: 60_000 }).toBeGreaterThanOrEqual(2);
      expect.soft((await repliesOf()).some((r) => r.kind === "explain")).toBe(true);
      // Still one thread on the page for this anchor (flat, never nested).
      await expect.soft(page.locator(`section.ithread[data-thread="${qid}"]`)).toHaveCount(1);
      await expect.soft(page.locator(`[data-thread="${qid}"] [data-expansion]`)).toHaveCount(0);
      await expect.soft(thread.locator('[data-reply][data-kind="explain"] .exp-b')).not.toBeEmpty({ timeout: 60_000 });
    });

    await test.step("diff: explain inside a suggested thread appends a reply", async () => {
      const snap = await apiJson(s, "GET", `/api/reviews/${reviewId}`);
      const anns = (snap.json as { annotations?: { id: string; replies?: { suggested?: boolean }[] }[] }).annotations ?? [];
      const ai = anns.find((a) => (a.replies ?? []).some((r) => (r as { suggested?: boolean }).suggested === true));
      if (!ai) throw new Error("no suggested comment");
      await page.locator('#right [role="tab"]').getByText("Diff").click();
      const thread = page.locator(`section.ithread[data-thread="${ai.id}"]`).first();
      await expect.soft(thread).toBeVisible({ timeout: 60_000 });
      const body = thread.locator('[data-reply][data-kind="comment"]').first();
      // Suggested comments carry citation links — and the selection
      // toolbar never answers inside a button or link. Pick the first
      // word outside any interactive element instead.
      const word = await body.evaluate((el) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if ((node as Text).parentElement?.closest?.("button, a")) continue;
          const m = (node as Text).data.match(/[A-Za-z]{4,}/);
          if (m) return m[0];
        }
        return "bare";
      });
      await selectText(page, `[data-thread="${ai.id}"] [data-reply][data-kind="comment"]`, word);
      // The guide step explains in its own chip thread now (Issue #432:
      // no openQuestion thread lands), so fire this thread's Explain here.
      await page.locator('#selbar [data-act="explain"]').click();
      const repliesOf = async (): Promise<number> => {
        const cur = await apiJson(s, "GET", `/api/reviews/${reviewId}`);
        const found = ((cur.json as { annotations?: { id: string; replies?: unknown[] }[] }).annotations ?? []).find((a) => a.id === ai.id);
        return found?.replies?.length ?? 0;
      };
      await expect.soft.poll(repliesOf, { timeout: 60_000 }).toBeGreaterThanOrEqual(2);
      const updated = await apiJson(s, "GET", `/api/reviews/${reviewId}`);
      const threadNow = ((updated.json as { annotations?: { id: string; replies?: { kind: string }[] }[] }).annotations ?? []).find((a) => a.id === ai.id)!;
      expect.soft((threadNow.replies ?? []).some((r) => r.kind === "explain")).toBe(true);
      await expect.soft(page.locator(`section.ithread[data-thread="${ai.id}"]`)).toHaveCount(1);
    });
  });

  test("thread polish: margin icon, reverse link, one composer, tombstone delete", async ({ page }) => {
    test.setTimeout(120_000);
    const s = service();
    const reviewId = await createDemoReview(s);
    await page.goto(`${s.origin}/review/${reviewId}?token=${s.token}`);
    await expect(page.locator("#C-problem")).toBeVisible({ timeout: 30_000 });
    await page.setViewportSize({ width: 1440, height: 900 });

    let threadId = "";
    await test.step("Ask starts a thread; Explain inside appends a turn", async () => {
      await selectText(page, "#C-problem", "folded");
      await page.locator('#selbar [data-act="ask"]').click();
      const composer = page.locator("#C-problem .ithread[data-pending-thread]");
      await expect.soft(composer).toBeVisible({ timeout: 10_000 });
      await composer.locator("textarea").fill("What is line folding?");
      await composer.getByRole("button", { name: "Ask" }).click();
      const thread = page.locator("#C-problem section.ithread[data-thread]").first();
      await expect.soft(thread).toBeVisible({ timeout: 30_000 });
      await expect.soft(thread.locator('[data-reply][data-kind="ask"] .exp-b').first()).toBeVisible({ timeout: 60_000 });
      threadId = (await thread.getAttribute("data-thread")) ?? "";
      expect(threadId).toBeTruthy();
      // Pin our thread by ID: closing it unmounts its section, after which
      // `.first()` would resolve to another open thread (e.g. a suggestion).
      const mine = page.locator(`#C-problem section.ithread[data-thread="${threadId}"]`);
      const askBody = mine.locator('[data-reply][data-kind="ask"] .exp-b').first();
      await expect.soft(askBody).not.toBeEmpty({ timeout: 60_000 });
      const word = await askBody.evaluate((el) => (el.textContent ?? "").match(/[A-Za-z]{5,}/)?.[0] ?? "");
      expect(word).not.toBe("");
      await selectText(page, `#C-problem [data-thread="${threadId}"] [data-reply][data-kind="ask"] .exp-b`, word);
      await page.locator('#selbar [data-act="explain"]').click();
      await expect
        .soft.poll(async () => (await threads(s, reviewId)).find((t) => t.id === threadId)?.replies.length ?? 0, {
          timeout: 60_000,
        })
        .toBe(2);
    });

    await test.step("Ask inside uses the Reply-box chip; turns band together", async () => {
      const mine = page.locator(`#C-problem section.ithread[data-thread="${threadId}"]`);
      // (Select fresh words in the explain turn: the ask turn's words now
      // carry the in-thread reply link, and selecting a link hides the bar.)
      const explainBody = mine.locator('[data-reply][data-kind="explain"] .exp-b').first();
      await expect.soft(explainBody).not.toBeEmpty({ timeout: 60_000 });
      const word2 = await explainBody.evaluate((el) => (el.textContent ?? "").match(/[A-Za-z]{5,}/)?.[0] ?? "");
      expect(word2).not.toBe("");
      await selectText(page, `#C-problem [data-thread="${threadId}"] [data-reply][data-kind="explain"] .exp-b`, word2);
      await page.locator('#selbar [data-act="ask"]').click();
      await expect.soft(mine.locator('[data-pending-thread]')).toHaveCount(0);
      const chip = mine.locator('[data-quote-chip]');
      await expect.soft(chip).toBeVisible({ timeout: 10_000 });
      await mine.locator('textarea[aria-label="Reply"]').fill("And then?");
      await mine.getByRole("button", { name: "Reply", exact: true }).click();
      await expect
        .soft.poll(async () => (await threads(s, reviewId)).find((t) => t.id === threadId)?.replies.length ?? 0, {
          timeout: 60_000,
        })
        .toBe(3);
      // Three turns render banded under one thread.
      await expect.soft(mine.locator(':scope > .turn')).toHaveCount(3, { timeout: 30_000 });
    });

    await test.step("the margin pill sits inside the card, reads one count, and reopens a closed thread", async () => {
      const mine = page.locator(`#C-problem section.ithread[data-thread="${threadId}"]`);
      const margin = page.locator(`[data-thr-margin~="${threadId}"]`);
      await expect.soft(margin).toBeVisible({ timeout: 15_000 });
      // Issue #374, one synchronous read (atomic, #363 B1): the pill's
      // box is inside the card's box, its glyph and count boxes never
      // intersect, and no end-of-paragraph marker remains for it.
      const geom = await margin.evaluate((el) => {
        const box = (r: DOMRect): { top: number; left: number; bottom: number; right: number } => ({
          top: r.top,
          left: r.left,
          bottom: r.bottom,
          right: r.right,
        });
        const card = el.closest("section.ui-card");
        const glyph = el.querySelector(":scope > svg.ic");
        const count = el.querySelector(":scope > .tmargin-n");
        const pill = box(el.getBoundingClientRect());
        const brect = (q: string): { top: number; left: number; bottom: number; right: number } | null => {
          const n = q === ".card" ? card : el.querySelector(q);
          return n instanceof Element ? box(n.getBoundingClientRect()) : null;
        };
        const ids = (el.getAttribute("data-thr-margin") ?? "").split(/\s+/).filter(Boolean);
        return {
          pill,
          card: brect(".card"),
          glyph: brect(":scope > svg.ic"),
          count: brect(":scope > .tmargin-n"),
          glyphTag: glyph instanceof Element ? glyph.tagName : null,
          countText: count?.textContent?.trim() ?? null,
          tip: el.getAttribute("data-tip"),
          ids,
          bubbles: card instanceof Element ? card.querySelectorAll(".lk.cm[data-threads]").length : -1,
        };
      });
      expect.soft(geom.card).not.toBeNull();
      expect.soft(geom.glyph).not.toBeNull();
      expect.soft(geom.count).not.toBeNull();
      if (geom.card) {
        expect.soft(geom.pill.left >= geom.card.left, `pill left ${Math.round(geom.pill.left)} inside card ${Math.round(geom.card.left)}`).toBe(true);
        expect.soft(geom.pill.right <= geom.card.right, `pill right ${Math.round(geom.pill.right)} inside card ${Math.round(geom.card.right)}`).toBe(true);
      }
      // Glyph and count sit side by side, never overlapping (#374).
      if (geom.glyph && geom.count) {
        const overlap =
          geom.glyph.left < geom.count.right && geom.count.left < geom.glyph.right && geom.glyph.top < geom.count.bottom && geom.count.top < geom.glyph.bottom;
        expect.soft(overlap, `glyph ${JSON.stringify(geom.glyph)} vs count ${JSON.stringify(geom.count)}`).toBe(false);
      }
      // One count only: tooltip and pill text read the bucket's threads.
      expect.soft(geom.countText).toBe(String(geom.ids.length));
      expect.soft(geom.tip).toBe(geom.ids.length === 1 ? "1 thread" : `${geom.ids.length} threads`);
      // No end-of-paragraph marker survives for a margined paragraph.
      expect.soft(geom.bubbles).toBe(0);
      await mine.locator('button[aria-label="Close"]').click();
      await expect.soft(mine).toBeHidden({ timeout: 15_000 });
      await expect.soft(margin).toBeVisible({ timeout: 15_000 });
      // Like a human: the icon is seen mid-viewport, never half-hidden
      // under the sticky review bar. Click in page context: the data-tip
      // tooltip is pointer-events:none so it never blocks real input,
      // but it trips Playwright's strict hit-target check.
      await margin.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await margin.evaluate((el) => (el as HTMLElement).click());
      // Diagnose at the snapshot level: did the open flag land?
      await expect
        .soft.poll(async () => (await threads(s, reviewId)).find((t) => t.id === threadId)?.open ?? false, {
          timeout: 15_000,
        })
        .toBe(true);
      await expect.soft(mine).toBeVisible({ timeout: 15_000 });
    });

    await test.step("the quote line scrolls to the highlight and flashes it (#457)", async () => {
      const mine = page.locator(`#C-problem section.ithread[data-thread="${threadId}"]`);
      // Issue #457: the whole quote line is the passage link — the
      // per-answer eye button is gone.
      await expect.soft(mine.locator('[data-src-link]')).toHaveCount(0);
      const jump = mine.locator('[data-jump-thread]').first();
      await expect.soft(jump).toBeVisible();
      await jump.click();
      // Agent threads carry no inline highlight of their own, so the link
      // falls back to the margin marker's line and flashes that instead.
      const margin = page.locator(`[data-thr-margin~="${threadId}"]`);
      await expect.soft(margin).toHaveClass(/flash/, { timeout: 15_000 });
    });

    await test.step("a collapsed card shows one pill with the card total (#374)", async () => {
      // Issue #432: the re-recorded pipeline suggests only on diff
      // lines, so the card carries just our thread; add a second note
      // so the collapse aggregates more than one.
      const extra = await apiJson(s, "POST", `/api/reviews/${reviewId}/comments`, {
        anchor: { where: "block", blockId: "problem#b3" },
        quote: "split one header value across lines",
        text: "Second note for the pill total.",
      });
      expect(extra.status).toBe(201);
      const expandedTotal = await page.evaluate(() => {
        const pills = document.querySelectorAll("#C-problem [data-thr-margin]");
        return [...pills].reduce(
          (sum, el) => sum + (el.getAttribute("data-thr-margin") ?? "").split(/\s+/).filter(Boolean).length,
          0,
        );
      });
      expect.soft(expandedTotal).toBeGreaterThan(1);
      await page.locator("#C-problem > .chead").getByRole("button", { name: "Collapse" }).click();
      await expect.soft(page.locator("#C-problem")).toHaveClass(/collapsed/, { timeout: 10_000 });
      const collapsedPills = page.locator("#C-problem [data-thr-margin]");
      await expect.soft(collapsedPills).toHaveCount(1, { timeout: 15_000 });
      await expect.soft(collapsedPills.first()).toHaveAttribute("data-tip", `${expandedTotal} threads`);
      await page.locator("#C-problem > .chead").getByRole("button", { name: "Expand" }).click();
      await expect.soft(page.locator("#C-problem")).not.toHaveClass(/collapsed/, { timeout: 10_000 });
    });

    await test.step("closing and reopening 5 times leaves one highlight, no glyphs, same count (#374, #206)", async () => {
      // A comment thread (inline highlight + margin pill) on #C-problem.
      const snapRes = await apiJson(s, "GET", `/api/reviews/${reviewId}`);
      const snap = snapRes.json as {
        pages?: { id: string; cards: { id: string; blocks: { id: string }[] }[] }[];
      };
      const problem = snap.pages?.find((p) => p.id === "root")?.cards.find((c) => c.id === "problem");
      const firstBlock = problem?.blocks[0]?.id;
      if (!problem || !firstBlock) throw new Error("no problem block");
      const made = await apiJson(s, "POST", `/api/reviews/${reviewId}/comments`, {
        anchor: { where: "block", blockId: `${problem.id}#${firstBlock}` },
        // Plain-text quote that spans no inline markup: one text node,
        // so the pass owes exactly one mark (multi-node quotes wrap one
        // mark per node by design).
        quote: "copies that mapping into its own headers view",
        text: "Idempotence note",
      });
      expect(made.status).toBe(201);
      const noteId = (made.json as { id: string }).id;
      const note = page.locator(`#C-problem section.ithread[data-thread="${noteId}"]`);
      const pill = page.locator(`#C-problem [data-thr-margin~="${noteId}"]`);
      await expect.soft(pill).toBeVisible({ timeout: 15_000 });
      // Guide comments start closed: open through the pill first.
      await pill.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await pill.evaluate((el) => (el as HTMLElement).click());
      await expect.soft(note).toBeVisible({ timeout: 30_000 });
      const countBefore = await pill.evaluate((el) => (el.textContent ?? "").trim());
      for (let i = 0; i < 5; i++) {
        await note.getByRole("button", { name: "Close" }).click();
        await expect.soft(note).toBeHidden({ timeout: 15_000 });
        await pill.evaluate((el) => el.scrollIntoView({ block: "center" }));
        await pill.evaluate((el) => (el as HTMLElement).click());
        await expect.soft(note).toBeVisible({ timeout: 15_000 });
      }
      // One synchronous read (atomic, #363 B1): exactly one highlight
      // for the anchor, zero inline glyphs, and the pill count unchanged.
      const after = await page.evaluate((id: string) => {
        const card = document.querySelector("#C-problem");
        return {
          marks: card?.querySelectorAll(`mark.anc[data-thr="${id}"]:not(.fnote)`).length ?? -1,
          glyphs: card?.querySelectorAll("svg.thg").length ?? -1,
        };
      }, noteId);
      expect.soft(after.marks).toBe(1);
      expect.soft(after.glyphs).toBe(0);
      await expect.soft(pill).toHaveText(countBefore, { timeout: 10_000 });
    });

    await test.step("a decisions paragraph gets the same unclipped margin pill, no bubble (#374)", async () => {
      const snapRes = await apiJson(s, "GET", `/api/reviews/${reviewId}`);
      const snap = snapRes.json as {
        pages?: { id: string; cards: { id: string; blocks: { id: string }[] }[] }[];
      };
      // Issue #432: the re-recorded decisions card is paragraphs and
      // headings (no list blocks), so the margin carrier is its b2
      // paragraph. List-margin rendering is covered by l3's list-mark
      // steps on the seeded loose list and the description list.
      const decisions = snap.pages?.find((p) => p.id === "root")?.cards.find((c) => c.id === "decisions");
      const listBlock = decisions?.blocks.find((b) => b.id === "b2");
      if (!decisions || !listBlock) throw new Error("no decisions b2 block");
      const made = await apiJson(s, "POST", `/api/reviews/${reviewId}/comments`, {
        anchor: { where: "block", blockId: `${decisions.id}#${listBlock.id}` },
        quote: "Replacing each fold with a single space",
        text: "List note",
      });
      expect(made.status).toBe(201);
      const listId = (made.json as { id: string }).id;
      const listPill = page.locator(`#C-decisions [data-thr-margin~="${listId}"]`);
      await expect.soft(listPill).toBeVisible({ timeout: 15_000 });
      await expect.soft(listPill).toHaveAttribute("data-tip", "1 thread");
      const geom = await listPill.evaluate((el) => {
        const box = (r: DOMRect): { top: number; left: number; bottom: number; right: number } => ({
          top: r.top,
          left: r.left,
          bottom: r.bottom,
          right: r.right,
        });
        const card = el.closest("section.ui-card");
        const pill = box(el.getBoundingClientRect());
        const cardBox = card instanceof Element ? box(card.getBoundingClientRect()) : null;
        const glyph = el.querySelector(":scope > svg.ic");
        const count = el.querySelector(":scope > .tmargin-n");
        const glyphBox = glyph instanceof Element ? box(glyph.getBoundingClientRect()) : null;
        const countBox = count instanceof Element ? box(count.getBoundingClientRect()) : null;
        return {
          pill,
          card: cardBox,
          glyph: glyphBox,
          count: countBox,
          bubbles: card instanceof Element ? card.querySelectorAll(".lk.cm[data-threads]").length : -1,
        };
      });
      if (geom.card) {
        expect.soft(geom.pill.left >= geom.card.left, `list pill left ${Math.round(geom.pill.left)} inside card ${Math.round(geom.card.left)}`).toBe(true);
        expect.soft(geom.pill.right <= geom.card.right, `list pill right ${Math.round(geom.pill.right)} inside card ${Math.round(geom.card.right)}`).toBe(true);
      }
      if (geom.glyph && geom.count) {
        const overlap =
          geom.glyph.left < geom.count.right && geom.count.left < geom.glyph.right && geom.glyph.top < geom.count.bottom && geom.count.top < geom.glyph.bottom;
        expect.soft(overlap).toBe(false);
      }
      expect.soft(geom.bubbles).toBe(0);
    });

    await test.step("per-reply Delete tombstones the turn; Undelete restores it", async () => {
      const mine = page.locator(`#C-problem section.ithread[data-thread="${threadId}"]`);
      const beforeDel = await threads(s, reviewId);
      const explainReply = beforeDel.find((t) => t.id === threadId)!.replies.find((r) => r.kind === "explain")!;
      const turns = mine.locator(':scope > .turn');
      await expect.soft(turns).toHaveCount(3, { timeout: 30_000 });
      const second = turns.nth(1);
      // "Delete reply" is the per-reply name (#364: distinct from the
      // thread-level "Delete thread"). No confirm appears. The toolbar
      // reveals on hover only, so re-hover inside the retry: content
      // shifting under a stationary mouse leaves a revealed-then-hidden
      // button failing the click (issue #380).
      const secondDel = second.getByRole("button", { name: "Delete reply" }).first();
      await expect(async () => {
        await second.hover();
        await secondDel.click({ timeout: 2_000 });
      }).toPass({ timeout: 15_000 });
      await expect
        .soft.poll(
          async () =>
            (await threads(s, reviewId)).find((t) => t.id === threadId)?.replies.find((r) => r.id === explainReply.id)
              ?.deletedAt ?? 0,
          { timeout: 30_000 },
        )
        .toBeGreaterThan(0);
      const tomb = mine.locator(`[data-tombstone="${explainReply.id}"]`);
      await expect.soft(tomb).toBeVisible({ timeout: 15_000 });
      await expect.soft(tomb).toContainText(/Reply deleted/);
      // The tombstone survives a reload; Undelete restores the turn exactly.
      await page.reload();
      await expect.soft(page.locator(`section.ithread[data-thread="${threadId}"]`)).toBeVisible({ timeout: 30_000 });
      const tombAfter = page.locator(`[data-tombstone="${explainReply.id}"]`);
      await expect.soft(tombAfter).toBeVisible({ timeout: 15_000 });
      await tombAfter.getByRole("button", { name: "Undelete" }).click();
      await expect
        .soft.poll(
          async () =>
            (await threads(s, reviewId)).find((t) => t.id === threadId)?.replies.find((r) => r.id === explainReply.id)
              ?.deletedAt,
          { timeout: 30_000 },
        )
        .toBeUndefined();
      await expect.soft(page.locator(`[data-reply="${explainReply.id}"]`)).toBeVisible({ timeout: 15_000 });
    });

    await test.step("deleting every remaining live turn deletes the thread itself", async () => {
      const mine = page.locator(`#C-problem section.ithread[data-thread="${threadId}"]`);
      // Settle each delete before the next: clicking again while the
      // tombstone patch is still in flight would wait forever on a
      // button that is about to disappear.
      for (let i = 0; i < 4; i++) {
        const snap = (await threads(s, reviewId)).find((t) => t.id === threadId);
        if (!snap) break; // thread already gone
        const liveIds = snap.replies.filter((r) => !r.deletedAt).map((r) => r.id);
        if (liveIds.length === 0) break;
        const victim = liveIds[0]!;
        // Target the server's victim by id (the DOM can lag the last
        // patch). An ask turn carries a second Delete on its question
        // row: target the answer row's, since #457 keeps hidden bars
        // Playwright-visible (opacity-only, so keyboard focus can reach
        // them) and the question row's would resolve first.
        const turn = mine.locator(`:scope > .turn[data-turn="${victim}"]`);
        await expect(turn).toBeVisible({ timeout: 15_000 });
        // Re-hover inside the retry (same reason as before): a shift
        // under a stationary mouse hides the button again.
        const turnDel = turn
          .locator(':scope > .spike-reply:not(.ask-question)')
          .getByRole("button", { name: "Delete reply" })
          .first();
        await expect(async () => {
          await turn.hover();
          await turnDel.click({ timeout: 2_000 });
        }).toPass({ timeout: 15_000 });
        // Either its tombstone appears, or (last live turn) the thread goes.
        await expect
          .soft.poll(async () => {
            const t = (await threads(s, reviewId)).find((t) => t.id === threadId);
            if (!t) return "gone";
            return t.replies.find((r) => r.id === victim)?.deletedAt ? "tomb" : "live";
          }, { timeout: 30_000 })
          .not.toBe("live");
      }
      await expect
        .soft.poll(async () => (await threads(s, reviewId)).find((t) => t.id === threadId), { timeout: 30_000 })
        .toBeUndefined();
      await expect.soft(page.locator(`section.ithread[data-thread="${threadId}"]`)).toHaveCount(0, { timeout: 30_000 });
    });
  });

  test("reply footer: arrow links with inline code, no label, quote line links the anchor (#381, #457)", async ({ page }) => {
    // The re-recorded answers that carry two follow-ups all open with
    // fused narration, which the repair turn replaces with the
    // single-follow-up fallback on replay — so no live answer can show
    // two chips. Seed the two-chip footer on the fixture's x-seed answer
    // instead (same scene-local tweak as the tour #381 frame), then
    // frame the thread as usual.
    {
      const { DatabaseSync } = await import("node:sqlite");
      const db = new DatabaseSync(path.join(dataDir, "unvibe.db"));
      try {
        const row = db.prepare("SELECT snapshot FROM review_snapshots WHERE review_id = ?").get("l4-explain") as {
          snapshot: string;
        };
        const seeded = JSON.parse(row.snapshot) as {
          annotations: { id: string; replies: { blocks: { type: string; items?: { label: string }[] }[] }[] }[];
        };
        const seededThread = seeded.annotations.find((a) => a.id === "x-seed");
        const fu = seededThread?.replies[0]?.blocks.find((b) => b.type === "follow-up");
        if (!fu?.items?.length) throw new Error("seeded x-seed has no follow-up to extend");
        const short = { ...fu.items[0]! };
        fu.items[0]!.label =
          "Does `http.client` keep the line ending when a folded line ends in a bare `\\n`, " +
          "and would `_normalize_header_value` leave that value untouched?";
        fu.items!.push(short);
        db.prepare("UPDATE review_snapshots SET snapshot = ?, updated_at = ? WHERE review_id = ?").run(
          JSON.stringify(seeded),
          Date.now(),
          "l4-explain",
        );
      } finally {
        db.close();
      }
    }
    await openReview(page, "l4-explain");
    const mine = page.locator('section.ithread[data-thread="x-seed"]');
    await expect(mine).toBeVisible({ timeout: 30_000 });
    const footer = mine.locator(".follow").first();
    await expect(footer).toBeVisible({ timeout: 15_000 });

    await test.step("follow-ups render as arrow links with inline code, and no label", async () => {
      // Issue #457: thread follow-ups are plain arrow links after the
      // answer (indented to the text column), not dashed chips — but
      // the same buttons with the same inline-code labels.
      const chips = footer.locator("button");
      await expect.soft(chips).toHaveCount(2);
      const long = chips.filter({ hasText: "leave that value untouched" });
      await expect.soft(long.locator("code").first()).toContainText("http.client");
      for (const chip of await chips.all()) {
        expect.soft((await chip.innerText()).includes("`")).toBe(false);
      }
      await expect.soft(footer).not.toContainText("Follow up:");
      const arrow = await long.evaluate((el) => getComputedStyle(el, "::before").content);
      expect.soft(arrow).toContain("→");
    });

    await test.step("clicking a follow-up asks it in the same thread", async () => {
      const s = service();
      const before = (await threads(s, "l4-explain")).find((t) => t.id === "x-seed")?.replies.length ?? 0;
      await footer.locator("button").first().click();
      await expect
        .soft.poll(async () => (await threads(s, "l4-explain")).find((t) => t.id === "x-seed")?.replies.length ?? 0, {
          timeout: 90_000,
        })
        .toBeGreaterThan(before);
      await expect.soft(mine.locator("[data-reply] .exp-b").last()).not.toBeEmpty({ timeout: 60_000 });
    });

    await test.step("the quote line links the passage (no per-answer eye button)", async () => {
      // Issue #457: the whole quote line is the passage link; each
      // answer carries no reverse-link button of its own.
      await expect.soft(mine.locator("[data-src-link]")).toHaveCount(0);
      const rev = mine.getByRole("button", { name: "Show in guide" }).first();
      await expect.soft(rev).toBeVisible();
      await expect.soft(rev).toHaveAttribute("data-jump-thread", /.+/);
    });
  });

  test("ask thread declutter: quote line, hover bar, arrow follow-ups (#457)", async ({ page }) => {
    test.setTimeout(300_000);
    // The seeded x-seed answer carries a follow-up block, so one thread
    // covers every clause. It runs on its own seeded review
    // (l4-declutter): the #381 test edits l4-explain's stored x-seed
    // and appends a turn to it, and the service caches loaded
    // snapshots, so sharing that thread made each test's geometry
    // depend on which one ran first. Geometry asserts need a pinned
    // column: the viewport alone stopped fixing it when #479 made the
    // source pane half the window by default (at 1440 the guide went
    // from 829px to 717px, so the long question in the #465 step below
    // wrapped with a short last line and its setup assert failed #488).
    // Pin the source pane to 605px — the pre-#479 default at 1440 — via
    // the stored width, so the column the asserts were written for is
    // the column they measure, whatever the default split becomes.
    await page.setViewportSize({ width: 1440, height: 900 });
    await openReview(page, "l4-declutter");
    await page.evaluate(() => localStorage.setItem("unvibe.paneWidth.v2", "605"));
    await page.reload();
    await expect(page.locator("#C-central")).toBeVisible({ timeout: 30_000 });
    const mine = page.locator('section.ithread[data-thread="x-seed"]');
    await expect(mine).toBeVisible({ timeout: 30_000 });
    const firstAnswer = mine.locator('[data-kind="ask"], [data-kind="explain"]').first();
    await expect(firstAnswer.locator(".exp-b")).not.toBeEmpty({ timeout: 60_000 });

    await test.step("no eye button; the quote line is the passage link", async () => {
      await expect.soft(mine.locator("[data-src-link]")).toHaveCount(0);
      const jump = mine.getByRole("button", { name: "Show in guide" });
      await expect.soft(jump).toBeVisible();
      await expect.soft(jump).toHaveAttribute("data-tip", "Show in guide");
      await expect.soft(jump).toContainText("On “");
    });

    await test.step("clicking the quote line reveals and flashes the passage", async () => {
      await mine.getByRole("button", { name: "Show in guide" }).click();
      const flash = page.locator("mark.anc.flash, [data-thr-margin].flash").first();
      await expect.soft(flash).toBeVisible({ timeout: 15_000 });
    });

    await test.step("Enter on the quote line reveals the passage too", async () => {
      // Wait out the click's flash first (a poll, never a sleep), so the
      // flash below can only come from the keyboard activation.
      await expect
        .poll(async () => page.locator("mark.anc.flash, [data-thr-margin].flash").count(), { timeout: 10_000 })
        .toBe(0);
      const jump = mine.getByRole("button", { name: "Show in guide" });
      await jump.focus();
      await page.keyboard.press("Enter");
      const flash = page.locator("mark.anc.flash, [data-thr-margin].flash").first();
      await expect.soft(flash).toBeVisible({ timeout: 15_000 });
    });

    await test.step("the bar hides until hover or focus, then shows above the text", async () => {
      const ctl = firstAnswer.locator(":scope > .ctl");
      // Opacity-only hiding (#457): Playwright calls opacity 0 visible,
      // so read the computed opacity (a poll, never a sleep).
      const opacity = (): Promise<string> => ctl.evaluate((el) => getComputedStyle(el).opacity);
      await page.mouse.move(0, 0);
      await expect.soft.poll(opacity, { timeout: 10_000 }).toBe("0");
      await firstAnswer.hover();
      await expect.soft.poll(opacity, { timeout: 10_000 }).toBe("1");
      // One synchronous read: the bar floats above the first line in
      // the inter-message gap, so the first line uses the full width.
      const geo = await replyChrome(firstAnswer);
      expect(geo, "answer chrome measurable").not.toBeNull();
      expect(geo?.ctl, "toolbar present").not.toBeNull();
      expect.soft(geo!.ctl!.bottom, "bar floats above the first line").toBeLessThanOrEqual(geo!.first.top + 1);
      if (geo!.lineCount >= 2 && geo!.secondRight !== null) {
        expect.soft(geo!.first.right, "first line as wide as the second").toBeGreaterThanOrEqual(geo!.secondRight - 64);
      }
      // The first turn's bar floats in the divider gap, left of the
      // header's icon buttons: the two never overlap, so every header
      // button and every bar button hit-tests to itself while the bar
      // shows (a covered copy/slower button made older journeys burn
      // their whole timeout on an intercepted click).
      const hits = await page.evaluate(() => {
        const sec = 'section.ithread[data-thread="x-seed"]';
        const bar = document.querySelector(`${sec} > .turn > .spike-reply > .ctl`);
        const head = [...document.querySelectorAll(`${sec} .thr-head .ib`)];
        if (!(bar instanceof HTMLElement) || head.length === 0) return null;
        const bb = bar.getBoundingClientRect();
        const centreHits = (el: Element): boolean => {
          const r = el.getBoundingClientRect();
          const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return top !== null && (top === el || el.contains(top));
        };
        return {
          shown: getComputedStyle(bar).opacity === "1",
          overlap: head.some((el) => {
            const r = el.getBoundingClientRect();
            return bb.left < r.right && r.left < bb.right && bb.top < r.bottom && r.top < bb.bottom;
          }),
          headOk: head.every(centreHits),
          barOk: [...bar.querySelectorAll("button")].every(centreHits),
        };
      });
      expect(hits).not.toBeNull();
      expect.soft(hits!.shown, "bar shown while measuring").toBe(true);
      expect.soft(hits!.overlap, "bar clears the header buttons").toBe(false);
      expect.soft(hits!.headOk, "header buttons stay clickable").toBe(true);
      expect.soft(hits!.barOk, "every bar button is clickable").toBe(true);
      // Focus-within reveals it too (keyboard readers; touch taps
      // land on focusable content or pin the bar via tap).
      await page.mouse.move(0, 0);
      await expect.soft.poll(opacity, { timeout: 10_000 }).toBe("0");
      await ctl.locator("button").first().focus();
      await expect.soft.poll(opacity, { timeout: 10_000 }).toBe("1");
    });

    await test.step("no blank band: the first message sits a normal gap under the divider", async () => {
      // Hidden bars reserve nothing. The measure runs divider bottom
      // (the .thd box bottom, divider included) to the first reply's
      // first text line top: normal is ~18px (6px divider margin + 10px
      // reply padding + ~2px text offset), so 22px of slack still
      // catches the old 30–40px reserved band.
      const gap = await mine.evaluate((sec) => {
        const head = sec.querySelector(":scope > .thd");
        const text =
          sec.querySelector(":scope > .turn > .spike-reply > .qband > p") ??
          sec.querySelector(":scope > .turn > .spike-reply > p") ??
          sec.querySelector(":scope > .turn > .spike-reply > .exp-b .blk:first-child > p.prose");
        if (!(head instanceof HTMLElement) || !(text instanceof HTMLElement)) return null;
        const range = document.createRange();
        range.selectNodeContents(text);
        const first = range.getClientRects()[0];
        if (!first) return null;
        return first.top - head.getBoundingClientRect().bottom;
      });
      expect(gap).not.toBeNull();
      expect.soft(gap!, "first message a normal gap under the divider").toBeLessThanOrEqual(22);
    });

    await test.step("each answer has its own bar; follow-ups sit after the answer", async () => {
      const box = mine.getByPlaceholder(/Ask a follow-up/);
      await expect.soft(box).toBeVisible({ timeout: 15_000 });
      await box.fill("Does a cookie header change this?");
      await mine.getByRole("button", { name: "Reply", exact: true }).click();
      await expect
        .soft.poll(async () => mine.locator('[data-kind="ask"], [data-kind="explain"]').count(), { timeout: 90_000 })
        .toBeGreaterThanOrEqual(2);
      await expect.soft(mine.locator("[data-reply] .exp-b").last()).not.toBeEmpty({ timeout: 60_000 });
      // One bar per filled answer, each hidden until revealed; every
      // avatar shares one gutter column.
      const agentReplies = mine.locator('[data-kind="ask"], [data-kind="explain"]');
      await expect
        .soft(mine.locator('[data-kind="ask"] > .ctl, [data-kind="explain"] > .ctl'))
        .toHaveCount(await agentReplies.count(), { timeout: 30_000 });
      const avLefts = await mine.locator(":scope .spike-reply > .av").evaluateAll((els) =>
        els.map((el) => Math.round(el.getBoundingClientRect().left)),
      );
      expect.soft(new Set(avLefts).size, "avatars share one column").toBe(1);
      // Follow-ups come after the answer as links, not dashed chips.
      const footer = mine.locator(".follow").first();
      await expect.soft(footer).toBeVisible({ timeout: 15_000 });
      const answerTop = (await firstAnswer.boundingBox())?.y ?? 0;
      const footTop = (await footer.boundingBox())?.y ?? -1;
      expect.soft(footTop).toBeGreaterThan(answerTop + 20);
      const border = await footer
        .locator("button")
        .first()
        .evaluate((el) => getComputedStyle(el).borderTopStyle);
      expect.soft(border).not.toBe("dashed");
    });

    await test.step("long question: answer tight under it, bar floats in the gap (#465)", async () => {
      // A question that wraps to a full last line. The answer sits tight
      // under the question band (no reserved band, bar hidden), and the
      // bar floats (absolute, no layout space) above the answer's first
      // line, where it may overlap the band's right end while shown.
      const longQ =
        "Does a cookie header change this, and what about every other folded header that passes " +
        "through the same unfolding path in this build? Is that really covered anywhere today?";
      const box = mine.getByPlaceholder(/Ask a follow-up/);
      await expect.soft(box).toBeVisible({ timeout: 15_000 });
      await box.fill(longQ);
      await mine.getByRole("button", { name: "Reply", exact: true }).click();
      const turn = mine.locator(":scope > .turn").last();
      const q = turn.locator("[data-ask-question]");
      const a = turn.locator("[data-ask-answer]");
      await expect.soft(a.locator(".exp-b")).not.toBeEmpty({ timeout: 60_000 });
      await expect.soft(q).toContainText("same unfolding path in this build", { timeout: 30_000 });
      // Bar hidden: question band bottom → answer first text line.
      await page.mouse.move(0, 0);
      await expect
        .poll(() => a.evaluate((ans) => getComputedStyle(ans.querySelector(":scope > .ctl") as HTMLElement).opacity), {
          timeout: 10_000,
        })
        .toBe("0");
      const gapHidden = await a.evaluate((answer) => {
        const band = answer.closest(".turn")?.querySelector(":scope [data-ask-question] .qband");
        const first = answer.querySelector(":scope > .exp-b .blk:first-child > p.prose") ??
          answer.querySelector(":scope > .exp-b .blk:first-child > h3.subhead") ??
          answer.querySelector(":scope > .exp-b .blk:first-child li");
        const bar = answer.querySelector(":scope > .ctl");
        if (!(band instanceof HTMLElement) || !(first instanceof HTMLElement) || !(bar instanceof HTMLElement)) return null;
        const range = document.createRange();
        range.selectNodeContents(first);
        const top = Math.min(...Array.from(range.getClientRects()).map((r) => r.top));
        return { gap: top - band.getBoundingClientRect().bottom, position: getComputedStyle(bar).position };
      });
      expect(gapHidden).not.toBeNull();
      expect.soft(gapHidden!.gap, "answer sits tight under the question (no reserved band)").toBeLessThanOrEqual(12);
      expect.soft(gapHidden!.position, "bar floats, taking no layout space").toBe("absolute");
      await a.hover();
      await expect
        .poll(
          () =>
            a.evaluate((ans) => {
              const c = ans.querySelector(":scope > .ctl");
              return c ? getComputedStyle(c as HTMLElement).opacity : "missing";
            }),
          { timeout: 10_000 },
        )
        .toBe("1");
      // One synchronous read: line boxes come from a Range over the
      // text nodes — never the bubble box.
      const placed = await a.evaluate((answer) => {
        const bar = answer.querySelector(":scope > .ctl");
        if (!(bar instanceof HTMLElement) || getComputedStyle(bar).opacity !== "1") return null;
        const linesOf = (root: Element | null): DOMRect[] => {
          if (!(root instanceof HTMLElement)) return [];
          const range = document.createRange();
          range.selectNodeContents(root);
          const groups: DOMRect[][] = [];
          for (const r of Array.from(range.getClientRects())) {
            const band = groups.find(
              (b) => r.top <= Math.max(...b.map((x) => x.bottom)) - 2 && r.bottom >= Math.min(...b.map((x) => x.top)) + 2,
            );
            if (band) band.push(r as DOMRect);
            else groups.push([r as DOMRect]);
          }
          return groups.map(
            (g) =>
              ({
                top: Math.min(...g.map((r) => r.top)),
                left: Math.min(...g.map((r) => r.left)),
                bottom: Math.max(...g.map((r) => r.bottom)),
                right: Math.max(...g.map((r) => r.right)),
              }) as DOMRect,
          );
        };
        const turnEl = answer.closest(".turn");
        const qLines = linesOf(turnEl?.querySelector(":scope [data-ask-question] .qband > p") ?? null);
        const aSelf = answer.querySelector(":scope > .exp-b .blk:first-child > p.prose") ??
          answer.querySelector(":scope > .exp-b .blk:first-child > h3.subhead") ??
          answer.querySelector(":scope > .exp-b .blk:first-child li");
        const aLines = linesOf(aSelf);
        if (qLines.length === 0 || aLines.length === 0) return null;
        const bb = bar.getBoundingClientRect();
        const qLast = qLines[qLines.length - 1]!;
        return {
          barTop: bb.top,
          barBottom: bb.bottom,
          qCount: qLines.length,
          qFirstRight: qLines[0]!.right,
          qLastRight: qLast.right,
          qLastBottom: qLast.bottom,
          aFirstTop: aLines[0]!.top,
          barButtonsHit: [...bar.querySelectorAll("button")].every((el) => {
            const r = el.getBoundingClientRect();
            const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
            return top !== null && (top === el || el.contains(top));
          }),
        };
      });
      expect(placed).not.toBeNull();
      // The setup itself must be real: the question wraps, and its last
      // line fills the bubble (otherwise the clearance proves nothing).
      expect.soft(placed!.qCount, "question wraps to several lines").toBeGreaterThanOrEqual(2);
      expect.soft(
        placed!.qLastRight,
        "last question line fills the bubble",
      ).toBeGreaterThanOrEqual(placed!.qFirstRight - 64);
      expect.soft(
        placed!.barBottom,
        "bar above the answer's first text line",
      ).toBeLessThanOrEqual(placed!.aFirstTop + 1);
      expect.soft(placed!.barButtonsHit, "every bar button is clickable while shown").toBe(true);
      // Both avatars top-align with their first text line (±4px).
      const qGeo = await replyChrome(q);
      expect(qGeo, "question chrome measurable").not.toBeNull();
      expect.soft(
        Math.abs(qGeo!.avTop - qGeo!.firstTop),
        "question avatar top-aligned",
      ).toBeLessThanOrEqual(4);
      const aGeo = await replyChrome(a);
      expect(aGeo, "answer chrome measurable").not.toBeNull();
      expect.soft(
        Math.abs(aGeo!.avTop - aGeo!.firstTop),
        "answer avatar top-aligned",
      ).toBeLessThanOrEqual(4);
    });
  });
});

// ---------------------------------------------------------------------------
// Slow replay service: writing and recovery steps.
// ---------------------------------------------------------------------------

test.describe("L4 ask writing and recovery (slow replay)", () => {
  let slowDir = "";
  let slow: RunningService | null = null;

  test.beforeAll(async () => {
    slowDir = mkdtempSync(path.join(os.tmpdir(), "unvibe-l4slow-data-"));
    slow = await startService(slowDir, { agent: "replay", extraEnv: SLOW_ENV, label: "l4slow" });
  });
  test.afterAll(async () => {
    await slow?.stop().catch(() => {});
    slow = null;
    rmSync(slowDir, { recursive: true, force: true });
  });

  function service(): RunningService {
    if (!slow) throw new Error("no service");
    return slow;
  }

  test("while writing: no toolbar, no reply box, pinned; then the answer lands", async ({ page }) => {
    test.setTimeout(180_000); // Slow-replay writing-state capture (measured ~34 s).
    const s = service();
    // Ported from the tour's writing-state scene (#203): the slow replay
    // answers after the writing frame, so the writing state is catchable.
    const reviewId = await createDemoReview(s);
    await page.goto(`${s.origin}/review/${reviewId}?token=${s.token}`);
    // Issue #432: explain "message rewrite" on the central card.
    // No explain pattern matches it, so replay answers with the first
    // explain entry (the recorded obs-fold explain) — still a real
    // recording while the writing state is captured.
    await expect(page.locator("#C-central")).toBeVisible({ timeout: 60_000 });
    await selectText(page, "#C-central", "message rewrite");
    await page.locator('#selbar [data-act="explain"]').click();
    const card = page.locator("#C-central [data-thread]").first();
    await test.step("the writing card shows the header and indicator only", async () => {
      await expect.soft(card).toBeVisible({ timeout: 15_000 });
      await expect.soft(card.locator(".working")).toBeVisible({ timeout: 15_000 });
      // While writing: no answer toolbar, no reply box (#203), pinned (#204).
      await expect.soft(card).not.toHaveClass(/floating/);
      await expect.soft(card.locator(".ctl")).toHaveCount(0);
      await expect.soft(card.locator("textarea")).toHaveCount(0);
    });
    await test.step("once the answer arrives, the toolbar and reply box appear", async () => {
      await expect.soft(card.locator("[data-reply]").first()).toBeVisible({ timeout: 120_000 });
      await card.locator("[data-reply]").first().hover();
      await expect.soft(card.locator(".ctl").first()).toBeVisible({ timeout: 120_000 });
      await expect.soft(card.getByPlaceholder(/Ask a follow-up/)).toBeVisible({ timeout: 30_000 });
    });
  });

  test("failed follow-up shows Retry; retry lands a clean answer", async ({ page }) => {
    test.setTimeout(180_000); // Slow-replay refill after kill + restart (measured ~50 s).
    let s = service();
    const reviewId = await createDemoReview(s);
    await page.goto(`${s.origin}/review/${reviewId}?token=${s.token}`);
    await expect(page.locator("#C-problem")).toBeVisible({ timeout: 30_000 });

    await test.step("Ask, then a follow-up killed mid-answer", async () => {
      await selectText(page, "#C-problem", "folded");
      await page.locator('#selbar [data-act="ask"]').click();
      const composer = page.locator("#C-problem .ithread[data-pending-thread]");
      await expect.soft(composer).toBeVisible({ timeout: 10_000 });
      await composer.locator("textarea").fill("What is line folding?");
      await composer.getByRole("button", { name: "Ask" }).click();
      const card = page.locator("#C-problem section.ithread[data-thread]", { hasText: "What is line folding?" }).first();
      await expect.soft(card).toBeVisible({ timeout: 30_000 });
      await expect.soft(card.locator(".exp-b").first()).not.toBeEmpty({ timeout: 60_000 });
      const box = card.getByPlaceholder(/Ask a follow-up/);
      await expect.soft(box).toBeVisible({ timeout: 15_000 });
      await box.fill("Does a cookie header change this?");
      await card.getByRole("button", { name: /ask|send|reply/i }).last().click();
      // Issue #293: questions are separate entries — answers are `ask-answer`.
      // Wait for the follow-up pair to exist, then target the answer paired
      // with its question (stable under load).
      await expect.soft(card.locator("[data-ask-answer]")).toHaveCount(2, { timeout: 30_000 });
      const q2 = card.locator("[data-ask-question]", { hasText: "Does a cookie header change this?" });
      await expect.soft(q2).toBeVisible({ timeout: 30_000 });
      const q2Id = await q2.getAttribute("data-ask-question");
      expect(q2Id).toBeTruthy();
      const second = card.locator(`[data-ask-answer="${q2Id}"]`);
      await expect.soft(second.locator(".working")).toBeVisible({ timeout: 30_000 });
      s.killHard();
      // No fixed sleep (#363 B2): startService resolves on listening; the
      // goto + visible asserts below are the gate.
      s = await startService(slowDir, { agent: "replay", extraEnv: SLOW_ENV, label: "l4slow" });
      slow = s;
    });

    await test.step("after restart the failed turn shows the banner with Retry", async () => {
      await page.goto(`${s.origin}/review/${reviewId}?token=${s.token}`);
      await expect(page.locator("#C-problem")).toBeVisible({ timeout: 60_000 });
      const after = page.locator("#C-problem section.ithread[data-thread]", { hasText: "What is line folding?" }).first();
      await expect.soft(after).toBeVisible({ timeout: 30_000 });
      // Wait for the reply to exist first, then target the answer paired
      // with the follow-up question (stable under load; never an index
      // into a half-rendered list).
      await expect.soft(after.locator("[data-ask-answer]")).toHaveCount(2, { timeout: 30_000 });
      const afterQ = after.locator("[data-ask-question]", { hasText: "Does a cookie header change this?" });
      await expect.soft(afterQ).toBeVisible({ timeout: 30_000 });
      const afterId = await afterQ.getAttribute("data-ask-question");
      expect(afterId).toBeTruthy();
      const failed = after.locator(`[data-ask-answer="${afterId}"]`);
      await expect.soft(failed).toBeVisible({ timeout: 15_000 });
      await expect.soft(failed.getByRole("alert")).toContainText("Couldn't get an answer", { timeout: 30_000 });
      await expect.soft(failed.getByRole("button", { name: "Retry" })).toBeVisible({ timeout: 15_000 });
      await expect.soft(failed.locator(".ctl")).toHaveCount(0);
    });

    await test.step("Retry refills the same turn with a clean answer", async () => {
      const after = page.locator("#C-problem section.ithread[data-thread]", { hasText: "What is line folding?" }).first();
      const afterQ = after.locator("[data-ask-question]", { hasText: "Does a cookie header change this?" });
      const afterId = await afterQ.getAttribute("data-ask-question");
      const failed = after.locator(`[data-ask-answer="${afterId}"]`);
      await failed.getByRole("button", { name: "Retry" }).click();
      // The retried answer lands as blocks with no working marker (#336:
      // the toolbar itself stays hidden until hovered).
      await expect.soft(failed.locator(".exp-b")).not.toBeEmpty({ timeout: 120_000 });
      await expect.soft(failed.locator(".working")).toHaveCount(0, { timeout: 30_000 });
      await expect.soft(after.getByPlaceholder(/Ask a follow-up/)).toBeVisible({ timeout: 30_000 });
      const retried = after.locator(".exp-b").nth(1);
      await expect.soft(retried).not.toBeEmpty({ timeout: 60_000 });
      await expect.soft(retried).not.toContainText('{"contribute"');
      await expect.soft(retried).not.toContainText("ann_");
      await expect.soft(after).not.toContainText("no failed turn");
      // Any toast (e.g. from the retry) carries plain words, never an internal id.
      const toast = page.locator("#toast");
      if ((await toast.count()) > 0) {
        await expect.soft(toast).not.toContainText("ann_");
      }
    });
  });

  test("the follow-up box keeps its input while pending; a typed draft survives failure and retry", async ({ page }) => {
    test.setTimeout(180_000); // Slow-replay refill after kill + restart (measured ~53 s).
    const s = service();
    const reviewId = await createDemoReview(s);
    await page.goto(`${s.origin}/review/${reviewId}?token=${s.token}`);
    await expect(page.locator("#C-problem")).toBeVisible({ timeout: 30_000 });

    await test.step("while the answer fills, the box stays editable with Send disabled", async () => {
      await selectText(page, "#C-problem", "folded");
      await page.locator('#selbar [data-act="ask"]').click();
      const composer = page.locator("#C-problem .ithread[data-pending-thread]");
      await expect.soft(composer).toBeVisible({ timeout: 10_000 });
      await composer.locator("textarea").fill("What is line folding?");
      await composer.getByRole("button", { name: "Ask" }).click();
      const card = page.locator("#C-problem section.ithread[data-thread]", { hasText: "What is line folding?" }).first();
      await expect.soft(card).toBeVisible({ timeout: 30_000 });
      await expect.soft(card.locator(".exp-b").first()).not.toBeEmpty({ timeout: 60_000 });
      const box = card.getByPlaceholder(/Ask a follow-up/);
      await expect.soft(box).toBeVisible({ timeout: 15_000 });
      await box.fill("Does a cookie header change this?");
      await card.getByRole("button", { name: /ask|send|reply/i }).last().click();
      // Issue #293: questions are separate entries — answers are `ask-answer`.
      const pending = card.locator("[data-ask-answer]").nth(1);
      await expect.soft(pending.locator(".working")).toBeVisible({ timeout: 30_000 });
      await expect.soft(pending.locator(".working")).toHaveText("Writing answer");
      const draft = card.getByPlaceholder(/Ask a follow-up/);
      await expect.soft(draft).toBeVisible();
      await draft.fill("What about ordering?");
      await expect.soft(draft).toHaveValue("What about ordering?");
      const send = card.getByRole("button", { name: "Reply" }).last();
      await expect.soft(send).toBeDisabled();
      await expect.soft(send).toHaveAttribute("data-tip", "Wait for the answer");
      // The pending turn has no toolbar of its own.
      await expect.soft(pending.locator(".ctl")).toHaveCount(0);
    });

    await test.step("once the answer lands, the kept draft sends as the next turn", async () => {
      const card = page.locator("#C-problem section.ithread[data-thread]", { hasText: "What is line folding?" }).first();
      const pending = card.locator("[data-ask-answer]").nth(1);
      const send = card.getByRole("button", { name: "Reply" }).last();
      // (#336: landed is the answer's blocks with no working marker —
      // the reply toolbar itself stays hidden until hovered.)
      await expect.soft(pending.locator(".exp-b")).not.toBeEmpty({ timeout: 120_000 });
      await expect.soft(pending.locator(".working")).toHaveCount(0, { timeout: 30_000 });
      await expect.soft(send).toBeEnabled({ timeout: 30_000 });
      await send.click();
      // Issue #293: the follow-up question is its own reviewer entry.
      const third = card.locator("[data-ask-question]").nth(2);
      await expect.soft(third).toContainText("What about ordering?", { timeout: 60_000 });
      await expect.soft(card.locator(".exp-b").nth(2)).not.toBeEmpty({ timeout: 60_000 });
    });
  });

  test("a draft typed while pending survives a failure and its retry", async ({ page }) => {
    test.setTimeout(180_000); // Slow-replay refill after kill + restart (measured ~51 s).
    let s = service();
    const reviewId = await createDemoReview(s);
    await page.goto(`${s.origin}/review/${reviewId}?token=${s.token}`);
    await expect(page.locator("#C-central")).toBeVisible({ timeout: 30_000 });

    await test.step("type the next question while the follow-up fills, then kill mid-flight", async () => {
      // Issue #432: the re-recorded central card has no "fast path"
      // text; "spaces and tabs" anchors the thread instead.
      await selectText(page, "#C-central", "spaces and tabs");
      await page.locator('#selbar [data-act="ask"]').click();
      const composer = page.locator("#C-central .ithread[data-pending-thread]");
      await expect.soft(composer).toBeVisible({ timeout: 10_000 });
      await composer.locator("textarea").fill("Does the fast path still catch a fold?");
      await composer.getByRole("button", { name: "Ask" }).click();
      const card = page.locator("#C-central section.ithread[data-thread]", { hasText: "Does the fast path still catch a fold" }).first();
      await expect.soft(card).toBeVisible({ timeout: 30_000 });
      await expect.soft(card.locator(".exp-b").first()).not.toBeEmpty({ timeout: 60_000 });
      const box = card.getByPlaceholder(/Ask a follow-up/);
      await expect.soft(box).toBeVisible({ timeout: 30_000 });
      await box.fill("And a bare LF?");
      await card.getByRole("button", { name: /ask|send|reply/i }).last().click();
      const pending = card.locator("[data-reply]").last();
      await expect.soft(pending.locator(".working")).toBeVisible({ timeout: 30_000 });
      const draft = card.getByPlaceholder(/Ask a follow-up/);
      await expect.soft(draft).toBeVisible();
      await draft.fill("One more thing about folds?");
      // Issue #444: the draft lives in the browser's localStorage now
      // (keyed by review + thread), never on the server. Kill only once
      // the server-side turn is filling AND the debounced draft has
      // reached localStorage, so the restart reliably marks the turn
      // failed with the draft stored.
      const threadId = await card.getAttribute("data-thread");
      expect(threadId).toBeTruthy();
      const storageKey = `unvibe:draft:${reviewId}:${threadId}:followup`;
      await expect
        .soft.poll(
          async () => {
            const snap = (await apiJson(s, "GET", `/api/reviews/${reviewId}`)).json as {
              annotations?: {
                replies?: { question: string | null; working: string | null }[];
              }[];
            };
            const anns = snap.annotations ?? [];
            const filling = anns
              .flatMap((a) => a.replies ?? [])
              .some((t) => t.question === "And a bare LF?" && t.working !== null);
            const drafted = await page.evaluate((k) => window.localStorage.getItem(k), storageKey);
            return filling && drafted === "One more thing about folds?";
          },
          { timeout: 60_000 },
        )
        .toBe(true);
      // Restart on the SAME port: localStorage is per-origin, and the
      // draft must still be there after the restart (as in production,
      // where the port is stable).
      const oldPort = new URL(s.origin).port;
      s.killHard();
      s = await startService(slowDir, { agent: "replay", extraEnv: SLOW_ENV, label: "l4slow", port: oldPort });
      slow = s;
    });

    await test.step("after restart the failed banner governs; retry keeps the draft", async () => {
      await page.goto(`${s.origin}/review/${reviewId}?token=${s.token}`);
      await expect(page.locator("#C-central")).toBeVisible({ timeout: 60_000 });
      const after = page.locator("#C-central section.ithread[data-thread]", { hasText: "Does the fast path still catch a fold" }).first();
      await expect.soft(after).toBeVisible({ timeout: 30_000 });
      // Failed: the banner with Retry governs, and the box stays hidden.
      const failed = after.locator("[data-reply]").last();
      await expect.soft(failed.getByRole("alert")).toContainText("Couldn't get an answer", { timeout: 30_000 });
      await expect.soft(after.getByPlaceholder(/Ask a follow-up/)).toHaveCount(0);
      // Retry lands the answer; the box comes back with the kept draft.
      // (#336: landed is blocks with no working marker.)
      await failed.getByRole("button", { name: "Retry" }).click();
      await expect.soft(failed.locator(".exp-b")).not.toBeEmpty({ timeout: 120_000 });
      await expect.soft(failed.locator(".working")).toHaveCount(0, { timeout: 30_000 });
      const kept = after.getByPlaceholder(/Ask a follow-up/);
      await expect.soft(kept).toBeVisible({ timeout: 30_000 });
      await expect.soft(kept).toHaveValue("One more thing about folds?", { timeout: 30_000 });
    });
  });

  test("closed mid-answer, failed, reopened: banner and Retry, then a clean answer", async ({ page }) => {
    test.setTimeout(180_000); // Slow-replay refill after kill + restart (measured ~50 s).
    let s = service();
    const reviewId = await createDemoReview(s);
    await page.goto(`${s.origin}/review/${reviewId}?token=${s.token}`);
    await expect(page.locator("#C-problem")).toBeVisible({ timeout: 30_000 });

    let annotationId = "";
    await test.step("Ask, close the thread while its follow-up fills, then kill", async () => {
      await selectText(page, "#C-problem", "folded");
      await page.locator('#selbar [data-act="ask"]').click();
      const composer = page.locator("#C-problem .ithread[data-pending-thread]");
      await expect.soft(composer).toBeVisible({ timeout: 10_000 });
      await composer.locator("textarea").fill("What is line folding?");
      await composer.getByRole("button", { name: "Ask" }).click();
      const card = page.locator("#C-problem section.ithread[data-thread]", { hasText: "What is line folding?" }).first();
      await expect.soft(card).toBeVisible({ timeout: 30_000 });
      await expect.soft(card.locator(".exp-b").first()).not.toBeEmpty({ timeout: 60_000 });
      const snap = (await apiJson(s, "GET", `/api/reviews/${reviewId}`)).json as {
        annotations?: { id: string; replies?: { question: string | null }[] }[];
      };
      annotationId = (snap.annotations ?? []).find((a) => (a.replies ?? [])[0]?.question === "What is line folding?")?.id ?? "";
      expect(annotationId).toBeTruthy();
      const box = card.getByPlaceholder(/Ask a follow-up/);
      await expect.soft(box).toBeVisible({ timeout: 15_000 });
      await box.fill("Does a cookie header change this?");
      await card.getByRole("button", { name: /ask|send|reply/i }).last().click();
      // Issue #293: questions are separate entries — answers are `ask-answer`.
      const pending = card.locator("[data-ask-answer]").nth(1);
      await expect.soft(pending.locator(".working")).toBeVisible({ timeout: 30_000 });
      // Kill only once the server-side turn is filling, so the restart
      // reliably marks it failed.
      await expect
        .soft.poll(
          async () => {
            const cur = (await apiJson(s, "GET", `/api/reviews/${reviewId}`)).json as {
              annotations?: { id: string; replies?: { question: string | null; working: string | null }[] }[];
            };
            const turns = (cur.annotations ?? []).find((a) => a.id === annotationId)?.replies ?? [];
            return turns.some((t) => t.question === "Does a cookie header change this?" && t.working !== null);
          },
          { timeout: 30_000 },
        )
        .toBe(true);
      await card.getByRole("button", { name: "Close" }).click();
      await expect.soft(card).toBeHidden({ timeout: 15_000 });
      s.killHard();
      s = await startService(slowDir, { agent: "replay", extraEnv: SLOW_ENV, label: "l4slow" });
      slow = s;
    });

    await test.step("reopen through the mark: the failed turn shows banner + Retry, then Retry heals", async () => {
      await page.goto(`${s.origin}/review/${reviewId}?token=${s.token}`);
      await expect(page.locator("#C-problem")).toBeVisible({ timeout: 60_000 });
      await page.locator(`mark.anc.exl[data-jump="${annotationId}"]`).first().click();
      const after = page.locator("#C-problem section.ithread[data-thread]", { hasText: "What is line folding?" }).first();
      await expect.soft(after).toBeVisible({ timeout: 30_000 });
      const failed = after.locator("[data-ask-answer]").nth(1);
      await expect.soft(failed.getByRole("alert")).toContainText("Couldn't get an answer", { timeout: 30_000 });
      await expect.soft(after.locator(".working")).toHaveCount(0);
      await expect.soft(failed.getByRole("button", { name: "Retry" })).toBeVisible({ timeout: 15_000 });
      // Retry gives a clean answer: no raw trailing block, no internal ids.
      // (#336: landed is blocks with no working marker, not .ctl visibility.)
      await failed.getByRole("button", { name: "Retry" }).click();
      await expect.soft(failed.locator(".exp-b")).not.toBeEmpty({ timeout: 120_000 });
      await expect.soft(failed.locator(".working")).toHaveCount(0, { timeout: 30_000 });
      const retried = after.locator(".exp-b").nth(1);
      await expect.soft(retried).not.toBeEmpty({ timeout: 60_000 });
      await expect.soft(retried).not.toContainText('{"contribute"');
      await expect.soft(after).not.toContainText("no failed turn");
    });
  });
});

// ---------------------------------------------------------------------------
// Agent:none service: the no-agent state.
// ---------------------------------------------------------------------------

test.describe("L4 no-agent state", () => {
  let dataDir = "";
  let svc: RunningService | null = null;

  test.beforeAll(async () => {
    dataDir = mkdtempSync(path.join(os.tmpdir(), "unvibe-l4none-data-"));
    svc = await startService(dataDir, { agent: "none", label: "l4none" });
  });
  test.afterAll(async () => {
    await svc?.stop().catch(() => {});
    svc = null;
    rmSync(dataDir, { recursive: true, force: true });
  });

  test("agent controls fail visibly, plain controls keep working", async ({ page }) => {
    const s = svc;
    if (!s) throw new Error("no service");
    const created = await apiJson(s, "POST", "/api/reviews", { repoId: "demo" });
    const noneId = (created.json as { review: { id: string } }).review.id;
    await page.goto(`${s.origin}/review/${noneId}?token=${s.token}`);
    await expect(page.locator("#right")).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('#right [role="tab"][aria-selected="true"]')).toContainText("Diff", { timeout: 30_000 });

    await test.step("Explain with no agent fails with the no-agent copy", async () => {
      const hasGuide = (await page.locator("#C-central").count()) > 0;
      if (hasGuide) {
        await selectText(page, "#C-central", "the");
        await page.locator('#selbar [data-act="explain"]').click();
        const exp = page.locator("#C-central section.ithread[data-thread]").first();
        await expect.soft(exp).toBeVisible({ timeout: 15_000 });
        await expect.soft(exp).toContainText(/agent is turned off/i, { timeout: 30_000 });
      } else {
        const cell = page.locator("#right table.diff td.c").first();
        await expect.soft(cell).toBeVisible({ timeout: 30_000 });
        const text = (await cell.innerText()).slice(0, 12) || "test";
        await selectText(page, "#right table.diff", text.slice(0, 6));
        await page.locator('#selbar [data-act="explain"]').click();
        const exp = page.locator("#right [data-thread]").first();
        await expect.soft(exp).toBeVisible({ timeout: 15_000 });
        await expect.soft(exp).toContainText(/agent is turned off/i, { timeout: 30_000 });
      }
    });

    await test.step("plain controls keep working", async () => {
      await page.locator('#right [role="tab"]').getByText("PR description").click();
      await expect.soft(page.locator("#right .desc, #right .dbar").first()).toBeVisible({ timeout: 10_000 });
      await expect.soft(page.locator("#toast")).toBeHidden({ timeout: 3000 }).catch(() => {});
    });
  });
});
