#!/usr/bin/env node
/*global console process URL */
/**
 * `mise run test:affected` (issue #358): the pre-fold / pre-report check.
 *
 * 1. Prints the changed files since the base (default: merge-base with
 *    `main-rc`; `--base <ref>` overrides), the fast-suite scope (issue
 *    #462: web-only diffs skip the service and shared vitest suites) and
 *    the extra specs the trigger table pulls in, with reasons — before
 *    running anything.
 * 2. Runs the fast suite: the full `mise run check` normally, or lint +
 *    typecheck (all packages) + web vitest only when the diff touches
 *    nothing outside `packages/web/` (see `selectFastScope` in
 *    `scripts/test-affected-lib.mjs`).
 * 3. Runs the needed builds once (`build`, `demo:build`: the same deps as
 *    `mise run test:e2e`, so `*-service` specs never hit a stale bundle).
 * 4. Runs Playwright on the import-graph-affected specs
 *    (`--only-changed=<base>`, resolved by Playwright itself at runtime).
 * 5. Runs the trigger specs as a separate invocation: positional spec args
 *    AND with `--only-changed`, so they must not share one command line.
 *
 * `--dry-run` prints the choice (changed files, trigger specs + reasons,
 * the exact commands) and runs nothing. `--list` prints the spec
 * catalogue (repo-relative path + `// covers:` line per spec) and exits
 * without running anything. `--also <spec>...` adds agent-chosen specs
 * (repo- or runner-relative paths, repeatable) to the automatic
 * selection; they print separately from it.
 *
 * Unknown args are forwarded to both Playwright invocations.
 * macOS + Linux: plain node (no shell tricks); git via execFile.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_BASE_BRANCH,
  formatCatalogLine,
  normalizeRel,
  resolveAlsoSpecs,
  selectFastScope,
  selectTriggerSpecs,
  toRunnerPath,
} from "./test-affected-lib.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const WEB_DIR = path.join(ROOT, "packages", "web");
const E2E_DIR = path.join(WEB_DIR, "e2e");

function git(args, cwd = ROOT) {
  return execFileSync("git", args, { encoding: "utf8", cwd, stdio: "pipe" }).trim();
}

function resolveBase(explicit) {
  if (explicit) return { base: explicit, how: `--base ${explicit}` };
  try {
    const base = git(["merge-base", "HEAD", DEFAULT_BASE_BRANCH]);
    return { base, how: `merge-base HEAD ${DEFAULT_BASE_BRANCH}` };
  } catch {
    throw new Error(
      `test:affected: cannot resolve merge-base with ${DEFAULT_BASE_BRANCH} ` +
        `(missing locally and no origin ref?). Pass an explicit base: ` +
        `mise run test:affected -- --base <ref>`,
    );
  }
}

function changedPaths(base) {
  const out = new Set();
  try {
    const diff = git(["diff", "--name-only", base, "--", "."]);
    for (const line of diff.split("\n")) {
      if (line.trim()) out.add(normalizeRel(line.trim()));
    }
  } catch {
    // Unresolvable base (e.g. shallow): fall through to untracked only.
  }
  try {
    const untracked = git(["ls-files", "--others", "--exclude-standard"]);
    for (const line of untracked.split("\n")) {
      if (line.trim()) out.add(normalizeRel(line.trim()));
    }
  } catch {
    // Ignore: selection just misses untracked files.
  }
  return [...out].sort();
}

function walkSpecs(dir) {
  const found = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      found.push(...walkSpecs(full));
    } else if (entry.endsWith(".spec.ts") && !entry.endsWith(".disabled.spec.ts")) {
      found.push(full);
    }
  }
  return found;
}

function buildCatalog() {
  return walkSpecs(E2E_DIR).map((full) => ({
    file: normalizeRel(path.relative(ROOT, full)),
    text: readFileSync(full, "utf8"),
  }));
}

function run(cmd, args, cwd, extraEnv = {}) {
  const r = spawnSync(cmd, args, { cwd, stdio: "inherit", env: { ...process.env, ...extraEnv } });
  if (r.error) throw r.error;
  return r.status ?? 1;
}

/**
 * Run commands concurrently (stdio inherited, so output interleaves —
 * same as `mise run check`'s parallel depends). Resolves with the first
 * nonzero exit code, or 0 when every command succeeds.
 */
function runParallel(cmds, cwd) {
  return new Promise((resolve) => {
    let pending = cmds.length;
    let failed = 0;
    if (pending === 0) {
      resolve(0);
      return;
    }
    for (const [cmd, args] of cmds) {
      const child = spawn(cmd, args, { cwd, stdio: "inherit" });
      let settled = false;
      const finish = (code) => {
        if (settled) return;
        settled = true;
        if (code !== 0) failed = code;
        if (--pending === 0) resolve(failed);
      };
      child.on("error", (err) => {
        console.error(`test:affected: failed to start ${cmd}: ${err.message}`);
        finish(1);
      });
      child.on("close", (code) => finish(code ?? 1));
    }
  });
}

/**
 * Browser runs go at normal speed: Playwright's default workers
 * (`min(4, cores/2)`, playwright.config.ts) and no CPU throttle. Set
 * `UNVIBE_E2E_WORKERS=1 UNVIBE_E2E_CPU_THROTTLE=4` in the environment
 * only to reproduce a specific timing flake; they pass straight through.
 */

async function main() {
  const argv = process.argv.slice(2);
  const dryRun = argv.includes("--dry-run");
  const listOnly = argv.includes("--list");
  const alsoRequested = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] !== "--also") continue;
    let j = i + 1;
    if (j >= argv.length || argv[j].startsWith("--")) {
      console.error("test:affected: --also needs at least one spec path argument");
      process.exit(2);
    }
    while (j < argv.length && !argv[j].startsWith("--")) {
      alsoRequested.push(argv[j]);
      j++;
    }
    i = j - 1;
  }
  const alsoValues = new Set(alsoRequested);
  const baseIdx = argv.indexOf("--base");
  const explicitBase = baseIdx >= 0 ? argv[baseIdx + 1] : undefined;
  if (baseIdx >= 0 && !explicitBase) {
    console.error("test:affected: --base needs a ref argument");
    process.exit(2);
  }
  const forwarded = argv.filter((a, i) => {
    if (a === "--dry-run" || a === "--list") return false;
    if (a === "--also" || alsoValues.has(a)) return false;
    if (i === baseIdx || i === baseIdx + 1) return false;
    return true;
  });

  const { base, how } = resolveBase(explicitBase);
  const catalog = buildCatalog();

  if (listOnly) {
    const lines = catalog.map((c) => formatCatalogLine(c.file, c.text)).sort();
    console.log(`test:affected: ${lines.length} spec(s) in catalogue:`);
    for (const line of lines) console.log(`  ${line}`);
    return 0;
  }

  const also = resolveAlsoSpecs(alsoRequested, catalog.map((c) => c.file));
  if (also.missing.length > 0) {
    console.error(
      `test:affected: --also spec(s) not in the e2e catalogue: ${also.missing.join(", ")}\n` +
        "test:affected: see `mise run test:affected -- --list` for the catalogue",
    );
    process.exit(2);
  }
  if (also.tour.length > 0) {
    console.error(
      `test:affected: --also tour spec(s) never run in the affected run: ${also.tour.join(", ")}\n` +
        "test:affected: run them with `mise run visual-tour` instead",
    );
    process.exit(2);
  }
  const changed = changedPaths(base);
  const fastScope = selectFastScope(changed);
  const triggers = selectTriggerSpecs(changed, catalog);
  const runnerPaths = triggers.map((t) => toRunnerPath(t.file));
  const alsoRunnerPaths = also.resolved.map(toRunnerPath);

  console.log(`test:affected: base ${base} (${how})`);
  console.log(`test:affected: ${changed.length} changed path(s) since base:`);
  for (const p of changed) console.log(`  changed  ${p}`);
  if (changed.length === 0) console.log("  (none: only the import-graph set applies)");
  console.log(`test:affected: fast scope: ${fastScope.scope} (${fastScope.reason})`);
  console.log(`test:affected: ${triggers.length} trigger spec(s):`);
  for (const t of triggers) {
    console.log(`  trigger  ${toRunnerPath(t.file)}`);
    for (const r of t.reasons) console.log(`             why: ${r}`);
  }
  if (triggers.length === 0) console.log("  (none)");
  console.log(`test:affected: ${alsoRunnerPaths.length} --also spec(s) (agent-selected):`);
  for (const p of alsoRunnerPaths) console.log(`  also     ${p}`);
  if (alsoRunnerPaths.length === 0) console.log("  (none: pass --also for journeys covering the changed screens)");
  console.log(
    "test:affected: import-graph specs resolve at runtime via " +
      `playwright test --only-changed=${base}`,
  );

  const extraPaths = [...runnerPaths];
  for (const p of alsoRunnerPaths) {
    if (!extraPaths.includes(p)) extraPaths.push(p);
  }
  if (dryRun) {
    console.log("test:affected: --dry-run, running nothing. Would run, in order:");
    if (fastScope.scope === "web-only") {
      console.log("  mise run lint + typecheck + typecheck:tests (in parallel, as check does)");
      console.log("  npm run build --workspace @unvibe/shared && npm run test:fast --workspace @unvibe/web");
    } else {
      console.log("  mise run check");
    }
    console.log("  mise run build && mise run demo:build");
    console.log("  browser runs use Playwright's default workers, no CPU throttle");
    console.log(
      `  [packages/web] npx playwright test --only-changed=${base}` +
        (forwarded.length > 0 ? ` ${forwarded.join(" ")}` : ""),
    );
    if (extraPaths.length > 0) {
      console.log(
        `  [packages/web] npx playwright test ${extraPaths.join(" ")}` +
          (forwarded.length > 0 ? ` ${forwarded.join(" ")}` : ""),
      );
    }
    return 0;
  }

  let code;
  if (fastScope.scope === "web-only") {
    // Web-only diff (#462): lint + typecheck stay whole-repo (cheap;
    // catches shared-type breaks) and run in parallel as `check` does;
    // only the web vitest suite runs.
    code = await runParallel(
      [
        ["mise", ["run", "lint"]],
        ["mise", ["run", "typecheck"]],
        ["mise", ["run", "typecheck:tests"]],
      ],
      ROOT,
    );
    if (code !== 0) return code;
    code = run("npm", ["run", "build", "--workspace", "@unvibe/shared"], ROOT);
    if (code !== 0) return code;
    code = run("npm", ["run", "test:fast", "--workspace", "@unvibe/web"], ROOT);
    if (code !== 0) return code;
  } else {
    code = run("mise", ["run", "check"], ROOT);
    if (code !== 0) return code;
  }
  code = run("mise", ["run", "build"], ROOT);
  if (code !== 0) return code;
  code = run("mise", ["run", "demo:build"], ROOT);
  if (code !== 0) return code;
  code = run("npx", ["playwright", "test", `--only-changed=${base}`, ...forwarded], WEB_DIR);
  if (code !== 0) return code;
  if (extraPaths.length > 0) {
    code = run("npx", ["playwright", "test", ...extraPaths, ...forwarded], WEB_DIR);
    if (code !== 0) return code;
  } else {
    console.log("test:affected: no trigger or --also specs, skipping the second invocation.");
  }
  return 0;
}

process.exitCode = 0;
main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
