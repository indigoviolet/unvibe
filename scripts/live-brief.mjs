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
// Hermetic credentials: the service AND the agent sessions run under a
// SCRATCH HOME holding only pi's auth (transplanted, nothing else: no
// gh config, no git credentials, no unvibe data). UNVIBE_TEST=1 puts the
// service's command runner behind the test guard, which confines gh/git
// to the harness fake bin dir (the journeys' mechanism): the fake `gh`
// serves the pilot PR reads from frozen public data, refuses every
// mutating command, and logs each call (audited after the run); `git`
// delegates to the real binary for anonymous local/network reads and
// refuses `push`. pi resolves on PATH with its transplanted login. Full
// access stays off (brief turns run lockdown, read-only).
//
// Builds ONE brief on public urllib3 PRs through the BUILT service with
// real agents: a 1-PR check first, then the two-PR stack. Requires built
// service (`mise run build`) and a logged-in `pi` CLI to transplant.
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
  resolvePiCmd,
  selectLiveModel,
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
const SHOME = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-live-brief-home-"));
const FAKEBIN = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-live-brief-bin-"));
const REPORT_DIR = path.join(ROOT, "test-results", "475-pilot");
fs.mkdirSync(REPORT_DIR, { recursive: true });

// Scratch HOME holds ONLY pi's auth (transplanted). Nothing else:
// no gh config, no git credentials, no unvibe data.
fs.mkdirSync(path.join(SHOME, ".pi", "agent"), { recursive: true });
fs.copyFileSync(
  path.join(os.homedir(), ".pi", "agent", "auth.json"),
  path.join(SHOME, ".pi", "agent", "auth.json"),
);
fs.chmodSync(path.join(SHOME, ".pi", "agent", "auth.json"), 0o600);

// Frozen public PR data served by the fake gh (reads only).
const DESC_5020 = fs.readFileSync(
  path.join(ROOT, "fixtures", "urllib3-5020", "description.md"),
  "utf8",
);
const PR_5020 = {
  title: "Unfold obsolete folded response headers",
  body: DESC_5020,
  author: "teammate",
  state: "MERGED",
  baseRefName: "main",
  headRefName: "fix-obsolete-folded-headers",
  headRefOid: "00162b2030837429af8f2de8ef07b602d910cbbd",
};
const PR_5177 = {
  title: "replace bare CR/LF and NUL in response header values with SP",
  body: "`http.client` accepts bare-LF line endings and joins a whitespace-led continuation line onto the previous header, so a response such as `Set-Cookie: sessionid=abc\\n evil=INJECTED` reaches urllib3 with a raw `\\n` in the value. That isn't an `obs-fold` (RFC 9112 defines it as `OWS CRLF RWS`), so `_normalize_header_value` leaves it alone and the line break ends up in `response.headers`, `response.info()` (read by `http.cookiejar`) and `getheader()`. RFC 9110 section 5.5 says a recipient of CR, LF or NUL within a field value must reject the message or replace each one with SP, and that leading and trailing whitespace isn't part of the field value. This keeps the obs-fold handling as it is, replaces any CR, LF or NUL left in a value with a space, and trims leading and trailing SP and HTAB.\n",
  author: "teammate",
  state: "MERGED",
  baseRefName: "main",
  headRefName: "bare-lf-header-unfold",
  headRefOid: "19838dfe45b3fd68f04bca237c9252331e21ca7c",
};
function prViewJson(p) {
  return JSON.stringify({
    title: p.title,
    body: p.body,
    author: { login: p.author },
    state: p.state,
    isDraft: false,
    reviewDecision: "",
    reviewRequests: [],
    latestReviews: [],
    baseRefName: p.baseRefName,
    headRefName: p.headRefName,
    headRefOid: p.headRefOid,
  });
}

const GH_LOG = path.join(REPORT_DIR, "gh-calls.log");
// Fresh audit trail per run (append would mix runs).
try {
  fs.rmSync(GH_LOG, { force: true });
} catch {
  // ignore
}
const REAL_GIT = spawnSync("command -v git", { shell: true, encoding: "utf8" }).stdout.trim();
if (!REAL_GIT) {
  console.error("no git on PATH");
  process.exit(2);
}
// Fake `gh` (issue #370 confinement: UNVIBE_TEST_BIN_DIR + guard force
// the service to resolve gh here): frozen public reads, every mutating
// command refused, each call logged for the post-run audit.
fs.writeFileSync(
  path.join(FAKEBIN, "gh"),
  `#!/bin/sh
printf '%s\\n' "$*" >> "${GH_LOG}"
if [ "$1" = "api" ] && [ "$2" = "graphql" ]; then
  echo '{"data":{"repository":{"pullRequests":{"pageInfo":{"hasNextPage":false,"endCursor":null},"nodes":[]}}}}'
  exit 0
fi
if [ "$1" = "pr" ] && [ "$2" = "view" ]; then
  case "$3" in
    5020) printf '%s' '${prViewJson(PR_5020).replace(/'/g, "'\\''")}' ;;
    5177) printf '%s' '${prViewJson(PR_5177).replace(/'/g, "'\\''")}' ;;
    *) echo "pilot gh: unknown PR: $3 ($*)" >&2; exit 1 ;;
  esac
  exit 0
fi
if [ "$1" = "api" ] && [ "$2" = "user" ]; then echo '{"login":"pilot-fake"}'; exit 0; fi
if [ "$1" = "auth" ] && [ "$2" = "status" ]; then echo "pilot gh: no login in this environment (reads are served, writes refused)"; exit 1; fi
if [ "$1" = "repo" ] && [ "$2" = "clone" ]; then
  repo="$3"; dest="$4"
  exec "${REAL_GIT}" clone --filter=blob:none "https://github.com/$repo.git" "$dest"
fi
case "$*" in
  *"-X POST"*|*"-X PUT"*|*"-X PATCH"*|*"-X DELETE"*|*"--method POST"*|*"--method PUT"*|*"--method PATCH"*|*"--method DELETE"*)
    echo "pilot gh: mutating api call refused" >&2; exit 1 ;;
esac
if [ "$1" = "pr" ] || [ "$1" = "issue" ]; then
  case "$2" in create|comment|edit|merge|close|reopen|ready|lock|unlock|delete|transfer|pin|unpin) echo "pilot gh: mutating $1 call refused" >&2; exit 1 ;; esac
fi
if [ "$1" = "repo" ]; then
  case "$2" in create|delete|fork|sync|rename|edit|deploy-key|secret|variable) echo "pilot gh: mutating repo call refused" >&2; exit 1 ;; esac
fi
if [ "$1" = "release" ] && [ "$2" != "view" ] && [ "$2" != "list" ]; then echo "pilot gh: release write refused" >&2; exit 1; fi
if [ "$1" = "gist" ] && [ "$2" = "create" ]; then echo "pilot gh: gist create refused" >&2; exit 1; fi
if [ "$1" = "auth" ] && [ "$2" != "status" ]; then echo "pilot gh: auth change refused" >&2; exit 1; fi
if [ "$1" = "workflow" ] && [ "$2" = "run" ]; then echo "pilot gh: workflow run refused" >&2; exit 1; fi
echo "pilot gh: unexpected call: $*" >&2; exit 1
`,
  { mode: 0o755 },
);
// Fake `git`: real binary for anonymous local/network reads; push refused.
fs.writeFileSync(
  path.join(FAKEBIN, "git"),
  `#!/bin/sh
if [ "$1" = "push" ]; then echo "pilot git: push refused" >&2; exit 1; fi
exec "${REAL_GIT}" "$@"
`,
  { mode: 0o755 },
);
// Fake login shell so the service resolves the harness fakes the way the
// journeys do (issue #370): the shell probe puts FAKEBIN first.
fs.writeFileSync(
  path.join(FAKEBIN, "fakeshell"),
  `#!/bin/sh\nprintf "__UNVIBE_PATH_START__%s__UNVIBE_PATH_END__\\n" "${FAKEBIN}:$PATH"\n`,
  { mode: 0o755 },
);

const ENV = {
  ...process.env,
  HOME: SHOME,
  UNVIBE_DATA_DIR: DATA,
  UNVIBE_PORT: String(PORT),
  UNVIBE_IDLE_MS: "0",
  UNVIBE_TEST: "1",
  UNVIBE_TEST_BIN_DIR: FAKEBIN,
  PATH: `${FAKEBIN}${path.delimiter}${process.env.PATH ?? ""}`,
  SHELL: path.join(FAKEBIN, "fakeshell"),
};
delete ENV.UNVIBE_AGENT; // default ACP runner (real agents, opted in below)
delete ENV.GITHUB_TOKEN; // PRD §15: gh runs with GITHUB_TOKEN unset
delete ENV.GH_TOKEN;
delete ENV.VITEST;
delete ENV.NODE_ENV;
ENV.UNVIBE_ALLOW_LIVE_AGENT = "1";

// Pre-spend assertions: fail BEFORE any spend when the sandbox leaks.
function assertSandbox() {
  const problems = [];
  if (ENV.HOME !== SHOME) problems.push("HOME is not the scratch dir");
  if (ENV.GITHUB_TOKEN !== undefined || ENV.GH_TOKEN !== undefined) {
    problems.push("token env present");
  }
  if (ENV.UNVIBE_TEST !== "1" || ENV.UNVIBE_TEST_BIN_DIR !== FAKEBIN) {
    problems.push("guard confinement not configured");
  }
  for (const leak of [".config/gh", ".gitconfig", ".git-credentials", "git-credential-cache"]) {
    if (fs.existsSync(path.join(SHOME, leak))) problems.push(`scratch HOME leaks ${leak}`);
  }
  if (!fs.existsSync(path.join(SHOME, ".pi", "agent", "auth.json"))) {
    problems.push("pi auth missing from scratch HOME");
  }
  // The fake serves reads...
  const view = spawnSync(path.join(FAKEBIN, "gh"), ["pr", "view", "5020", "--json", "title"], {
    encoding: "utf8",
  });
  if (view.status !== 0 || !view.stdout.includes("Unfold obsolete folded response headers")) {
    problems.push("fake gh does not serve PR reads");
  }
  // ...refuses writes...
  const comment = spawnSync(path.join(FAKEBIN, "gh"), ["pr", "comment", "5020", "--body", "x"], {
    encoding: "utf8",
  });
  if (comment.status === 0) problems.push("fake gh allowed a write");
  // ...and reports no real login.
  const auth = spawnSync(path.join(FAKEBIN, "gh"), ["auth", "status"], { encoding: "utf8" });
  if (auth.status === 0) problems.push("fake gh reports a real login");
  // The agent login works under the scratch HOME (free, no spend).
  const models = spawnSync(PI_CMD[0], [...PI_CMD.slice(1), "--list-models"], {
    env: { ...process.env, HOME: SHOME },
    encoding: "utf8",
    timeout: 60000,
  });
  if (models.status !== 0 || !models.stdout.includes(live.model)) {
    problems.push("pi login missing under scratch HOME");
  }
  if (problems.length > 0) {
    console.error(`sandbox assertions failed (no spend yet): ${problems.join("; ")}`);
    process.exit(3);
  }
  console.log("sandbox assertions passed: scratch HOME, confined fakes, pi login present, no real gh login");
}
assertSandbox();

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
console.log(`live brief service at ${origin} (scratch HOME, confined fakes)`);

const out = { task: "test:live:brief", provider: "pi", model: live.model, capUsd: live.capUsd, failures: [] };
const put = async (patch) => {
  const r = await api("PUT", "/api/settings", patch, token);
  return { ok: r.code === 200, status: r.code, raw: r.raw, detail: (r.json?.errors ?? [r.raw.slice(0, 200)]).join("; "), body: r.json };
};
const get = async () => (await api("GET", "/api/settings", undefined, token)).json;
try {
  // Pin main (Guide persona) + small to the live model (issue #292/#414).
  await selectLiveModel(put, { provider: "pi", model: live.model }, ["main"], get);
  await selectLiveModel(put, { provider: "pi", model: live.model }, ["small"], get);
  // Design-brief gate on (the pilot exercises the gated path end to end).
  const gate = await put({ experimental: { explainTerms: false, markdownDocs: false, designBrief: true } });
  if (!gate.ok) throw new Error(`gate patch -> ${gate.status}: ${gate.detail}`);
  // Clone urllib3 through the confined clone path (public repo; the fake
  // gh delegates the clone to real git, anonymously).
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
  // gh audit: every call was a read through the confined fake (writes
  // are refused by construction); list anything suspicious.
  const calls = fs.existsSync(GH_LOG) ? fs.readFileSync(GH_LOG, "utf8") : "";
  const writes = calls.split("\n").filter((l) => /refused/i.test(l));
  out.ghCalls = calls.split("\n").filter(Boolean).length;
  out.ghRefused = writes;
  if (calls.split("\n").filter(Boolean).length === 0) {
    out.failures.push("gh audit log is empty: the confined fake saw no calls");
  }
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
