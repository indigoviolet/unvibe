/*global console process document getComputedStyle */
// Render PNGs for docs/mockups/475 (issue #475, Design brief mockup).
// Usage: node render.mjs  (run from docs/mockups/475/)
// Offline: file:// with relative assets/ URLs; no request may leave the
// machine. Asserts the app fonts actually load (Inter body + Literata
// serif headings) and fails the render if they don't.
// One Playwright process only — check `pgrep -f "node .*/.bin/[p]laywright"`
// before running; if a full gate is on, wait and poll every 60 s.
import { chromium } from "playwright";
import { execSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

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

const frames = ["start", "startmenu", "settings", "confirm", "brief", "brieffiles", "reviews", "reviewshover"];
const widths = [1440, 960];

const browser = await chromium.launch();
for (const width of widths) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  for (const f of frames) {
    const file = `${f}-${width}.png`;
    await page.goto(`file://${HERE}/index.html?frame=${f}`, { waitUntil: "networkidle" });
    await page.addStyleTag({ content: "#notes{display:none}" });
    // Font gate (#475 brief rule 2): the body must render in Inter and
    // serif headings in Literata, from the copied assets/ files.
    const fonts = await page.evaluate(async () => {
      await document.fonts.ready;
      return {
        body: getComputedStyle(document.body).fontFamily,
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
    // Link-colour gate (#475 round 3): no anchor may render the
    // browser-default blue anywhere in any frame.
    const blues = await page.evaluate(() =>
      [...document.querySelectorAll("a")]
        .filter((a) => getComputedStyle(a).color === "rgb(0, 0, 238)")
        .map((a) => a.outerHTML.slice(0, 120)),
    );
    if (blues.length > 0) {
      console.error(`DEFAULT-LINK ASSERT FAILED @${width} frame=${f}:`, JSON.stringify(blues));
      process.exitCode = 1;
    }
    // Rest-state visibility (copied from #474): review tags are ALWAYS
    // visible, never inside the hover reveal. Checked BEFORE any hover
    // is forced.
    const rest = await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid="pr-block"] .slot-main .prtag')].map((el) => {
        const cs = getComputedStyle(el);
        return { visibility: cs.visibility, opacity: cs.opacity };
      }));
    if (rest.some((t) => t.visibility !== "visible" || t.opacity !== "1")) {
      console.error(`REST VISIBILITY FAIL @${width} frame=${f}:`, JSON.stringify(rest));
      process.exitCode = 1;
    }
    // Fixed-column geometry (copied from #474, plus the #475 badge
    // column): on PR rows with an action cell, the visible tags' and
    // Build-guide labels' right edges are equal (≤1px), the badge
    // right edges are equal across badged rows, every caret slot's
    // edges are equal, and every caret's right edge is equal.
    // Measured at rest (hover is forced only after this).
    const g = await page.evaluate(() => {
      const box = (el) => { const b = el.getBoundingClientRect(); return { l: b.left, r: b.right }; };
      const rows = [...document.querySelectorAll('[data-testid="pr-block"] .ci')]
        .filter((r) => r.querySelector(":scope > .frow.action-cell"));
      if (rows.length === 0) return null;
      const slots = rows.map((r) => r.querySelector(".slot-caret")).filter(Boolean);
      const mains = rows.flatMap((r) =>
        [...r.querySelectorAll(".slot-main .prtag, .slot-main .ui-btn")].map(box));
      const badges = rows
        .map((r) => r.querySelector(".slot-badge"))
        .filter((el) => el && el.textContent.trim() !== "")
        .map(box);
      const carets = [...document.querySelectorAll('[data-testid="pr-block"] button[aria-haspopup="menu"]')].map(box);
      const spread = (bs, f) => { const v = bs.map(f); return Math.max(...v) - Math.min(...v); };
      const branchClean = [...document.querySelectorAll('[data-testid="pr-block"] .cj-branch')]
        .every((cj) => !cj.parentElement.querySelector(":scope > .frow"));
      return {
        rows: rows.length,
        slotRows: slots.length,
        mainRightSpread: spread(mains, (b) => b.r),
        badgeCount: badges.length,
        badgeRightSpread: badges.length ? spread(badges, (b) => b.r) : 0,
        slotLeftSpread: slots.length ? spread(slots.map(box), (b) => b.l) : 0,
        slotRightSpread: slots.length ? spread(slots.map(box), (b) => b.r) : 0,
        caretCount: carets.length,
        caretRightSpread: carets.length ? spread(carets, (b) => b.r) : 0,
        branchRowsClean: branchClean,
      };
    });
    if (g === null) {
      console.log(`geometry @${width} frame=${f}: no action rows, asserts skipped`);
    } else {
      console.log(`geometry @${width} frame=${f}:`, JSON.stringify(g));
      const bad = g.mainRightSpread > 1 || (g.badgeCount > 0 && g.badgeRightSpread > 1)
        || g.slotRows !== g.rows || g.slotLeftSpread > 1 || g.slotRightSpread > 1
        || g.caretCount !== g.rows || (g.caretCount > 0 && g.caretRightSpread > 1) || !g.branchRowsClean;
      if (bad) {
        console.error(`GEOMETRY FAIL @${width} frame=${f}`);
        process.exitCode = 1;
      }
    }
    // Brief-pane geometry (#475 polish): on the brief frames the
    // guide has no "Design brief ·" tagline under the <h1>, the pane
    // keeps var(--space-4) (16px print Default) of padding under the
    // tab bar before its first row, PR/file rows carry 1px hairline
    // dividers between them, and nothing in the pane overflows it
    // horizontally (scrollWidth <= clientWidth at this width).
    if (f === "brief" || f === "brieffiles") {
      const b = await page.evaluate(() => {
        const pane = document.querySelector("#right .brief-pane");
        const stick = document.querySelector("#right .rstick");
        const firstRow = document.querySelector("#right .brief-pr, #right .brief-files-group");
        const rows = [...document.querySelectorAll("#right .brief-pr")];
        const files = [...document.querySelectorAll("#right .brief-file")];
        const overflowers = pane
          ? [...pane.querySelectorAll("*")].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => `${el.className}:${el.scrollWidth}>${el.clientWidth}`)
          : ["no-pane"];
        return {
          tagline: [...document.querySelectorAll("#page p")].some((p) => p.textContent.trim().startsWith("Design brief ·")),
          paneScrollW: pane ? pane.scrollWidth : -1,
          paneClientW: pane ? pane.clientWidth : -1,
          rightScrollW: document.querySelector("#right")?.scrollWidth ?? -1,
          rightClientW: document.querySelector("#right")?.clientWidth ?? -1,
          gapTop: pane && stick && firstRow ? Math.round(firstRow.getBoundingClientRect().top - stick.getBoundingClientRect().bottom) : -1,
          padTop: pane ? getComputedStyle(pane).paddingTop : null,
          prDivider: rows.length > 1 ? getComputedStyle(rows[1]).borderTopWidth : null,
          fileDivider: files.length > 3 ? getComputedStyle(files[3]).borderTopWidth : null,
          overflowers,
        };
      });
      console.log(`brief-pane @${width} frame=${f}:`, JSON.stringify(b));
      const badBrief = b.tagline || b.overflowers.length > 0
        || b.paneScrollW > b.paneClientW + 1 || b.rightScrollW > b.rightClientW + 1
        || b.gapTop < 16 || b.padTop !== "16px"
        || (f === "brief" && b.prDivider !== "1px")
        || (f === "brieffiles" && b.fileDivider !== "1px");
      if (badBrief) {
        console.error(`BRIEF-PANE FAIL @${width} frame=${f}`);
        process.exitCode = 1;
      }
    }
    // Hover reveal (#474 states d–g): force :hover on the row tagged
    // data-hover="1" via CDP (no mouse movement, survives the
    // full-page capture), so the split button / caret menu shows.
    try {
      const cdp = await page.context().newCDPSession(page);
      const { root } = await cdp.send("DOM.getDocument");
      const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: '[data-hover="1"]' });
      if (nodeId) {
        await cdp.send("CSS.enable");
        await cdp.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["hover"] });
      }
    } catch (err) {
      console.error(`HOVER FAILED @${width} frame=${f}:`, String(err));
      process.exitCode = 1;
    }
    // Mid-fade guard: kill transitions/animations for the capture, then
    // assert the hover-revealed controls are at full strength.
    await page.addStyleTag({ content: "*,*::before,*::after{transition:none!important;animation:none!important}" });
    const shown = await page.evaluate(() => {
      const row = document.querySelector('[data-hover="1"]');
      if (!row) return null;
      return [...row.querySelectorAll(".uic-idlehold, .fmenu")].map((el) => getComputedStyle(el).opacity);
    });
    if (shown !== null && (shown.length === 0 || shown.some((o) => o !== "1"))) {
      // Brief-pane rows carry no reveal controls: their hover state is
      // a background wash, asserted below instead of opacity.
      const briefHover = await page.evaluate(() => {
        const row = document.querySelector('[data-hover="1"]');
        if (!row || !(row.classList.contains("brief-pr") || row.classList.contains("brief-file"))) return null;
        return getComputedStyle(row).backgroundColor;
      });
      if (briefHover === null || briefHover === "rgba(0, 0, 0, 0)" || briefHover === "transparent") {
        console.error(`OPACITY/HOVER ASSERT FAILED @${width} frame=${f}:`, JSON.stringify(shown), briefHover);
        process.exitCode = 1;
      }
    }
    await page.screenshot({ path: file, fullPage: true });
    console.log("wrote", file, JSON.stringify({ inter: fonts.inter, literata: fonts.literata, h1: fonts.h1 }));
  }
  await page.close();
}
await browser.close();
