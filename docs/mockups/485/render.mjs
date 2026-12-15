/*global console process document getComputedStyle */
// Render PNGs for docs/mockups/485 (issue #485, Reviews heading bulk remove).
// Usage: node render.mjs  (run from docs/mockups/485/)
// Offline: file:// with relative assets/ URLs; no request may leave the
// machine. Asserts the app fonts actually load (Inter body + Literata
// serif headings) and fails the render if they don't.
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

const frames = ["rest", "confirm", "merged-only", "closed-only", "hidden", "long"];
const widths = [1440, 960];

const browser = await chromium.launch();
for (const width of widths) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  for (const f of frames) {
    const file = `${f}-${width}.png`;
    await page.goto(`file://${HERE}/index.html?frame=${f}`, { waitUntil: "networkidle" });
    await page.addStyleTag({ content: "#notes{display:none}" });
    const fonts = await page.evaluate(async () => {
      await document.fonts.ready;
      return {
        inter: document.fonts.check('16px "Inter Variable"') || document.fonts.check('16px "Inter"'),
        literata:
          document.fonts.check('16px "Literata Variable"') || document.fonts.check('16px "Literata"'),
      };
    });
    if (!fonts.inter || !fonts.literata) {
      console.error(`FONT ASSERT FAILED @${width} frame=${f}:`, JSON.stringify(fonts));
      process.exitCode = 1;
    }
    // Geometry (#485, becomes journey assertions): the heading action
    // sits flush right on the Reviews heading row, its vertical centre
    // lines up with the heading text, it does not overlap the heading,
    // and nothing in the app overflows horizontally. The hidden frame
    // has no action at all.
    const g = await page.evaluate(() => {
      const head = document.querySelector(".reviews-head");
      const h1 = head?.querySelector('[data-testid="reviews-heading"]');
      const uic = head?.querySelector('[data-testid="bulk-remove"]');
      const btn = uic?.querySelector(".ui-btn");
      const pill = uic?.querySelector(".uic-pill");
      const doc = document.querySelector(".doc");
      const box = (el) => {
        if (!el) return null;
        const b = el.getBoundingClientRect();
        return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height, cy: b.top + b.height / 2 };
      };
      const hb = box(head), tb = box(h1), bb = box(btn), pb = box(pill), db = box(doc);
      // The heading TEXT rect, not the h1 flex box (the box spans the
      // empty flex space up to the tools; the open pill legitimately
      // covers that empty space, never the word "Reviews").
      const textRect = (() => {
        if (!h1?.firstChild) return null;
        const r = document.createRange();
        r.selectNodeContents(h1);
        const b = r.getBoundingClientRect();
        return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, cy: b.top + b.height / 2 };
      })();
      const actionBox = pb ?? bb;
      return {
        head: hb, title: tb, text: textRect, button: bb, pill: pb, doc: db,
        flushRight: hb && actionBox ? Math.abs(hb.right - actionBox.right) : -1,
        centreDelta: textRect && actionBox ? Math.abs(textRect.cy - actionBox.cy) : -1,
        overlapsTitle: textRect && actionBox ? actionBox.left < textRect.right - 1 && actionBox.right > textRect.left : null,
        docOverflow: doc ? doc.scrollWidth - doc.clientWidth : -1,
        pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    console.log(`geometry @${width} frame=${f}:`, JSON.stringify(g));
    const bad =
      g.pageOverflow > 1 ||
      g.docOverflow > 1 ||
      (f !== "hidden" &&
        (g.flushRight > 1 || g.centreDelta > 2 || g.overlapsTitle !== false)) ||
      (f === "hidden" && g.button !== null);
    if (bad) {
      console.error(`HEADING GEOMETRY FAIL @${width} frame=${f}`);
      process.exitCode = 1;
    }
    await page.screenshot({ path: file, fullPage: true });
    console.log("wrote", file, JSON.stringify({ inter: fonts.inter, literata: fonts.literata }));
  }
  await page.close();
}
await browser.close();
