/*global console process */
// Render PNGs for docs/mockups/468 (issue #468, guide personas).
// Usage: node render.mjs  (run from docs/mockups/468/)
// One Playwright process only — check `pgrep -af "[p]laywright"`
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

const wide = [
  ["settings-personas.png", "personas"],
  ["settings-duplicate.png", "duplicate"],
  ["settings-persona-editor.png", "editor"],
  ["redo-menu.png", "redo"],
  ["redo-menu-alternate.png", "redoalternate"],
  ["start-page.png", "start"],
  ["review-bar.png", "bar"],
  ["review-bar-hover.png", "barhover"],
  ["review-bar-default.png", "bardefault"],
];
const narrow = [
  ["start-page-960.png", "start"],
  ["review-bar-960.png", "bar"],
];

const browser = await chromium.launch();
for (const width of [1440, 960]) {
  const shots = width === 1440 ? wide : narrow;
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  for (const [file, frame] of shots) {
    await page.goto(`file://${process.cwd()}/index.html?frame=${frame}`, { waitUntil: "networkidle" });
    await page.addStyleTag({ content: "#notes{display:none}" });
    await page.screenshot({ path: file, fullPage: true });
    console.log("wrote", file);
  }
  await page.close();
}
await browser.close();
