/** Shared helpers for the #188 journeys (real built service only). */
import { expect, type Page } from "@playwright/test";
import { DATA_FORMAT, type ReviewFile, type ReviewSnapshot } from "@unvibe/shared";
import { execFile, execFileSync, execSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import type { RunningService } from "../service-harness.js";

/**
 * Service-owned seed helpers (issue #454): the built service dist
 * (`mise run build` first) re-exports its migrate + summary code so
 * e2e seeders never copy DDL or derivation rules again — a second
 * copy is exactly what went stale on the batch B schema change.
 * `require` (not `import`) so typecheck passes on a clean tree with
 * no `dist/` yet; every journey boots the built service first, so the
 * file exists whenever a seeder runs.
 */
interface SeedUtils {
  migrate(db: DatabaseSync): number[];
  saveVersionFiles(db: DatabaseSync, reviewId: string, n: number, files: ReviewFile[]): void;
  loadVersionFiles(db: DatabaseSync, reviewId: string, n: number): ReviewFile[] | null;
  deriveReviewSummary(snapshot: ReviewSnapshot, storedTitle: string): Record<string, unknown>;
  writeReviewSummary(db: DatabaseSync, reviewId: string, summary: Record<string, unknown>): void;
}

let seedUtils: SeedUtils | null = null;

/**
 * Seed one review's rows straight into a data dir (issue #257/#454):
 * repos + reviews + versions + files-stripped snapshot + version files
 * + derived summary columns, through the service's own migrate and
 * summary code. The stored shape mirrors production writes; callers
 * still stamp the format themselves (j311 seeds unstamped on purpose).
 */
export function seedSnapshotReview(opts: {
  dataDir: string;
  reviewId: string;
  repoId: string;
  repoOwner: string;
  repoName: string;
  localPath: string;
  snapshot: ReviewSnapshot;
}): void {
  const seed = serviceSeedUtils();
  const db = new DatabaseSync(path.join(opts.dataDir, "unvibe.db"));
  try {
    seed.migrate(db);
    db.prepare(
      "INSERT INTO repos (id, owner, name, local_path, last_opened) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING",
    ).run(opts.repoId, opts.repoOwner, opts.repoName, opts.localPath, Date.now());
    const full = opts.snapshot;
    const files = full.files ?? [];
    const versionIdMapping = (full.version?.idMapping ?? {}) as Record<string, string>;
    const stripped = {
      ...full,
      files: [],
      version: { ...full.version, idMapping: {} },
      review: {
        ...full.review,
        versions: (full.review.versions ?? []).map((v) => ({ ...v, idMapping: {} })),
      },
    };
    db.prepare(
      "INSERT INTO reviews (id, repo_id, branch, pr_number, current_version, created_at, last_opened, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(opts.reviewId, opts.repoId, full.review.branch, full.review.prNumber ?? null, full.review.currentVersion, full.review.createdAt, Date.now(), "{}");
    db.prepare(
      "INSERT INTO versions (review_id, n, head_sha, merge_base_sha, base_ref, fetched_at, id_mapping) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).run(opts.reviewId, full.version.n, full.version.headSha, full.version.mergeBaseSha, full.version.baseRef, full.version.fetchedAt, JSON.stringify(versionIdMapping));
    db.prepare(
      "INSERT INTO review_snapshots (review_id, rev, snapshot, updated_at) VALUES (?, ?, ?, ?) " +
        "ON CONFLICT(review_id) DO UPDATE SET rev = excluded.rev, snapshot = excluded.snapshot",
    ).run(opts.reviewId, full.rev, JSON.stringify(stripped), Date.now());
    seed.saveVersionFiles(db, opts.reviewId, full.version.n, files);
    seed.writeReviewSummary(db, opts.reviewId, seed.deriveReviewSummary(stripped, ""));
  } finally {
    db.close();
  }
}

export function serviceSeedUtils(): SeedUtils {
  if (!seedUtils) {
    const distPath = fileURLToPath(new URL("../../../service/dist/seed.cjs", import.meta.url));
    try {
      seedUtils = createRequire(import.meta.url)(distPath) as SeedUtils;
    } catch (err) {
      throw new Error(
        `e2e seeder needs the built service seed entry (${distPath}): run \`mise run build\` first (${(err as Error).message})`,
      );
    }
  }
  return seedUtils;
}

/**
 * Files for a seeded review (issue #469): the stored snapshot row
 * carries no `files` (#454 batch-B split); they live in
 * `review_version_files` per version. Read them back through the
 * service-owned loader — never raw SQL against the version-files
 * table and never the row's (always empty) `files`.
 */
export function readSeedVersionFiles(dataDir: string, reviewId: string, n: number): ReviewFile[] {
  const db = new DatabaseSync(path.join(dataDir, "unvibe.db"));
  try {
    const files = serviceSeedUtils().loadVersionFiles(db, reviewId, n);
    if (!files) throw new Error(`no version files for ${reviewId} n=${n}`);
    return files;
  } finally {
    db.close();
  }
}

/**
 * Tour-only synthetic second version (issue #469): the since-B and
 * since-commit seeders backdate v1 to the recorded merge-base and crown
 * v2 as the head, but production state lives split across tables
 * (#454) — the versions table and per-version files — so mirror the
 * row surgery there too. v2 keeps the recorded diff (its head is the
 * recorded head); v1 gets an empty diff (its head is the merge-base);
 * the versions table gets both rows and the reviews row moves to v2.
 * Without this the served snapshot is version 2 with no files and the
 * guide renders the empty-diff page.
 */
export function seedTourSecondVersion(opts: {
  dataDir: string;
  reviewId: string;
  v1: { headSha: string; mergeBaseSha: string; baseRef: string; fetchedAt: number };
  v2: { headSha: string; mergeBaseSha: string; baseRef: string; fetchedAt: number };
  v2Files: ReviewFile[];
}): void {
  const seed = serviceSeedUtils();
  const db = new DatabaseSync(path.join(opts.dataDir, "unvibe.db"));
  try {
    db.prepare("DELETE FROM versions WHERE review_id = ?").run(opts.reviewId);
    const ins = db.prepare(
      "INSERT INTO versions (review_id, n, head_sha, merge_base_sha, base_ref, fetched_at, id_mapping) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    ins.run(opts.reviewId, 1, opts.v1.headSha, opts.v1.mergeBaseSha, opts.v1.baseRef, opts.v1.fetchedAt, "{}");
    ins.run(opts.reviewId, 2, opts.v2.headSha, opts.v2.mergeBaseSha, opts.v2.baseRef, opts.v2.fetchedAt, "{}");
    seed.saveVersionFiles(db, opts.reviewId, 2, opts.v2Files);
    seed.saveVersionFiles(db, opts.reviewId, 1, []);
    db.prepare("UPDATE reviews SET current_version = 2 WHERE id = ?").run(opts.reviewId);
  } finally {
    db.close();
  }
}

const exec = promisify(execFile);

/**
 * Issue #417: a replay-run guide must render its recording, never the
 * "[replay placeholder ...]" fallback. Call after the guide lands:
 * it fails loudly instead of letting a broken guide hide behind
 * banner-only asserts.
 */
export async function expectRecordedGuide(page: Page, opts: { problem?: RegExp } = {}): Promise<void> {
  await expect(page.locator("#C-problem")).toBeVisible({ timeout: 60_000 });
  await expect(page.locator("#page")).not.toContainText("[replay placeholder");
  if (opts.problem) await expect(page.locator("#C-problem")).toContainText(opts.problem, { timeout: 30_000 });
}

/**
 * Issue #417 (follow-up): a replay-run hunk summary must be a one-line
 * summary, never a card heading (a reader-shaped reply served as the
 * summary) or the "[replay placeholder ...]" fallback. Call once the
 * automatic hunk pass should have landed.
 */
export async function expectRealHunkSummaries(page: Page, fileKey: string, expected = 0): Promise<void> {
  const sums = page.locator(`p[data-hunksum^="${fileKey}:"]`);
  await expect(sums.first()).toBeVisible({ timeout: 60_000 });
  if (expected > 0) await expect(sums).toHaveCount(expected, { timeout: 30_000 });
  const n = await sums.count();
  expect(n, "no hunk summaries landed").toBeGreaterThan(0);
  for (let i = 0; i < n; i++) {
    const text = ((await sums.nth(i).innerText()) ?? "").trim();
    expect(text.length, `hunk summary ${i} is empty`).toBeGreaterThan(0);
    expect(text, `hunk summary ${i} looks like a card heading: ${text}`).not.toMatch(/^##\s/);
    expect(text, `hunk summary ${i} is a replay placeholder`).not.toContain("[replay placeholder");
  }
}

/**
 * Stamp a directly-seeded data dir with the current data format (#311).
 * Raw-SQL seeds bypass the service's own stamp-on-create, so without
 * this the service refuses to open the dir and shows the reset notice.
 * Call before closing the DB, after all tables and rows are written.
 * Never call it on deliberately unstamped dirs (j311, the #311 notice
 * tour scene).
 */
export function stampDataFormat(db: DatabaseSync): void {
  db.exec(`PRAGMA user_version = ${DATA_FORMAT}`);
}

export async function apiJson(
  svc: RunningService,
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<{ status: number; json: never }> {
  const res = await fetch(`${svc.origin}${urlPath}`, {
    method,
    headers: {
      authorization: `Bearer ${svc.token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json().catch(() => null)) as never;
  return { status: res.status, json };
}

export async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await exec("git", args, { cwd });
  return stdout.trim();
}

/** Scratch repo: main + feature branch (changed + new file). */
export async function makeScratchRepo(dir: string): Promise<{ dir: string; headSha: string }> {
  mkdirSync(path.join(dir, "src"), { recursive: true });
  await git(dir, "init", "-b", "main");
  await git(dir, "config", "user.email", "t@example.com");
  await git(dir, "config", "user.name", "T");
  writeFileSync(path.join(dir, "src", "app.py"), "def main():\n    return 1\n");
  await git(dir, "add", ".");
  await git(dir, "commit", "-m", "base");
  await git(dir, "checkout", "-b", "feature");
  writeFileSync(path.join(dir, "src", "app.py"), "def main():\n    return 2\n\n\ndef helper():\n    return 3\n");
  writeFileSync(path.join(dir, "src", "util.py"), "VALUE = 42\n");
  await git(dir, "add", ".");
  await git(dir, "commit", "-m", "feature work");
  return { dir, headSha: await git(dir, "rev-parse", "HEAD") };
}

/**
 * Scratch repo with one two-hunk file over a real gap (issue #265):
 * base `src/big.py` holds 80 numbered lines; the feature branch changes
 * line 10 and line 70, so the diff is two hunks around a ~50-line gap of
 * real, sliceable content (the demo's worktree pads such lines blank, so
 * expansion cannot run there).
 */
export async function makeGapRepo(dir: string): Promise<{ dir: string; headSha: string }> {
  mkdirSync(path.join(dir, "src"), { recursive: true });
  await git(dir, "init", "-b", "main");
  await git(dir, "config", "user.email", "t@example.com");
  await git(dir, "config", "user.name", "T");
  const base = Array.from({ length: 80 }, (_, i) => `value_${String(i + 1).padStart(2, "0")} = ${i + 1}`);
  writeFileSync(path.join(dir, "src", "big.py"), `${base.join("\n")}\n`);
  await git(dir, "add", ".");
  await git(dir, "commit", "-m", "base");
  await git(dir, "checkout", "-b", "feature");
  const feat = [...base];
  feat[9] = "value_10 = 1000  # changed";
  feat[69] = "value_70 = 7000  # changed";
  writeFileSync(path.join(dir, "src", "big.py"), `${feat.join("\n")}\n`);
  await git(dir, "add", ".");
  await git(dir, "commit", "-m", "feature work");
  return { dir, headSha: await git(dir, "rev-parse", "HEAD") };
}

/**
 * Issue #285 (E2): append a whole-file new `src/eof.py` (20 lines) on
 * top of the feature branch — one hunk, 1–20, ending at EOF. The last
 * row offers the optimistic bottom step; the click teaches the total
 * and the control drops silently.
 */
export async function makeEofFile(dir: string): Promise<void> {
  const base = Array.from({ length: 20 }, (_, i) => `eof_${String(i + 1).padStart(2, "0")} = ${i + 1}`);
  writeFileSync(path.join(dir, "src", "eof.py"), `${base.join("\n")}\n`);
  await git(dir, "add", ".");
  await git(dir, "commit", "-m", "eof base");
  const feat = [...base];
  feat[19] = "eof_20 = 9999  # changed";
  writeFileSync(path.join(dir, "src", "eof.py"), `${feat.join("\n")}\n`);
  await git(dir, "add", ".");
  await git(dir, "commit", "-m", "eof change");
}

/** Finished demo snapshot fixture (issue #257): the same snapshot the
 * bundled demo replays from, seeded straight into the store. Journeys that
 * don't test guide generation start from this instead of waiting for the
 * replay to fill the guide. Call BEFORE `startService` (the service boots
 * over the seeded row); the returned id is the review to open.
 *
 * Only the guide pages/annotations the fixture carries are present: there
 * are no hunk scores/summaries, no plotlines, no suggested question and no
 * jobs, so journeys asserting those keep the replay (`createDemoReview`). */
const DEMO_FIXTURE_DIR = fileURLToPath(new URL("../../../../fixtures/urllib3-5020", import.meta.url));

export function createSeededDemoReview(dataDir: string, reviewId = "seeded-demo"): string {
  const snapshot = JSON.parse(readFileSync(path.join(DEMO_FIXTURE_DIR, "snapshot.json"), "utf8")) as {
    rev: number;
    review: { id: string };
  };
  const meta = JSON.parse(readFileSync(path.join(DEMO_FIXTURE_DIR, "meta.json"), "utf8")) as {
    keyAliases: Record<string, string>;
  };
  let json = JSON.stringify(snapshot);
  for (const [alias, real] of Object.entries(meta.keyAliases)) {
    json = json.split(`diff:${alias}:`).join(`diff:${real}:`);
  }
  const seeded = JSON.parse(json) as typeof snapshot & {
    review: { repoId: string; branch?: string; prNumber?: number; createdAt?: number };
    version: { n: number; headSha: string; mergeBaseSha: string; baseRef: string; fetchedAt?: number };
  };
  seeded.review.id = reviewId;
  // The live demo creates its review with repoId "demo"; the pipeline only
  // resolves the fixture's file-key aliases (diff:conn:… → the real file
  // key) for demo reviews. Seed the same repoId so on-demand replay fills
  // (explain/ask/depth) verify exactly like the live pipeline's.
  seeded.review.repoId = "demo";
  // Issue #454: rows come from the shared seeder (service-owned migrate
  // + summary code), never copied DDL.
  seedSnapshotReview({
    dataDir,
    reviewId,
    repoId: "demo",
    // The service's own demo repo row (routes/reviews.ts) is
    // urllib3/urllib3. Both inserts skip on conflict, so whichever runs
    // first on a shared service names the demo's repo; a different
    // owner/name here made copied permalinks depend on test order.
    repoOwner: "urllib3",
    repoName: "urllib3",
    localPath: path.dirname(DEMO_FIXTURE_DIR),
    snapshot: seeded as unknown as ReviewSnapshot,
  });
  const db = new DatabaseSync(path.join(dataDir, "unvibe.db"));
  try {
    stampDataFormat(db);
  } finally {
    db.close();
  }
  return reviewId;
}

/** Create the bundled demo review and wait until its guide has content. */
export async function createDemoReview(svc: RunningService, timeoutMs = 60_000): Promise<string> {
  const created = await apiJson(svc, "POST", "/api/reviews", { repoId: "demo" });
  if (created.status !== 201 && created.status !== 200 && created.status !== 202) throw new Error(`demo create failed: ${created.status}`);
  const reviewId = (created.json as { review: { id: string } }).review.id;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const snap = await apiJson(svc, "GET", `/api/reviews/${reviewId}`);
    const pages = (snap.json as { pages?: { id: string; cards: { id: string; blocks: unknown[] }[] }[] }).pages ?? [];
    const root = pages.find((p) => p.id === "root");
    if (root?.cards.some((c) => c.id === "problem" && c.blocks.length > 0) && root?.cards.some((c) => c.id === "central" && c.blocks.length > 0)) return reviewId;
    if (Date.now() > deadline) throw new Error("guide did not fill in time");
    await new Promise((r) => setTimeout(r, 250));
  }
}

/** Fake `gh` for PR journeys: answers pr view/user, records review posts. */
export function writeFakeGh(binDir: string, logDir: string, headSha: string): void {
  const body = ["First paragraph of the PR body.", "", "Second paragraph with details."].join("\n");
  const script = `#!/bin/sh
LOG="${logDir}"
mkdir -p "$LOG"
printf '%s\\n' "$*" >> "$LOG/calls.log"
if [ "$1" = "pr" ] && [ "$2" = "view" ]; then
  cat <<EOF
{"title":"Journey test PR","body":${JSON.stringify(body)},"author":{"login":"author"},"state":"OPEN","isDraft":false,"baseRefName":"main","headRefName":"feature","headRefOid":"${headSha}"}
EOF
  exit 0
fi
if [ "$1" = "api" ] && [ "$2" = "user" ]; then echo '{"login":"author"}'; exit 0; fi
case "$*" in *pulls/1/comments*) echo '[]'; exit 0 ;; esac
case "$*" in *pulls/1/reviews*) cat > "$LOG/review-stdin.json"; echo '{"html_url":"https://example.invalid/pr/1"}'; exit 0 ;; esac
if [ "$1" = "pr" ] && [ "$2" = "edit" ]; then
  prev=""
  for arg in "$@"; do if [ "$prev" = "--body-file" ]; then cp "$arg" "$LOG/body.md"; fi; prev="$arg"; done
  echo '{}'; exit 0
fi
echo "fake gh: unexpected call: $*" >&2; exit 1
`;
  writeFileSync(path.join(binDir, "gh"), script, { mode: 0o755 });
}

/** Absolute path of the real `git` (resolved in-process, before any fake bin dir shadows PATH). */
export function realGitPath(): string {
  return execSync("command -v git", { encoding: "utf8" }).trim();
}

/**
 * Shared fake login shell + service env for hermetic e2e services
 * (issue #370): the shell's probe answer puts `binDir` first, matching
 * the inherited PATH the harness gives the child, so the service
 * resolves the harness fakes however it boots. Returns the shell path;
 * pass the env (with the bin dir the service confines `gh`/`git` to)
 * via `testBinDir` + `extraEnv`.
 *
 * ```ts
 * fakeBin = mkdtempSync(path.join(os.tmpdir(), "unvibe-j99-bin-"));
 * writeFakeGh(fakeBin, logDir, headSha);
 * writeFakeGitOffline(fakeBin, realGitPath());
 * const fakeShell = writeFakeShell(fakeBin);
 * svc = await startService(dataDir, {
 *   testBinDir: fakeBin,
 *   extraEnv: { SHELL: fakeShell, PATH: fakeServicePath(fakeBin) },
 * });
 * ```
 */
export function writeFakeShell(binDir: string): string {
  const fakeShell = path.join(binDir, "fakeshell");
  writeFileSync(
    fakeShell,
    `#!/bin/sh\nprintf "__UNVIBE_PATH_START__%s__UNVIBE_PATH_END__\\n" "${binDir}:$PATH"\n`,
    { mode: 0o755 },
  );
  return fakeShell;
}

/** Inherited PATH for a faked service: `binDir` first, then the real PATH. */
export function fakeServicePath(binDir: string): string {
  return `${binDir}${path.delimiter}${process.env.PATH ?? ""}`;
}

/**
 * Fake `git` for hermetic e2e services (AGENTS.md: never hit real
 * GitHub): `ls-remote` — the only network call the service makes, via
 * the GitHub-fetch readiness probe — fails instantly offline, so the
 * probe reports a deterministic warning. Everything else delegates to
 * the real binary (ingest reads local checkouts through it).
 */
export function writeFakeGitOffline(binDir: string, realGit: string): void {
  const script = `#!/bin/sh
case "$*" in
  *ls-remote*github/gitignore*)
    echo "git ls-remote stubbed offline (e2e): tests never hit real GitHub" >&2
    exit 1
    ;;
esac
exec "${realGit}" "$@"
`;
  writeFileSync(path.join(binDir, "git"), script, { mode: 0o755 });
}

/** Fake `gh` for the visual tour: authenticated as a fake login, empty PR lists. No real `gh`, no network. */
export function writeFakeGhTour(binDir: string, logDir: string): void {
  const script = `#!/bin/sh
LOG="${logDir}"
mkdir -p "$LOG"
printf '%s\\n' "$*" >> "$LOG/calls.log"
if [ "$1" = "auth" ] && [ "$2" = "status" ]; then
  echo "tour-host: Logged in to github.com account tour-reviewer (e2e stub)"
  exit 0
fi
if [ "$1" = "api" ] && [ "$2" = "user" ]; then echo 'tour-reviewer'; exit 0; fi
if [ "$1" = "pr" ] && [ "$2" = "list" ]; then echo '[]'; exit 0; fi
echo "fake gh: unexpected call: $*" >&2; exit 1
`;
  writeFileSync(path.join(binDir, "gh"), script, { mode: 0o755 });
}

/** Register a scratch repo and open its feature/PR review; returns review id. */
export async function createScratchReview(
  svc: RunningService,
  repoDir: string,
  opts: { pr?: number } = {},
): Promise<string> {
  const repos = await apiJson(svc, "POST", "/api/repos", { path: repoDir });
  const list = (repos.json as { repos: { id: string; localPath: string }[] }).repos;
  const registered = list.find((r) => r.localPath === repoDir);
  if (!registered) throw new Error(`repo not registered: ${JSON.stringify(list)}`);
  const created = await apiJson(svc, "POST", "/api/reviews", {
    repoId: registered.id,
    ...(opts.pr !== undefined ? { pr: opts.pr } : { branch: "feature" }),
  });
  if (created.status !== 201 && created.status !== 200 && created.status !== 202) throw new Error(`review create failed: ${created.status} ${JSON.stringify(created.json)}`);
  return (created.json as { review: { id: string } }).review.id;
}

const JOURNEYS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(JOURNEYS_DIR, "..", "..", "..", "..");
const REPO_PROMPTS_DIR = path.join(REPO_ROOT, "prompts");
const FORK_SCRIPT = path.join(REPO_ROOT, "scripts", "persona-fork.mjs");

/** Forked templates a fixture Tutor persona owns (issue #393). */
export const TUTOR_FORK_TEMPLATES = ["reader", "slower", "instructions", "hunk_pass", "explain_pass"] as const;

/** Sentinel appended to each fixture fork file (asserted in prompts, never a variable). */
export const TUTOR_SENTINEL: Record<(typeof TUTOR_FORK_TEMPLATES)[number], string> = {
  reader: "FORK-READER-SENTINEL",
  slower: "FORK-SLOWER-SENTINEL",
  instructions: "FORK-INSTRUCTIONS-SENTINEL",
  hunk_pass: "FORK-HUNK-SENTINEL",
  explain_pass: "FORK-EXPLAIN-SENTINEL",
};

export const TUTOR_LENS = "TUTOR-LENS-SENTINEL: explain like a patient tutor, one mechanism at a time.";

/**
 * Fixture prompt set for the #393 journey and tour (issue #393): a copy
 * of the repo prompts plus a `tutor` fork (built by the real
 * persona:fork helper, with sentinel lines the tests assert on) and its
 * manifest. The caller removes the directory when done. Mutating a base
 * file afterwards makes the fork drift (the drift warning test does
 * exactly that).
 */
export function makeTutorForkPrompts(tag: string): { dir: string } {
  const dir = mkdtempSync(path.join(os.tmpdir(), `unvibe-393-${tag}-`));
  cpSync(REPO_PROMPTS_DIR, dir, { recursive: true });
  execFileSync(process.execPath, [FORK_SCRIPT, "tutor", ...TUTOR_FORK_TEMPLATES, "--prompts-dir", dir], {
    timeout: 30000,
  });
  for (const name of TUTOR_FORK_TEMPLATES) {
    const file = path.join(dir, "personas", "tutor", `${name}.md`);
    writeFileSync(file, `${readFileSync(file, "utf8")}\n\n${TUTOR_SENTINEL[name]}: written by the Tutor fork.\n`);
  }
  return { dir };
}
