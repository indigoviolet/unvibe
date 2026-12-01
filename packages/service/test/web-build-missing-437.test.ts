/**
 * Missing-web-build page (issue #437): an installed package left behind
 * by an upgrade must say `unvibe setup` (never `mise run build`, which is
 * source-checkout-only). Fast: pure string + package-record assertions,
 * no app boot, no build output needed.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isInstalledService, webBuildMissingHtml } from "../src/server.js";

function tmpDir(prefix: string): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

/** Fake install tree: <dir>/package.json + a CLI script path inside it. */
function makeInstall(dir: string, pkg: unknown): string {
  fs.mkdirSync(path.join(dir, "packages", "service", "dist"), { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(pkg));
  const scriptPath = path.join(dir, "packages", "service", "dist", "index.js");
  fs.writeFileSync(scriptPath, "");
  return scriptPath;
}

describe("webBuildMissingHtml", () => {
  it("installed builds say `unvibe setup`, never `mise run build`", () => {
    const html = webBuildMissingHtml(true);
    expect(html).toContain("unvibe setup");
    expect(html).not.toContain("mise run build");
  });

  it("source checkouts keep the `mise run build` line, never `unvibe setup`", () => {
    const html = webBuildMissingHtml(false);
    expect(html).toContain("mise run build");
    expect(html).not.toContain("unvibe setup");
  });

  it("the installed page names the likely cause (stale post-upgrade service)", () => {
    expect(webBuildMissingHtml(true)).toMatch(/older install|upgrade/i);
  });
});

describe("isInstalledService", () => {
  it("recognises an installed package by its channel record", () => {
    const scriptPath = makeInstall(tmpDir("unvibe-437-installed-"), {
      name: "unvibe",
      version: "0.0.22",
      unvibe: { channel: "release" },
    });
    expect(isInstalledService(scriptPath)).toBe(true);
  });

  it("recognises a hand install predating the channel record", () => {
    const scriptPath = makeInstall(tmpDir("unvibe-437-old-"), {
      name: "unvibe",
      version: "0.0.21",
    });
    expect(isInstalledService(scriptPath)).toBe(true);
  });

  it("treats a source checkout as not installed even with a release-like version", () => {
    const scriptPath = makeInstall(tmpDir("unvibe-437-source-"), {
      name: "unvibe",
      version: "0.0.22",
      private: true,
    });
    expect(isInstalledService(scriptPath)).toBe(false);
  });

  it("treats this source checkout as not installed", () => {
    const srcEntry = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "..",
      "src",
      "index.ts",
    );
    expect(isInstalledService(srcEntry)).toBe(false);
  });

  it("is false when no package can be found", () => {
    expect(isInstalledService(undefined)).toBe(false);
    expect(isInstalledService(path.join(tmpDir("unvibe-437-missing-"), "nope.js"))).toBe(false);
  });

  it("still recognises an installed tree deleted from under the running service", () => {
    // The upgrade moved/pruned the prefix while this generation still
    // runs: no package record is readable, but the entry path shape
    // (…/lib/node_modules/unvibe/…) survives.
    const prefix = tmpDir("unvibe-437-pruned-");
    const tree = path.join(prefix, "lib", "node_modules", "unvibe");
    const scriptPath = makeInstall(tree, {
      name: "unvibe",
      version: "0.0.22",
      unvibe: { channel: "release" },
    });
    expect(isInstalledService(scriptPath)).toBe(true);
    fs.rmSync(prefix, { recursive: true, force: true });
    expect(isInstalledService(scriptPath)).toBe(true);
  });

  it("recognises the global bin path when its target is gone", () => {
    // argv[1] keeps the invoked symlink spelling (<prefix>/bin/unvibe);
    // with the prefix pruned there is nothing to resolve or read.
    const binPath = path.join(tmpDir("unvibe-437-bin-"), "prefix", "bin", "unvibe");
    expect(isInstalledService(binPath)).toBe(true);
  });
});
