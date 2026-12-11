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
  for (const state of ["a", "b", "c", "d", "e", "f", "g", "h", "i"]) {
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
    // Journey-style geometry assert (all states, both widths): every
    // PR row's RIGHTMOST control (split button, plain button, reviewed
    // chevron slot, or Building... text) shares one right edge (≤1px).
    // Design brief on (d–g, i): every action row has either the split
    // button or the reserved 24px chevron slot, the split halves are
    // flush (≤1px) with a 23–27px chevron segment, the review tag sits
    // ~6px (4–8px) left of its chevron, and every caret button's right
    // edge equals its row's right edge. Off (a–c, h): no caret or split
    // anywhere. Stack badge and PR badges sit INLINE on the meta line
    // (inside `.cw`, after the #N link) and pairwise never intersect
    // the main slot, chevron slot or title. Branch rows carry no
    // action cell at all.
    // Measured at rest (hover is forced only after this): the tags are
    // verified visible above, and control boxes do not move with
    // hover (only their opacity changes).
    const onState = ["d", "e", "f", "g", "i"].includes(state);
    const g = await page.evaluate(() => {
      const box = (el) => { const b = el.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom }; };
      const rows = [...document.querySelectorAll('[data-testid="pr-block"] .ci')]
        .filter((r) => r.querySelector(":scope > .frow.action-cell"));
      const rightmost = (r) => r.querySelector(".slot-caret") || r.querySelector(".splitbtn")
        || r.querySelector(".slot-main .ui-btn") || r.querySelector(".slot-main .prtag")
        || r.querySelector(".slot-main .hint");
      const rights = rows.map((r) => box(rightmost(r)).r);
      const carets = [...document.querySelectorAll('[data-testid="pr-block"] button[aria-haspopup="menu"]')].map(box);
      const splits = [...document.querySelectorAll('[data-testid="pr-block"] .splitbtn')];
      const splitAdj = splits.map((s) => {
        const m = box(s.querySelector(".splitbtn-main"));
        const c = box(s.querySelector(".splitbtn-caret"));
        return { adj: Math.abs(c.l - m.r), w: c.r - c.l };
      });
      const gaps = rows.flatMap((r) => {
        const tag = r.querySelector(".slot-main .prtag");
        const btn = r.querySelector(".caretbtn");
        return tag && btn ? [box(btn).l - box(tag).r] : [];
      });
      const overlaps = [];
      for (const r of rows) {
        const parts = [
          ["stack", r.querySelector('[data-testid="stack-badge"]')],
          ["pr", r.querySelector('[data-testid="pr-badges"]')],
          ["main", r.querySelector(".slot-main")],
          ["caret-slot", r.querySelector(".slot-caret")],
          ["title", r.querySelector(".cx2")],
        ].filter((p) => p[1]);
        for (let i = 0; i < parts.length; i++)
          for (let j = i + 1; j < parts.length; j++) {
            const a = box(parts[i][1]), b = box(parts[j][1]);
            if (a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b) overlaps.push(`${parts[i][0]}~${parts[j][0]}`);
          }
      }
      const spread = (vs) => (vs.length ? Math.max(...vs) - Math.min(...vs) : 0);
      const branchClean = [...document.querySelectorAll('[data-testid="pr-block"] .cj-branch')]
        .every((cj) => !cj.parentElement.querySelector(":scope > .frow"));
      const allBadges = [...document.querySelectorAll('[data-testid="pr-block"] [data-testid="stack-badge"], [data-testid="pr-block"] [data-testid="pr-badges"]')];
      const badgesInline = allBadges.every((b) => b.closest(".cw") !== null);
      return {
        badgesInline: badgesInline ? 1 : 0,
        rows: rows.length,
        splitRows: splits.length,
        caretSlotRows: rows.filter((r) => r.querySelector(".slot-caret")).length,
        rightSpread: spread(rights),
        caretCount: carets.length,
        caretRightSpread: spread(carets.map((b) => b.r)),
        splitAdjMax: splitAdj.length ? Math.max(...splitAdj.map((s) => s.adj)) : 0,
        caretHalfWMin: splitAdj.length ? Math.min(...splitAdj.map((s) => s.w)) : 0,
        caretHalfWMax: splitAdj.length ? Math.max(...splitAdj.map((s) => s.w)) : 0,
        reviewCaretGapMin: gaps.length ? Math.min(...gaps) : 0,
        reviewCaretGapMax: gaps.length ? Math.max(...gaps) : 0,
        overlaps,
        branchRowsClean: branchClean,
      };
    });
    console.log(`geometry ${state}-${width}:`, JSON.stringify(g));
    const bad = g.rightSpread > 1 || g.overlaps.length > 0
      || (onState ? g.splitRows + g.caretSlotRows !== g.rows : g.splitRows + g.caretSlotRows !== 0)
      || (g.reviewCaretGapMax > 8 || (g.reviewCaretGapMax > 0 && g.reviewCaretGapMin < 4))
      || g.splitAdjMax > 1
      || (g.splitRows > 0 && (g.caretHalfWMin < 23 || g.caretHalfWMax > 27))
      || (g.caretCount > 0 && g.caretRightSpread > 1) || !g.branchRowsClean || !g.badgesInline;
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
      // Wait for the reveal transition to settle (opacity exactly 1 on
      // every hover-revealed control in the hovered row) — never
      // screenshot a caught-mid-transition frame.
      await page.waitForFunction(() =>
        [...document.querySelectorAll('[data-hover="1"] .uic-idlehold')]
          .every((el) => getComputedStyle(el).opacity === "1"), null, { timeout: 5000 })
        .catch(() => {});
    }
    await page.screenshot({ path: `${state}-${width}.png`, fullPage: true });
    console.log("wrote", `${state}-${width}.png`);
  }
  await page.close();
}
await browser.close();
