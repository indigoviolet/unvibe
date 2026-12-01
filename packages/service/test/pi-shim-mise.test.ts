/**
 * Issue #436: reviews of a repo with an untrusted `.mise.toml` fail when
 * `pi` on PATH is a mise shim — spawning it with a review worktree as cwd
 * makes mise abort ("Config files … are not trusted") before pi runs.
 *
 * The fix: resolve the pi shim to its real executable once from a neutral
 * directory (`mise which pi`), spawn that absolute path, and point
 * `MISE_IGNORED_CONFIG_PATHS` at Unvibe's worktrees root for every agent
 * spawn and every service command run under a worktree.
 *
 * No real mise: a fake `pi` shim (POSIX `sh`, temp dirs via
 * `node:os`/`node:path`, macOS + Linux) exits 1 with the reported
 * mise error when its cwd (or a parent) holds a marker file, and otherwise
 * execs the real binary. A fake `mise` answers `which pi` with the real
 * path. The real binary is a wrapper that records how it was spawned and
 * execs the repo's `fake-pi.mjs` RPC fake, so a full `PiAgentRunner.start`
 * from a worktree-shaped directory exercises the production spawn path.
 */
import { beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FakeCommandRunner } from "../src/exec/runner.js";
import {
  appendMiseIgnoredPath,
  clearShimResolutionCache,
  findBinOutsideShimDirs,
  isManagerShimsDir,
  resolveShimTarget,
  ShimResolvingCommandRunner,
} from "../src/exec/shim-resolve.js";
import { resolvePiRealBin } from "../src/agent/pi/detect.js";
import { PiAgentRunner } from "../src/agent/pi/pi-runner.js";

const FAKE_PI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "fake-pi.mjs");
const MARKER = ".unvibe-shim-marker";

function writeExec(file: string, body: string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body, { mode: 0o755 });
  return file;
}

interface FakeTree {
  root: string;
  shimDir: string;
  managersDir: string;
  realDir: string;
  plainDir: string;
  worktree: string;
  dataDir: string;
  sessionDir: string;
  fakePiCopy: string;
  wrapper: string;
  spawnLog: string;
  shim: string;
  miseBin: string;
  /** Shims + fake managers first, then the inherited PATH (for `node`). */
  pathValue: string;
}

function makeFakeTree(): FakeTree {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-pi436-"));
  const realDir = path.join(root, "real");
  // Named like the real thing so the path-marker branch classifies it.
  const shimDir = path.join(root, ".local", "share", "mise", "shims");
  const managersDir = path.join(root, "managers");
  const plainDir = path.join(root, "plain");
  const worktree = path.join(root, "worktree");
  const dataDir = path.join(root, "data");
  const sessionDir = path.join(dataDir, "sessions");
  for (const d of [realDir, shimDir, managersDir, plainDir, worktree, sessionDir]) {
    fs.mkdirSync(d, { recursive: true });
  }
  const spawnLog = path.join(root, "spawns.log");

  // Copy the RPC fake into the temp tree: the wrappers exec it by an
  // absolute path, and that path must not contain a manager marker (the
  // branch worktree this test runs in is itself named `*mise*`, which the
  // content sniff would otherwise match).
  const fakePiCopy = path.join(realDir, "fake-pi.mjs");
  fs.copyFileSync(FAKE_PI, fakePiCopy);
  fs.chmodSync(fakePiCopy, 0o755);

  // The real `pi`: records its own argv[0] (proves the absolute real path
  // was spawned, not the shim) and the ignore env, then execs the RPC fake.
  const wrapper = writeExec(
    path.join(realDir, "pi-real"),
    `#!/bin/sh\necho "BIN=$0 IGNORE=$MISE_IGNORED_CONFIG_PATHS" >> "${spawnLog}"\nexec "${fakePiCopy}" "$@"\n`,
  );

  // Fake mise-like shim: refuses to run under an untrusted config (the
  // marker stands in for `.mise.toml`), like the reported failure.
  const shim = writeExec(
    path.join(shimDir, "pi"),
    `#!/bin/sh\n# fake mise shim\ndir="$PWD"\nwhile [ "$dir" != "/" ]; do\n  if [ -e "$dir/${MARKER}" ]; then\n    echo "mise ERROR Config files in $dir/.mise.toml are not trusted." >&2\n    echo "Trust them with \`mise trust\`." >&2\n    exit 1\n  fi\n  dir=$(dirname "$dir")\ndone\necho 'fake pi shim (should never run in a worktree)' >&2\nexit 1\n`,
  );

  // A non-shim `pi` for the no-mise case.
  writeExec(path.join(plainDir, "pi"), `#!/bin/sh\nexec "${fakePiCopy}" "$@"\n`);

  const miseBin = writeExec(
    path.join(managersDir, "mise"),
    `#!/bin/sh\nif [ "$1" = "which" ]; then\n  case "$2" in\n    pi) echo "${wrapper}" ;;\n    *) exit 1 ;;\n  esac\n  exit 0\nfi\nexit 1\n`,
  );

  // Worktree-shaped directory: the reviewed repo's config is untrusted
  // here, so the shim refuses to run under it.
  fs.writeFileSync(path.join(worktree, MARKER), "untrusted review config");
  fs.writeFileSync(path.join(worktree, ".mise.toml"), '[tools]\nnode = "24"\n');

  return {
    root,
    shimDir,
    managersDir,
    realDir,
    plainDir,
    worktree,
    dataDir,
    sessionDir,
    fakePiCopy,
    wrapper,
    spawnLog,
    shim,
    miseBin,
    pathValue: `${shimDir}${path.delimiter}${managersDir}${path.delimiter}${process.env.PATH ?? ""}`,
  };
}

function runnerEnv(tree: FakeTree, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    ...extra,
    PATH: tree.pathValue,
    UNVIBE_ALLOW_LIVE_AGENT: "1",
    UNVIBE_FAKE_PI_VERSION: "9.9.9-fake",
  };
}

function spawnLines(tree: FakeTree): string[] {
  try {
    return fs.readFileSync(tree.spawnLog, "utf8").split("\n").filter((l) => l !== "");
  } catch {
    return [];
  }
}

beforeEach(() => {
  clearShimResolutionCache();
});

describe("resolvePiRealBin (issue #436)", () => {
  it("resolves a mise shim to the real executable from a neutral directory", async () => {
    const tree = makeFakeTree();
    try {
      const fake = new FakeCommandRunner();
      fake.enqueue({ cmd: tree.miseBin, args: ["which", "pi"], stdout: `${tree.wrapper}\n`, stderr: "", code: 0 });
      const out = await resolvePiRealBin({
        env: { PATH: tree.pathValue },
        runner: fake as never,
        timeoutMs: 3000,
        neutralDir: tree.dataDir,
      });
      expect(out?.path).toBe(tree.wrapper);
      // Resolved from the neutral directory, never the worktree.
      expect(fake.calls).toHaveLength(1);
      expect(fake.calls[0].opts.cwd).toBe(tree.dataDir);
    } finally {
      fs.rmSync(tree.root, { recursive: true, force: true });
    }
  });

  it("uses an explicit UNVIBE_PI_BIN override unchanged, even a shim", async () => {
    const tree = makeFakeTree();
    try {
      const fake = new FakeCommandRunner();
      const out = await resolvePiRealBin({
        env: { PATH: tree.pathValue, UNVIBE_PI_BIN: tree.shim },
        runner: fake as never,
      });
      expect(out).toEqual({ path: tree.shim, source: "env UNVIBE_PI_BIN" });
      expect(fake.calls).toHaveLength(0);
    } finally {
      fs.rmSync(tree.root, { recursive: true, force: true });
    }
  });

  it("uses a non-shim candidate as-is and returns null when pi is absent", async () => {
    const tree = makeFakeTree();
    try {
      const fake = new FakeCommandRunner();
      const plain = await resolvePiRealBin({
        env: { PATH: `${tree.plainDir}${path.delimiter}${os.tmpdir()}` },
        runner: fake as never,
      });
      expect(plain?.path).toBe(path.join(tree.plainDir, "pi"));
      expect(fake.calls).toHaveLength(0);
      const missing = await resolvePiRealBin({
        env: { PATH: os.tmpdir() },
        runner: fake as never,
      });
      expect(missing).toBeNull();
    } finally {
      fs.rmSync(tree.root, { recursive: true, force: true });
    }
  });

  it("skips past shims dirs when the manager has no answer", async () => {
    const tree = makeFakeTree();
    try {
      const fake = new FakeCommandRunner();
      fake.enqueue({ cmd: tree.miseBin, args: ["which", "pi"], stdout: "", stderr: "no such tool", code: 1 });
      const out = await resolvePiRealBin({
        env: { PATH: `${tree.shimDir}${path.delimiter}${tree.managersDir}${path.delimiter}${tree.plainDir}` },
        runner: fake as never,
        timeoutMs: 3000,
      });
      // `mise which` failed, so the non-shim `pi` later on PATH wins.
      expect(out?.path).toBe(path.join(tree.plainDir, "pi"));
      // And with no other `pi` anywhere, the shim itself is the fallback.
      clearShimResolutionCache();
      const fake2 = new FakeCommandRunner();
      fake2.enqueue({ cmd: tree.miseBin, args: ["which", "pi"], stdout: "", stderr: "no such tool", code: 1 });
      const fallback = await resolvePiRealBin({
        env: { PATH: `${tree.shimDir}${path.delimiter}${tree.managersDir}` },
        runner: fake2 as never,
        timeoutMs: 3000,
      });
      expect(fallback?.path).toBe(tree.shim);
    } finally {
      fs.rmSync(tree.root, { recursive: true, force: true });
    }
  });
});

describe("pi session spawn from a review worktree (issue #436)", () => {
  it("spawns the resolved real pi, not the shim, with worktrees ignored", async () => {
    const tree = makeFakeTree();
    try {
      // Sanity: the shim itself refuses to run under the worktree.
      const { RealCommandRunner } = await import("../src/exec/runner.js");
      const direct = await new RealCommandRunner().run(tree.shim, { args: ["--version"], cwd: tree.worktree });
      expect(direct.code).toBe(1);
      expect(direct.stderr).toContain("not trusted");

      const expectedIgnore = path.join(tree.dataDir, "worktrees");
      const runner = new PiAgentRunner({
        env: runnerEnv(tree, { MISE_IGNORED_CONFIG_PATHS: "/opt/other" }),
        dataDir: tree.dataDir,
        sessionDir: tree.sessionDir,
      });
      const session = await runner.start({
        provider: "pi",
        model: "fake-model",
        cwd: tree.worktree,
        systemPrompt: "SYS",
        mcpServers: [],
      });
      try {
        expect(session.provider).toBe("pi");
      } finally {
        await runner.dispose();
      }
      // The wrapper ran (at least the probe plus the session spawn): the
      // absolute real path was spawned, never the shim.
      const lines = spawnLines(tree);
      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) {
        expect(line).toContain(`BIN=${tree.wrapper}`);
        // The ignore env is set and appended to the existing value.
        expect(line).toContain(`IGNORE=/opt/other${path.delimiter}${expectedIgnore}`);
      }
    } finally {
      fs.rmSync(tree.root, { recursive: true, force: true });
    }
  });

  it("works with no mise on PATH (plain pi used as-is)", async () => {
    const tree = makeFakeTree();
    try {
      const runner = new PiAgentRunner({
        env: {
          ...process.env,
          PATH: `${tree.plainDir}${path.delimiter}${process.env.PATH ?? ""}`,
          UNVIBE_ALLOW_LIVE_AGENT: "1",
          UNVIBE_FAKE_PI_VERSION: "9.9.9-fake",
        },
        dataDir: tree.dataDir,
        sessionDir: tree.sessionDir,
      });
      const session = await runner.start({
        provider: "pi",
        model: "fake-model",
        cwd: tree.worktree,
        systemPrompt: "SYS",
        mcpServers: [],
      });
      try {
        expect(session.provider).toBe("pi");
      } finally {
        await runner.dispose();
      }
    } finally {
      fs.rmSync(tree.root, { recursive: true, force: true });
    }
  });
});

describe("worktrees ignore env (issue #436)", () => {
  it("appendMiseIgnoredPath appends once with the platform separator", () => {
    const wt = path.join("data", "worktrees");
    expect(appendMiseIgnoredPath(wt, undefined)).toBe(wt);
    expect(appendMiseIgnoredPath(wt, "")).toBe(wt);
    expect(appendMiseIgnoredPath(wt, "/opt/other")).toBe(`/opt/other${path.delimiter}${wt}`);
    expect(appendMiseIgnoredPath(wt, wt)).toBe(wt);
    expect(appendMiseIgnoredPath(wt, ` ${wt} `)).toBe(wt);
  });

  it("isManagerShimsDir / findBinOutsideShimDirs skip shim dirs", () => {
    expect(isManagerShimsDir("/home/u/.local/share/mise/shims")).toBe(true);
    expect(isManagerShimsDir("/home/u/.asdf/shims")).toBe(true);
    expect(isManagerShimsDir("/usr/local/bin")).toBe(false);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-outside-"));
    try {
      const shims = path.join(root, ".local", "share", "mise", "shims");
      const plain = path.join(root, "bin");
      const inShims = writeExec(path.join(shims, "pi"), "#!/bin/sh\nexit 1\n");
      const outside = writeExec(path.join(plain, "pi"), "#!/bin/sh\necho real\n");
      expect(findBinOutsideShimDirs("pi", `${shims}${path.delimiter}${plain}`)).toBe(outside);
      expect(findBinOutsideShimDirs("pi", shims)).toBeNull();
      expect(findBinOutsideShimDirs("pi", root)).toBeNull();
      expect(inShims).toContain("pi");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("ShimResolvingCommandRunner sets the ignore env on every command", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-ignore-"));
    try {
      const wt = path.join(dir, "worktrees");
      const fake = new FakeCommandRunner();
      fake.enqueue({ cmd: "d2", args: ["--version"], stdout: "d2 0.9.0", stderr: "", code: 0 });
      const runner = new ShimResolvingCommandRunner(fake as never, { pathValue: "", worktreesDir: wt });
      const res = await runner.run("d2", { args: ["--version"], env: { MISE_IGNORED_CONFIG_PATHS: "/opt/other" } });
      expect(res.stdout).toBe("d2 0.9.0");
      expect(fake.calls[0].opts.env?.MISE_IGNORED_CONFIG_PATHS).toBe(`/opt/other${path.delimiter}${wt}`);
      // Without a worktrees dir the env is untouched.
      const fake2 = new FakeCommandRunner();
      fake2.enqueue({ cmd: "d2", args: ["--version"], stdout: "d2 0.9.0", stderr: "", code: 0 });
      await new ShimResolvingCommandRunner(fake2 as never, { pathValue: "" }).run("d2", { args: ["--version"] });
      expect(fake2.calls[0].opts.env?.MISE_IGNORED_CONFIG_PATHS).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resolveShimTarget is asked from the data dir for pi too", async () => {
    const tree = makeFakeTree();
    try {
      const fake = new FakeCommandRunner();
      fake.enqueue({ cmd: tree.miseBin, args: ["which", "pi"], stdout: `${tree.wrapper}\n`, stderr: "", code: 0 });
      const out = await resolveShimTarget({
        tool: "pi",
        candidatePath: tree.shim,
        manager: "mise",
        pathValue: tree.pathValue,
        runner: fake as never,
        timeoutMs: 3000,
        neutralDir: tree.dataDir,
      });
      expect(out).toBe(tree.wrapper);
      expect(fake.calls[0].opts.cwd).toBe(tree.dataDir);
      expect(fake.calls[0].opts.cwd).not.toContain("worktree");
    } finally {
      fs.rmSync(tree.root, { recursive: true, force: true });
    }
  });
});
