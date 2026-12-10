/*global console process */
// Render PNGs for docs/mockups/474 (issue #474, Build guide action).
// Usage: node render.mjs  (run from docs/mockups/474/)
// One Playwright process only — check `pgrep -f "playwright test"`
// before running; if a full gate is on, wait and poll every 60 s.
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

// Hover targets exercise the real :hover reveal (no force-show class):
// state a reveals "Build guide" on the #5020 row; state c reveals Retry
// on the failed row. State b needs no hover ("Building…" is always shown).
const hovers = { a: '[data-testid="change-5020"] .cj-open', b: null, c: '[data-testid="session-r5019"] .cj-open' };

const browser = await chromium.launch();
for (const width of [1440, 960]) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  for (const state of ["a", "b", "c"]) {
    await page.goto(`file://${process.cwd()}/index.html?state=${state}`, { waitUntil: "networkidle" });
    await page.addStyleTag({ content: "#notes{display:none}h1.spec{display:none}" });
    if (hovers[state]) { await page.hover(hovers[state]); await page.waitForTimeout(400); }
    await page.screenshot({ path: `${state}-${width}.png`, fullPage: true });
    console.log("wrote", `${state}-${width}.png`);
  }
  await page.close();
}
await browser.close();
