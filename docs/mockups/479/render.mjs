/*global console process document getComputedStyle */
// Render PNGs for docs/mockups/479 (issue #479, even default split).
// Usage: node render.mjs  (run from docs/mockups/479/)
// Offline: file:// with relative assets/ URLs; no request may leave the
// machine. Asserts the app fonts actually load (Inter body + Literata
// serif headings) and fails the render if they don't.
// One Playwright process only — check
// `pgrep -af '[t]est-affected\.mjs|[p]laywright test'` before running;
// if a suite is already running, wait and re-check.
import { chromium } from "playwright";
import { execSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

function gateBusy() {
  try {
    execSync(`pgrep -af '[t]est-affected\\.mjs|[p]laywright test'`, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}
if (gateBusy()) {
  console.error("A Playwright/test-affected process is already running — refusing to run alongside it.");
  process.exit(3);
}

const frames = ["guide", "brief"];
const widths = [1440, 960];

const browser = await chromium.launch();
for (const width of widths) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  for (const f of frames) {
    const file = `${f}-${width}.png`;
    await page.goto(`file://${HERE}/index.html?frame=${f}`, { waitUntil: "networkidle" });
    await page.addStyleTag({ content: "#notes{display:none}" });
    // Font gate (from #475): body in Inter, headings in Literata.
    const fonts = await page.evaluate(async () => {
      await document.fonts.ready;
      return {
        inter: document.fonts.check('16px "Inter Variable"') || document.fonts.check('16px "Inter"'),
        literata:
          document.fonts.check('16px "Literata Variable"') || document.fonts.check('16px "Literata"'),
        h1: (() => {
          const h = document.querySelector("h1.title");
          return h ? getComputedStyle(h).fontFamily : null;
        })(),
      };
    });
    if (!fonts.inter || !fonts.literata) {
      console.error(`FONT ASSERT FAILED @${width} frame=${f}:`, JSON.stringify(fonts));
      process.exitCode = 1;
    }
    // Even-split geometry (#479): guide and source panes are equal
    // (within 2px) at every width, the 6px handle sits exactly
    // between them, and neither pane overflows horizontally.
    const g = await page.evaluate(() => {
      const pageEl = document.querySelector("#page");
      const rightEl = document.querySelector("#right");
      const handle = document.querySelector("#handle");
      const box = (el) => {
        if (!el) return null;
        const b = el.getBoundingClientRect();
        return { left: b.left, right: b.right, width: b.width };
      };
      const guide = box(pageEl);
      const source = box(rightEl);
      const h = box(handle);
      return {
        guide,
        source,
        handle: h,
        diff: guide && source ? Math.abs(guide.width - source.width) : -1,
        guideToHandle: guide && h ? Math.abs(guide.right - h.left) : -1,
        handleToSource: h && source ? Math.abs(h.right - source.left) : -1,
        handleW: h ? h.width : -1,
        pageOverflow: pageEl ? pageEl.scrollWidth - pageEl.clientWidth : -1,
        rightOverflow: rightEl ? rightEl.scrollWidth - rightEl.clientWidth : -1,
      };
    });
    console.log(`geometry @${width} frame=${f}:`, JSON.stringify(g));
    const bad =
      g.diff > 2 ||
      g.guideToHandle > 1 ||
      g.handleToSource > 1 ||
      Math.abs(g.handleW - 6) > 1 ||
      g.pageOverflow > 1 ||
      g.rightOverflow > 1;
    if (bad) {
      console.error(`EVEN-SPLIT GEOMETRY FAIL @${width} frame=${f}`);
      process.exitCode = 1;
    }
    await page.screenshot({ path: file, fullPage: true });
    console.log("wrote", file, JSON.stringify({ inter: fonts.inter, literata: fonts.literata, h1: fonts.h1 }));
  }
  await page.close();
}
await browser.close();
