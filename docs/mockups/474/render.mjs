/*global console process */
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
  for (const state of ["a", "b", "c", "d", "e", "f", "g"]) {
    await page.goto(`file://${process.cwd()}/index.html?state=${state}`, { waitUntil: "networkidle" });
    await page.addStyleTag({ content: "h1.spec,#mocknotes{display:none}" });
    // The start page scrolls inside main.col (the document itself fits
    // the viewport), so a fullPage capture would only see the viewport.
    // Unwrap the inner scroll container for the shot only: the watermark
    // is position:fixed (unaffected) and the centered 760px column does
    // not rewrap from the freed scrollbar gutter.
    await page.addStyleTag({ content: "main.col{overflow:visible !important;} .app.start{height:auto !important;}" });
    await assertFonts(page, `${state}-${width}`);
    await page.waitForTimeout(500);
    // Journey-style geometry (960px, split states): the split must stay
    // tight in the row's right action cell — caret right edge within the
    // cell, title box not intersecting the caret box. Logged for the report.
    if (["d", "e", "f", "g"].includes(state) && width === 960) {
      const g = await page.evaluate(() => {
        const row = document.querySelector('[data-hover="1"]');
        const cell = row.querySelector(":scope > .frow");
        const btns = [...cell.querySelectorAll('button[aria-haspopup="menu"]')];
        const title = row.querySelector(".cx2");
        const r = (el) => { const b = el.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) }; };
        const cb = r(cell), tb = r(title), caret = r(btns[btns.length - 1]);
        return { cellRight: cb.x + cb.w, caretRight: caret.x + caret.w,
          caretWithinCell: caret.x + caret.w <= cb.x + cb.w,
          titleIntersectsCaret: !(tb.x + tb.w <= caret.x || caret.x + caret.w <= tb.x || tb.y + tb.h <= caret.y || caret.y + caret.h <= tb.y) };
      });
      console.log(`geometry ${state}-${width}:`, JSON.stringify(g));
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
