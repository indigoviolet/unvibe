/**
 * pi detection (issue #279).
 *
 * Pi is never a dependency: Unvibe only offers the `pi` provider when a
 * `pi` binary is found. Detection is the binary only (PATH lookup, exactly
 * like the agent CLIs), plus an explicit `UNVIBE_PI_BIN` override for
 * unusual installs. Login is pi's business — detection never reads
 * `~/.pi` or any credential; readiness/Doctor report the login state
 * separately through pi's own `auth check`.
 */
import fs from "node:fs";
import path from "node:path";
import type { CommandRunner } from "../../exec/runner.js";
import {
  findBinOutsideShimDirs,
  resolveShimTarget,
  shimManagerForCandidate,
  shimManagerResolvable,
  symlinkTargetOf,
} from "../../exec/shim-resolve.js";

export const PI_PROVIDER = "pi";

/** Explicit Unvibe override for the pi executable (unusual installs). */
export const PI_BIN_ENV = "UNVIBE_PI_BIN";

/**
 * Minimum pi version Unvibe works with (owner decision on #279): the RPC
 * protocol plus the extension surface this runner relies on
 * (`before_provider_request` payload override, `--fork`/`--session` file
 * flags, `get_available_models`). Older binaries are not offered as a
 * provider; Doctor reports them as too old.
 */
export const PI_MIN_VERSION = "1.4.0";

function isExecutableFile(p: string): boolean {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** Minimal `command -v pi` over a PATH value (mirrors readiness/checks.ts). */
export function findPiOnPath(pathValue: string): string | null {
  const dirs = pathValue.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const full = path.join(dir, "pi");
    try {
      if (isExecutableFile(full)) return full;
    } catch {
      // keep looking
    }
  }
  return null;
}

export interface ResolvedPiBin {
  /** Absolute path to the executable to run. */
  path: string;
  /** Where it came from (for doctor/readiness display). */
  source: string;
}

export interface ResolvePiRealOptions {
  env?: NodeJS.ProcessEnv;
  pathValue?: string;
  runner?: CommandRunner;
  timeoutMs?: number;
  /** Neutral directory to resolve from (default: home, else tmp — never a worktree). */
  neutralDir?: string;
}

/**
 * Resolve the pi executable to the real binary sessions must spawn (issue
 * #436): the reviewed repo's config is never trusted, so a
 * version-manager shim is never run with a review copy as cwd. From a
 * neutral directory (the data dir or home, never a worktree), `mise
 * which pi` / `asdf which pi` prints the real path bypassing shims.
 *
 * - Explicit `UNVIBE_PI_BIN` wins unchanged, even when it points at a shim.
 * - A non-shim candidate is used as-is (also when mise isn't installed).
 * - A shim whose manager has no answer falls back past the shims dirs on
 *   PATH, else to the candidate itself (pre-#436 behaviour).
 *
 * Never throws (null when pi is absent). Successful and failed
 * resolutions are cached by `resolveShimTarget`; Reload environment
 * clears them.
 */
export async function resolvePiRealBin(opts: ResolvePiRealOptions = {}): Promise<ResolvedPiBin | null> {
  const base = resolvePiBin(opts);
  if (!base) return null;
  // Explicit override (and its missing-file report) wins unchanged.
  if (base.source.startsWith("env ")) return base;
  const manager = shimManagerForCandidate(base.path, symlinkTargetOf(base.path));
  if (!manager || !shimManagerResolvable(manager)) return base;
  const real = await resolveShimTarget({
    tool: "pi",
    candidatePath: base.path,
    manager,
    pathValue: opts.pathValue ?? opts.env?.PATH ?? process.env.PATH ?? "",
    ...(opts.runner ? { runner: opts.runner } : {}),
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    ...(opts.neutralDir !== undefined ? { neutralDir: opts.neutralDir } : {}),
  });
  if (real) return { path: real, source: `${base.source} (${manager} shim; runs ${real})` };
  // The manager has no answer (or mise is not installed): skip past the
  // shims dirs on PATH instead of running a shim that cannot resolve.
  const pastShims = findBinOutsideShimDirs(
    "pi",
    opts.pathValue ?? opts.env?.PATH ?? process.env.PATH ?? "",
  );
  if (pastShims) return { path: pastShims, source: `${base.source} (skipped ${manager} shim dir)` };
  return base;
}

/**
 * Resolve the pi executable. Returns null when not found (caller reports
 * the install hint). Never throws. `env` and `pathValue` are injectable
 * for tests.
 */
export function resolvePiBin(
  opts: { env?: NodeJS.ProcessEnv; pathValue?: string } = {},
): ResolvedPiBin | null {
  const env = opts.env ?? process.env;
  const pathValue = opts.pathValue ?? env.PATH ?? "";

  const override = (env[PI_BIN_ENV] ?? "").trim();
  if (override) {
    if (isExecutableFile(override)) {
      return { path: override, source: `env ${PI_BIN_ENV}` };
    }
    // Explicit override pointing nowhere: report it anyway so the error
    // names the bad override instead of silently falling through.
    return { path: override, source: `env ${PI_BIN_ENV} (missing)` };
  }

  const found = findPiOnPath(pathValue);
  if (found) return { path: found, source: "login-shell PATH" };
  return null;
}

/** True when the pi provider can be offered (binary present and runnable). */
export function isPiAvailable(
  opts: { env?: NodeJS.ProcessEnv; pathValue?: string } = {},
): boolean {
  const resolved = resolvePiBin(opts);
  if (!resolved) return false;
  if (resolved.source.endsWith("(missing)")) return false;
  return isExecutableFile(resolved.path);
}

/**
 * True when `version` satisfies the minimum (owner decision on #279).
 * Null (version unknown — the probe failed) does not gate: the runner's
 * live calls fail loudly on their own when the binary is broken.
 */
export function piVersionMeetsMin(version: string | null): boolean {
  if (!version) return true;
  const parts = (v: string): number[] => v.split(".").map((s) => Number(s) || 0);
  const a = parts(version);
  const b = parts(PI_MIN_VERSION);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x < y) return false;
    if (x > y) return true;
  }
  return true;
}

/** Plain-words too-old message (Doctor + readiness). */
export function piTooOldMessage(version: string): string {
  return `pi ${version} found; Unvibe needs pi ≥ ${PI_MIN_VERSION} (the RPC mode and extension surface in docs/pi-runner.md). Upgrade pi to ${PI_MIN_VERSION} or later (https://pi.dev).`;
}

/** Plain-words install hint used when pi is absent. */
export function piInstallHint(): string {
  return "Install Pi (https://pi.dev) and ensure `pi` is on your login-shell PATH; Unvibe does not install it for you.";
}
