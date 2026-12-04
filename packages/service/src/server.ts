/**
 * HTTP + WebSocket server (PRD §14): Fastify bound to loopback only.
 *
 * Auth: per-install token required on everything except `/api/health`
 * (and the bare static-asset paths, which carry no data — see below).
 * Accepted as `Authorization: Bearer`, `?token=`, or cookie.
 *
 * Scaffold decision on static files: the token gate applies to `/api/*`,
 * WS, and the served HTML shell. Fingerprinted build assets under
 * `/assets/*` are served without a token so the page can load after the
 * first authenticated navigation (the web app persists the token from the
 * URL into localStorage + cookie). Documented for later agents.
 */
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import websocket from "@fastify/websocket";
import type { FastifyInstance } from "fastify";
import type { AgentRunner } from "@unvibe/shared";
import {
  PINNED_EXTENSION_ID,
  extensionOrigin,
  isAllowedExtensionOrigin,
  isExtensionEndpoint,
  isExtensionId,
} from "@unvibe/shared";
import { hasValidToken } from "./auth.js";
import { errorCodeFor, errorCodeOf } from "./errors.js";
import { CONTENT_SECURITY_POLICY } from "./security/csp.js";
import { hostCheckAllows } from "./security/host.js";
import { readInstalledBuild } from "./update/channels.js";
import { resolveBuildInfo } from "./update/index.js";
import type { CommandRunner } from "./exec/index.js";
import { DEFAULT_IDLE_MS, IdleMonitor } from "./lifecycle/index.js";
import { MCP_ROUTE_PREFIX } from "./mcp/index.js";
import type { McpRegistry } from "./mcp/index.js";
import type { JobQueue } from "./jobs/index.js";
import type { ModelCatalog } from "./settings/index.js";
import type { SettingsStore } from "./settings/index.js";
import type { Updater } from "./update/index.js";
import type { UpdateHooks } from "./routes/deps.js";
import { registerRoutes, type ReviewsRouteDeps, type RouteDeps } from "./routes/index.js";
import { attachRouteHook, loadTraceRecorder } from "./traces/loader.js";
import { setExecTraceSink } from "./exec/runner.js";
import { buildApp, type AppContext as UnifiedContext } from "./app.js";
import type { ServiceConfig } from "./config.js";
import { migrate, openDatabase, type DatabaseSync } from "./store/index.js";
import { reportError } from "./telemetry/sentry.js";

export const SERVICE_VERSION = "0.0.24";

/** `createApp` return: Fastify app + unified context (all singletons). */
export interface AppContext {
  app: FastifyInstance;
  bus: UnifiedContext["bus"];
  /** Unified context (ServiceContext + RouteDeps + pipeline). Tests use `ctx.reviews`, `ctx.jobs`, `ctx.pipeline`, ... */
  ctx: UnifiedContext;
  deps: UnifiedContext;
}

export interface CreateAppOptions extends RouteDeps, ReviewsRouteDeps {
  /** Defaults to an in-memory database (tests) — production passes its own. */
  db?: DatabaseSync;
  /** Defaults to a fresh temp dir — production passes the real data dir. */
  dataDir?: string;
  /**
   * Defaults to the real runner — tests inject fakes. Under vitest the
   * backstop is the `TestCommandGuard` (refuses real `gh`/`claude`/`codex`
   * loudly), never a silent real fallback (issue #119).
   */
  runner?: CommandRunner;
  /**
   * Agent runner (replay/fake/ACP). Defaults via factory (UNVIBE_AGENT, else ACP);
   * under vitest with the default selection, the fake (issue #119).
   */
  agents?: AgentRunner;
  promptsDir?: string;
  fixturesDir?: string;
  mcpBaseUrl?: string;
  models?: ModelCatalog;
  /** Test override for the MCP registry (mcp.test). */
  mcp?: McpRegistry;
  jobs?: JobQueue;
  settings?: SettingsStore;
  /** Version-picker backend override (issue #36 step 2 seam; tests inject the fake). */
  updater?: Updater;
  /** Switch spawn + shutdown wiring (provided by `serve()`; switch answers 501 without it). */
  updateHooks?: UpdateHooks;
  /** #322: allowlisted Chrome extension id (default: the pinned id, or `UNVIBE_EXTENSION_ID`). */
  extensionId?: string;
  /**
   * Idle-exit wiring (PRD §14, owned by the shell milestone). `idleMs`
   * defaults to 10 minutes; non-positive disables. `hasJobs` should report
   * running/queued jobs; when omitted it defaults to the real job queue's
   * `activeCount` (M3: idle exit works with the real queue). `onIdleExit`
   * runs clean shutdown. Omitted in tests that don't care.
   */
  lifecycle?: {
    idleMs?: number | null;
    hasJobs?: () => boolean;
    onIdleExit?: () => void | Promise<void>;
    /**
     * Issue #143: idle-session sweep cadence in ms (production wiring
     * for `SessionManager.sweepIdle`, using the `cacheLifetimeMs`
     * setting as the idle threshold). Non-positive disables.
     */
    sessionSweepMs?: number;
  };
}

/**
 * Static files that carry no review data and are served without a token:
 * fingerprinted build assets plus the installable-app pieces (manifest,
 * service worker, icons, offline start page). The HTML shell, API and WS
 * stay gated. Query strings are ignored when matching.
 */
export const PUBLIC_STATIC_EXACT = new Set([
  "/manifest.webmanifest",
  "/sw.js",
  "/start.html",
  "/start.js",
  // #416: the before-first-paint theme boot; reads localStorage only.
  "/theme-init.js",
  "/icon.svg",
  "/icon-32.png",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-512-maskable.png",
  "/apple-touch-icon.png",
  "/favicon.ico",
]);

function urlPathname(url: string): string {
  const q = url.indexOf("?");
  return q < 0 ? url : url.slice(0, q);
}

/** Friendly HTML for a browser navigation that arrived without a token. */
export function missingTokenHtml(): string {
  return [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8" />',
    "<title>Unvibe: connect this browser</title></head><body>",
    "<h1>This browser isn't connected to Unvibe</h1>",
    "<p>Run this in a terminal:</p>",
    "<p><code>unvibe open</code></p>",
    "<p>It starts the service if needed and opens Unvibe with your token.</p>",
    "</body></html>",
  ].join("\n");
}

function webDistDir(): string {
  // packages/service/dist/*.js → packages/web/dist
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "..", "..", "web", "dist");
}

/**
 * True when this process runs from an installed package (issue #437),
 * as opposed to a source checkout. The primary signal is the installed
 * package record (a non-private `unvibe` package.json carrying or
 * inferring a channel; source checkouts stay unknown because
 * `private: true` blocks the inference). When the upgrade moved or
 * pruned the tree out from under this still-running generation there is
 * no record left to read — the entry path shape still tells a global
 * install (`<prefix>/bin/unvibe`, or from inside
 * `<prefix>/lib/node_modules/unvibe`) from a source checkout, whose
 * entry never looks like either.
 */
export function isInstalledService(scriptPath: string | undefined = process.argv[1]): boolean {
  if (!scriptPath) return false;
  const installed = readInstalledBuild(scriptPath, SERVICE_VERSION);
  if (installed.channel !== null) return true;
  if (installed.packagePath !== null) return false;
  return entryPathLooksInstalled(scriptPath);
}

function entryPathLooksInstalled(scriptPath: string): boolean {
  const segs = scriptPath.split(path.sep);
  for (let i = 0; i + 1 < segs.length; i++) {
    if (segs[i] === "node_modules" && segs[i + 1] === "unvibe") return true;
  }
  return (
    segs.length >= 2 && segs[segs.length - 2] === "bin" && segs[segs.length - 1] === "unvibe"
  );
}

/**
 * The missing-web-build page (issue #437). An installed package whose
 * running service cannot find its web build is a stale generation left
 * behind by an upgrade (the global reinstall moved or replaced the tree
 * the login unit or the old process still points at), so it names
 * `unvibe setup` + a restart — never `mise run build`, which only makes
 * sense in a source checkout.
 */
export function webBuildMissingHtml(installed: boolean): string {
  if (installed) {
    return [
      "<!doctype html><title>Unvibe</title>",
      "<p>Web build not found. Run <code>unvibe setup</code>, then restart the service " +
        "(<code>unvibe stop</code> followed by <code>unvibe start</code>).</p>",
      "<p>This usually means the running service is an older install left behind by an upgrade.</p>",
    ].join("\n");
  }
  return "<!doctype html><title>Unvibe</title><p>Web build not found. Run <code>mise run build</code>.</p>";
}

export async function createApp(token: string, opts: CreateAppOptions = {}): Promise<AppContext> {
  // Lazy fastify through a real CJS require (issue #356): the tracing
  // prelude installs require hooks up front, and only `Module._load`
  // fires them — an ESM `import` (even a lazy dynamic one) does not.
  // So fastify (CJS, external) must load here, after setup, not via any
  // static import (esbuild hoists those above the prelude). The same
  // late require is what lets the fs instrumentation see the `fs`
  // module. Everything else fastify-adjacent stays static.
  const cjsRequire = createRequire(import.meta.url);
  const { default: Fastify } = cjsRequire("fastify") as {
    default: (opts: { logger: boolean }) => FastifyInstance;
  };
  const app = Fastify({ logger: false });

  const db = opts.db ?? openDatabase(":memory:");
  migrate(db);
  // Owned temp data dir (issue #24): when the caller does not pass one,
  // create it here and remove it on close so tests do not leak
  // `unvibe-data-*` dirs. An explicit `dataDir` is never removed — the
  // caller (production, or a per-run temp root) owns it.
  const ownedDataDir = opts.dataDir === undefined;
  const dataDir = opts.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-data-"));
  if (ownedDataDir) {
    app.addHook("onClose", async () => {
      try {
        fs.rmSync(dataDir, { recursive: true, force: true });
      } catch {
        // Best effort: never fail close for cleanup.
      }
    });
  }

  // Opt-in performance traces (issue #356, debug flavour): the recorder
  // loads only when the OTel packages are installed (dynamic import +
  // try/catch in `traces/loader.ts`); lean builds get null and every
  // trace route answers 501 "not available in this build".
  const traces = await loadTraceRecorder(dataDir);

  // Unified composition root (M3): builds jobs/settings/sessions/mcp/
  // pipeline with recovery. Explicit overrides (tests) win over defaults
  // and are wired into the pipeline itself.
  const ctx: UnifiedContext = buildApp({
    db,
    dataDir,
    ...(traces ? { traces } : {}),
    ...(opts.runner ? { runner: opts.runner } : {}),
    ...(opts.agents ? { agents: opts.agents } : {}),
    ...(opts.promptsDir ? { promptsDir: opts.promptsDir } : {}),
    ...(opts.fixturesDir ? { fixturesDir: opts.fixturesDir } : {}),
    ...(opts.mcpBaseUrl ? { mcpBaseUrl: opts.mcpBaseUrl } : {}),
    ...(opts.models ? { models: opts.models } : {}),
    ...(opts.jobs ? { jobs: opts.jobs } : {}),
    ...(opts.settings ? { settings: opts.settings } : {}),
    ...(opts.mcp ? { mcp: opts.mcp } : {}),
    ...(opts.updater ? { updater: opts.updater } : {}),
    serviceVersion: SERVICE_VERSION,
  });
  const bus = ctx.bus;

  await app.register(websocket);

  // Idle-exit activity tracking (PRD §14, shell milestone): open WebSocket
  // clients and recent HTTP requests both count as an open window. The bus
  // is wrapped here (rather than in the events route) to keep the change
  // local to this file; the wrap is transparent to subscribers.
  let wsClients = 0;
  let lastHttpAt: number | null = null;
  const subscribeRaw = bus.subscribe.bind(bus);
  bus.subscribe = (reviewId, send) => {
    wsClients += 1;
    const unsub = subscribeRaw(reviewId, send);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      wsClients -= 1;
      unsub();
    };
  };

  // #322: the one allowlisted extension id. An invalid configured id
  // allows no extension at all (fail closed, never a wildcard).
  const configuredExtensionId = (opts.extensionId ?? process.env.UNVIBE_EXTENSION_ID ?? PINNED_EXTENSION_ID).trim();
  const extensionIds: readonly string[] = isExtensionId(configuredExtensionId) ? [configuredExtensionId] : [];
  const allowedExtensionOrigin = extensionIds.length ? extensionOrigin(extensionIds[0]) : null;

  // Global auth gate.
  app.addHook("onRequest", async (req, reply) => {
    const url = req.url;
    const pathname = urlPathname(url);
    // #322/#335: only the extension endpoints (`isExtensionEndpoint`:
    // pr-status, open, panel) may be called from the exact allowlisted
    // extension origin (CORS + origin check). Every other route keeps
    // the loopback-only rule for extension origins.
    const isExtEndpoint = isExtensionEndpoint(pathname);
    // #322 fix: `GET /open` never mutates (redirect or confirm page), so
    // a cross-site navigation may reach it — foreign Origin/Referer are
    // relaxed for that one read. `POST /open` (the mutation) and every
    // other route keep the full check.
    const isOpenRead = pathname === "/open" && req.method === "GET";
    const allowed = hostCheckAllows(
      { headers: req.headers as Record<string, string | string[] | undefined> },
      isExtEndpoint ? { extensionIds } : isOpenRead ? { relaxedOrigin: true } : {},
    );
    if (!allowed.ok) {
      reply.code(403).send({ error: `forbidden: ${allowed.reason}` });
      return;
    }
    if (isExtEndpoint && allowedExtensionOrigin && isAllowedExtensionOrigin(req.headers["origin"], extensionIds)) {
      reply.header("access-control-allow-origin", allowedExtensionOrigin);
      reply.header("vary", "Origin");
      reply.header("access-control-allow-methods", "GET, PUT, POST, OPTIONS");
      reply.header("access-control-allow-headers", "authorization, content-type");
      if (req.method === "OPTIONS") {
        // CORS preflight carries no token; the token gate below is for
        // the real request only.
        reply.code(204).send();
        return;
      }
    }
    if (url === "/api/health" || url.startsWith("/api/health?")) return;
    // Static build assets and installable-app files carry no review data;
    // the shell + API + WS are gated.
    if (pathname.startsWith("/assets/") || PUBLIC_STATIC_EXACT.has(pathname)) return;
    // MCP sessions carry their own 256-bit secret in the URL (agent
    // subprocesses present the secret, not the install token).
    if (url.startsWith(MCP_ROUTE_PREFIX)) return;
    if (!hasValidToken({ headers: req.headers, query: req.query as Record<string, string> }, token)) {
      // A browser navigation without a token gets human help (how to get
      // one: `unvibe open`); API/WS callers keep the JSON 401.
      const accept = String(req.headers["accept"] ?? "");
      if (req.method === "GET" && !url.startsWith("/api/") && accept.includes("text/html")) {
        reply.code(401).type("text/html").send(missingTokenHtml());
        return;
      }
      reply.code(401).send({ error: "missing or invalid token" });
    }
  });

  // Dev-only error reporting (issue #29): server faults, not 4xx replies.
  // A no-op unless Sentry is on.
  app.addHook("onError", async (req, _reply, err) => {
    if (err.statusCode !== undefined && err.statusCode < 500) return;
    reportError(err, { method: req.method, route: req.routeOptions.url });
  });

  // Route error handler (issue #86, finding 2): an exception thrown
  // inside a route answers the app's usual error body (`{ error:
  // <message> }` + finding-10 `code`) instead of Fastify's default
  // (`{ statusCode, error: "Internal Server Error", message }`, whose
  // `error` field is what `friendlyError` prints — dropping the real
  // message). An explicit status on the error is kept; anything else is
  // a 500. The stack is logged server-side and never sent: only the
  // message's first line goes out, so a stack trace can never leak to
  // the client.
  app.setErrorHandler((err, req, reply) => {
    const fault = err as Error & { statusCode?: unknown };
    const status =
      typeof fault.statusCode === "number" && fault.statusCode >= 400 && fault.statusCode < 600
        ? fault.statusCode
        : 500;
    if (status >= 500) {
      console.error(`route fault ${req.method} ${req.url}: ${fault.stack ?? fault.message}`);
    }
    const firstLine = (fault.message ?? "").split("\n", 1)[0].trim();
    const message = firstLine !== "" ? firstLine : "something went wrong";
    const code = errorCodeOf(fault) ?? errorCodeFor(status, message);
    void reply
      .code(status)
      .send(code === undefined ? { error: message } : { error: message, code });
  });

  // HTTP activity counts toward "open window", except health probes: the
  // `start` waiter (and any external prober) must not keep the service
  // alive. Kept as a separate hook so the auth gate above stays untouched.
  app.addHook("onRequest", async (req) => {
    const url = req.url;
    if (url === "/api/health" || url.startsWith("/api/health?")) return;
    lastHttpAt = Date.now();
  });

  // Strict CSP on every HTML shell response (PRD §16). API/WS stay JSON;
  // static assets are unaffected (the header is harmless on them, but we
  // scope to HTML to keep the policy tight and the tests precise).
  app.addHook("onSend", async (req, reply, payload) => {
    try {
      const ct = String(reply.getHeader("content-type") ?? "");
      const url = String(req.url ?? "");
      const pathname = urlPathname(url);
      const isHtml =
        ct.includes("text/html") ||
        pathname === "/" ||
        pathname === "/index.html" ||
        pathname === "/start.html" ||
        (!pathname.startsWith("/api/") && !pathname.startsWith("/assets/") && !pathname.includes("."));
      if (isHtml) reply.header("content-security-policy", CONTENT_SECURITY_POLICY);
    } catch {
      // Never break a response for a header.
    }
    return payload;
  });

  // `build` is the running build's identity for the version picker
  // (issue #36): the installed package's channel record, or null for a
  // source checkout / old build. Unauthenticated like the rest of health
  // (no token, no data).
  app.get("/api/health", async () => ({
    ok: true,
    version: SERVICE_VERSION,
    build: resolveBuildInfo({ dataDir, serviceScriptPath: process.argv[1], serviceVersion: SERVICE_VERSION }),
  }));

  // Routes take (ctx, deps) where both are the unified context; explicit
  // test overrides (jobs, baseRunner, ...) win. The explain pass defaults to
  // the pipeline's ExplainBaseRunner; tests inject `baseRunner` directly.
  const routeDeps = {
    ...ctx,
    ...opts,
    serviceVersion: SERVICE_VERSION,
    ...(opts.baseRunner ? {} : { baseRunner: ctx.explainRunner }),
  };
  // The Debug switch takes effect at boot: recording starts only when
  // the setting is already on (the settings PUT path flips it live).
  // The exec seam gets the same recorder (its module must stay OTel-free
  // for the update helper bundle, so the hook is pushed in, not imported).
  if (traces) {
    setExecTraceSink(traces);
    try {
      if (ctx.settings.get().recordTraces) traces.setEnabled(true);
    } catch {
      // Unreadable settings (fresh/corrupt DB): recording stays off.
    }
    // Route-pattern stamp for the auto HTTP spans (loader no-ops
    // without a recorder; never breaks requests).
    await attachRouteHook(app, () => traces);
  }

  await registerRoutes(app, ctx, routeDeps);

  // Static web app with SPA fallback. The Vite build emits dist/index.html
  // plus dist/assets/* (hashed, no review data — served without a token so
  // the shell can load after the first authenticated navigation).
  const dist = webDistDir();
  if (fs.existsSync(dist)) {
    await app.register(fastifyStatic, { root: dist });
  }
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith("/api/")) return reply.code(404).send({ error: "unknown api route" });
    const indexFile = path.join(dist, "index.html");
    if (!fs.existsSync(indexFile)) {
      return reply.type("text/html").send(webBuildMissingHtml(isInstalledService()));
    }
    return reply.sendFile("index.html");
  });

  // Idle exit (PRD §14, shell milestone): exit after `idleMs` with no open
  // window (no WS clients, no recent HTTP) and no running/queued jobs.
  // The timer is unref'd so it never keeps the process alive by itself.
  // Default hasJobs uses the real job queue (M3), so `serve()` idle-exits
  // correctly without passing hasJobs explicitly.
  // Issue #143: close idle agent sessions on a cadence in production.
  // The idle threshold is the provider cache lifetime setting, read
  // fresh each tick; sessions reopen lazily via load/rebuild.
  const sessionSweepMs = opts.lifecycle?.sessionSweepMs ?? 30_000;
  if (sessionSweepMs > 0) {
    const sweepTimer = setInterval(() => {
      void (async () => {
        try {
          await ctx.sessions.sweepIdle(Date.now(), ctx.settings.get().cacheLifetimeMs);
        } catch {
          // Sweeping is best-effort; the next tick retries.
        }
      })();
    }, sessionSweepMs);
    sweepTimer.unref?.();
    app.addHook("onClose", async () => clearInterval(sweepTimer));
  }

  const idleMs = opts.lifecycle?.idleMs ?? DEFAULT_IDLE_MS;
  if (idleMs > 0) {
    const monitor = new IdleMonitor({
      state: {
        wsClients: () => wsClients,
        lastHttpAt: () => lastHttpAt,
        hasActiveJobs: opts.lifecycle?.hasJobs ?? (() => ctx.jobs.activeCount() > 0),
      },
      idleMs,
      onIdle: () => {
        void opts.lifecycle?.onIdleExit?.();
      },
    });
    monitor.start();
    app.addHook("onClose", async () => monitor.stop());
  }

  return { app, bus, ctx, deps: routeDeps };
}

export async function listen(app: FastifyInstance, config: ServiceConfig): Promise<string> {
  // Companion socket first: Fastify forbids addHook once listening.
  const v6 = prepareLoopbackV6(app);
  try {
    await app.listen({ host: config.host, port: config.port });
  } catch (err) {
    throw new Error(bindErrorMessage(config.host, config.port, err), { cause: err });
  }
  const addr = app.server.address();
  const port = typeof addr === "object" && addr ? addr.port : config.port;
  await bindLoopbackV6(v6, port);
  // The bookmarkable URL (issue #108): the name browsers resolve to
  // loopback themselves. The 127.0.0.1 URL keeps working (same service).
  return `http://unvibe.localhost:${port}`;
}

/**
 * Plain-words bind failure (issue #108 follow-up, Q3): the port is held
 * by something else — name it and the way out (`UNVIBE_PORT`), never a
 * stack trace.
 */
function bindErrorMessage(host: string, port: number, err: unknown): string {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  if (code === "EADDRINUSE") {
    return `unvibe: ${host}:${port} is already in use by another program; set UNVIBE_PORT to a free port (then re-run \`unvibe setup\` so login start follows)`;
  }
  return `unvibe: could not listen on ${host}:${port} (${err instanceof Error ? err.message : String(err)})`;
}

/**
 * The `::1` companion socket for an app started with `listen()` (tests,
 * shutdown). Fastify binds one address per server, and the service must
 * answer however the browser resolves `unvibe.localhost` — `::1` as well
 * as `127.0.0.1` — while never touching a routable address. The companion
 * shares the Fastify router for HTTP and re-emits upgrades on the Fastify
 * server, so `@fastify/websocket` runs the same `onRequest` gate and route
 * for both sockets (one `websocketServer` serves both).
 */
const extraLoopbackServers = new WeakMap<FastifyInstance, http.Server>();

export function extraLoopbackServer(app: FastifyInstance): http.Server | undefined {
  return extraLoopbackServers.get(app);
}

/**
 * Create the `::1` companion socket and its close hook. Runs before
 * `app.listen` (Fastify forbids addHook once listening); binding happens
 * in `bindLoopbackV6` once the primary port is known.
 */
function prepareLoopbackV6(app: FastifyInstance): http.Server {
  const existing = extraLoopbackServers.get(app);
  if (existing) return existing;
  const v6 = http.createServer((req, res) => {
    app.routing(req, res);
  });
  v6.on("upgrade", (req, socket, head) => {
    app.server.emit("upgrade", req, socket, head);
  });
  extraLoopbackServers.set(app, v6);
  app.addHook("onClose", async () => {
    extraLoopbackServers.delete(app);
    await new Promise<void>((resolve) => {
      try {
        if (typeof v6.closeAllConnections === "function") v6.closeAllConnections();
        v6.close(() => resolve());
      } catch {
        resolve();
      }
    });
  });
  return v6;
}

async function bindLoopbackV6(v6: http.Server, port: number): Promise<void> {
  try {
    await new Promise<void>((resolve, reject) => {
      v6.once("error", reject);
      v6.listen(port, "::1", () => {
        v6.removeListener("error", reject);
        resolve();
      });
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException | undefined)?.code === "EADDRINUSE") {
      // Another program holds [::1]:port while 127.0.0.1:port is free.
      // Starting v4-only would be a trap: a browser resolving
      // unvibe.localhost to ::1 first would talk to the other program
      // with our cookie for that name attached. Fail loudly instead.
      throw new Error(
        `unvibe: [::1]:${port} is already in use by another program while 127.0.0.1:${port} is free; ` +
          `refusing to start half-bound (a browser reaching the other program would send it this site's cookie). ` +
          `Free the address or set UNVIBE_PORT to a free port (then re-run \`unvibe setup\` so login start follows)`,
        { cause: err },
      );
    }
    // No IPv6 on this machine: stay up on 127.0.0.1 rather than fail start.
    const detail = err instanceof Error ? err.message : String(err);
    console.warn(`unvibe: not listening on [::1]:${port} (${detail}); answering on 127.0.0.1 only`);
  }
}
