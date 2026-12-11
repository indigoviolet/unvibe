/*global console process setTimeout clearTimeout Buffer */
// Live design-brief pilot (issue #475), run as:
//   mise run test:live:brief [--provider pi] [--model muse-spark-1.3-contributor] --cap 5
//
// Default provider is pi with muse-spark-1.3-contributor (issue #292);
// --cap (USD) is required: spend is tracked job by job (failed jobs
// included) and the run stops over the cap. Free pre-checks
// (pi --list-models, pi catalogue pricing) run before any spend; the
// spend + per-run report lands in test-results/475-pilot/ (gitignored).
//
// Builds ONE brief on public urllib3 PRs (read-only GitHub access)
// through the BUILT service with real agents: a 1-PR check first, then
// the two-PR stack. The gh binary the service sees is a shim that
// passes reads through and refuses every mutating command (logged and
// audited after the run); the brief pipeline never posts. Requires
// built service (`mise run build`) and a logged-in `pi` CLI.
//
// Never run by `mise run check`.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertPriced,
  costOf,
  createSpendTracker,
  fetchPiCatalog,
  findCatalogEntry,
  formatUsd,
  parseLiveArgs,
  precheckModelOffered,
  preflightCap,
  selectLiveModel,
  resolvePiCmd,
  worstCaseTurnUsd,
  writeLiveReport,
} from "./live-pi-lib.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "packages", "service", "dist", "index.js");
if (!fs.existsSync(CLI)) {
  console.error(`missing build: ${CLI} (run \`mise run build\` first)`);
  process.exit(2);
}

const args = process.argv.slice(2);
const portIdx = args.indexOf("--port");
const PORT = portIdx >= 0 ? Number(args[portIdx + 1]) : 4596;
const live = (() => {
  try {
    return parseLiveArgs(args); // --provider/--model/--cap/--allow-unpriced (issue #292)
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(2);
  }
})();
if (live.provider !== "pi") {
  console.error("test:live:brief runs on pi only (issue #292)");
  process.exit(2);
}
const PI_CMD = resolvePiCmd();

// Free pre-checks first: model offered + priced, cap covers worst case.
precheckModelOffered(PI_CMD, { provider: "pi", model: live.model });
const catalog = await fetchPiCatalog(PI_CMD);
const entry = findCatalogEntry(catalog, { provider: "pi", model: live.model });
assertPriced(entry, { provider: "pi", model: live.model, allowUnpriced: live.allowUnpriced });
preflightCap({ capUsd: live.capUsd, worstCaseUsd: worstCaseTurnUsd(entry, 3), what: "3 brief turns" });
const piRates = assertPriced(entry, { provider: "pi", model: live.model, allowUnpriced: live.allowUnpriced });
const spend = createSpendTracker(piRates, live.capUsd);

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-live-brief-data-"));
const SHIM = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-live-brief-bin-"));
const REPORT_DIR = path.join(ROOT, "test-results", "475-pilot");
fs.mkdirSync(REPORT_DIR, { recursive: true });

// Write-blocking gh shim: reads pass through to the real gh (public
// data only in this run); every mutating command is refused and logged.
const REAL_GH = spawnSync("command -v gh", { shell: true, encoding: "utf8" }).stdout.trim();
if (!REAL_GH) {
  console.error("no gh on PATH (needed for public-PR reads)");
  process.exit(2);
}
const GH_LOG = path.join(REPORT_DIR, "gh-calls.log");
fs.writeFileSync(
  path.join(SHIM, "gh"),
  `#!/bin/sh
printf '%s\\n' "$*" >> "${GH_LOG}"
case "$*" in
  *"-X POST"*|*"-X PUT"*|*"-X PATCH"*|*"-X DELETE"*|*"--method POST"*|*"--method PUT"*|*"--method PATCH"*|*"--method DELETE"*)
    echo "pilot gh: mutating api call refused" >&2; exit 1 ;;
esac
if [ "$1" = "pr" ]; then
  case "$2" in create|comment|edit|merge|close|reopen|ready|lock|unlock|diff-check) echo "pilot gh: mutating pr call refused" >&2; exit 1 ;; esac
fi
if [ "$1" = "issue" ]; then
  case "$2" in create|comment|edit|close|reopen|delete|transfer|pin|unpin|lock|unlock) echo "pilot gh: mutating issue call refused" >&2; exit 1 ;; esac
fi
if [ "$1" = "repo" ]; then
  case "$2" in create|delete|fork|sync|rename|edit|deploy-key|secret|variable) echo "pilot gh: mutating repo call refused" >&2; exit 1 ;; esac
fi
if [ "$1" = "release" ]; then
  case "$2" in create|delete|upload|edit) echo "pilot gh: mutating release call refused" >&2; exit 1 ;; esac
fi
if [ "$1" = "auth" ] && [ "$2" != "status" ]; then echo "pilot gh: auth change refused" >&2; exit 1; fi
if [ "$1" = "gist" ] && [ "$2" = "create" ]; then echo "pilot gh: gist create refused" >&2; exit 1; fi
exec "${REAL_GH}" "$@"
`,
  { mode: 0o755 },
);

const ENV = {
  ...process.env,
  UNVIBE_DATA_DIR: DATA,
  UNVIBE_PORT: String(PORT),
  UNVIBE_IDLE_MS: "0",
  PATH: `${SHIM}${path.delimiter}${process.env.PATH ?? ""}`,
};
delete ENV.UNVIBE_AGENT; // default ACP runner (real agents)
delete ENV.GITHUB_TOKEN; // PRD §15: gh runs with GITHUB_TOKEN unset
delete ENV.GH_TOKEN;
ENV.UNVIBE_ALLOW_LIVE_AGENT = "1";

function api(method, apiPath, body, token) {
  return new Promise((resolve) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request(
      {
        host: "127.0.0.1",
        port: PORT,
        path: apiPath,
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(payload ? { "content-type": "application/json", "content-length": payload.length } : {}),
        },
      },
      (res) => {
        let data = "";
        res.on("data", (d) => (data += d));
        res.on("end", () => {
          let json = null;
          try {
            json = JSON.parse(data);
          } catch {
            // leave null
          }
          resolve({ code: res.statusCode, json, raw: data });
        });
      },
    );
    req.on("error", (e) => resolve({ code: 0, json: null, raw: String(e) }));
    if (payload) req.write(payload);
    req.end();
  });
}

function jobsUsage(jobs) {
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

const child = spawn(process.execPath, [CLI], { env: ENV, stdio: ["ignore", "pipe", "pipe"] });
let origin = "";
let token = "";
const started = await new Promise((resolve) => {
  let out = "";
  const timer = setTimeout(() => resolve(false), 60_000);
  child.stdout?.on("data", (d) => {
    out += d.toString();
    const m = out.match(/Unvibe listening on (http:\/\/(?:unvibe\.localhost|127\.0\.0\.1):\d+)\/\?token=(\S+)/);
    if (m) {
      clearTimeout(timer);
      origin = m[1];
      token = m[2];
      resolve(true);
    }
  });
  child.stderr?.on("data", () => {});
  child.on("exit", () => {
    clearTimeout(timer);
    resolve(false);
  });
});
if (!started) {
  console.error("service did not start");
  try {
    child.kill();
  } catch {
    // ignore
  }
  process.exit(2);
}
console.log(`live brief service at ${origin}`);

const out = { task: "test:live:brief", provider: "pi", model: live.model, capUsd: live.capUsd, failures: [] };
const put = async (patch) => {
  const r = await api("PUT", "/api/settings", patch, token);
  return { ok: r.code === 200, status: r.code, raw: r.raw, detail: (r.json?.errors ?? [r.raw.slice(0, 200)]).join("; "), body: r.json };
};
try {
  // Pin main (Guide persona) + small to the live model (issue #292/#414).
  const get = async () => (await api("GET", "/api/settings", undefined, token)).json;
  try {
    await selectLiveModel(put, { provider: "pi", model: live.model }, ["main"], get);
    await selectLiveModel(put, { provider: "pi", model: live.model }, ["small"], get);
  } catch (e) {
    throw new Error(e instanceof Error ? e.message : String(e));
  }
  // Design-brief gate on (the pilot exercises the gated path end to end).
  const gate = await put({ experimental: { explainTerms: false, markdownDocs: false, designBrief: true } });
  if (!gate.ok) throw new Error(`gate patch -> ${gate.status}: ${gate.detail}`);
  // Clone urllib3 through the real clone path (public repo, read-only).
  const added = await api("POST", "/api/repos", { url: "https://github.com/urllib3/urllib3" }, token);
  if (added.code !== 200) throw new Error(`repo add -> ${added.code}: ${added.raw.slice(0, 300)}`);
  // The synthetic demo entry shares owner/name with the real PRs — skip it.
  const repo = added.json.repos.find((r) => r.owner === "urllib3" && r.name === "urllib3" && r.id !== "demo");
  if (!repo) throw new Error("urllib3 not registered after clone");
  out.repoId = repo.id;

  async function buildBrief(name, prs) {
    const step = { name, prs, failures: [] };
    const created = await api("POST", "/api/briefs", { prs: prs.map((pr) => ({ repoId: repo.id, pr })) }, token);
    if (created.code !== 202) {
      step.failures.push(`create -> ${created.code}: ${created.raw.slice(0, 300)}`);
      return step;
    }
    const id = created.json.review.id;
    step.reviewId = id;
    console.log(`${name}: brief ${id} building…`);
    const t0 = Date.now();
    const deadline = Date.now() + 20 * 60_000;
    let snap = null;
    for (;;) {
      await new Promise((r) => setTimeout(r, 5000));
      const got = await api("GET", `/api/reviews/${id}`, undefined, token);
      if (got.code !== 200) {
        step.failures.push(`GET review -> ${got.code}`);
        break;
      }
      snap = got.json;
      const root = (snap.pages ?? []).find((p) => p.id === "root");
      const liveJobs = await api("GET", `/api/jobs?review=${id}`, undefined, token);
      const busy = (liveJobs.json?.jobs ?? []).some((j) => ["running", "backing-off", "queued"].includes(j.state));
      {
        const estimate = spend.usd() + costOf(jobsUsage(liveJobs.json?.jobs), piRates);
        if (estimate > live.capUsd) {
          step.failures.push(`cap exceeded mid-run: ${formatUsd(estimate)} > ${formatUsd(live.capUsd)}`);
          break;
        }
      }
      const n = root?.cards.length ?? 0;
      console.log(`  t=${Math.round((Date.now() - t0) / 1000)}s cards=${n} busy=${busy}`);
      if (n >= 5 && !busy) break;
      if (Date.now() > deadline) {
        step.failures.push("brief did not build within 20 minutes");
        break;
      }
    }
    if (snap) {
      step.seconds = Math.round((Date.now() - t0) / 100) / 10;
      step.titles = ((snap.pages ?? []).find((p) => p.id === "root")?.cards ?? []).map((c) => c.title);
      step.cards = ((snap.pages ?? []).find((p) => p.id === "root")?.cards ?? []).length;
      const u = snap.usageTotals ?? {};
      step.inputTokens = u.inputTokens ?? 0;
      step.outputTokens = u.outputTokens ?? 0;
      const jobs = await api("GET", `/api/jobs?review=${id}`, undefined, token);
      spend.add(jobsUsage(jobs.json?.jobs));
      step.spendUsd = Math.round(spend.usd() * 10000) / 10000;
      const cards = ((snap.pages ?? []).find((p) => p.id === "root")?.cards ?? []).map((c) => ({
        title: c.title,
        blocks: c.blocks,
      }));
      const strip = (html) =>
        String(html ?? "")
          .replace(/<[^>]*>/g, "")
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">")
          .replace(/&amp;/g, "&")
          .replace(/&quot;/g, '"');
      const textOf = (card) =>
        `## ${card.title}\n\n${(card.blocks ?? [])
          .map((b) => {
            if (typeof b.text === "string") return strip(b.text);
            if (typeof b.html === "string") return strip(b.html);
            if (Array.isArray(b.items)) return b.items.map((it) => `- ${strip(it.html)}`).join("\n");
            return "";
          })
          .filter(Boolean)
          .join("\n\n")}`;
      fs.writeFileSync(
        path.join(REPORT_DIR, `${name}.json`),
        `${JSON.stringify({ task: out.task, step, usageTotals: u }, null, 2)}\n`,
      );
      fs.writeFileSync(path.join(REPORT_DIR, `${name}.md`), `${cards.map(textOf).join("\n\n")}\n`);
    }
    return step;
  }

  // 1-PR check first: a single public PR must produce the five sections.
  out.onePr = await buildBrief("one-pr-5020", [5020]);
  if (out.onePr.failures.length === 0 && out.onePr.cards === 5) {
    // The stack: two related public PRs.
    out.stack = await buildBrief("stack-5020-5177", [5020, 5177]);
  } else {
    out.stack = { name: "stack-5020-5177", skipped: "1-PR check did not produce five sections" };
  }
  // Final priced spend (all jobs, failed included).
  out.spendUsd = Math.round(spend.usd() * 10000) / 10000;
  // gh audit: prove nothing posted (every call was a read).
  const calls = fs.existsSync(GH_LOG) ? fs.readFileSync(GH_LOG, "utf8") : "";
  const writes = calls.split("\n").filter((l) => /create|comment|edit|merge|close|reopen|fork|delete|POST|PUT|PATCH|DELETE/i.test(l) && !/pulls\/\d+\/(comments|reviews)/i.test(l) && !/pr view/i.test(l));
  out.ghCalls = calls.split("\n").filter(Boolean).length;
  out.ghWriteAttempts = writes;
  if (writes.length > 0) out.failures.push(`gh write attempts observed: ${writes.slice(0, 3).join(" | ")}`);
} catch (e) {
  out.failures.push(e instanceof Error ? `${e.message} :: ${e.stack?.split("\n").slice(0, 4).join(" | ")}` : String(e));
} finally {
  try {
    child.kill();
  } catch {
    // ignore
  }
}
writeLiveReport({ dir: REPORT_DIR, ...out });
console.log(`live brief done: failures=${out.failures.length} spend=${out.spendUsd !== undefined ? formatUsd(out.spendUsd) : "n/a"}`);
if (out.failures.length > 0) process.exit(1);
