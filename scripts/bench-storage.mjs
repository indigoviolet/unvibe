/*global console process setTimeout clearInterval setInterval Buffer fetch WebSocket */
// Storage and performance bench (issue #452).
//
// Runs the real built service (`packages/service/dist/index.js`) in a
// scratch data dir with a scratch HOME, builds a deterministic fixture
// (N reviews, ~M historic jobs, one review with a large synthetic diff),
// then streams a guide build and an Ask on the large review — sequentially
// — while polling the list + review endpoints every 100 ms and recording
// a WebSocket client subscribed like the web app. No real agents, no real
// GitHub, no spend: the pipeline runs on `UNVIBE_AGENT=replay` with small
// text chunks, so per-token behaviour is visible.
//
// Run as: mise run bench:storage [-- --runs 3 --reviews 100 --jobs 300 --files 150]
// Report: test-results/bench-storage-<timestamp>.json + .md summary.
import { spawn, spawnSync, execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "packages", "service", "dist", "index.js");
const RESULTS = path.join(ROOT, "test-results");

const args = process.argv.slice(2);
function flag(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback;
}
const RUNS = Number(flag("--runs", "3"));
const N_REVIEWS = Number(flag("--reviews", "100"));
const N_JOBS = Number(flag("--jobs", "300"));
const N_FILES = Number(flag("--files", "150"));
const KEEP = args.includes("--keep");

// Deterministic fixture content (fixed seed formulas, so reruns compare).
function pyModule(index, changed) {
  const lines = [];
  lines.push(`"""Module ${index}: order processing helpers."""`, "", "CONSTANT = 1", "");
  for (let f = 0; f < 6; f++) {
    lines.push(`def step_${index}_${f}(items):`, `    total = 0`);
    for (let k = 0; k < 5; k++) lines.push(`    total += len(items) * ${(index + f + k) % 7}`);
    lines.push(`    return total`, "");
  }
  if (changed) {
    // Real-looking hunks: tweak two bodies and append a helper.
    lines[7] = `    total += len(items) * ${(index * 3) % 11}  # carry rounding`;
    lines[20] = `    return max(total, ${(index + 1) * 13})`;
    lines.push(`def helper_${index}(flag):`, `    return flag and CONSTANT`, "");
  }
  return lines.join("\n") + "\n";
}

function git(cwd, ...a) {
  execFileSync("git", a, { cwd, stdio: "pipe" });
}

function makeRepo(dir, files, changed) {
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "bench@example.com");
  git(dir, "config", "user.name", "bench");
  for (let i = 0; i < files; i++) {
    fs.writeFileSync(path.join(dir, "src", `mod${String(i).padStart(3, "0")}.py`), pyModule(i, false));
  }
  git(dir, "add", ".");
  git(dir, "commit", "-m", "base");
  git(dir, "checkout", "-b", "feature");
  for (let i = 0; i < files; i++) {
    fs.writeFileSync(path.join(dir, "src", `mod${String(i).padStart(3, "0")}.py`), pyModule(i, changed));
  }
  git(dir, "add", ".");
  git(dir, "commit", "-m", "feature work");
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      s.close(() => resolve(port));
    });
  });
}

function stats(values) {
  if (values.length === 0) return { n: 0, p50: 0, p95: 0, max: 0 };
  const s = [...values].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { n: s.length, p50: q(0.5), p95: q(0.95), max: s[s.length - 1] };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeClient(port, token) {
  const base = `http://127.0.0.1:${port}`;
  async function api(method, apiPath, body) {
    const res = await fetch(`${base}${apiPath}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await res.json().catch(() => null);
    return { code: res.status, json };
  }
  async function waitFor(check, timeoutMs, label) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const got = await check().catch(() => null);
      if (got) return got;
      if (Date.now() >= deadline) throw new Error(`bench: timed out waiting for ${label}`);
      await sleep(500);
    }
  }
  return { api, waitFor };
}

async function startService(tmp, port, extraEnv) {
  const home = path.join(tmp, "home");
  const data = path.join(tmp, "data");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(data, { recursive: true });
  const env = {
    ...process.env,
    HOME: home,
    XDG_RUNTIME_DIR: path.join(tmp, "no-runtime"),
    UNVIBE_DATA_DIR: data,
    UNVIBE_PORT: String(port),
    UNVIBE_IDLE_MS: "0",
    UNVIBE_BENCH: "1",
    ...extraEnv,
  };
  delete env.DBUS_SESSION_BUS_ADDRESS;
  // Issue #453 Step 0: when UNVIBE_BENCH_PROFILE_DIR is set, run the
  // service under --cpu-prof (+ --trace-gc) and tee stderr (GC lines)
  // to a file in that dir. Off by default; the bench is unchanged.
  const profileDir = process.env["UNVIBE_BENCH_PROFILE_DIR"];
  let stderrFile = null;
  const nodeArgs = [];
  if (profileDir) {
    fs.mkdirSync(profileDir, { recursive: true });
    // --trace-gc is rejected in NODE_OPTIONS, so it rides the argv;
    // --cpu-prof stays in NODE_OPTIONS (allowed there).
    nodeArgs.push("--trace-gc");
    env.NODE_OPTIONS = `${process.env["NODE_OPTIONS"] ?? ""} --cpu-prof --cpu-prof-dir=${profileDir}`.trim();
    stderrFile = fs.createWriteStream(path.join(profileDir, `service-${port}.log`), { flags: "a" });
  }
  const child = spawn(process.execPath, [...nodeArgs, DIST, "start", "--foreground"], {
    cwd: os.tmpdir(),
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", () => {});
  child.stderr.on("data", (chunk) => {
    if (stderrFile) stderrFile.write(chunk);
  });
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.status === 200) break;
    } catch {
      // not up yet
    }
    if (Date.now() >= deadline) {
      try {
        child.kill("SIGKILL");
      } catch {
        // best effort
      }
      throw new Error("bench: service did not become healthy in 30s");
    }
    await sleep(250);
  }
  const token = fs.readFileSync(path.join(data, "token"), "utf8").trim();
  return { child, token, data };
}

function stopService(child) {
  return new Promise((resolve) => {
    child.on("exit", () => resolve());
    try {
      child.kill("SIGTERM");
    } catch {
      resolve();
    }
    setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // already gone
      }
    }, 5000);
  });
}

// Insert historic jobs straight into the jobs table (service stopped, so
// no writer races). Shape matches JobStore.save exactly.
function insertHistoricJobs(dataDir, reviewIds, count) {
  const db = new DatabaseSync(path.join(dataDir, "unvibe.db"));
  const kinds = ["ask", "explain-pass", "concept", "slower", "diagram", "summarize"];
  const stmt = db.prepare(
    "INSERT INTO jobs (id, review_id, kind, model, priority, state, session_id, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const now = Date.now();
  for (let i = 0; i < count; i++) {
    const reviewId = reviewIds[i % reviewIds.length];
    const kind = kinds[i % kinds.length];
    const errored = i % 7 === 6;
    const prompt = `# Historic prompt ${i}\n\n${"Explain how this ordering helper behaves under load. ".repeat(60)}\n`;
    const output = `Historic answer ${i}.\n\n${"The helper folds the batch left to right. ".repeat(60)}\n`;
    // Issue #454: heavy payloads live in job_blobs, not the data row.
    const turns = [
      { label: "first", output, outputOriginalLength: output.length, tools: [], startedAt: now - 1000 },
    ];
    const data = {
      provider: "replay",
      effort: "default",
      usage: { inputTokens: 400 + i, cachedReadTokens: 100, cachedWriteTokens: 0, outputTokens: 200 + i },
      ...(errored ? { error: "historic failure: adapter exited" } : {}),
      attempts: 1,
      queuedAt: now - 2000,
      startedAt: now - 1500,
      finishedAt: now - 1000,
    };
    const id = `jb_bench_${String(i).padStart(4, "0")}`;
    stmt.run(id, reviewId, kind, "replay-model", 0, errored ? "error" : "done", null, JSON.stringify(data));
    db.prepare(
      "INSERT INTO job_blobs (job_id, prompt_snapshot, turn_records, reply_snapshot) VALUES (?, ?, ?, ?)",
    ).run(id, prompt, JSON.stringify(turns), output);
  }
  db.close();
}

function dbSizeBytes(dataDir) {
  let total = 0;
  for (const f of fs.readdirSync(dataDir)) {
    if (f.startsWith("unvibe.db")) total += fs.statSync(path.join(dataDir, f)).size;
  }
  return total;
}

// Poll list + review every 100 ms; returns latency samples.
function startPollers(client, reviewId) {
  const listMs = [];
  const reviewMs = [];
  let stopped = false;
  const timer = setInterval(() => {
    if (stopped) return;
    const t0 = Date.now();
    client
      .api("GET", "/api/reviews")
      .then(() => {
        listMs.push(Date.now() - t0);
        const t1 = Date.now();
        return client.api("GET", `/api/reviews/${reviewId}`).then(() => reviewMs.push(Date.now() - t1));
      })
      .catch(() => {});
  }, 100);
  return {
    stop() {
      stopped = true;
      clearInterval(timer);
      return { listMs, reviewMs };
    },
  };
}

function connectWs(port, token, reviewId) {
  const msgs = [];
  let bytes = 0;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/events?review=${reviewId}&token=${token}`);
  ws.onmessage = (ev) => {
    const s = String(ev.data);
    bytes += Buffer.byteLength(s);
    try {
      msgs.push(JSON.parse(s));
    } catch {
      // ignore malformed frames
    }
  };
  return {
    msgs,
    waitOpen: () =>
      new Promise((resolve, reject) => {
        ws.onopen = () => resolve();
        ws.onerror = () => reject(new Error("bench: WS failed to open"));
      }),
    close: () => {
      try {
        ws.close();
      } catch {
        // already closed
      }
    },
    byteCount: () => bytes,
  };
}

function classifyWs(msgs) {
  const byType = {};
  let promptBytes = 0;
  let replyBytes = 0;
  let maxPrompt = 0;
  let maxReply = 0;
  let jobEventsWithPrompt = 0;
  for (const m of msgs) {
    byType[m.type] = (byType[m.type] ?? 0) + 1;
    if (m.type === "job" && m.job) {
      if (typeof m.job.promptSnapshot === "string") {
        jobEventsWithPrompt += 1;
        promptBytes += m.job.promptSnapshot.length;
        maxPrompt = Math.max(maxPrompt, m.job.promptSnapshot.length);
      }
      if (typeof m.job.replySnapshot === "string") {
        replyBytes += m.job.replySnapshot.length;
        maxReply = Math.max(maxReply, m.job.replySnapshot.length);
      }
    }
  }
  return { byType, jobEventsWithPrompt, promptBytes, replyBytes, maxPrompt, maxReply };
}

async function runOnce(runIndex) {
  console.log(`--- run ${runIndex + 1}/${RUNS} ---`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `unvibe-bench-`));
  const port = await freePort();
  const tStart = Date.now();
  // Scratch repos (deterministic content; rebuilt per run).
  const smallRepo = path.join(tmp, "small-repo");
  makeRepo(smallRepo, 3, true);
  const largeRepo = path.join(tmp, "large-repo");
  makeRepo(largeRepo, N_FILES, true);

  // Phase 1: fixture with the pipeline disabled (fast, no agent calls).
  let svc = await startService(tmp, port, { UNVIBE_AGENT: "none" });
  let client = makeClient(port, svc.token);
  const smallReg = await client.api("POST", "/api/repos", { path: smallRepo });
  if (smallReg.code !== 200) throw new Error(`bench: repo register failed: ${smallReg.code}`);
  const smallRepoId = smallReg.json.repos.find((r) => r.localPath === smallRepo)?.id;
  if (!smallRepoId) throw new Error("bench: small repo not registered");
  for (let i = 0; i < N_REVIEWS; i++) {
    // Same source reuses its review (#92/#149): one branch per review so
    // the fixture really holds N reviews.
    git(smallRepo, "branch", `feature-${i}`, "feature");
  }
  const reviewIds = [];
  for (let i = 0; i < N_REVIEWS; i++) {
    const created = await client.api("POST", "/api/reviews", { repoId: smallRepoId, branch: `feature-${i}` });
    if (created.code < 200 || created.code >= 300) throw new Error(`bench: review create failed: ${created.code}`);
    reviewIds.push(created.json.review.id);
  }
  // Wait for all ingests to be ready (branch ingest is async).
  for (const id of reviewIds) {
    await client.waitFor(async () => {
      const s = await client.api("GET", `/api/reviews/${id}`);
      return s.json?.ingest?.status === "ready" && (s.json?.files?.length ?? 0) > 0 ? true : null;
    }, 120_000, `ingest ${id}`);
  }
  const smallFiles = (await client.api("GET", `/api/reviews/${reviewIds[0]}`)).json.files.length;
  await stopService(svc.child);
  insertHistoricJobs(svc.data, reviewIds, N_JOBS);
  const dbAfterFixture = dbSizeBytes(svc.data);

  // Phase 2: replay agent; idle baseline, then guide build + ask, sequentially.
  svc = await startService(tmp, port, {
    UNVIBE_AGENT: "replay",
    UNVIBE_REPLAY_CHUNK_CHARS: "16",
    UNVIBE_REPLAY_DELAY_MS: "2",
  });
  client = makeClient(port, svc.token);
  const rssStart = (await client.api("GET", "/api/debug/bench")).json.rssBytes;

  // Idle baseline: no streaming, just polls. Reset first so the idle
  // event-loop window covers only this phase.
  const idlePoll = startPollers(client, reviewIds[0]);
  await client.api("POST", "/api/debug/bench/reset", {});
  await sleep(5000);
  const idleSamples = idlePoll.stop();
  const idleBench = (await client.api("GET", "/api/debug/bench")).json;
  const idleListSample = await client.api("GET", "/api/reviews");
  const statusTally = {};
  for (const r of idleListSample.json?.reviews ?? []) {
    statusTally[r.guideStatus] = (statusTally[r.guideStatus] ?? 0) + 1;
  }
  // One idle list sample: tally guide statuses (historic error jobs show
  // up through guideStatusFor) and confirm the fixture size.

  // Guide build on the large review.
  await client.api("POST", "/api/debug/bench/reset", {});
  const largeReg = await client.api("POST", "/api/repos", { path: largeRepo });
  const largeRepoId = largeReg.json.repos.find((r) => r.localPath === largeRepo)?.id;
  if (!largeRepoId) throw new Error("bench: large repo not registered");
  const guideT0 = Date.now();
  // Create first (so we learn the id), then subscribe on its channel.
  const createdLarge = await client.api("POST", "/api/reviews", { repoId: largeRepoId, branch: "feature" });
  if (createdLarge.code < 200 || createdLarge.code >= 300) {
    throw new Error(`bench: large review create failed: ${createdLarge.code}`);
  }
  const largeId = createdLarge.json.review.id;
  const ws = connectWs(port, svc.token, largeId);
  await ws.waitOpen();
  const guidePoll = startPollers(client, largeId);
  await client.waitFor(async () => {
    const s = await client.api("GET", `/api/reviews/${largeId}`);
    const cards = (s.json?.pages ?? []).reduce((n, p) => n + (p.cards?.length ?? 0), 0);
    if (cards === 0) return null;
    const jobs = await client.api("GET", `/api/jobs?review=${largeId}`);
    const open = (jobs.json?.jobs ?? []).filter((j) => !["done", "error", "cancelled"].includes(j.state));
    return open.length === 0 ? true : null;
  }, 600_000, "guide build");
  const guideSecs = (Date.now() - guideT0) / 1000;
  const guideSamples = guidePoll.stop();
  ws.close();
  const guideBench = (await client.api("GET", "/api/debug/bench")).json;
  const guideWsReport = { messages: ws.msgs.length, bytes: ws.byteCount(), ...classifyWs(ws.msgs) };
  const largeSnap = (await client.api("GET", `/api/reviews/${largeId}`)).json;
  const largeFiles = largeSnap.files.length;
  const largeHunks = largeSnap.files.reduce((n, f) => n + (f.hunks?.length ?? 0), 0);
  const snapshotBytes = Buffer.byteLength(JSON.stringify(largeSnap));
  // First guide block for the Ask anchor (bare b1 resolves to the first card).
  const guideBlock = (() => {
    for (const p of largeSnap.pages ?? []) for (const c of p.cards ?? []) if (c.blocks?.length) return "b1";
    return null;
  })();
  if (!guideBlock) throw new Error("bench: guide built no blocks; cannot run Ask");

  // Ask on the large review (sequential, after the guide settles).
  await client.api("POST", "/api/debug/bench/reset", {});
  const askT0 = Date.now();
  const askWs = connectWs(port, svc.token, largeId);
  await askWs.waitOpen();
  const askPoll = startPollers(client, largeId);
  const askRes = await client.api("POST", `/api/reviews/${largeId}/actions`, {
    kind: "ask",
    quote: "order processing helpers",
    anchor: { where: "block", blockId: guideBlock },
    message: "How does this ordering helper behave under load?",
  });
  if (askRes.code !== 200) throw new Error(`bench: ask failed: ${askRes.code} ${JSON.stringify(askRes.json)}`);
  await client.waitFor(async () => {
    const jobs = await client.api("GET", `/api/jobs?review=${largeId}`);
    const askJobs = (jobs.json?.jobs ?? []).filter((j) => j.kind === "ask");
    if (askJobs.length === 0) return null;
    if (askJobs.some((j) => !["done", "error", "cancelled"].includes(j.state))) return null;
    const s = await client.api("GET", `/api/reviews/${largeId}`);
    const thread = (s.json?.annotations ?? []).find((a) => a.id === askRes.json.annotationId);
    return thread && (thread.replies ?? []).some((t) => t.blocks?.length > 0 && !t.working) ? true : null;
  }, 300_000, "ask answer");
  const askSecs = (Date.now() - askT0) / 1000;
  const askSamples = askPoll.stop();
  askWs.close();
  const askBench = (await client.api("GET", "/api/debug/bench")).json;
  const askWsReport = { messages: askWs.msgs.length, bytes: askWs.byteCount(), ...classifyWs(askWs.msgs) };
  const rssEnd = askBench.rssBytes;
  await stopService(svc.child);

  const summary = {
    run: runIndex + 1,
    wallSecs: (Date.now() - tStart) / 1000,
    fixture: {
      reviews: reviewIds.length + 1,
      smallFilesPerReview: smallFiles,
      historicJobs: N_JOBS,
      largeFiles,
      largeHunks,
      largeSnapshotBytes: snapshotBytes,
      dbBytesAfterFixture: dbAfterFixture,
    },
    idle: {
      list: stats(idleSamples.listMs),
      review: stats(idleSamples.reviewMs),
      eventLoopMaxMs: idleBench.eventLoop.maxMs,
      eventLoopP99Ms: idleBench.eventLoop.p99Ms,
      rssStartBytes: rssStart,
      listSize: (idleListSample.json?.reviews ?? []).length,
      guideStatusTally: statusTally,
    },
    guide: {
      seconds: guideSecs,
      snapshotWrites: guideBench.snapshotWrites,
      snapshotMB: guideBench.snapshotBytes / 1048576,
      snapshotReads: guideBench.snapshotReads,
      snapshotReadMB: guideBench.snapshotReadBytes / 1048576,
      snapshotByWhy: guideBench.snapshotByWhy,
      jobWrites: guideBench.jobWrites,
      jobMB: guideBench.jobBytes / 1048576,
      jobByWhy: guideBench.jobByWhy,
      slowOps: guideBench.slowOps,
      eventLoopMaxMs: guideBench.eventLoop.maxMs,
      eventLoopP99Ms: guideBench.eventLoop.p99Ms,
      list: stats(guideSamples.listMs),
      review: stats(guideSamples.reviewMs),
      ws: guideWsReport,
    },
    ask: {
      seconds: askSecs,
      snapshotWrites: askBench.snapshotWrites,
      snapshotMB: askBench.snapshotBytes / 1048576,
      snapshotReads: askBench.snapshotReads,
      snapshotReadMB: askBench.snapshotReadBytes / 1048576,
      snapshotByWhy: askBench.snapshotByWhy,
      jobWrites: askBench.jobWrites,
      jobMB: askBench.jobBytes / 1048576,
      jobByWhy: askBench.jobByWhy,
      slowOps: askBench.slowOps,
      eventLoopMaxMs: askBench.eventLoop.maxMs,
      eventLoopP99Ms: askBench.eventLoop.p99Ms,
      list: stats(askSamples.listMs),
      review: stats(askSamples.reviewMs),
      ws: askWsReport,
      rssEndBytes: rssEnd,
    },
  };
  if (!KEEP) fs.rmSync(tmp, { recursive: true, force: true });
  return summary;
}

function median(values) {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

// Build first when the bundle is missing (bench:storage depends on build
// anyway; this covers direct `node scripts/bench-storage.mjs` runs).
if (!fs.existsSync(DIST)) {
  console.log("bench: no built service; running mise run build first");
  const r = spawnSync("mise", ["run", "build"], { stdio: "inherit", cwd: ROOT });
  if (r.status !== 0) throw new Error("bench: build failed");
}

const runs = [];
for (let i = 0; i < RUNS; i++) runs.push(await runOnce(i));
const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
const report = {
  tool: "mise run bench:storage",
  at: new Date().toISOString(),
  config: {
    runs: RUNS,
    reviews: N_REVIEWS,
    historicJobs: N_JOBS,
    largeFiles: N_FILES,
    replay: { chunkChars: 16, delayMs: 2 },
    scenario: "guide build then ask, sequential; list+review polled every 100 ms",
  },
  runs,
  median: {
    idleEventLoopMax: median(runs.map((r) => r.idle.eventLoopMaxMs)),
    idleEventLoopP99: median(runs.map((r) => r.idle.eventLoopP99Ms)),
    idleListP50: median(runs.map((r) => r.idle.list.p50)),
    idleListP95: median(runs.map((r) => r.idle.list.p95)),
    idleListMax: median(runs.map((r) => r.idle.list.max)),
    idleReviewP50: median(runs.map((r) => r.idle.review.p50)),
    guideSeconds: median(runs.map((r) => r.guide.seconds)),
    guideSnapshotWrites: median(runs.map((r) => r.guide.snapshotWrites)),
    guideSnapshotMB: median(runs.map((r) => r.guide.snapshotMB)),
    guideJobWrites: median(runs.map((r) => r.guide.jobWrites)),
    guideJobMB: median(runs.map((r) => r.guide.jobMB)),
    guideEventLoopMaxMs: median(runs.map((r) => r.guide.eventLoopMaxMs)),
    guideEventLoopP99Ms: median(runs.map((r) => r.guide.eventLoopP99Ms)),
    guideListP50: median(runs.map((r) => r.guide.list.p50)),
    guideListP95: median(runs.map((r) => r.guide.list.p95)),
    guideListMax: median(runs.map((r) => r.guide.list.max)),
    guideReviewMax: median(runs.map((r) => r.guide.review.max)),
    guideWsMessages: median(runs.map((r) => r.guide.ws.messages)),
    guideWsBytes: median(runs.map((r) => r.guide.ws.bytes)),
    askSeconds: median(runs.map((r) => r.ask.seconds)),
    askSnapshotWrites: median(runs.map((r) => r.ask.snapshotWrites)),
    askSnapshotMB: median(runs.map((r) => r.ask.snapshotMB)),
    askJobWrites: median(runs.map((r) => r.ask.jobWrites)),
    askJobMB: median(runs.map((r) => r.ask.jobMB)),
    askEventLoopMaxMs: median(runs.map((r) => r.ask.eventLoopMaxMs)),
    askEventLoopP99Ms: median(runs.map((r) => r.ask.eventLoopP99Ms)),
    askListP50: median(runs.map((r) => r.ask.list.p50)),
    askListP95: median(runs.map((r) => r.ask.list.p95)),
    askListMax: median(runs.map((r) => r.ask.list.max)),
    askReviewMax: median(runs.map((r) => r.ask.review.max)),
    askWsMessages: median(runs.map((r) => r.ask.ws.messages)),
    askWsBytes: median(runs.map((r) => r.ask.ws.bytes)),
    rssStartBytes: median(runs.map((r) => r.idle.rssStartBytes)),
    rssEndBytes: median(runs.map((r) => r.ask.rssEndBytes)),
  },
};

// Aggregate per-why write attribution across runs (sums; divide by RUNS for per-run).
function aggWhy(runs, phase, key) {
  const acc = new Map();
  for (const r of runs) {
    for (const row of r[phase][key] ?? []) {
      const slot = acc.get(row.why) ?? { writes: 0, bytes: 0 };
      slot.writes += row.writes;
      slot.bytes += row.bytes;
      acc.set(row.why, slot);
    }
  }
  return [...acc.entries()]
    .map(([why, v]) => ({ why, writes: v.writes, mb: v.bytes / 1048576 }))
    .sort((a, b) => b.mb - a.mb);
}
function slowTable(rows) {
  if (rows.length === 0) return "(none over 50 ms)\n";
  const worst = new Map();
  for (const r of rows) {
    const slot = worst.get(r.label) ?? { ms: 0, count: 0 };
    slot.ms = Math.max(slot.ms, r.ms);
    slot.count += r.count ?? 1;
    worst.set(r.label, slot);
  }
  const sorted = [...worst.entries()].map(([label, v]) => ({ label, ...v })).sort((a, b) => b.ms - a.ms);
  return `| op | worst ms | times |\n|---|---|---|\n${sorted.map((r) => `| ${r.label} | ${r.ms.toFixed(0)} | ${r.count} |`).join("\n")}\n`;
}
function whyTable(rows) {
  if (rows.length === 0) return "(no writes)\n";
  return `| site | writes | MB |\n|---|---|---|\n${rows.map((r) => `| ${r.why} | ${r.writes} | ${r.mb.toFixed(2)} |`).join("\n")}\n`;
}

fs.mkdirSync(RESULTS, { recursive: true });
const base = `bench-storage-${timestamp}`;
fs.writeFileSync(path.join(RESULTS, `${base}.json`), JSON.stringify(report, null, 2));
const m = report.median;
const md = `# Storage bench (${report.at})\n\n` +
  `Config: ${RUNS} runs, ${N_REVIEWS} small reviews + 1 large review (${N_FILES} files), ` +
  `${N_JOBS} historic jobs, replay chunks of 16 chars / 2 ms, guide build then ask sequentially, ` +
  `list + review polled every 100 ms. Medians below.\n\n` +
  `## Baseline (median of ${RUNS})\n\n` +
  `| metric | idle | guide build | ask |\n` +
  `|---|---|---|---|\n` +
  `| wall time (s) | — | ${m.guideSeconds.toFixed(1)} | ${m.askSeconds.toFixed(1)} |\n` +
  `| snapshot writes | — | ${m.guideSnapshotWrites} | ${m.askSnapshotWrites} |\n` +
  `| snapshot MB written | — | ${m.guideSnapshotMB.toFixed(2)} | ${m.askSnapshotMB.toFixed(2)} |\n` +
  `| snapshot reads | — | ${median(runs.map((r) => r.guide.snapshotReads))} | ${median(runs.map((r) => r.ask.snapshotReads))} |\n` +
  `| snapshot MB read | — | ${median(runs.map((r) => r.guide.snapshotReadMB)).toFixed(2)} | ${median(runs.map((r) => r.ask.snapshotReadMB)).toFixed(2)} |\n` +
  `| job writes | — | ${m.guideJobWrites} | ${m.askJobWrites} |\n` +
  `| job MB written | — | ${m.guideJobMB.toFixed(2)} | ${m.askJobMB.toFixed(2)} |\n` +
  `| event-loop max (ms) | ${m.idleEventLoopMax.toFixed(0)} | ${m.guideEventLoopMaxMs.toFixed(0)} | ${m.askEventLoopMaxMs.toFixed(0)} |\n` +
  `| event-loop p99 (ms) | — | ${m.guideEventLoopP99Ms.toFixed(0)} | ${m.askEventLoopP99Ms.toFixed(0)} |\n` +
  `| list p50/p95/max (ms) | ${m.idleListP50.toFixed(0)}/${m.idleListP95.toFixed(0)}/${m.idleListMax.toFixed(0)} | ` +
  `${m.guideListP50.toFixed(0)}/${m.guideListP95.toFixed(0)}/${m.guideListMax.toFixed(0)} | ` +
  `${m.askListP50.toFixed(0)}/${m.askListP95.toFixed(0)}/${m.askListMax.toFixed(0)} |\n` +
  `| review max (ms) | ${median(runs.map((r) => r.idle.review.max)).toFixed(0)} | ${m.guideReviewMax.toFixed(0)} | ${m.askReviewMax.toFixed(0)} |\n` +
  `| WS messages | — | ${m.guideWsMessages} | ${m.askWsMessages} |\n` +
  `| WS bytes | — | ${(m.guideWsBytes / 1048576).toFixed(2)} MB | ${(m.askWsBytes / 1048576).toFixed(2)} MB |\n` +
  `| RSS start/end | ${(m.rssStartBytes / 1048576).toFixed(0)} MB | | ${(m.rssEndBytes / 1048576).toFixed(0)} MB |\n\n` +
  `Idle list (${runs[0].idle.listSize} reviews) guideStatus tally: \`${JSON.stringify(runs[0].idle.guideStatusTally)}\`.\n\n` +
  `## Write attribution (sums over ${RUNS} runs)\n\n` +
  `### Guide snapshot writes by site\n\n${whyTable(aggWhy(runs, "guide", "snapshotByWhy"))}\n` +
  `### Guide job writes by site\n\n${whyTable(aggWhy(runs, "guide", "jobByWhy"))}\n` +
  `### Ask snapshot writes by site\n\n${whyTable(aggWhy(runs, "ask", "snapshotByWhy"))}\n` +
  `### Ask job writes by site\n\n${whyTable(aggWhy(runs, "ask", "jobByWhy"))}\n` +
  `### Slow ops (guide phase, worst first)\n\n${slowTable(runs.map((r) => r.guide.slowOps ?? []).flat())}\n` +
  `### Slow ops (ask phase, worst first)\n\n${slowTable(runs.map((r) => r.ask.slowOps ?? []).flat())}\n\n` +
  `Full per-run numbers: \`${base}.json\`.\n`;
fs.writeFileSync(path.join(RESULTS, `${base}.md`), md);
console.log(md);
console.log(`wrote test-results/${base}.json + .md`);
