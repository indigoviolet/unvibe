/*global console process document getComputedStyle */
// Render PNGs for docs/mockups/474 (issue #474, Build guide action).
// Usage: node render.mjs  (run from docs/mockups/474/)
// Source: the built mock app must be serving at http://127.0.0.1:5948/
// (VITE_MOCK=1 vite build + vite preview). No gate may be running:
// refuses when a real Playwright run is up (the 466 pattern, which does
// not false-positive on watcher loops).
//
// Captures reference screenshots of the REAL start page first (saved to
// the test-results dir, not committed), then the three mockup states.
// Hover targets are the rows tagged data-hover="1" by the inline script,
// exercising the real :hover reveal (no force-show class).
import { chromium } from "playwright";
import { execSync } from "node:child_process";

function gateBusy() {
  try {
    execSync(`pgrep -f "node .*/\\.bin/[p]laywright"`, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}
if (gateBusy()) {
  console.error("A Playwright process is already running (likely a gate) — refusing to run alongside it.");
  process.exit(3);
}

const RESULTS = "/home/venky/dev/unvibe/test-results/474-mockup";

const browser = await chromium.launch();
// The built bundle's families (see --sans/--serif/--mono in the copied
// CSS): "Inter"/"Literata" alone would test system fonts, not the app.
async function assertFonts(page, where) {
  await page.evaluate(() => document.fonts.ready);
  const got = await page.evaluate(() => ({
    inter: document.fonts.check('16px "Inter Variable"'),
    literata: document.fonts.check('600 24px "Literata Variable"'),
    mono: document.fonts.check('12px "JetBrains Mono Variable"'),
  }));
  console.log(where, "fonts:", JSON.stringify(got));
  if (!got.inter || !got.literata || !got.mono) {
    console.error(`FONTS NOT LOADED in ${where} — refusing to screenshot`);
    process.exit(4);
  }
}
// Reference: the real built start page, screenshotted in the same run so
// relative-time strings ("10m ago") match the mockup shots below.
for (const width of [1440, 960]) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  await page.goto("http://127.0.0.1:5948/", { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "Reviews" }).waitFor({ timeout: 30000 });
  await page.getByText("Requested of you", { exact: true }).waitFor({ timeout: 30000 });
  await assertFonts(page, `ref-${width}`);
  await page.addStyleTag({ content: "main.col{overflow:visible !important;} .app.start{height:auto !important;}" });
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${RESULTS}/ref-${width}.png`, fullPage: true });
  console.log("wrote", `${RESULTS}/ref-${width}.png`);
  await page.close();
}
// Mockup states.
for (const width of [1440, 960]) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  for (const state of ["a", "b", "c", "d", "e", "f", "g", "h"]) {
    await page.goto(`file://${process.cwd()}/index.html?state=${state}`, { waitUntil: "networkidle" });
    await page.addStyleTag({ content: "h1.spec,#mocknotes{display:none}" });
    // The start page scrolls inside main.col (the document itself fits
    // the viewport), so a fullPage capture would only see the viewport.
    // Unwrap the inner scroll container for the shot only: the watermark
    // is position:fixed (unaffected) and the centered 760px column does
    // not rewrap from the freed scrollbar gutter.
    await page.addStyleTag({ content: "main.col{overflow:visible !important;} .app.start{height:auto !important;}" });
    await assertFonts(page, `${state}-${width}`);
    // Rest-state visibility: the review tag is ALWAYS visible, never
    // inside the hover reveal. Checked BEFORE any hover is forced:
    // every tag's computed visibility must be visible with opacity 1.
    const rest = await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid="pr-block"] .slot-main .prtag')].map((el) => {
        const cs = getComputedStyle(el);
        return { visibility: cs.visibility, opacity: cs.opacity };
      }));
    console.log(`rest ${state}-${width}:`, JSON.stringify(rest));
    if (rest.some((t) => t.visibility !== "visible" || t.opacity !== "1")) {
      console.error(`REST VISIBILITY FAIL in ${state}-${width}`);
      process.exit(6);
    }
    await page.waitForTimeout(500);
    // Journey-style geometry assert (all states, both widths): every PR
    // row's action cell has fixed [badge][main][caret] columns, so every
    // review tag and every Build guide label right edge is equal (≤1px).
    // Design brief on (d–g): every action row reserves the caret slot,
    // so every slot's edges are equal and every present caret button's
    // right edge is equal. Off (a–c): no caret exists anywhere, so no
    // slot — the cell matches the real app exactly. Branch rows carry
    // no action cell at all. Measured at rest (hover is forced only
    // after this): the tags are verified visible above, and caret boxes
    // do not move with hover (only their opacity changes).
    const onState = ["d", "e", "f", "g"].includes(state);
    const g = await page.evaluate((on) => {
      const box = (el) => { const b = el.getBoundingClientRect(); return { l: b.left, r: b.right }; };
      const rows = [...document.querySelectorAll('[data-testid="pr-block"] .ci')]
        .filter((r) => r.querySelector(":scope > .frow.action-cell"));
      const slots = rows.map((r) => r.querySelector(".slot-caret")).filter(Boolean);
      const mains = rows.flatMap((r) =>
        [...r.querySelectorAll(".slot-main .prtag, .slot-main .ui-btn")].map(box));
      const carets = [...document.querySelectorAll('[data-testid="pr-block"] button[aria-haspopup="menu"]')].map(box);
      const spread = (bs, f) => { const v = bs.map(f); return Math.max(...v) - Math.min(...v); };
      const branchClean = [...document.querySelectorAll('[data-testid="pr-block"] .cj-branch')]
        .every((cj) => !cj.parentElement.querySelector(":scope > .frow"));
      return {
        rows: rows.length,
        slotRows: slots.length,
        slotsExpected: on ? rows.length : 0,
        mainRightSpread: spread(mains, (b) => b.r),
        slotLeftSpread: slots.length ? spread(slots.map(box), (b) => b.l) : 0,
        slotRightSpread: slots.length ? spread(slots.map(box), (b) => b.r) : 0,
        caretCount: carets.length,
        caretRightSpread: carets.length ? spread(carets, (b) => b.r) : 0,
        branchRowsClean: branchClean,
      };
    }, onState);
    console.log(`geometry ${state}-${width}:`, JSON.stringify(g));
    const bad = g.mainRightSpread > 1 || g.slotLeftSpread > 1 || g.slotRightSpread > 1
      || g.slotRows !== g.slotsExpected
      || (g.caretCount > 0 && g.caretRightSpread > 1) || !g.branchRowsClean;
    if (bad) {
      console.error(`GEOMETRY FAIL in ${state}-${width}`);
      process.exit(5);
    }
    // Real :hover via CDP forced pseudo-state (no mouse movement, no
    // scrolling): the :hover rules match exactly as with a pointer, but
    // the inner scroll container keeps scrollTop 0 so the full-page
    // capture includes the header and Reviews.
    const hover = page.locator('[data-hover="1"]');
    if ((await hover.count()) > 0) {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("DOM.enable");
      await cdp.send("CSS.enable");
      const { root } = await cdp.send("DOM.getDocument", { depth: -1 });
      const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: '[data-hover="1"]' });
      await cdp.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["hover"] });
      await page.waitForTimeout(400);
    }
    await page.screenshot({ path: `${state}-${width}.png`, fullPage: true });
    console.log("wrote", `${state}-${width}.png`);
  }
  await page.close();
}
await browser.close();
