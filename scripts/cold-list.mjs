/*global console process setTimeout fetch URL */
// Cold-list measurement (issue #454): restart the service on a kept
// bench data dir (101 reviews incl. a guide-built 150-file review +
// 300 historic jobs) and time the very first list + review calls with
// cold caches. Run as: node scripts/cold-list.mjs <dataDir>
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const dataDir = process.argv[2];
if (!dataDir || !fs.existsSync(path.join(dataDir, "unvibe.db"))) {
  console.error("usage: node scripts/cold-list.mjs <dataDir-with-unvibe.db>");
  process.exit(2);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });
}

const DIST = new URL("../packages/service/dist/index.js", import.meta.url).pathname;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-coldlist-"));
const port = await freePort();
const home = path.join(tmp, "home");
fs.mkdirSync(home, { recursive: true });
const token = fs.readFileSync(path.join(dataDir, "token"), "utf8").trim();
const child = spawn(process.execPath, [DIST, "start", "--foreground"], {
  cwd: os.tmpdir(),
  env: {
    ...process.env,
    HOME: home,
    XDG_RUNTIME_DIR: path.join(tmp, "no-runtime"),
    UNVIBE_DATA_DIR: dataDir,
    UNVIBE_PORT: String(port),
    UNVIBE_IDLE_MS: "0",
  },
  stdio: ["ignore", "ignore", "ignore"],
});
child.unref?.();
process.on("exit", () => {
  try { child.kill("SIGKILL"); } catch { /* gone */ }
});

const base = `http://127.0.0.1:${port}`;
async function api(apiPath) {
  const t0 = Date.now();
  const res = await fetch(`${base}${apiPath}`, { headers: { authorization: `Bearer ${token}` } });
  const json = await res.json().catch(() => null);
  return { ms: Date.now() - t0, code: res.status, json };
}

const deadline = Date.now() + 30_000;
for (;;) {
  try {
    const res = await fetch(`${base}/api/health`);
    if (res.status === 200) break;
  } catch { /* not up */ }
  if (Date.now() >= deadline) throw new Error("cold-list: service did not start");
  await new Promise((r) => setTimeout(r, 100));
}

const list1 = await api("/api/reviews");
const list2 = await api("/api/reviews");
const reviews = list1.json?.reviews ?? [];
const large = reviews.reduce((a, b) => ((b.totalHunks ?? 0) > (a.totalHunks ?? 0) ? b : a), reviews[0]);
const review1 = large ? await api(`/api/reviews/${large.id}`) : null;
console.log(JSON.stringify({
  reviews: reviews.length,
  firstListMs: list1.ms,
  secondListMs: list2.ms,
  largestHunks: large?.totalHunks ?? null,
  firstReviewMs: review1?.ms ?? null,
  firstReviewFiles: review1?.json?.files?.length ?? null,
}, null, 1));
try { child.kill("SIGKILL"); } catch { /* gone */ }
fs.rmSync(tmp, { recursive: true, force: true });
