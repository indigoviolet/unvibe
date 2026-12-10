/*global console process */
// Render PNGs for docs/mockups/470 (issue #470, diff-mismatch note).
// Usage: node render.mjs  (run from docs/mockups/470/)
// One Playwright process only — check `pgrep -f "node .*/.bin/playwright"`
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

const shots = [
  ["note-short.png", "case=short"],
  ["note-long.png", "case=long"],
];

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
for (const [file, qs] of shots) {
  await page.goto(`file://${process.cwd()}/index.html?${qs}`, { waitUntil: "networkidle" });
  await page.addStyleTag({ content: "#notes{display:none}" });
  await page.screenshot({ path: file, fullPage: true });
  console.log("wrote", file);
}
await browser.close();
