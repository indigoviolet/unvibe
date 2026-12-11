import type { FastifyInstance } from "fastify";
import { registerMcp } from "../mcp/index.js";
import type { ServiceContext } from "./context.js";
import { registerComments } from "./comments.js";
import { registerContributions } from "./contributions.js";
import { registerDescription } from "./description.js";
import type { RouteDeps } from "./deps.js";
import { registerEvents } from "./events.js";
import { registerFileSlices } from "./files.js";
import { registerHunks } from "./hunks.js";
import { registerOutline } from "./outline.js";
import { registerJobs } from "./jobs.js";
import { registerPrompts, toPromptSnapshot } from "./prompts.js";
import { registerReadiness } from "./readiness.js";
import { registerRepos } from "./repos.js";
import { registerBriefs, type BriefsRouteDeps } from "./briefs.js";
import { registerDiagrams } from "./diagrams.js";
import { registerReviews, type ReviewsRouteDeps } from "./reviews.js";
import { registerSettings } from "./settings.js";
import { registerSharedContext } from "./shared-context.js";
import { registerOutbox } from "./outbox.js";
import { registerSubmit } from "./submit.js";
import { registerViewer } from "./viewer.js";
import { registerDiagnostics } from "./diagnostics.js";
import { registerUpdate } from "./update.js";
import { registerDataFormat } from "./data-format.js";
import { noteSlowOp } from "../bench.js";
import { registerBench } from "./bench.js";
import { registerView } from "./view.js";
import { registerTraces } from "./traces.js";

/**
 * One route module per area; each registers its PRD §14.1 endpoints.
 * M3 unification: `ctx` is the full `AppContext` (core stores + M3
 * singletons); `deps` carries the same plus per-test overrides (jobs,
 * baseRunner, ...). Route modules read pipeline/jobs/settings from the
 * merged view.
 */
export async function registerRoutes(
  app: FastifyInstance,
  ctx: ServiceContext,
  deps: RouteDeps & ReviewsRouteDeps = {},
): Promise<void> {
  const full = { ...ctx, ...deps } as ServiceContext & RouteDeps & ReviewsRouteDeps & {
    pipeline?: import("../pipeline/index.js").Pipeline;
    dataDir?: string;
    fixturesDir?: string;
  };
  await registerRepos(app, ctx, deps);
  await registerBriefs(app, ctx, deps);
  await registerReadiness(app, ctx, deps);
  await registerReviews(app, ctx, deps);
  await registerDiagrams(app, ctx, deps);
  await registerHunks(app, full as unknown as ServiceContext, full as unknown as RouteDeps);
  await registerFileSlices(app, ctx);
  await registerOutline(app, ctx);
  await registerComments(app, ctx);
  await registerContributions(app, full as unknown as ServiceContext);
  await registerSharedContext(app, full as unknown as ServiceContext);
  await registerDescription(app, ctx);
  await registerSubmit(app, ctx);
  await registerOutbox(app, ctx);
  await registerViewer(app, ctx);
  await registerSettings(app, deps);
  await registerDiagnostics(app, ctx, deps);
  await registerUpdate(app, ctx, deps);
  await registerDataFormat(app, ctx, deps);
  await registerView(app, ctx);
  await registerTraces(app, full);
  await registerPrompts(app, {
    snapshots: {
      getSnapshot: async (reviewId: string) => {
        const snap = ctx.reviews.getSnapshot(reviewId);
        return snap ? toPromptSnapshot(snap) : null;
      },
    },
    ...(full.settings ? { settings: full.settings } : {}),
    // Issue #393: the forks endpoint reads the same prompts dir the
    // pipeline renders from (a test fixture dir under tests).
    ...(full.promptsDir ? { promptsDir: full.promptsDir } : {}),
  });
  await registerJobs(app, deps);
  await registerEvents(app, ctx.bus);
  await registerBench(app);
  // Issue #453: log handlers past the slow threshold with their route.
  app.addHook("onResponse", async (req, reply) => {
    try {
      noteSlowOp(`route:${req.method} ${req.routeOptions?.url ?? req.url}`, reply.elapsedTime);
    } catch {
      // Never break responses for the slow-op probe.
    }
  });
  if (deps.mcp) await registerMcp(app, deps.mcp);
}

export type { RouteDeps, UpdateHooks } from "./deps.js";
export type { ReviewsRouteDeps, RegisterReviewsDeps } from "./reviews.js";
export type { BriefsRouteDeps, RegisterBriefsDeps } from "./briefs.js";
