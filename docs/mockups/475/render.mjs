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

const frames = ["start", "startmenu", "settings", "confirm", "confirm-atlimit", "confirm-overlimit", "brief", "reviews", "reviewshover"];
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
    // Fixed-column geometry (copied from #474): on PR rows with an
    // action cell, the visible tags' and Build-guide labels' right
    // edges are equal (≤1px), every caret slot's edges are equal,
    // every caret's right edge is equal, and the stack badges sit
    // inline on their rows' meta lines (inside `.cw`).
    // Measured at rest (hover is forced only after this).
    const g = await page.evaluate(() => {
      const box = (el) => { const b = el.getBoundingClientRect(); return { l: b.left, r: b.right }; };
      const rows = [...document.querySelectorAll('[data-testid="pr-block"] .ci')]
        .filter((r) => r.querySelector(":scope > .frow.action-cell"));
      if (rows.length === 0) return null;
      const slots = rows.map((r) => r.querySelector(".slot-caret")).filter(Boolean);
      const mains = rows.flatMap((r) =>
        [...r.querySelectorAll(".slot-main .prtag, .slot-main .ui-btn")].map(box));
      const badgeEls = [...document.querySelectorAll('[data-testid="pr-block"] .m475-stackpos')];
      const badgesInline = badgeEls.every((el) => el.closest(".cw") !== null);
      const carets = [...document.querySelectorAll('[data-testid="pr-block"] button[aria-haspopup="menu"]')].map(box);
      const spread = (bs, f) => { const v = bs.map(f); return Math.max(...v) - Math.min(...v); };
      const branchClean = [...document.querySelectorAll('[data-testid="pr-block"] .cj-branch')]
        .every((cj) => !cj.parentElement.querySelector(":scope > .frow"));
      return {
        rows: rows.length,
        slotRows: slots.length,
        mainRightSpread: spread(mains, (b) => b.r),
        badgeCount: badgeEls.length,
        badgesInline: badgesInline ? 1 : 0,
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
      const bad = g.mainRightSpread > 1 || !g.badgesInline
        || g.slotRows !== g.rows || g.slotLeftSpread > 1 || g.slotRightSpread > 1
        || g.caretCount !== g.rows || (g.caretCount > 0 && g.caretRightSpread > 1) || !g.branchRowsClean;
      if (bad) {
        console.error(`GEOMETRY FAIL @${width} frame=${f}`);
        process.exitCode = 1;
      }
    }
    // Brief-pane geometry (#475 polish): on the brief frame the
    // guide has no "Design brief ·" tagline under the <h1> and no
    // "N PRs · M repos" count in the bar, there is no Files tab, the
    // pane keeps var(--space-4) (16px at the Default theme) of
    // padding under its PRs header before its first group, the shared
    // ChangeRows carry 1px hairline dividers, and nothing in the pane
    // overflows it horizontally (scrollWidth <= clientWidth).
    if (f === "brief") {
      const b = await page.evaluate(() => {
        const pane = document.querySelector("#right .brief-pane");
        const stick = document.querySelector("#right .rstick");
        const firstRow = document.querySelector("#right .brief-group-head, #right .brief-pane .ci");
        const rows = [...document.querySelectorAll("#right .brief-pane .ci")];
        const overflowers = pane
          ? [...pane.querySelectorAll("*")].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => `${el.className}:${el.scrollWidth}>${el.clientWidth}`)
          : ["no-pane"];
        return {
          tagline: [...document.querySelectorAll("#page p")].some((p) => p.textContent.trim().startsWith("Design brief ·")),
          barCount: /\d+ PRs · \d+ repos/.test(document.querySelector("#reviewbar")?.textContent ?? ""),
          filesTab: [...document.querySelectorAll("#right button, #right [role=tab]")].some((el) => el.textContent.trim() === "Files"),
          paneScrollW: pane ? pane.scrollWidth : -1,
          paneClientW: pane ? pane.clientWidth : -1,
          rightScrollW: document.querySelector("#right")?.scrollWidth ?? -1,
          rightClientW: document.querySelector("#right")?.clientWidth ?? -1,
          gapTop: pane && stick && firstRow ? Math.round(firstRow.getBoundingClientRect().top - stick.getBoundingClientRect().bottom) : -1,
          padTop: pane ? getComputedStyle(pane).paddingTop : null,
          prDivider: rows.length > 1 ? getComputedStyle(rows[1]).borderTopWidth : null,
          paneBadgesInline: [...document.querySelectorAll("#right .m475-stackpos")].every((el) => el.closest(".cw") !== null),
          overflowers,
        };
      });
      console.log(`brief-pane @${width} frame=${f}:`, JSON.stringify(b));
      const badBrief = b.tagline || b.barCount || b.filesTab || !b.paneBadgesInline || b.overflowers.length > 0
        || b.paneScrollW > b.paneClientW + 1 || b.rightScrollW > b.rightClientW + 1
        || b.gapTop < 16 || b.padTop !== "16px"
        || b.prDivider !== "1px";
      if (badBrief) {
        console.error(`BRIEF-PANE FAIL @${width} frame=${f}`);
        process.exitCode = 1;
      }
    }
    // Limits-counter gate (#481): under the limit the confirm footer
    // shows no counter; at the limit the counter appears in the danger
    // token (--warn: danger button / error badge / .uic-error) with
    // Build enabled and no alert; over the limit the counter and the
    // alert share that colour and Build is disabled. The reference
    // colour is a fresh probe element carrying the token itself.
    if (f.startsWith("confirm")) {
      const lim = await page.evaluate(() => {
        const probe = document.createElement("span");
        probe.style.color = "var(--warn)";
        document.body.appendChild(probe);
        const warn = getComputedStyle(probe).color;
        probe.remove();
        const counter = document.querySelector('[data-testid="brief-confirm"] [data-testid="brief-confirm-count"]');
        const alertEl = document.querySelector('[data-testid="brief-confirm"] p[role="alert"]');
        const build = [...document.querySelectorAll('[data-testid="brief-confirm"] button')]
          .find((b) => b.textContent.trim() === "Build brief");
        return {
          counterText: counter ? counter.textContent.trim() : null,
          counterColor: counter ? getComputedStyle(counter).color : null,
          counterLive: counter ? counter.getAttribute("aria-live") : null,
          alertText: alertEl ? alertEl.textContent.trim() : null,
          alertColor: alertEl ? getComputedStyle(alertEl).color : null,
          buildDisabled: build ? build.disabled : null,
          warn,
        };
      });
      console.log(`limits @${width} frame=${f}:`, JSON.stringify(lim));
      const badLim =
        (f === "confirm" && (lim.counterText !== null || lim.alertText !== null || lim.buildDisabled !== false))
        || (f === "confirm-atlimit" && (lim.counterText !== "6 of 15 PRs · 3 of 3 repos" || lim.counterColor !== lim.warn
          || lim.counterLive !== "polite" || lim.alertText !== null || lim.buildDisabled !== false))
        || (f === "confirm-overlimit" && (lim.counterText !== "8 of 15 PRs · 4 of 3 repos" || lim.counterColor !== lim.warn
          || lim.counterLive !== "polite" || !lim.alertText?.startsWith("Too many for one brief")
          || lim.alertColor !== lim.warn || lim.buildDisabled !== true));
      if (badLim) {
        console.error(`LIMITS FAIL @${width} frame=${f}`);
        process.exitCode = 1;
      }
      // Row-rules gate (#483): confirm rows carry no repeated
      // `owner/name · ` prefix (the meta starts at `#N`), the stack
      // badge sits inline on the same line box as the meta text inside
      // `.cw` after the #N link, it overlaps neither the link text nor
      // Remove, and the right side holds only the Remove button.
      const rows483 = await page.evaluate(() => {
        const hit = (a, b) => a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
        return [...document.querySelectorAll('[data-testid="brief-confirm"] .ci')].map((row) => {
          const cw = row.querySelector(".cw");
          const link = cw?.querySelector("a");
          const badge = row.querySelector(".rowbadges .m475-stackpos");
          const right = row.querySelector(":scope > .frow");
          const remove = right ? [...right.querySelectorAll("button")].find((b) => b.textContent.trim() === "Remove") : null;
          const br = badge?.getBoundingClientRect();
          const lr = link?.getBoundingClientRect();
          const rr = remove?.getBoundingClientRect();
          const centre = (r) => (r ? (r.top + r.bottom) / 2 : null);
          return {
            meta: cw ? cw.textContent.trim().replace(/\s+/g, " ").slice(0, 60) : null,
            metaStartsWithHash: cw ? cw.textContent.trim().startsWith("#") : false,
            hasBadge: Boolean(badge),
            badgeInCw: badge ? badge.closest(".cw") !== null : false,
            badgeInRowbadges: badge ? badge.closest(".rowbadges") !== null : false,
            sameLineBox: br && lr ? br.top < lr.bottom && br.bottom > lr.top : false,
            centreDelta: br && lr ? Math.round(Math.abs(centre(br) - centre(lr)) * 10) / 10 : null,
            badgeAfterLink: br && lr ? br.left >= lr.right - 1 : false,
            badgeOverlapsLink: br && lr ? hit(br, lr) : false,
            badgeOverlapsRemove: br && rr ? hit(br, rr) : false,
            rightText: right ? right.textContent.trim() : null,
            rightHasBadge: right ? right.querySelector(".m475-stackpos") !== null : false,
            rightButtons: right ? [...right.querySelectorAll("button")].map((b) => b.textContent.trim()) : [],
          };
        });
      });
      console.log(`confirm-rows @${width} frame=${f}:`, JSON.stringify(rows483));
      const bad483 = rows483.length === 0 || rows483.some((r) =>
        !r.metaStartsWithHash || !r.hasBadge || !r.badgeInCw || !r.badgeInRowbadges
        || !r.sameLineBox || r.centreDelta === null || r.centreDelta > 6
        || !r.badgeAfterLink || r.badgeOverlapsLink || r.badgeOverlapsRemove
        || r.rightText !== "Remove" || r.rightHasBadge
        || r.rightButtons.length !== 1 || r.rightButtons[0] !== "Remove");
      if (bad483) {
        console.error(`CONFIRM-ROWS FAIL @${width} frame=${f}`);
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
      console.error(`OPACITY ASSERT FAILED @${width} frame=${f}:`, JSON.stringify(shown));
      process.exitCode = 1;
    }
    await page.screenshot({ path: file, fullPage: true });
    console.log("wrote", file, JSON.stringify({ inter: fonts.inter, literata: fonts.literata, h1: fonts.h1 }));
  }
  await page.close();
}
await browser.close();
