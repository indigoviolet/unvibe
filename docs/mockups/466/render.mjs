// Render PNGs for docs/mockups/466 round 2 (issue #466).
// Usage: node render.mjs  (run from docs/mockups/466/)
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

const states = ["empty", "pending", "approve", "submitting", "submitted", "failed"];
const shots = [];
for (const s of states) shots.push([`a2-${s}.png`, `option=a2&state=${s}`]);
for (const s of states) shots.push([`b2-${s}.png`, `option=b2&state=${s}`]);

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
for (const [file, qs] of shots) {
  await page.goto(`file://${process.cwd()}/index.html?${qs}`, { waitUntil: "networkidle" });
  // PNGs show the tab only: hide the design-notes section (it stays in the
  // HTML for reading) and unstick the Submit box, which would otherwise
  // paint over the seam in a stitched full-page capture.
  await page.addStyleTag({ content: "#notes{display:none}.abox.sticky{position:static}" });
  await page.screenshot({ path: file, fullPage: true });
  console.log("wrote", file);
}
await browser.close();
