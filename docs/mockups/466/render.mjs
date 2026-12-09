// Render PNGs for docs/mockups/466 (issue #466).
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

const shots = [
  ["option-a-empty.png", "option=a&state=empty"],
  ["option-a-full.png", "option=a&state=full"],
  ["option-a-choice.png", "option=a&state=choice"],
  ["option-a-submitting.png", "option=a&state=submitting"],
  ["option-a-submitted.png", "option=a&state=submitted"],
  ["option-a-failed.png", "option=a&state=failed"],
  ["option-b-submit.png", "option=b&state=full&sub=submit"],
  ["option-c-full.png", "option=c&state=full"],
];

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
for (const [file, qs] of shots) {
  await page.goto(`file://${process.cwd()}/index.html?${qs}`, { waitUntil: "networkidle" });
  // PNGs show the tab only: hide the design-notes section (it stays in the
  // HTML for reading) and unstick the Submit box, which would otherwise
  // paint over the seam in a stitched full-page capture.
  await page.addStyleTag({ content: "#notes{display:none}.submitbox.sticky{position:static}" });
  await page.screenshot({ path: file, fullPage: true });
  console.log("wrote", file);
}
await browser.close();
