/**
 * Design briefs (issue #475): a retrospective guide across several PRs.
 *
 * - `POST /api/briefs/expand` — resolve one PR to its full stack in its
 *   repo (via the existing stack detection), with per-PR title, state
 *   and author for the confirm screen. A PR with no stack resolves to a
 *   one-PR set.
 * - `POST /api/briefs` — create the brief review (row + loading
 *   snapshot, 202) and ingest every pinned PR in the background, then
 *   run the brief pipeline. Each PR is pinned at its head when built;
 *   briefs never refresh, never reuse, and never become a PR's default
 *   review (pr_number stays NULL so change marks ignore them).
 */
import type { FastifyInstance } from "fastify";
import type {
  BriefContent,
  BriefExpandPr,
  BriefExpandResponse,
  CreateBriefRequest,
  CreateReviewResponse,
  ReviewSnapshot,
  Version,
} from "@unvibe/shared";
import { DEFAULT_REVIEW_VIEW_PREFS, GUIDE_PERSONA_ID } from "@unvibe/shared";
import { resolveSource, parseUnifiedDiff, newReviewId } from "../ingest/index.js";
import type { IngestSource } from "../ingest/index.js";
import { runGh } from "../exec/index.js";
import { transaction } from "../store/index.js";
import type { ServiceContext } from "./context.js";
import type { RouteDeps } from "./deps.js";
import { fetchRepoStacks } from "../repos/stacks.js";
import type { Pipeline } from "../pipeline/index.js";
import { markReviewOpened } from "../reviews/index.js";
import { isNoneRunner } from "../agent/factory.js";

export interface BriefsRouteDeps {
  pipeline?: Pipeline;
  autoPipeline?: boolean;
}

export type RegisterBriefsDeps = RouteDeps & BriefsRouteDeps;

/** #475: at most 3 repos and 15 PRs per brief. */
export const BRIEF_MAX_REPOS = 3;
export const BRIEF_MAX_PRS = 15;

type ExpandPr = BriefExpandPr;

type ExpandResponse = BriefExpandResponse;

async function ghPrInfo(
  ctx: ServiceContext,
  repoPath: string,
  pr: number,
): Promise<{ title: string; state: string; author: string; headRef: string; baseRef: string } | null> {
  try {
    const res = await runGh(ctx.runner, ["pr", "view", String(pr), "--json", "number,title,state,author,headRefName,baseRefName"], {
      args: ["pr", "view", String(pr)],
      cwd: repoPath,
    });
    if (res.code !== 0) return null;
    const json = JSON.parse(res.stdout) as {
      number?: number;
      title?: string;
      state?: string;
      author?: { login?: string };
      headRefName?: string;
      baseRefName?: string;
    };
    if (typeof json.title !== "string") return null;
    return {
      title: json.title,
      state: typeof json.state === "string" ? json.state : "",
      author: json.author?.login ?? "",
      headRef: typeof json.headRefName === "string" ? json.headRefName : "",
      baseRef: typeof json.baseRefName === "string" ? json.baseRefName : "",
    };
  } catch {
    return null;
  }
}

export async function registerBriefs(
  app: FastifyInstance,
  ctx: ServiceContext,
  deps: RegisterBriefsDeps = {},
): Promise<void> {
  app.post("/api/briefs/expand", async (req, reply) => {
    const body = (req.body ?? {}) as { repoId?: unknown; pr?: unknown };
    if (typeof body.repoId !== "string" || body.repoId === "" || typeof body.pr !== "number") {
      return reply.code(400).send({ error: "repoId and numeric pr are required" });
    }
    const repo = ctx.repos.get(body.repoId);
    if (!repo) return reply.code(404).send({ error: "unknown repo" });
    let members: { number: number; title: string }[] = [{ number: body.pr, title: "" }];
    let stackSource: "native" | "inferred" = "inferred";
    try {
      const stacks = await fetchRepoStacks(ctx.runner, repo);
      const info = stacks[body.pr];
      if (info && info.members.length > 0) {
        members = info.members.map((m) => ({ number: m.number, title: m.title }));
        stackSource = info.source;
      }
    } catch {
      // Best effort: fall through to the one-PR set.
    }
    const prs: ExpandPr[] = [];
    for (const m of members) {
      const info = await ghPrInfo(ctx, repo.localPath, m.number);
      prs.push({
        pr: m.number,
        title: info?.title ?? m.title ?? `PR #${m.number}`,
        state: info?.state ?? "",
        author: info?.author ?? "",
        ...(info?.headRef ? { headRef: info.headRef } : {}),
        ...(info?.baseRef ? { baseRef: info.baseRef } : {}),
        stackSource,
      });
    }
    const out: ExpandResponse = {
      repo: { id: repo.id, owner: repo.owner, name: repo.name },
      prs,
    };
    return out;
  });

  app.post("/api/briefs", async (req, reply) => {
    const body = (req.body ?? {}) as Partial<CreateBriefRequest>;
    if (!Array.isArray(body.prs) || body.prs.length === 0) {
      return reply.code(400).send({ error: "prs (at least one { repoId, pr }) is required" });
    }
    if (body.prs.length > BRIEF_MAX_PRS) {
      return reply.code(400).send({ error: `at most ${BRIEF_MAX_PRS} PRs per brief` });
    }
    const repoIds = [...new Set(body.prs.map((p) => p.repoId))];
    if (repoIds.length > BRIEF_MAX_REPOS) {
      return reply.code(400).send({ error: `at most ${BRIEF_MAX_REPOS} repos per brief` });
    }
    const repos = new Map<string, { id: string; owner: string; name: string; localPath: string }>();
    for (const p of body.prs) {
      if (typeof p.repoId !== "string" || typeof p.pr !== "number") {
        return reply.code(400).send({ error: "each PR needs { repoId, pr }" });
      }
      if (!repos.has(p.repoId)) {
        const repo = ctx.repos.get(p.repoId);
        if (!repo) return reply.code(404).send({ error: `unknown repo: ${p.repoId}` });
        repos.set(p.repoId, repo);
      }
    }
    const first = repos.get(body.prs[0].repoId)!;
    const reviewId = newReviewId();
    const now = Date.now();
    const titleHint = `Design brief · ${body.prs.length} PR${body.prs.length === 1 ? "" : "s"}`;
    const placeholder: ReviewSnapshot = {
      review: {
        id: reviewId,
        repoId: first.id,
        branch: "",
        guidePersonaId: GUIDE_PERSONA_ID,
        versions: [],
        currentVersion: 0,
        createdAt: now,
      },
      version: { n: 0, headSha: "", mergeBaseSha: "", baseRef: "", fetchedAt: now, idMapping: {} },
      files: [],
      pages: [],
      annotations: [],
      hunkStates: [],
      fileStates: [],
      viewPrefs: { ...DEFAULT_REVIEW_VIEW_PREFS },
      jobs: [],
      contributions: [],
      logTail: [],
      rev: 1,
      guideHead: { version: 0, sha: "" },
      ingest: { status: "loading", step: "fetching" },
      brief: {
        title: titleHint,
        prs: body.prs.map((p) => {
          const repo = repos.get(p.repoId)!;
          return {
            repoId: repo.id,
            owner: repo.owner,
            name: repo.name,
            prNumber: p.pr,
            title: `PR #${p.pr}`,
            headSha: "",
          };
        }),
      } satisfies BriefContent,
    };
    transaction(ctx.db, () => {
      ctx.db
        .prepare(
          "INSERT INTO reviews (id, repo_id, branch, pr_number, guide_persona_id, current_version, created_at, last_opened, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(reviewId, first.id, "", null, GUIDE_PERSONA_ID, 0, now, now, JSON.stringify({ title: titleHint }));
      ctx.reviews.putSnapshot(reviewId, placeholder);
    });
    try {
      ctx.repos.touch(first.id);
    } catch {
      // Ignore.
    }
    markReviewOpened(ctx.db, reviewId, now);
    const pipeline = deps.pipeline;
    const autoPipeline = deps.autoPipeline ?? true;
    void runBriefIngest(ctx, { ...(pipeline ? { pipeline } : {}), autoPipeline }, reviewId).catch(() => {});
    return reply.code(202).send({ ...placeholder, reused: false } satisfies CreateReviewResponse);
  });
}

/**
 * Fetch every pinned PR (description, commits, diff) through the normal
 * ingest path, pin each head, build the brief worktree, and hand off to
 * the brief pipeline. Best effort per PR: an unfetchable pin fails the
 * whole ingest with its message (the confirm screen only offers PRs the
 * service could already see, so this is the exception, not the rule).
 */
async function runBriefIngest(
  ctx: ServiceContext,
  opts: { pipeline?: Pipeline; autoPipeline: boolean },
  reviewId: string,
): Promise<void> {
  try {
    const started = ctx.reviews.getSnapshot(reviewId);
    if (!started?.brief) throw new Error("brief review vanished");
    const pins = started.brief.prs;
    const fetched: {
      index: number;
      title: string;
      headSha: string;
      baseRef: string;
      branch?: string;
      author: string;
      state: string;
      files: string[];
      description: string;
      commits: string[];
      diff: string;
    }[] = [];
    for (let i = 0; i < pins.length; i++) {
      const pin = pins[i];
      const repo = ctx.repos.get(pin.repoId);
      if (!repo) throw new Error(`unknown repo: ${pin.repoId}`);
      const source: IngestSource = { repoPath: repo.localPath, pr: pin.prNumber };
      const tempId = `${reviewId}-pin-${i}`;
      let resolved: Awaited<ReturnType<typeof resolveSource>>;
      try {
        resolved = await resolveSource(ctx.runner, source, ctx.dataDir, tempId);
      } catch (err) {
        throw new Error(`couldn't fetch ${pin.owner}/${pin.name}#${pin.prNumber}: ${(err as Error).message}`);
      }
      try {
        const worktree = `${ctx.dataDir}/worktrees/${tempId}`;
        await ctx.runner.run("git", { args: ["worktree", "remove", "--force", worktree], cwd: repo.localPath }).catch(() => {});
        await ctx.runner.run("git", { args: ["worktree", "prune"], cwd: repo.localPath }).catch(() => {});
      } catch {
        // Best-effort cleanup only.
      }
      const parsed = parseUnifiedDiff(resolved.diffText);
      const maxDiff = 40_000;
      const diffText =
        resolved.diffText.length > maxDiff
          ? `${resolved.diffText.slice(0, maxDiff)}\n…[diff truncated at ${maxDiff} chars]`
          : resolved.diffText;
      fetched.push({
        index: i,
        title: resolved.title,
        headSha: resolved.headSha,
        baseRef: resolved.baseRef,
        ...(resolved.branch ? { branch: resolved.branch } : {}),
        author: resolved.descriptionAuthor ?? "",
        state: resolved.descriptionState ?? "",
        files: parsed.map((f) => f.path),
        description: resolved.descriptionMarkdown,
        commits: (resolved.commits ?? []).map((c) => `${c.sha.slice(0, 7)} ${c.subject ?? ""}`.trim()),
        diff: diffText,
      });
    }
    // The brief's own checkout (first PR's repo at its pinned head) so
    // the brief turn can read code. Best effort: the prompt carries the
    // full material either way.
    try {
      const primary = fetched[0];
      const firstRepo = ctx.repos.get(pins[0].repoId);
      if (firstRepo && primary) {
        const wt = `${ctx.dataDir}/worktrees/${reviewId}`;
        await ctx.runner.run("git", { args: ["worktree", "remove", "--force", wt], cwd: firstRepo.localPath }).catch(() => {});
        await ctx.runner.run("git", { args: ["worktree", "add", wt, primary.headSha], cwd: firstRepo.localPath });
      }
    } catch {
      // Best effort only.
    }
    const primary = fetched[0];
    const now = Date.now();
    const version: Version = {
      n: 1,
      headSha: primary.headSha,
      mergeBaseSha: "",
      baseRef: primary.baseRef,
      fetchedAt: now,
      idMapping: {},
    };
    await ctx.reviews.mutate(reviewId, (draft) => {
      if (!draft.brief) throw new Error("brief review vanished");
      for (const f of fetched) {
        const pin = draft.brief.prs[f.index];
        pin.title = f.title;
        pin.headSha = f.headSha;
        pin.baseRef = f.baseRef;
        if (f.branch !== undefined) pin.branch = f.branch;
        if (f.author !== "") pin.author = f.author;
        if (f.state !== "") pin.state = f.state;
        pin.files = f.files;
        pin.description = f.description;
        pin.commits = f.commits;
        pin.diff = f.diff;
      }
      draft.version = { ...version };
      draft.guideHead = { version: 1, sha: primary.headSha };
      draft.ingest = { status: "ready" };
    });
    if (opts.pipeline && opts.autoPipeline) {
      void opts.pipeline.startReview(reviewId).catch(() => {});
    }
  } catch (err) {
    try {
      await ctx.reviews.mutate(reviewId, (draft) => {
        draft.ingest = { status: "failed", error: (err as Error).message.slice(0, 500) };
      });
    } catch {
      // Deleted or unreadable: nothing to mark.
    }
  }
}
