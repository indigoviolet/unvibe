/*global console process setTimeout clearTimeout Buffer */
// Reusable demo recorder: fires EVERY on-demand action against a live
// review and captures each one, run as:
//   mise run test:live:record-demo -- --cap 5 [--port 4597] [--phase auto]
//   mise run test:live:record-demo -- --cap 5 --phase ondemand --review <id> --data-dir <dir> --questions scripts/<fixture>-questions.json
//
// --provider/--model pick the agent for every role (defaults: claude +
// sonnet); pi runs price from pi's catalogue, other providers price from
// documented list rates (LIST_RATES below) and refuse without them.
// Spend is tracked from the first token (failed jobs included) and the run
// stops over --cap. The spend + per-step report lands in test-results/.
//
// Safety: GITHUB_TOKEN/GH_TOKEN are unset and a fake `gh` that refuses
// writes is first on PATH. The demo ingest makes no gh calls at all.
// UNVIBE_CAPTURE_DIR wraps the real runner (`CaptureAgentRunner`) so every
// marker-carrying prompt/reply pair is saved once — capture runs from the
// very first step, so nothing is ever spent twice.
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertPriced, costOf, fetchPiCatalog, findCatalogEntry,
  formatUsd, parseLiveArgs, precheckModelOffered, preflightCap,
  resolvePiCmd, selectLiveModel, worstCaseTurnUsd, writeLiveReport,
} from "./live-pi-lib.mjs";
import { failureReportSpend, isAutoSettled, partitionTermsPresses } from "./live-record-lib.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "packages", "service", "dist", "index.js");
if (!fs.existsSync(CLI)) {
  console.error(`missing build: ${CLI} (run \`mise run build\` first)`);
  process.exit(2);
}

const rawArgs = process.argv.slice(2);
const phaseIdx = rawArgs.indexOf("--phase");
const PHASE = phaseIdx >= 0 ? rawArgs[phaseIdx + 1] : "auto";
const opt = (name, def) => {
  const i = rawArgs.indexOf(name);
  return i >= 0 ? rawArgs[i + 1] : def;
};
if (!["auto", "ondemand", "blocks", "full", "pilot"].includes(PHASE)) {
  console.error(`unknown --phase ${PHASE} (want auto|ondemand|blocks|full|pilot)`);
  process.exit(2);
}
const live = (() => {
  try {
    return parseLiveArgs(rawArgs);
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(2);
  }
})();
// Owner decision on #341: Claude Sonnet for every role unless explicitly
// overridden (--provider/--model stay as flags).
if (!rawArgs.includes("--provider")) live.provider = "claude";
if (!rawArgs.includes("--model")) live.model = "sonnet";
const PORT = Number(opt("--port", "4597"));
const NO_BOOT = rawArgs.includes("--no-boot");
const KEEP_UP = rawArgs.includes("--keep-up");
const REVIEW = opt("--review", null);
const REPO = opt("--repo", "demo");
const QUESTIONS = opt("--questions", null);
const FULL_QUESTIONS = opt("--full-questions", null);
let DATA = opt("--data-dir", null);
if ((PHASE === "ondemand" || PHASE === "pilot") && (!REVIEW || !QUESTIONS || !DATA)) {
  console.error(`${PHASE} needs --review <id> --data-dir <dir> --questions <file>`);
  process.exit(2);
}
if (PHASE === "pilot" && !FULL_QUESTIONS) {
  console.error("pilot needs --full-questions <file> (per-kind means project over its counts)");
  process.exit(2);
}
if (PHASE === "full" && !QUESTIONS) {
  console.error("full needs --questions <file> (auto + ondemand in one service boot, so the live guide survives)");
  process.exit(2);
}
if (!DATA) {
  if (NO_BOOT) {
    console.error("--no-boot needs --data-dir <dir> (reads the running service's token)");
    process.exit(2);
  }
  DATA = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-record-demo-"));
}
const CAPTURE = path.join(DATA, "capture");
fs.mkdirSync(CAPTURE, { recursive: true });
const PI_CMD = resolvePiCmd();

// Fake gh: refuses writes, delegates read-only calls to the real gh.
// The demo path makes no gh calls; this is belt-and-braces.
const fakeBin = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-rerecord-fakebin-"));
const realGhPath = (() => {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    for (const name of ["gh"]) {
      const p = path.join(dir, name);
      try {
        if (fs.statSync(p).isFile() && p !== path.join(fakeBin, "gh")) return p;
      } catch { /* keep looking */ }
    }
  }
  return "";
})();
fs.writeFileSync(path.join(fakeBin, "gh"),
  "#!/bin/sh\n" +
  "case \" $* \" in\n" +
  "  *create*|*merge*|*close*|*reopen*|*delete*|*upload*|*comment*|*edit*|*lock*|*rerun*|*cancel*|*fork*|*transfer*|*publish*|*sync*|*-X*POST*|*-X*PUT*|*-X*PATCH*|*-X*DELETE*|--method*POST*|--method*PUT*|--method*PATCH*|--method*DELETE*)\n" +
  "    echo 'fake gh: writes refused (live demo recording)' >&2; exit 1;;\n" +
  "esac\n" +
  (realGhPath ? `exec "${realGhPath}" "$@"\n` : "echo 'fake gh: no real gh for read-only delegation' >&2; exit 1\n"),
  { mode: 0o755 });

const ENV = {
  ...process.env,
  UNVIBE_DATA_DIR: DATA,
  UNVIBE_PORT: String(PORT),
  UNVIBE_IDLE_MS: "0",
  UNVIBE_ALLOW_LIVE_AGENT: "1",
  UNVIBE_CAPTURE_DIR: CAPTURE,
  PATH: `${fakeBin}${path.delimiter}${process.env.PATH ?? ""}`,
};
delete ENV.GITHUB_TOKEN; delete ENV.GH_TOKEN;
delete ENV.UNVIBE_AGENT; // real runner (wrapped with capture), never replay/none

function api(method, apiPath, body, token) {
  return new Promise((resolve) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({
      host: "127.0.0.1", port: PORT, path: apiPath, method,
      headers: { authorization: `Bearer ${token}`, ...(payload ? { "content-type": "application/json", "content-length": payload.length } : {}) },
    }, (res) => {
      let data = "";
      res.on("data", (d) => (data += d));
      res.on("end", () => {
        let json = null;
        try { json = JSON.parse(data); } catch { /* leave null */ }
        resolve({ code: res.statusCode, json, raw: data });
      });
    });
    req.on("error", (e) => resolve({ code: 0, json: null, raw: String(e) }));
    if (payload) req.write(payload);
    req.end();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitJob(reviewId, jobId, token, timeoutMs, label) {
  const t0 = Date.now();
  for (;;) {
    const got = await api("GET", `/api/jobs?review=${reviewId}`, undefined, token);
    const job = (got.json?.jobs ?? []).find((j) => j.id === jobId);
    if (!job) throw new Error(`${label}: job ${jobId} vanished`);
    if (job.state === "done" || job.state === "error") return job;
    if (Date.now() - t0 > timeoutMs) throw new Error(`${label}: job ${jobId} not terminal after ${Math.round(timeoutMs / 1000)}s (state ${job.state})`);
    await sleep(5000);
  }
}

function usageOf(jobs) {
  const u = { inputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0, outputTokens: 0 };
  for (const j of jobs ?? []) {
    if (!j.usage) continue;
    u.inputTokens += j.usage.inputTokens ?? 0;
    u.cachedReadTokens += j.usage.cachedReadTokens ?? j.usage.cachedTokens ?? 0;
    u.cachedWriteTokens += j.usage.cachedWriteTokens ?? 0;
    u.outputTokens += j.usage.outputTokens ?? 0;
  }
  return u;
}

const AUTH_RE = /403|client_attestation|unauthori[sz]ed|not logged in|credentials_not_configured|auth/i;
function authFailure(jobs) {
  for (const j of (jobs ?? []).filter((x) => x.state === "error")) {
    if (AUTH_RE.test(`${j.error ?? ""} ${(j.detail ?? "")}`)) return j;
  }
  return null;
}

const steps = []; // {id, usd, tokens}
const tracker = { rates: null, totals: { inputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0, outputTokens: 0 } };
function noteSpend(id, jobs) {
  const u = usageOf(jobs);
  const usd = tracker.rates ? costOf(u, tracker.rates) : 0;
  steps.push({ id, usd: Math.round(usd * 10000) / 10000, tokens: u });
  const tot = usageOf([...Object.values(stepJobs).flat()]);
  tracker.totals = tot;
  return usd;
}
const stepJobs = {};
function checkCap(what) {
  if (!tracker.rates) return 0;
  const spend = costOf(tracker.totals, tracker.rates);
  if (spend > live.capUsd) {
    throw new Error(`live cap: ${what} spend ${formatUsd(spend)} exceeds cap ${formatUsd(live.capUsd)} (tokens so far: ${JSON.stringify(tracker.totals)}). Stopping before further spend.`);
  }
  return spend;
}

async function bootService() {
  const child = spawn(process.execPath, [CLI], { env: ENV, stdio: ["ignore", "pipe", "pipe"] });
  let logged = "";
  child.stdout.on("data", (d) => (logged += d.toString()));
  child.stderr.on("data", (d) => (logged += d.toString()));
  const health = () => new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port: PORT, path: "/api/health", timeout: 2000 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(false));
  });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    await sleep(1000);
    up = await health();
  }
  if (!up) {
    try { child.kill("SIGKILL"); } catch { /* gone */ }
    throw new Error(`service did not start on :${PORT}:\n${logged.slice(-2000)}`);
  }
  console.log(`service pid ${child.pid} on :${PORT}, data dir ${DATA}, capture ${CAPTURE}`);
  const token = fs.readFileSync(path.join(DATA, "token"), "utf8").trim();
  return { child, token };
}

function stopService(child) {
  try { child.kill("SIGTERM"); } catch { /* gone */ }
  return new Promise((r) => {
    const t = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* gone */ } r(); }, 5000);
    child.once("exit", () => { clearTimeout(t); r(); });
  });
}

async function phaseAuto(token) {
  const put = async (patch) => {
    const r = await api("PUT", "/api/settings", patch, token);
    return { ok: r.code === 200, status: r.code, detail: (r.json?.errors ?? [r.raw.slice(0, 200)]).join("; "), body: r.json };
  };
  const get = async () => (await api("GET", "/api/settings", undefined, token)).json;
  await selectLiveModel(put, { provider: live.provider, model: live.model }, ["main", "small"], get);
  const eff = (await api("GET", "/api/settings", undefined, token)).json;
  const guidePersona = (eff.personas ?? []).find((p) => p.id === "guide");
  console.log(`effective settings: guide=${guidePersona?.provider}/${guidePersona?.model} small=${eff.small.provider}/${eff.small.model}`);

  const created = await api("POST", "/api/reviews", { repoId: REPO }, token);
  if (created.code !== 201) throw new Error(`demo create -> ${created.code}: ${created.raw.slice(0, 300)}`);
  const id = created.json.review.id;
  console.log(`demo review ${id}; pilot = reader job with capture on`);
  fs.writeFileSync(path.join(DATA, "review-id.txt"), `${id}\n`);

  // Pilot gate: wait for the reader job, price it, extrapolate.
  let reader = null;
  const t0 = Date.now();
  let lastLog = 0;
  for (;;) {
    const jobs = (await api("GET", `/api/jobs?review=${id}`, undefined, token)).json?.jobs ?? [];
    const auth = authFailure(jobs);
    if (auth) throw new Error(`pilot: pi login looks unavailable (job ${auth.kind} error: ${(auth.error ?? "").slice(0, 300)}). Refusing to run before further spend; no fallback model.`);
    reader = jobs.find((j) => j.kind === "reader");
    if (reader && (reader.state === "done" || reader.state === "error")) break;
    if (Date.now() - t0 > 45 * 60_000) throw new Error("pilot: reader not terminal after 45 minutes");
    if (Date.now() - lastLog > 60_000) {
      lastLog = Date.now();
      const snap = (await api("GET", `/api/reviews/${id}`, undefined, token)).json;
      console.log(`  pilot wait t=${Math.round((Date.now() - t0) / 1000)}s rev=${snap?.rev} jobs=${jobs.map((j) => `${j.kind}:${j.state}`).join(",")}`);
    }
    await sleep(8000);
  }
  if (reader.state !== "done") throw new Error(`pilot: reader errored: ${(reader.error ?? "").slice(0, 300)}`);
  const readerUsd = costOf(usageOf([reader]), tracker.rates);
  const extrap = readerUsd * 12; // reader ≈ 1/12 of the full run's output (11k of ~130k)
  console.log(`pilot reader: ${formatUsd(readerUsd)} (out ${(reader.usage?.outputTokens ?? 0)} tok); extrapolated full run ≈ ${formatUsd(extrap)} vs cap ${formatUsd(live.capUsd)}`);
  if (extrap > live.capUsd) throw new Error(`pilot: extrapolated ${formatUsd(extrap)} exceeds cap ${formatUsd(live.capUsd)}; stopping before further spend.`);
  stepJobs.reader = [reader];
  noteSpend("reader", [reader]);

  // Full auto pipeline: reader + critic + hunk pass + go-deeper.
  const deadline = Date.now() + 25 * 60_000;
  let snap = null;
  for (;;) {
    await sleep(10000);
    const jobsRes = await api("GET", `/api/jobs?review=${id}`, undefined, token);
    const jobs = jobsRes.json?.jobs ?? [];
    const auth = authFailure(jobs);
    if (auth) throw new Error(`auto: pi auth failure mid-run (job ${auth.kind}): ${(auth.error ?? "").slice(0, 200)}`);
    stepJobs.auto = jobs.filter((j) => j.kind !== "reader");
    noteSpend("auto-so-far", jobs);
    steps.pop();
    checkCap("auto pipeline");
    snap = (await api("GET", `/api/reviews/${id}`, undefined, token)).json;
    const root = (snap.pages ?? []).find((p) => p.id === "root");
    const findings = (snap.pages ?? []).filter((p) => p.kind === "finding");
    const busy = jobs.some((j) => ["running", "backing-off", "queued"].includes(j.state));
    const cards = root?.cards.length ?? 0;
    console.log(`  t=${Math.round((Date.now() - t0) / 1000)}s rev=${snap.rev} root=${cards} findings=${findings.length} busy=${busy} spend=${formatUsd(costOf(usageOf(jobs), tracker.rates))}`);
    // Issue #432 (option A): the run continues with 0 findings — the
    // critic may have failed. Finding-dependent ondemand actions are
    // skipped downstream; missing findings are reported, not fatal.
    if (isAutoSettled(cards, busy)) break;
    if (Date.now() > deadline) throw new Error("auto: pipeline did not settle within 25 minutes");
  }
  const errJobs = ((await api("GET", `/api/jobs?review=${id}`, undefined, token)).json?.jobs ?? []).filter((j) => j.state === "error");
  const fatal = errJobs.filter((j) => j.kind !== "critic");
  if (fatal.length > 0) throw new Error(`auto: errored jobs: ${fatal.map((j) => `${j.kind}:${(j.error ?? "").slice(0, 120)}`).join("; ")}`);
  // A failed critic is tolerated (#433 leaves it retryable, not repaired):
  // the run continues with 0 findings and the failure rides the report.
  const degraded = errJobs.filter((j) => j.kind === "critic").map((j) => ({ kind: j.kind, state: j.state, error: j.error ?? null }));
  if (degraded.length > 0) console.log(`  auto degraded (tolerated): ${degraded.map((d) => `${d.kind}: ${(d.error ?? "").slice(0, 120)}`).join("; ")}`);
  const finalJobs = (await api("GET", `/api/jobs?review=${id}`, undefined, token)).json?.jobs ?? [];
  byKind(finalJobs);
  console.log(`auto done: root cards=${((snap.pages ?? []).find((p) => p.id === "root")?.cards.length ?? 0)}, findings=${(snap.pages ?? []).filter((p) => p.kind === "finding").length}`);
  return { id, snap, degraded };
}

function byKind(jobs) {
  const kinds = {};
  for (const j of jobs) {
    (kinds[j.kind] ??= []).push(j);
  }
  stepJobs.byKind = jobs;
  for (const [k, js] of Object.entries(kinds)) {
    const usd = costOf(usageOf(js), tracker.rates);
    steps.push({ id: `auto:${k}x${js.length}`, usd: Math.round(usd * 10000) / 10000, tokens: usageOf(js) });
  }
  tracker.totals = usageOf(jobs);
}

async function phaseOndemand(token, reviewId, questionsPath) {
  const q = JSON.parse(fs.readFileSync(questionsPath, "utf8"));
  const fired = []; // {entry, jobId?, status, note}
  const fire = async (entry, payload) => {
    const r = await api("POST", `/api/reviews/${reviewId}/actions`, payload, token);
    if (r.code !== 200 || r.json?.accepted !== true) {
      fired.push({ entry, status: "rejected", note: `${r.code}: ${(r.json?.error ?? r.raw).toString().slice(0, 160)}` });
      return null;
    }
    if (r.json.reused || r.json.deduplicated) {
      fired.push({ entry, status: r.json.reused ? "reused" : "deduplicated", note: "no new turn, no spend" });
      return r.json; // replyId still rides along (ask re-fires feed the expansion presses)
    }
    return r.json;
  };
  // Anchor self-healing: a guessed block anchor the snapshot does not
  // know is retried once against the live guide — the block whose text
  // contains the quote wins. Rejections spend nothing.
  const healAnchor = async (payload) => {
    const snap = (await api("GET", `/api/reviews/${reviewId}`, undefined, token)).json;
    const norm = (s) => String(s ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    const want = norm(payload.quote);
    for (const p of snap?.pages ?? []) {
      for (const c of p.cards ?? []) {
        for (const b of c.blocks ?? []) {
          const texts = [];
          if (b.text) texts.push(norm(b.text.standard));
          for (const it of b.items ?? []) texts.push(norm(it.text?.standard));
          if (texts.some((t) => t && (t.includes(want) || (want && want.includes(t.slice(0, 120)))))) {
            return { ...payload, anchor: { where: "block", blockId: `${c.id}#${b.id}` } };
          }
        }
      }
    }
    return null;
  };
  const settle = async (entry, res) => {
    if (!res || res.reused || res.deduplicated) return; // status already recorded by fire; no spend
    if (!res.jobId) {
      fired.push({ entry, status: "ok-sync", note: "applied without a job" });
      return;
    }
    const job = await waitJob(reviewId, res.jobId, token, 10 * 60_000, entry);
    const usd = costOf(usageOf([job]), tracker.rates);
    steps.push({ id: entry, usd: Math.round(usd * 10000) / 10000, tokens: usageOf([job]) });
    const jobs = (await api("GET", `/api/jobs?review=${reviewId}`, undefined, token)).json?.jobs ?? [];
    tracker.totals = usageOf(jobs);
    checkCap(entry);
    if (job.state !== "done") {
      const auth = authFailure([job]);
      if (auth) throw new Error(`${entry}: pi auth failure: ${(job.error ?? "").slice(0, 200)}`);
      throw new Error(`${entry}: job errored: ${(job.error ?? "").slice(0, 200)}`);
    }
    fired.push({ entry, status: "done", note: `${formatUsd(usd)} job=${job.id}` });
    console.log(`  ${entry}: done ${formatUsd(usd)} total=${formatUsd(costOf(tracker.totals, tracker.rates))}`);
  };

  // Issue #432: card ids come from the live review, never the questions
  // file. Resolve every card ref (plain ids by exact match with a root
  // positional fallback; {godeeper: n} to the nth live pending card),
  // plus the glossary slugs, pending ids and finding-card ids.
  const plan = await resolvePlan(token, reviewId, q);
  console.log(`  plan: examples=${plan.examples.join(",")} diagram=${plan.diagram.join(",")} pending=${plan.pendingIds.join(",")} findings=${plan.findingIds.join(",")}`);
  console.log(`  plan: slugs=${plan.slugs.join(",")}`);

  // 1. Concept pages for every live glossary slug.
  for (const slug of plan.slugs) {
    const res = await fire(`concept:${slug}`, { kind: "concept", slug });
    await settle(`concept:${slug}`, res);
  }
  // 2. Fill every live pending go-deeper card.
  for (const cardId of plan.pendingIds) {
    const res = await fire(`generate:${cardId}`, { kind: "generate", cardId });
    await settle(`generate:${cardId}`, res);
  }
  // 3. Explain-terms presses first (pristine cards, ordinal 0 → :terms:1),
  // then undo each back to the reader text. Option A: with 0 findings
  // there are no finding-page cards, so the finding-dependent presses
  // (terms on finding cards) are skipped and logged, never fired.
  const { firedTerms, skipped } = partitionTermsPresses(plan.termsPresses, plan.findingIds);
  console.log(`  skip: ${skipped.length > 0 ? skipped.join("; ") : "none (finding cards present)"}`);
  for (const t of firedTerms) {
    const res = await fire(`slower-terms:${t.card}`, { kind: "slower", cardId: t.card, terms: t.terms });
    await settle(`slower-terms:${t.card}`, res);
  }
  for (const card of [...firedTerms.map((t) => t.card)].reverse()) {
    // One press per card here, so one undo each restores the reader text.
    const res = await fire(`undo:${card}`, { kind: "undo", cardId: card });
    await settle(`undo:${card}`, res);
  }
  // 4. Ordinary Help-me-understand presses (post-undo ordinals → :1..n),
  // then undo each back to the reader text.
  const ordCount = {};
  for (const s of plan.slowerOrdinary) {
    ordCount[s.card] = (ordCount[s.card] ?? 0) + 1;
    const entry = `slower:${s.card}:${ordCount[s.card]}`;
    const res = await fire(entry, { kind: "slower", cardId: s.card });
    await settle(entry, res);
  }
  // One undo per press (central is pressed 3×): restores the exact reader
  // text the later explain/ask anchors address.
  for (const s of [...plan.slowerOrdinary].reverse()) {
    const res = await fire(`undo:${s.card}`, { kind: "undo", cardId: s.card });
    await settle(`undo:${s.card}`, res);
  }
  // 5. Examples + diagram append blocks (no ordinal keys; undo stacks now
  // stay untouched until the terms/ordinary undos above are done).
  for (const cardId of plan.examples) {
    const res = await fire(`examples:${cardId}`, { kind: "examples", cardId });
    await settle(`examples:${cardId}`, res);
  }
  for (const cardId of plan.diagram) {
    const res = await fire(`diagram:${cardId}`, { kind: "diagram", cardId });
    await settle(`diagram:${cardId}`, res);
  }
  const fireHeal = async (entry, payload) => {
    let res = await fire(entry, payload);
    if (res) return res;
    const last = fired[fired.length - 1];
    if (last && last.entry === entry && last.status === "rejected" && /anchor|host|block|quote/i.test(last.note ?? "")) {
      const healed = await healAnchor(payload);
      if (healed) {
        fired.push({ entry, status: "heal-retry", note: `anchor → ${healed.anchor?.blockId ?? "?"}` });
        console.log(`  ${entry}: anchor healed → ${healed.anchor?.blockId ?? "?"}, retrying`);
        res = await fire(entry, healed);
      }
    }
    return res;
  };
  for (const e of plan.explain ?? []) {
    const payload = { kind: "explain", quote: e.quote, anchor: e.anchor };
    const res = await fireHeal(`explain:${e.key}`, payload);
    await settle(`explain:${e.key}`, res);
  }
  for (const a of plan.explainAsk ?? []) {
    const payload = { kind: "ask", quote: a.quote, message: a.message, anchor: a.anchor };
    const res = await fireHeal(`ask:${a.key}`, payload);
    await settle(`ask:${a.key}`, res);
  }
  // 6. Expansion-thread presses: re-fire one recorded ask (same
  // quote+message+anchor reopens the stored thread for free, no new turn)
  // and press Help-me-understand twice on its reply.
  const opener = plan.explainAsk[plan.expansionFromAskIndex];
  if (!opener) throw new Error("expansionFromAskIndex names no ask entry");
  const askRes = await fireHeal(`ask:${opener.key}`, { kind: "ask", quote: opener.quote, message: opener.message, anchor: opener.anchor });
  const threadId = askRes?.replyId ?? askRes?.turnId ?? null;
  await settle(`ask:${opener.key}`, askRes);
  if (!threadId) {
    throw new Error(`expansion: ask ${opener.key} produced no thread id; stopping before further spend`);
  }
  for (let n = 1; n <= 2; n++) {
    const entry = `slower-expansion:${n}`;
    const res = await fire(entry, { kind: "slower", cardId: threadId });
    await settle(entry, res);
  }
  // 7. Second-opinion persona on its card, then one Help-me-understand
  // press on the persona tab (its own undo stack → persona:<card>:1).
  for (const p of plan.persona) {
    const res = await fire(`persona:${p.card}:${p.personaId}`, { kind: "persona", cardId: p.card, personaId: p.personaId });
    await settle(`persona:${p.card}:${p.personaId}`, res);
  }
  if (plan.personaSlower) {
    const p = plan.personaSlower;
    const res = await fire(`slower-persona:${p.card}`, { kind: "slower", cardId: p.card, personaId: p.personaId });
    await settle(`slower-persona:${p.card}`, res);
  }
  return { fired, plan, skipped };
}

/**
 * Resolve the questions file against the live review (issue #432).
 * Card/go-deeper ids come from the model's output: plain ids match
 * exactly with a root positional fallback (problem→0, central→1,
 * decisions→2), {godeeper: n} picks the nth live pending card. Pure
 * reads: snapshot GETs only, no agent calls, no spend. Throws before
 * any firing when the review is not pristine (non-empty undo stacks or
 * a pre-existing persona variant would shift the press ordinals the
 * replay keys depend on).
 */
async function resolvePlan(token, reviewId, q) {
  const snap = (await api("GET", `/api/reviews/${reviewId}`, undefined, token)).json;
  if (!snap || !snap.pages) throw new Error(`no snapshot for review ${reviewId}`);
  const root = (snap.pages ?? []).find((p) => p.id === "root");
  const rootCards = root?.cards ?? [];
  const byId = new Map();
  for (const p of snap.pages ?? []) for (const c of p.cards ?? []) byId.set(c.id, { page: p, card: c });
  const pendingIds = rootCards.filter((c) => c.pending).map((c) => c.id);
  const findingIds = (snap.pages ?? []).filter((p) => p.id !== "root").flatMap((p) => (p.cards ?? []).map((c) => c.id));
  const slugs = (snap.glossary ?? []).map((g) => g.name).filter(Boolean);
  const pos = { problem: 0, central: 1, decisions: 2 };
  const resolveRef = (ref) => {
    if (typeof ref === "string") {
      if (byId.has(ref)) return ref;
      const i = pos[ref];
      if (i !== undefined && rootCards[i]) {
        console.log(`  resolve: card "${ref}" missing, role-fallback → ${rootCards[i].id}`);
        return rootCards[i].id;
      }
      throw new Error(`resolve: unknown card "${ref}" (no exact match, no role fallback)`);
    }
    if (ref && typeof ref.godeeper === "number") {
      if (!pendingIds[ref.godeeper]) throw new Error(`resolve: godeeper index ${ref.godeeper} out of range (pending: ${pendingIds.join(",")})`);
      return pendingIds[ref.godeeper];
    }
    throw new Error(`resolve: bad card ref ${JSON.stringify(ref)}`);
  };
  const remapAnchor = (anchor) => {
    if (!anchor || anchor.where !== "block" || typeof anchor.blockId !== "string") return anchor;
    const hash = anchor.blockId.indexOf("#");
    if (hash < 0) return anchor;
    const card = resolveRef(anchor.blockId.slice(0, hash));
    return { ...anchor, blockId: `${card}${anchor.blockId.slice(hash)}` };
  };
  // Pristine check: any prior press/append shifts the ordinals.
  const undoDepth = (id) => byId.get(id)?.card?.undoStack?.length ?? 0;
  for (const id of [...byId.keys()]) {
    if (undoDepth(id) !== 0) throw new Error(`resolve: card ${id} already has undo depth ${undoDepth(id)} (review is not pristine)`);
  }
  const explainAsk = [...(q.ask ?? [])].map((a) => ({ ...a, anchor: remapAnchor(a.anchor) }));
  const explain = [...(q.explain ?? [])].map((e) => ({ ...e, anchor: remapAnchor(e.anchor) }));
  const examples = [...(q.examples ?? [])].map(resolveRef);
  const diagram = [...(q.diagram ?? [])].map(resolveRef);
  const persona = [...(q.persona ?? [])].map((p) => ({ card: resolveRef(p.card), personaId: p.personaId }));
  const slowerOrdinary = [...(q.slowerOrdinary ?? [])].map((s) => ({ card: resolveRef(s.card) }));
  const personaSlower = q.personaSlower ? { card: resolveRef(q.personaSlower.card), personaId: q.personaSlower.personaId } : null;
  if (personaSlower) {
    const target = byId.get(personaSlower.card)?.card;
    if (target?.variants?.[personaSlower.personaId]) {
      throw new Error(`resolve: persona variant ${personaSlower.personaId} already ran on ${personaSlower.card} (review is not pristine)`);
    }
  }
  const termsFor = (role) => (q.terms?.[role] ?? []);
  const termsPresses = [
    ...["problem", "central", "decisions"].map((role) => ({ card: resolveRef(role), terms: termsFor(role) })),
    ...pendingIds.map((id) => ({ card: id, terms: termsFor("godeeper") })),
    ...findingIds.map((id) => ({ card: id, terms: termsFor("finding") })),
  ];
  for (const t of termsPresses) {
    if (t.terms.length === 0) throw new Error(`resolve: no terms vocab for card ${t.card} (add q.terms)`);
  }
  // Expected slower replay keys, in fire order: terms first (ordinal 0
  // on pristine cards), ordinary after the undos (per-card 1..n),
  // expansion on the fresh thread reply, persona-tab on its variant.
  const ordinaryCount = {};
  const slowerExpected = [
    ...termsPresses.map((t) => `${t.card}:terms:1`),
    ...slowerOrdinary.map((s) => `${s.card}:${(ordinaryCount[s.card] = (ordinaryCount[s.card] ?? 0) + 1)}`),
    "expansion:1",
    "expansion:2",
    ...(personaSlower ? [`persona:${personaSlower.card}:1`] : []),
  ];
  return { examples, diagram, persona, personaSlower, slowerOrdinary, termsPresses, explain, explainAsk, expansionFromAskIndex: q.expansionFromAskIndex ?? 0, slugs, pendingIds, findingIds, slowerExpected };
}

/**
 * Pilot: run the ondemand set in QUESTIONS (one card's full set plus one
 * of each other kind) against the live review, measure per-kind means,
 * and project the FULL_QUESTIONS set over its counts. Throws when the
 * projection exceeds the cap, before further spend. Kinds absent from
 * the pilot fall back to the overall measured mean.
 */
async function phasePilot(token, reviewId, questionsPath, fullPath) {
  // Resolve the full plan first: phaseOndemand mutates undo stacks
  // (examples/diagram append), which would trip the pristine check.
  const full = JSON.parse(fs.readFileSync(fullPath, "utf8"));
  const fullPlan = await resolvePlan(token, reviewId, full);
  const { fired } = await phaseOndemand(token, reviewId, questionsPath);
  const byKind = {};
  for (const s of steps) {
    const kind = String(s.id).split(":")[0];
    if (kind === "reader" || kind === "auto" || kind === "auto-so-far") continue;
    if (typeof s.usd !== "number") continue;
    (byKind[kind] ??= []).push(s.usd);
  }
  const mean = (kind) => {
    const xs = byKind[kind] ?? [];
    if (xs.length > 0) return xs.reduce((a, b) => a + b, 0) / xs.length;
    const all = Object.values(byKind).flat();
    return all.length > 0 ? all.reduce((a, b) => a + b, 0) / all.length : 0;
  };
  // Project the full questions file over the live review (counts the
  // dynamic slots — pending cards, glossary, findings).
  const counts = {
    concept: fullPlan.slugs.length,
    generate: fullPlan.pendingIds.length,
    examples: fullPlan.examples.length,
    diagram: fullPlan.diagram.length,
    explain: fullPlan.explain.length,
    ask: fullPlan.explainAsk.length,
    persona: fullPlan.persona.length,
    slower: fullPlan.slowerOrdinary.length,
    "slower-terms": fullPlan.termsPresses.length,
    "slower-expansion": 2,
    "slower-persona": fullPlan.personaSlower ? 1 : 0,
  };
  const spent = costOf(tracker.totals, tracker.rates);
  const projected =
    spent +
    counts.concept * mean("concept") +
    counts.generate * mean("generate") +
    counts.examples * mean("examples") +
    counts.diagram * mean("diagram") +
    counts.explain * mean("explain") +
    counts.ask * mean("ask") +
    counts.persona * mean("persona") +
    counts.slower * mean("slower") +
    counts["slower-terms"] * mean("slower-terms") +
    counts["slower-expansion"] * mean("slower-expansion") +
    counts["slower-persona"] * mean("slower-persona");
  console.log(
    `pilot per-kind means: ${Object.entries(byKind).map(([k, xs]) => `${k}=${formatUsd(xs.reduce((a, b) => a + b, 0) / xs.length)}x${xs.length}`).join(" ")}`,
  );
  console.log(`pilot counts: ${JSON.stringify(counts)} spent=${formatUsd(spent)} projected=${formatUsd(projected)} vs cap ${formatUsd(live.capUsd)}`);
  if (projected > live.capUsd) {
    throw new Error(`pilot: projected ${formatUsd(projected)} exceeds cap ${formatUsd(live.capUsd)}; stopping before further spend.`);
  }
  return { fired, projected };
}

/**
 * List USD/MTok rates for non-pi runs. Claude Sonnet 5.5: $2 in / $10
 * out / $0.10 cache-read / $2.50 cache-write (5-min) per M — Anthropic's
 * pricing page via multiple checks Oct–Nov 2026 (cache read was $0.20
 * before Oct 7). No catalogue exists for claude; these documented list
 * rates price the cap guard and the report.
 */
const LIST_RATES = {
  "claude/sonnet": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "claude/haiku": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
};

const main = async () => {
  try {
    if (live.provider === "pi") {
      const hit = precheckModelOffered(PI_CMD, live, { env: ENV });
      console.log(`live pre-check: pi offers ${hit.provider}/${hit.model} (free, no ~/.pi read)`);
      const catalog = await fetchPiCatalog(PI_CMD, { env: ENV });
      const entry = findCatalogEntry(catalog, live);
      tracker.rates = assertPriced(entry, live);
      preflightCap({ capUsd: live.capUsd, worstCaseUsd: worstCaseTurnUsd(tracker.rates, entry), what: "one full-context turn" });
    } else {
      const key = `${live.provider}/${live.model}`;
      const rates = LIST_RATES[key];
      if (!rates) {
        console.error(`refusing: no documented list rates for ${key} (pass --provider/--model for a rated model; no fallback, no invented prices)`);
        process.exit(2);
      }
      tracker.rates = rates;
      console.log(`live pricing: ${key} at $${rates.input}/M in, $${rates.output}/M out, $${rates.cacheRead}/M cache-read, $${rates.cacheWrite}/M cache-write (documented list rates)`);
      preflightCap({ capUsd: live.capUsd, worstCaseUsd: null, what: "one full-context turn" });
    }
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(2);
  }

  let child = null;
  let token;
  if (NO_BOOT) {
    if (!DATA) throw new Error("--no-boot needs --data-dir <dir>");
    token = fs.readFileSync(path.join(DATA, "token"), "utf8").trim();
    console.log(`attached to running service on :${PORT}, data dir ${DATA}`);
  } else {
    ({ child, token } = await bootService());
  }
  let reviewId = REVIEW;
  let report = { task: "record-demo", phase: PHASE, provider: live.provider, model: live.model, capUsd: live.capUsd, steps, failures: [], degraded: [], skipped: [] };
  try {
    if (PHASE === "auto") {
      const out = await phaseAuto(token);
      reviewId = out.reviewId ?? out.id;
      report.reviewId = reviewId;
      report.dataDir = DATA;
      report.captureDir = CAPTURE;
      report.degraded = out.degraded ?? [];
    } else if (PHASE === "full") {
      // Auto + ondemand in one service boot: the live guide never goes
      // through a restart between phases.
      const out = await phaseAuto(token);
      reviewId = out.reviewId ?? out.id;
      report.reviewId = reviewId;
      report.dataDir = DATA;
      report.captureDir = CAPTURE;
      report.degraded = out.degraded ?? [];
      const od = await phaseOndemand(token, reviewId, QUESTIONS);
      report.fired = od.fired;
      report.plan = od.plan;
      report.skipped = od.skipped;
    } else if (PHASE === "pilot") {
      const out = await phasePilot(token, reviewId, QUESTIONS, FULL_QUESTIONS);
      report.reviewId = reviewId;
      report.dataDir = DATA;
      report.captureDir = CAPTURE;
      report.fired = out.fired;
      report.projectedUsd = Math.round(out.projected * 10000) / 10000;
    } else if (PHASE === "blocks") {
      // No-spend structural dump: card/block ids + finding ids + glossary,
      // for authoring the ondemand questions file against the live guide.
      const snap = (await api("GET", `/api/reviews/${reviewId}`, undefined, token)).json;
      if (!snap || !snap.pages) throw new Error(`no snapshot for review ${reviewId}`);
      const firstText = (b) => {
        const t = b.text?.standard ?? b.items?.map((it) => it.text?.standard ?? "").join(" ") ?? "";
        return String(t).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 110);
      };
      console.log(`review ${reviewId} pages:`);
      for (const p of snap.pages) {
        console.log(`- page ${p.id} (${p.kind}): ${p.title}`);
        for (const c of p.cards ?? []) {
          console.log(`  - card ${c.id}: ${c.title}`);
          for (const b of c.blocks ?? []) console.log(`    - ${b.type}:${b.id}: ${firstText(b)}`);
        }
      }
      console.log(`glossary: ${JSON.stringify((snap.glossary ?? []).map((g) => g.name))}`);
      console.log(`files: ${JSON.stringify((snap.files ?? []).map((f) => f.fileKey))}`);
      report.reviewId = reviewId;
      report.dataDir = DATA;
      report.captureDir = CAPTURE;
      report.note = "blocks dump only; no agent calls, no spend";
    } else {
      const od = await phaseOndemand(token, reviewId, QUESTIONS);
      report.reviewId = reviewId;
      report.dataDir = DATA;
      report.captureDir = CAPTURE;
      report.fired = od.fired;
      report.plan = od.plan;
      report.skipped = od.skipped;
    }
    report.spendUsd = Math.round(costOf(tracker.totals, tracker.rates) * 10000) / 10000;
    report.totals = tracker.totals;
  } catch (e) {
    report.failures.push(e instanceof Error ? e.message : String(e));
    try {
      // The failure path must carry the real tracked spend, never $0:
      // auto may have failed after creating the review, leaving the
      // outer reviewId null — recover it from the review-id file.
      if (!reviewId) {
        try { report.reviewId = fs.readFileSync(path.join(DATA, "review-id.txt"), "utf8").trim() || undefined; } catch { /* no review yet */ }
      }
      const rid = reviewId ?? report.reviewId;
      const jobs = rid ? (await api("GET", `/api/jobs?review=${rid}`, undefined, token)).json?.jobs ?? [] : [];
      const rates = tracker.rates ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
      const { totals, spendUsd } = failureReportSpend({ jobsUsage: usageOf(jobs), trackedTotals: tracker.totals, rates });
      report.totals = totals;
      report.spendUsd = spendUsd;
    } catch { /* report what we have */ }
    console.error(`FAILED: ${report.failures.join("; ")}`);
  } finally {
    if (child && !KEEP_UP) await stopService(child);
    if (child && KEEP_UP) console.log(`service kept up: pid ${child.pid} on :${PORT}, data dir ${DATA}, review ${reviewId ?? "(none)"} — kill it by PID when done`);
  }
  const file = writeLiveReport({ dir: path.join(ROOT, "test-results"), ...report });
  console.log(`steps:\n${steps.map((s) => `- ${s.id}: ${formatUsd(s.usd)}`).join("\n")}`);
  console.log(`total ${formatUsd(report.spendUsd ?? 0)} vs cap ${formatUsd(live.capUsd)}; report ${file}`);
  console.log(`data dir: ${DATA}; capture: ${CAPTURE}${reviewId ? `; review: ${reviewId}` : ""}`);
  if (report.failures.length > 0) process.exit(1);
};

await main();
