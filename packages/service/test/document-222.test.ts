/**
 * Document reviews (issue #222 phase 1): create from pasted Markdown with
 * any number of context repos (worktree / origin/main / local), block IDs,
 * local comments on document blocks, and the single-version guards. Git
 * runs for real against a temp checkout; no agent is configured.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repoContainingSha, resolveDocumentCodeExistence } from "../src/document/resolve.js";
import { RealCommandRunner } from "../src/exec/index.js";
import { lookupForSnapshot } from "../src/pipeline/lookup.js";
import { createApp } from "../src/server.js";
import { validateTarget } from "../src/validate/index.js";

const real = new RealCommandRunner();
const AUTH = { authorization: "Bearer tok" };

async function makeGitRepo(dir: string): Promise<void> {
  const git = async (...args: string[]): Promise<void> => {
    const res = await real.run("git", { args, cwd: dir });
    if (res.code !== 0) throw new Error(`git ${args.join(" ")}: ${res.stderr}`);
  };
  await git("init", "-b", "main");
  await git("config", "user.email", "t@example.com");
  await git("config", "user.name", "T");
  fs.writeFileSync(path.join(dir, "README.md"), "# App\n\nHello.\n");
  fs.mkdirSync(path.join(dir, "src"));
  fs.writeFileSync(path.join(dir, "src", "a.ts"), "export const a = 1;\n");
  await git("add", ".");
  await git("commit", "-m", "init");
  await git("remote", "add", "origin", "https://github.com/acme/app.git");
  await git("update-ref", "refs/remotes/origin/main", "HEAD");
  await git("worktree", "add", path.join(dir, "..", "wt-feature"), "-b", "feature");
}

async function setup(): Promise<{ app: Awaited<ReturnType<typeof createApp>>["app"]; repoId: string; dir: string }> {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-doc222-"));
  const dir = path.join(parent, "repo");
  fs.mkdirSync(dir);
  await makeGitRepo(dir);
  const { app } = await createApp("tok", { autoPipeline: false });
  // Issue #422: document creation is experimental — the suite turns the
  // gate on (one test below asserts the off state refuses).
  const gate = await app.inject({
    method: "PUT",
    url: "/api/settings",
    headers: AUTH,
    payload: { experimental: { explainTerms: false, markdownDocs: true, designBrief: false } },
  });
  if (gate.statusCode !== 200) throw new Error(`gate on failed: ${gate.statusCode} ${gate.body}`);
  const added = await app.inject({ method: "POST", url: "/api/repos", headers: AUTH, payload: { path: dir } });
  const addedBody = added.json() as { repos?: { id: string }[]; error?: string };
  if (!addedBody.repos) throw new Error(`add repo failed: ${added.statusCode} ${JSON.stringify(addedBody)}`);
  const repo = addedBody.repos.find((r) => r.id !== "demo")!;
  return { app, repoId: repo.id, dir };
}

describe("document reviews (#222)", () => {
  it("lists worktrees and origin/main for the picker", async () => {
    const { app, repoId } = await setup();
    const res = await app.inject({ method: "GET", url: `/api/repos/${repoId}/worktrees`, headers: AUTH });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { worktrees: { path: string; branch?: string }[]; originMainSha?: string };
    expect(body.worktrees.length).toBe(2);
    expect(body.worktrees.map((w) => w.branch)).toContain("feature");
    expect(body.originMainSha).toMatch(/^[0-9a-f]{40}$/);
  });

  it("creates a document review with block IDs and resolved context repos", async () => {
    const { app, repoId, dir } = await setup();
    const res = await app.inject({
      method: "POST",
      url: "/api/reviews",
      headers: AUTH,
      payload: {
        kind: "document",
        markdown: "# Spec\n\nFirst paragraph.\n\nSecond paragraph.\n",
        contextRepos: [
          { repoId, source: "local" },
          { repoId, source: "worktree", worktreePath: path.join(dir, "..", "wt-feature") },
        ],
      },
    });
    if (res.statusCode !== 201) throw new Error(`create failed: ${res.statusCode} ${res.body}`);
    const snap = res.json() as {
      review: { branch: string };
      document: { title: string; blocks: { id: string }[] };
      contextRepos: { source: string; label: string }[];
      pages: unknown[];
      jobs: unknown[];
    };
    // The kind is derived from the shape: no stored `kind`, document present.
    expect((snap.review as { kind?: string }).kind).toBeUndefined();
    expect(snap.review.branch).toBe("document");
    expect(snap.document.title).toBe("Spec");
    expect(snap.document.blocks.map((b) => b.id)).toEqual(["p1", "p2", "p3"]);
    expect(snap.contextRepos.map((c) => c.source)).toEqual(["local", "worktree"]);
    // Nothing generated up front.
    expect(snap.pages).toEqual([]);
    expect(snap.jobs).toEqual([]);

    const list = await app.inject({ method: "GET", url: "/api/reviews", headers: AUTH });
    const summaries = (list.json() as { reviews: { kind?: string; title: string }[] }).reviews;
    expect(summaries[0].kind).toBe("document");
    expect(summaries[0].title).toBe("Spec");
  });

  it("accepts a worktree path reached through a symlink (macOS /var is /private/var)", async () => {
    const { app, repoId, dir } = await setup();
    const link = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-doc222-link-")), "wt-link");
    fs.symlinkSync(path.join(dir, "..", "wt-feature"), link);
    const res = await app.inject({
      method: "POST",
      url: "/api/reviews",
      headers: AUTH,
      payload: { kind: "document", markdown: "# T\n\nx", contextRepos: [{ repoId, source: "worktree", worktreePath: link }] },
    });
    if (res.statusCode !== 201) throw new Error(`create failed: ${res.statusCode} ${res.body}`);
    expect((res.json() as { contextRepos: { source: string }[] }).contextRepos.map((c) => c.source)).toEqual(["worktree"]);
  });

  it("refuses document creation while the Markdown-docs gate is off (issue #422)", async () => {
    const { app, repoId } = await setup();
    const payload = {
      kind: "document",
      markdown: "# T\n\nHello world.\n",
      contextRepos: [{ repoId, source: "local" }],
    };
    // On (from setup): creates fine.
    const on = await app.inject({ method: "POST", url: "/api/reviews", headers: AUTH, payload });
    expect(on.statusCode).toBe(201);
    // Off: the same create is refused with a clear message.
    const gate = await app.inject({
      method: "PUT",
      url: "/api/settings",
      headers: AUTH,
      payload: { experimental: { explainTerms: false, markdownDocs: false, designBrief: false } },
    });
    expect(gate.statusCode).toBe(200);
    const off = await app.inject({ method: "POST", url: "/api/reviews", headers: AUTH, payload });
    expect(off.statusCode).toBe(403);
    expect(JSON.stringify(off.json())).toContain("Settings → Experimental");
    // Existing doc reviews stay in storage: the created one still reads.
    const id = (on.json() as { review: { id: string } }).review.id;
    const reread = await app.inject({ method: "GET", url: `/api/reviews/${id}`, headers: AUTH });
    expect(reread.statusCode).toBe(200);
  });

  it("refuses bad creates and refresh on a document", async () => {
    const { app, repoId } = await setup();
    const bad = async (payload: Record<string, unknown>): Promise<number> =>
      (await app.inject({ method: "POST", url: "/api/reviews", headers: AUTH, payload })).statusCode;
    expect(await bad({ kind: "document", markdown: "", contextRepos: [{ repoId, source: "local" }] })).toBe(400);
    expect(await bad({ kind: "document", markdown: "# T\n\nx", contextRepos: [] })).toBe(400);
    // Any number of context repos (follow-up): three is fine.
    const three = await app.inject({
      method: "POST",
      url: "/api/reviews",
      headers: AUTH,
      payload: {
        kind: "document",
        markdown: "# T\n\nx",
        contextRepos: [
          { repoId, source: "local" },
          { repoId, source: "origin-main" },
          { repoId, source: "local" },
        ],
      },
    });
    expect(three.statusCode).toBe(201);
    expect(
      await bad({ kind: "document", markdown: "# T\n\nx", contextRepos: [{ repoId, source: "worktree", worktreePath: "/nope" }] }),
    ).toBe(400);

    const created = await app.inject({
      method: "POST",
      url: "/api/reviews",
      headers: AUTH,
      payload: { kind: "document", markdown: "# T\n\nHello world.\n", contextRepos: [{ repoId, source: "origin-main" }] },
    });
    const id = (created.json() as { review: { id: string } }).review.id;
    // Single version: refresh is a no-op, not an error.
    const refresh = await app.inject({ method: "POST", url: `/api/reviews/${id}/refresh`, headers: AUTH });
    expect(refresh.statusCode).toBe(200);
    expect((refresh.json() as { newVersion: boolean }).newVersion).toBe(false);
  });

  it("anchors a local comment on a document block (Outbox model)", async () => {
    const { app, repoId } = await setup();
    const created = await app.inject({
      method: "POST",
      url: "/api/reviews",
      headers: AUTH,
      payload: { kind: "document", markdown: "# T\n\nHello world.\n", contextRepos: [{ repoId, source: "local" }] },
    });
    const id = (created.json() as { review: { id: string } }).review.id;
    const note = await app.inject({
      method: "POST",
      url: `/api/reviews/${id}/actions`,
      headers: AUTH,
      payload: { kind: "note", quote: "Hello world.", anchor: { where: "block", blockId: "document#p2" }, text: "Please expand this part." },
    });
    expect(note.statusCode).toBe(200);
    const snap = (await app.inject({ method: "GET", url: `/api/reviews/${id}`, headers: AUTH })).json() as {
      annotations: { type: string; post: boolean; anchor: { host: { kind: string; blockId: string } } }[];
    };
    expect(snap.annotations).toHaveLength(1);
    expect(snap.annotations[0].type).toBe("thread");
    expect(snap.annotations[0].post).toBe(true);
    expect(snap.annotations[0].anchor.host).toEqual({ kind: "block", blockId: "document#p2" });

    // The comment is in the Outbox, exported under its document block (#223).
    const outbox = await app.inject({ method: "GET", url: `/api/reviews/${id}/outbox`, headers: AUTH });
    expect(outbox.statusCode).toBe(200);
    const body = outbox.json() as { markdown: string; count: number };
    expect(body.count).toBe(1);
    expect(body.markdown).toContain("# Comments on T");
    expect(body.markdown).toContain("## T › p2");
    expect(body.markdown).toContain("> Hello world.");

    // No GitHub fetch for a document: the existing-comments route
    // answers empty (200) without calling `gh` (it 400s for branch
    // reviews with no PR; a document is a 200 empty).
    const prComments = await app.inject({ method: "GET", url: `/api/reviews/${id}/pr-comments`, headers: AUTH });
    expect(prComments.statusCode).toBe(200);
    expect(prComments.json()).toEqual({ comments: [] });
  });

  it("resolves a cited sha to the context repo that contains it (two repos, #81)", async () => {
    // A second repo with the SAME path but different content.
    const parent2 = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-doc222-b-"));
    const dir2 = path.join(parent2, "repo-b");
    fs.mkdirSync(dir2);
    const git2 = async (...args: string[]): Promise<void> => {
      const res = await real.run("git", { args, cwd: dir2 });
      if (res.code !== 0) throw new Error(`git ${args.join(" ")}: ${res.stderr}`);
    };
    await git2("init", "-b", "main");
    await git2("config", "user.email", "t@example.com");
    await git2("config", "user.name", "T");
    fs.mkdirSync(path.join(dir2, "src"));
    fs.writeFileSync(path.join(dir2, "src", "a.ts"), "export const a = 'repo-b';\n");
    await git2("add", ".");
    await git2("commit", "-m", "init b");
    await git2("remote", "add", "origin", "https://github.com/acme/app-b.git");
    const sha2 = (await real.run("git", { args: ["rev-parse", "HEAD"], cwd: dir2 })).stdout.trim();

    const { app, repoId } = await setup();
    const added2 = await app.inject({ method: "POST", url: "/api/repos", headers: AUTH, payload: { path: dir2 } });
    const repo2Id = (added2.json() as { repos: { id: string; localPath: string }[] }).repos.find(
      (r) => r.localPath === dir2,
    )!.id;

    const created = await app.inject({
      method: "POST",
      url: "/api/reviews",
      headers: AUTH,
      payload: {
        kind: "document",
        markdown: "# T\n\nHello world.\n",
        contextRepos: [
          { repoId, source: "local" },
          { repoId: repo2Id, source: "local" },
        ],
      },
    });
    expect(created.statusCode).toBe(201);
    const snap = created.json() as {
      review: { id: string };
      contextRepos: import("@unvibe/shared").ContextRepoRef[];
    };
    const refs = snap.contextRepos;
    expect(refs).toHaveLength(2);

    // The sha names the repo: repo B's commit resolves to repo B, an
    // unknown sha to neither (the citation stays unverified).
    expect((await repoContainingSha(real, refs, sha2))?.repoId).toBe(repo2Id);
    expect(await repoContainingSha(real, refs, "0".repeat(40))).toBeNull();
    const existing = await resolveDocumentCodeExistence(real, refs, [
      `code:src/a.ts:1@${sha2}`,
      `code:src/a.ts:1@${"0".repeat(40)}`,
      "code:src/nope.ts:1@" + sha2,
    ]);
    expect(existing).toEqual(new Set([`src/a.ts@${sha2}`]));
    const lookup = lookupForSnapshot(snap as unknown as import("@unvibe/shared").ReviewSnapshot, {
      existingCodeTargets: existing,
    });
    expect(validateTarget(`code:src/a.ts:1@${sha2}`, lookup).status).toBe("valid");
    expect(validateTarget(`code:src/a.ts:1@${"0".repeat(40)}`, lookup).status).toBe("unverified");

    // The file route serves repo B's bytes for repo B's commit — the
    // same path in repo A has different content.
    const file = await app.inject({
      method: "GET",
      url: `/api/reviews/${snap.review.id}/file?path=src/a.ts&commit=${sha2}&start=1&end=1`,
      headers: AUTH,
    });
    expect(file.statusCode).toBe(200);
    expect((file.json() as { lines: string[] }).lines.join("\n")).toContain("repo-b");
  });
});
