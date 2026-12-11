/**
 * M3 pipeline (PRD §11): reader → base → critic → hunk pass.
 *
 * Every agent call is a job on the queue (kind, model, priority, prompt
 * snapshot, usage with cached tokens, cardId/progress). Streaming reader
 * cards go through `parseCardsPartial` → `ReviewStore.mutate` so the UI
 * fills progressively (finished cards only: sections closed by a later
 * `## ` heading, or all sections once the trailing JSON block lands).
 * Every reply goes through `splitReply` → parser →
 * citation validator (valid/repaired stored resolved, unverified flagged +
 * recorded in job debug data; one repair turn when `needsRepairTurn`).
 *
 * Resilience (PRD §16): snapshots + revs are durable; interrupted stages
 * are resumable via `resumeReview`. Sessions reopen with `load` or rebuild.
 * Measurement (PRD §16): per-review token totals + cache-hit rate in
 * `snapshot.usageTotals`, time-to-first-card logged.
 */
import fs from "node:fs";
import path from "node:path";
import type {
  AccessMode,
  AgentRunner,
  Block,
  Job,
  JobKind,
  ParsedCard,
  Persona,
  ReplyData,
  ReviewSnapshot,
  TokenUsage,
} from "@unvibe/shared";
import { canonicalizeTarget, checkReaderShape, cleanCardTitle, collectTargets, DEFAULT_GUIDE_TITLE, DEFAULT_HIDE_LEVEL, flattenCardBlocks, formatGlossaryForPrompt, formatRelatedPrsSection, githubPrUrl, isBriefReview, isDocumentReview, JOB_PRIORITY, normalizeGlossary, normalizePlotlines, parseCards, parseCardsPartial, parseHunkReply, parseId, PLOTLINE_ASSIGN_CAP, READER_MIN_GO_DEEPER, READER_STOPPED_EARLY_MESSAGE, resolveHunkScore, selectHunkSummaryTargets, shouldHideAtLevel, splitReply, trailingDegradedReason, trailingRepairPrompt, unfuseFirstHeading } from "@unvibe/shared";
import { postureFor } from "@unvibe/shared";
import { hasLeadingNarration, stripLeadingNarration } from "@unvibe/shared";
import { GUIDE_PERSONA_ID } from "@unvibe/shared";
import { validateTarget } from "../validate/index.js";
import type { HunkReplyResult, HunkScoreLevel, HunkSummaryCandidate } from "@unvibe/shared";
import { attachPartialUsage, DegradedConnError, DegradedTurnError, partialUsageOf, RetryableError, type PartialUsageCarrier } from "../jobs/errors.js";
import type { JobQueue } from "../jobs/index.js";
import { McpRegistry } from "../mcp/index.js";
import { readCodeSlice } from "../mcp/index.js";
import { isNoneRunner, isReplayRunner } from "../agent/factory.js";
import { isPromptTooLongError, promptTooLongMessage } from "../agent/acp/errors.js";
import { NoAgentError } from "../agent/none.js";
import { guideRevisionForSnapshot, toPromptSnapshot } from "../routes/prompts.js";
import { buildBasePack, buildLadder } from "../context/index.js";
import { withGuideFocus } from "../prompts/personas.js";
import { loadTemplatesDirSync, renderTemplate, resolvePromptsDir, type TemplateLibrary } from "../prompts/index.js";
import { accessPolicyText, renderSystemPrompt } from "../prompts/access.js";
import {
  guidePersonaForReview,
  loadPersonaLibrarySync,
  withGuideStyleForReview,
} from "../prompts/personas.js";
import type { BaseKey, SessionManager } from "../sessions/manager.js";
import { baseKeyString, inheritedOverBudget } from "../sessions/manager.js";
import type { SettingsStore } from "../settings/index.js";
import { guidePick, resolveEffectiveSettings } from "../settings/index.js";
import type { ModelCatalog } from "../settings/index.js";
import type { ReviewStore } from "../state/store.js";
import type { DatabaseSync } from "../store/index.js";
import type { CommandRunner } from "../exec/index.js";
import { validateReply } from "../validate/index.js";
import { lookupForSnapshot, resolveCodeFileExistence } from "./lookup.js";
import { createSuggestedCommentInDraft } from "../comments/threads.js";
import { buildDocumentBaseText } from "../document/map.js";
import { resolveDocumentCodeExistence } from "../document/resolve.js";
import { criticApplyAll, isDefaultReaderCardId, readerApply, readerCardId, requestedReaderFields, splitFinalizedBlocks } from "./apply.js";
import {
  buildSinceSectionCards,
  computeSinceHunks,
  diffFilesAtCommit,
  formatReaderReviewedContext,
  normalizeAgentSinceCards,
  unfetchableCommitMessage,
} from "../versions/since.js";
import { withReplayMark } from "./replayMark.js";
import { buildRepairVariables, finalizeFresh, mergeRepairedDiagrams } from "./actions/diagram-finalize.js";
import type { ActionContext } from "./actions/common.js";
import { changeListVariable, ingestAgentTurn } from "./sharedctx-wire.js";
import type { SharedContextService } from "../sharedctx/service.js";
import type { RunInForkOptions, RunInForkResult, RunSmallOptions } from "./types.js";

export interface PipelineOptions {
  reviews: ReviewStore;
  jobs: JobQueue;
  sessions: SessionManager;
  runner: AgentRunner;
  mcp: McpRegistry;
  settings: SettingsStore;
  /** Model catalog for live role defaults (issue #88): the pipeline runs the same effective settings as GET /api/settings. Absent → stored settings stand. */
  models?: ModelCatalog | null;
  commands: CommandRunner;
  dataDir: string;
  promptsDir?: string;
  /** Reviews DB handle (issue #475): the brief run renames the review
   * row + stored title to what the brief run named itself. Absent =
   * keep the placeholder title. */
  db?: DatabaseSync;
  mcpBaseUrl?: string;
  fixturesDir?: string;
  /** M5 shared context (PRD §9.3–§9.5): change lists, contributions, growth. */
  sharedctx?: SharedContextService;
}

type Session = { id: string; provider: string; model: string };

/**
 * Role identity for jobs and sessions (issue #172): provider + model +
 * the role's effort, always passed explicitly ("" = adapter default).
 * Spread into `jobs.enqueue` (effort shows on the Debug page next to the
 * model) and `runner.start` (the adapter applies it).
 */
export function roleFields(pick: { provider: string; model: string; effort: string }): {
  provider: string;
  model: string;
  effort: string;
} {
  return { provider: pick.provider, model: pick.model, effort: pick.effort };
}

/** Issue #207: extra data on a tool callback (start detail, end result). */
export type ToolCallExtra = { id?: string; result?: string; status?: "start" | "end" };
export type ToolCallback = (name: string, detail?: string, extra?: ToolCallExtra) => void;

/** Issue #207: per-turn record hooks, wired to the job context by callers. */
export interface TurnHooks {
  onPrompt?: (prompt: string) => void;
  onUsage?: (usage: TokenUsage, raw?: unknown) => void;
}

/** Build turn hooks from a job-like context (absent methods are skipped). */
export function turnHooks(ctx?: {
  setTurnPrompt?: (text: string) => void;
  reportTurnUsage?: (usage: TokenUsage, raw?: unknown) => void;
} | null): TurnHooks | undefined {
  if (!ctx) return undefined;
  return {
    onPrompt: (p) => ctx.setTurnPrompt?.(p),
    onUsage: (u, raw) => ctx.reportTurnUsage?.(u, raw),
  };
}

async function collectStreaming(
  runner: AgentRunner,
  session: Session,
  prompt: string,
  signal: AbortSignal | undefined,
  onDelta: (delta: string) => void,
  onTool?: ToolCallback,
  turn?: TurnHooks,
): Promise<{ text: string; usage: TokenUsage }> {
  let text = "";
  let afterTool = false;
  const usage: TokenUsage = { inputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0, outputTokens: 0 };
  turn?.onPrompt?.(prompt);
  try {
    for await (const ev of runner.prompt(session, prompt, signal)) {
      if (ev.type === "text") {
        // Text on either side of a tool call arrives with nothing between it
        // ("…my restatement.Only two files…"): make it a paragraph break.
        const delta = afterTool && text && !text.endsWith("\n\n") ? `\n\n${ev.delta}` : ev.delta;
        afterTool = false;
        text += delta;
        onDelta(delta);
      } else if (ev.type === "tool") {
        if (ev.status === "start") {
          afterTool = true;
          onTool?.(ev.name, ev.detail, { status: "start", ...(ev.id ? { id: ev.id } : {}), ...(ev.result !== undefined ? { result: ev.result } : {}) });
        } else {
          onTool?.(ev.name, ev.detail, { status: "end", ...(ev.id ? { id: ev.id } : {}), ...(ev.result !== undefined ? { result: ev.result } : {}) });
        }
      } else if (ev.type === "usage") {
        usage.inputTokens += ev.inputTokens;
        usage.cachedReadTokens += ev.cachedReadTokens;
        usage.cachedWriteTokens += ev.cachedWriteTokens;
        usage.outputTokens += ev.outputTokens;
        turn?.onUsage?.(
          { inputTokens: ev.inputTokens, cachedReadTokens: ev.cachedReadTokens, cachedWriteTokens: ev.cachedWriteTokens, outputTokens: ev.outputTokens },
          ev.raw,
        );
      } else if (ev.type === "error") {
        if (ev.retryable) throw new RetryableError(ev.message);
        throw new Error(ev.message);
      }
      if (signal?.aborted) throw new Error("aborted");
    }
  } catch (err) {
    // Issue #151: a turn that ends early keeps the usage it already
    // counted on the thrown error, so the job can record it.
    throw attachPartialUsage(err, usage, text);
  }
  return { text, usage };
}

/**
 * `collectStreaming` on a managed session: the session is in use for
 * the whole turn, so the idle sweep never closes it mid-stream, and
 * its idle clock restarts when the turn ends (#143 supervisor fix).
 * Untracked sessions (reader, small, hunk) are a no-op in the manager.
 */
async function collectTracked(
  sessions: SessionManager,
  runner: AgentRunner,
  session: Session,
  prompt: string,
  signal: AbortSignal | undefined,
  onDelta: (delta: string) => void,
  onTool?: ToolCallback,
  turn?: TurnHooks,
): Promise<{ text: string; usage: TokenUsage }> {
  sessions.beginSessionUse(session.id);
  try {
    // Issue #458: size every completed turn for the fork/resume budget
    // check — the prompt, every tool result, the reply, and the
    // adapter's real count (the authoritative session size).
    let toolChars = 0;
    const wrappedOnTool: ToolCallback | undefined = onTool
      ? (name, detail, extra) => {
          if (typeof extra?.result === "string") toolChars += extra.result.length;
          onTool(name, detail, extra);
        }
      : undefined;
    const out = await collectStreaming(runner, session, prompt, signal, onDelta, wrappedOnTool, turn);
    sessions.noteTurn(
      session.id,
      prompt.length,
      toolChars,
      out.text.length,
      out.usage.inputTokens +
        out.usage.cachedReadTokens +
        out.usage.cachedWriteTokens +
        out.usage.outputTokens,
    );
    return out;
  } finally {
    sessions.endSessionUse(session.id);
  }
}

/** Append one more sent prompt to a job's snapshot (issue #151). */
function appendPromptSnapshot(
  ctx: { setPromptSnapshot(text: string): void },
  current: string,
  label: string,
  next: string,
): string {
  const out = `${current}\n\n--- ${label} ---\n${next}`;
  ctx.setPromptSnapshot(out);
  return out;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Issue #433: classify a parse failure as a wrong-shaped trailing block
 * (`malformed` / `not-object` from `splitReply`) — the caller routes it
 * through the existing repair turn. Returns the failure detail for the
 * repair message, or null when the error is anything else (rethrown).
 */
function trailingShapeErrorOf(err: unknown): string | null {
  const msg = (err as Error).message;
  if (
    msg.includes("was not in the expected format (malformed") ||
    msg.includes("was not in the expected format (not-object")
  ) {
    const detail = msg.split("was not in the expected format ").pop() ?? msg;
    return detail.replace(/^\(|\)$/g, "");
  }
  return null;
}

/**
 * Issues #433/#434: the citation half of a repair request — the failed
 * tokens plus the anchor problem, if any. Combined with the shape half
 * (#433) and/or the narration half (#434) when several problems share
 * the run's single repair turn; a citation-only repair carries this
 * alone with the standard closing.
 */
function citationRepairRequest(validation: {
  tokens: { status: string; target: string; reason?: string }[];
  anchor?: { ok: boolean; reason?: string } | null;
}): string {
  const anchorProblem =
    validation.anchor && !validation.anchor.ok
      ? `\nAnchor problem: ${validation.anchor.reason}. Reply with the same content and a corrected anchor host (the host block's ID).\n`
      : "";
  return (
    `Some citations in your previous reply could not be verified:\n` +
    validation.tokens
      .filter((t) => t.status === "unverified")
      .map((t) => `- ${t.target}: ${t.reason ?? "unknown"}`)
      .join("\n") +
    anchorProblem
  );
}

/** Issue #194: run one agent turn inside the job's turn timings. */
async function timedTurn<T>(
  ctx: { beginTurn(label: string): void; endTurn(): void },
  label: string,
  fn: () => Promise<T>,
): Promise<T> {
  ctx.beginTurn(label);
  try {
    return await fn();
  } finally {
    ctx.endTurn();
  }
}

/** Optional tool-call relay for contexts that may not report tools. */
function reportToolFrom(ctx?: {
  reportTool?: ToolCallback;
}): ToolCallback | undefined {
  const fn = ctx?.reportTool;
  return fn ? (name, detail, extra) => fn(name, detail, extra) : undefined;
}

/**
 * Issue #434: the narration half of a repair request — the reply opened
 * with process narration instead of the finished card. Combined with the
 * citation half when both fired; a narration-only repair carries this
 * alone.
 */
export function narrationRepairRequest(): string {
  return (
    `Your reply opened with narration about the work being done. ` +
    `Reply again with the finished card only — no narration about the work. ` +
    `End with the same trailing JSON block.`
  );
}

/**
 * Issue #430: the shape half of the reader repair request, naming
 * exactly what is missing (cards and/or the Go deeper directions).
 * Combined with the citation half below when both fired; a shape-only
 * repair carries this alone.
 */
export function readerShapeRepairRequest(missingProblem: boolean, missingCentral: boolean, goDeeperHave: number): string {
  const cards: string[] = [];
  if (missingProblem) cards.push("The problem");
  if (missingCentral) cards.push("The central idea");
  const needDirections = goDeeperHave < READER_MIN_GO_DEEPER;
  if (cards.length > 0) {
    return (
      `You stopped early. Write the missing cards: ${cards.join(", ")}` +
      `${needDirections ? ", and the Go deeper directions (3–5)" : ""} in the trailing json block.`
    );
  }
  return `You stopped early. Write the Go deeper directions (3–5) in the trailing json block.`;
}

/**
 * Issue #430: merge a shape-repair reply into the first reply's cards.
 * The repair wins on a repeated title (a resent card carries the
 * corrected text); titles the first reply already covered are never
 * duplicated, and genuinely new cards append after the first reply's in
 * the repair's order (prompt order). Pending cards always come from the
 * repair's data block (taken by the caller).
 */
export function mergeShapeRepairCards(first: ParsedCard[], second: ParsedCard[]): ParsedCard[] {
  const norm = (t: string | null): string => (t ?? "").trim().toLowerCase();
  const merged = [...first];
  const indexByTitle = new Map(merged.map((c, i) => [norm(c.title), i] as const));
  for (const c of second) {
    const at = indexByTitle.get(norm(c.title));
    if (at === undefined) {
      indexByTitle.set(norm(c.title), merged.length);
      merged.push(c);
    } else {
      merged[at] = c;
    }
  }
  return merged;
}

export type TurnDisposition =
  | { kind: "ok" }
  | { kind: "fail-conn"; message: string }
  | { kind: "fail-empty"; message: string }
  | { kind: "keep"; reason: string };

/**
 * Issue #453 batching windows: usage totals flush at most every second
 * per review (and always at job/stage end); hunk summaries batch on a
 * short window (and always at hunk-pass end). The streaming UI stays
 * live through WS text events; snapshots catch up within the window.
 */
const USAGE_FLUSH_MS = 1000;
const HUNK_FLUSH_MS = 500;

/**
 * Fence-tag language for a pinned path. No shared helper exists (pin
 * producers are the only excerpt source that derives it), so the map
 * lives with the single producer below.
 */
const EXTENSION_LANGUAGE: Record<string, string> = {
  py: "python",
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  json: "json",
  md: "markdown",
  markdown: "markdown",
  yml: "yaml",
  yaml: "yaml",
  toml: "toml",
  sh: "bash",
  bash: "bash",
  rb: "ruby",
  go: "go",
  rs: "rust",
  java: "java",
  kt: "kotlin",
  swift: "swift",
  php: "php",
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  cs: "csharp",
  css: "css",
  html: "html",
  htm: "html",
  xml: "xml",
  sql: "sql",
};

function languageForPath(relPath: string): string | undefined {
  const dot = relPath.lastIndexOf(".");
  if (dot < 0) return undefined;
  return EXTENSION_LANGUAGE[relPath.slice(dot + 1).toLowerCase()];
}

function aliasesForReview(snapshot: ReviewSnapshot, fixturesDir?: string): Record<string, string> {
  if (snapshot.review.repoId !== "demo") return {};
  if (!fixturesDir) return {};
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(fixturesDir, "meta.json"), "utf8")) as {
      keyAliases?: Record<string, string>;
    };
    return meta.keyAliases ?? {};
  } catch {
    return {};
  }
}

function citationsOf(block: Block): string[] {
  switch (block.type) {
    case "paragraph":
      return block.citations.map((c) => c.target);
    case "list":
      return [...block.citations.map((c) => c.target), ...block.items.flatMap((it) => it.citations.map((c) => c.target))];
    case "heading":
    case "table":
    case "code":
    case "diagram":
    case "finding-link":
    case "follow-up":
      return (block as { citations: { target: string }[] }).citations.map((c) => c.target);
    case "comment-link":
      return [...block.citations.map((c) => c.target), block.diffRef];
    case "aside":
      return [...block.citations.map((c) => c.target), ...block.inner.flatMap(citationsOf)];
  }
}

export class Pipeline {
  private promptsDir: string;
  private mcpBaseUrl: string;
  /** #122: reviews with a base rebuild already warming (debounce). */
  private warmInFlight = new Set<string>();
  /**
   * Hunk-pass completions since the last fan-out, per review (issue
   * #107). Counting queue states (`maybeMarkStageDone`) races when jobs
   * finish together: every job sees its siblings still "running" — the
   * queue flips them to done only after each `run()` returns — so nobody
   * marks the stage done. Counting completions in the success path is
   * exact: each increment runs atomically between awaits.
   */
  private hunkPassCompleted = new Map<string, number>();

  constructor(private readonly opts: PipelineOptions) {
    this.promptsDir = opts.promptsDir ?? resolvePromptsDir() ?? "prompts";
    this.mcpBaseUrl = opts.mcpBaseUrl ?? "http://127.0.0.1:4517";
  }

  get runner(): AgentRunner {
    return this.opts.runner;
  }

  /** CommandRunner for D2 subprocesses (diagrams module). */
  get commands(): CommandRunner {
    return this.opts.commands;
  }

  get dataDir(): string {
    return this.opts.dataDir;
  }

  get fixturesDir(): string | undefined {
    return this.opts.fixturesDir;
  }

  /** M5 shared context: attach the service after construction (app.ts). */
  setSharedContext(sharedctx: SharedContextService): void {
    this.opts.sharedctx = sharedctx;
  }

  /**
   * Effective settings (issue #88): saved picks win, unsaved roles take
   * live defaults from the model catalog. Never throws (falls back to
   * stored); never writes.
   */
  private effectiveSettings() {
    return resolveEffectiveSettings({ settings: this.opts.settings, models: this.opts.models ?? null });
  }

  /** Deps for the shared-context wire module (PRD §9.3–§9.5). */
  private wireDeps(): {
    reviews: ReviewStore;
    sessions: SessionManager;
    settings: SettingsStore;
    promptsDir: string;
    sharedctx?: SharedContextService;
  } {
    return {
      reviews: this.opts.reviews,
      sessions: this.opts.sessions,
      settings: this.opts.settings,
      promptsDir: this.promptsDir,
      ...(this.opts.sharedctx ? { sharedctx: this.opts.sharedctx } : {}),
    };
  }

  /**
   * Post-success bookkeeping for one agent turn (contributions, seen marker,
   * base growth). Best-effort: never fails the job. Only call when the turn
   * succeeded — failed turns must not advance the marker.
   */
  private async ingestTurn(
    reviewId: string,
    turn: {
      sessionId: string;
      annotationId?: string;
      conversationKey?: string;
      cardId?: string;
      hunkHash?: string;
      data: ReplyData | null;
    },
  ): Promise<void> {
    if (!this.opts.sharedctx) return;
    try {
      const snapshot = this.opts.reviews.getSnapshot(reviewId);
      if (!snapshot) return;
      const lookup = this.lookupWithAliases(snapshot);
      await ingestAgentTurn(this.wireDeps(), reviewId, {
        sessionId: turn.sessionId,
        ...(turn.annotationId ? { annotationId: turn.annotationId } : {}),
        ...(turn.conversationKey ? { conversationKey: turn.conversationKey } : {}),
        ...(turn.cardId ? { cardId: turn.cardId } : {}),
        ...(turn.hunkHash ? { hunkHash: turn.hunkHash } : {}),
        data: turn.data,
        snapshot,
        lookup,
        appendToBase: (baseKey, batch) => this.opts.sessions.appendLogBatch(baseKey, batch),
      });
      // Issue #458: PRD §9.4 rebuilds were never connected — growth
      // appended forever and no threshold ever fired. Run the existing
      // check with the existing thresholds after each growth step. It
      // lands inside this review's serialized bookkeeping (forks drain
      // it first), and forked sessions are untouched by the swap, so no
      // action is ever mid-flight on the old base.
      await this.maybeRebuildAfterGrowth(reviewId);
    } catch {
      // best-effort
    }
  }

  /**
   * Issue #458: run the existing base-rebuild check after a growth step
   * (PRD §9.4, existing thresholds). On rebuild the same key is dropped
   * and built fresh — change lists keep serving the log entries, and no
   * prune runs here (other roles' bases stay put).
   */
  private async maybeRebuildAfterGrowth(reviewId: string): Promise<void> {
    const sharedctx = this.opts.sharedctx;
    if (!sharedctx) return;
    await sharedctx.maybeRebuildBase(reviewId, {
      onRebuild: async (_reasons, base) => {
        await this.rebuildBase(base.baseKey);
        const tokens = this.opts.sessions.baseEstTokens(base.baseKey) ?? 0;
        return { newBaseKey: base.baseKey, newBaseTokens: tokens };
      },
    });
  }

  // -- reusable seam --------------------------------------------------

  /**
   * Issue #349 step 2: the agent role for a turn — the persona's
   * provider/model (effort is the adapter default: personas name no
   * effort), the Guide persona's pick for a persona with `followMain`
   * (issue #359), or the Guide role itself. The job stamp, the base key
   * and the fork all use this, so the runner reaches the persona's
   * model. Issue #379: the main role IS the Guide persona.
   */
  private roleFor(settings: Awaited<ReturnType<Pipeline["effectiveSettings"]>>, persona?: Persona): {
    provider: string;
    model: string;
    effort: string;
  } {
    if (persona) {
      // Issue #359: a persona following the main model runs on the
      // Guide persona's provider/model (issue #379). Effort stays the
      // adapter default, as before — a follower never inherits the
      // Guide's effort.
      if (persona.followMain) {
        const guide = guidePick(settings);
        return { provider: guide.provider, model: guide.model, effort: "" };
      }
      return { provider: persona.provider, model: persona.model, effort: "" };
    }
    return guidePick(settings);
  }

  /**
   * Issue #349 step 2: the L0 system prompt for a turn — base
   * instructions alone for guide turns, base instructions plus the
   * persona lens below them for persona turns (prompt structure, owner
   * decision 2026-11-03: the lens travels in the system prompt and
   * applies to every task the persona performs).
   */
  private instructionsFor(
    lib: ReturnType<typeof loadTemplatesDirSync>,
    settings: Awaited<ReturnType<Pipeline["effectiveSettings"]>>,
    persona?: Persona,
  ): string {
    const base = renderSystemPrompt(lib, postureFor(settings));
    const lens = persona?.lens?.trim() ?? "";
    if (lens === "") return base;
    return `${base}\n\n# Persona lens\n\n${persona!.lens}`;
  }

  /**
   * Issue #393: the review's Guide persona definition. Every main-agent
   * task resolves templates, model and lens through it; card personas
   * layer their lens on top of its instructions.
   */
  private guideOf(
    settings: Awaited<ReturnType<Pipeline["effectiveSettings"]>>,
    snapshot: ReviewSnapshot,
  ): Persona {
    return guidePersonaForReview(settings.personas ?? [], snapshot.review.guidePersonaId);
  }

  /**
   * Issue #393: the main-agent role for a review — the built-in Guide's
   * own pick (provider/model/effort, exactly as before), or the review's
   * alternate Guide persona resolved like any persona (its own
   * provider/model, or the Guide's when it follows main; effort is
   * always the adapter default off the built-in Guide).
   */
  private mainRoleFor(
    settings: Awaited<ReturnType<Pipeline["effectiveSettings"]>>,
    snapshot: ReviewSnapshot,
  ): { provider: string; model: string; effort: string } {
    const guide = this.guideOf(settings, snapshot);
    if (guide.id === GUIDE_PERSONA_ID) return guidePick(settings);
    return this.roleFor(settings, guide);
  }

  /**
   * The agent role for one turn on a review (issue #393): an explicit
   * card persona keeps its own provider/model; a card persona following
   * the main model runs on the review's main provider/model but keeps
   * the adapter-default effort (a follower never inherits the Guide's
   * effort — #379 holds on every review); main turns run as the
   * review's Guide persona outright. The built-in Guide resolves
   * exactly as before throughout.
   */
  private turnRoleFor(
    settings: Awaited<ReturnType<Pipeline["effectiveSettings"]>>,
    snapshot: ReviewSnapshot,
    persona?: Persona,
  ): { provider: string; model: string; effort: string } {
    if (persona && !persona.followMain) return this.roleFor(settings, persona);
    const main = this.mainRoleFor(settings, snapshot);
    if (!persona) return main;
    return { provider: main.provider, model: main.model, effort: "" };
  }

  /**
   * Issue #393: the template library for a review — the shared templates
   * with the review's Guide persona fork overlaid (whole-file replaces).
   * The built-in Guide keeps the shared library untouched.
   */
  private libFor(reviewId: string): TemplateLibrary {
    const snapshot = this.opts.reviews.getSnapshot(reviewId);
    if (!snapshot) throw new Error(`unknown review ${reviewId}`);
    return loadPersonaLibrarySync(this.promptsDir, snapshot.review.guidePersonaId);
  }

  /**
   * Issue #393: the hunk-pass role for a review. The built-in Guide
   * keeps the small model (exactly as before); a fork Guide runs the
   * hunk pass on its own role (its provider/model, or the main model
   * when it follows main) — the issue lists the hunk pass among the
   * tasks resolving model through the persona.
   */
  private hunkRoleFor(
    settings: Awaited<ReturnType<Pipeline["effectiveSettings"]>>,
    snapshot: ReviewSnapshot,
  ): { provider: string; model: string; effort: string } {
    const guide = this.guideOf(settings, snapshot);
    if (guide.id === GUIDE_PERSONA_ID) {
      return { provider: settings.small.provider, model: settings.small.model, effort: settings.small.effort };
    }
    return this.mainRoleFor(settings, snapshot);
  }

  /**
   * Issue #458: a turn that outgrew the model's window fails with the
   * plain recovery message, never the provider's verbatim token counts.
   */
  private overflowMapped(err: unknown, model: string): Error {
    if (err instanceof Error && isPromptTooLongError(err)) {
      return new Error(promptTooLongMessage(model), { cause: err });
    }
    return err as Error;
  }

  async runInFork(o: RunInForkOptions): Promise<RunInForkResult> {
    const snapshot = this.opts.reviews.getSnapshot(o.reviewId);
    if (!snapshot) throw new Error(`unknown review ${o.reviewId}`);
    // Fail fast when the pipeline is disabled: the base build below would
    // throw this anyway, but only after a job id went out (#122 keeps the
    // enqueue ahead of the base — a doomed job must never be handed out).
    if (isNoneRunner(this.opts.runner)) throw new NoAgentError();
    if (o.persona && o.persona.lens.trim() === "") throw new Error("persona lens must be a non-empty string");
    const settings = await this.effectiveSettings();
    // Issue #393: main-agent turns run as the review's Guide persona (the
    // built-in Guide resolves exactly as before); card-persona turns keep
    // their own persona.
    const guide = this.guideOf(settings, snapshot);
    const { provider, model, effort } = this.turnRoleFor(settings, snapshot, o.persona);
    // #122: enqueue before awaiting the base, so the click gets its job id
    // at once. The base seq for the change list is read synchronously from
    // the current base (absent → 0, a safe under-approximation: the fork may
    // repeat entries, never miss them); the job ensures the base inside.
    const baseLogSeq =
      this.opts.sessions.baseInfo(
        baseKeyString({
          reviewId: o.reviewId,
          reviewVersion: `v${snapshot.version.n}`,
          guideRevision: guideRevisionForSnapshot(snapshot),
          provider,
          model,
          access: postureFor(settings),
          effort,
          // Issue #468: the resolved Guide persona (a deleted stored id
          // falls back to the Guide), so a ghost review shares the
          // Guide's base session. Identical for every other review.
          guidePersona: guide.id,
        }),
      )?.logSeq ?? 0;
    const variables = changeListVariable(this.wireDeps(), o.reviewId, o.template, o.variables, {
      ...(o.conversationKey ? { conversationKey: o.conversationKey } : {}),
      ...(o.cardId ? { cardId: o.cardId } : {}),
      ...(o.hunkHash ? { hunkHash: o.hunkHash } : {}),
      baseLogSeq,
    });
    // Issue #252: later turns receive the glossary in their context.
    // Callers that already pass it (Ask first turns, go-deeper, concept)
    // keep theirs; older/test callers that do not are backfilled here so
    // the template always renders (no new mechanism, just the block).
    if (variables["glossary"] === undefined && (this.libFor(o.reviewId).get(o.template)?.variables.includes("glossary") ?? false)) {
      variables["glossary"] = this.glossaryForPrompt(snapshot);
    }
    const template = this.renderFor(o.reviewId, o.template, variables);
    let prompt = withReplayMark(template, o.replay && isReplayRunner(this.opts.runner) ? o.replay : undefined);
    // Issue #359 (owner decision, option B): same-model personas fork
    // main's shared base, so the lens travels at the start of every
    // persona turn's prompt — uniformly, whatever the persona's model.
    // Issue #379: main writing turns carry the Guide's writing-style
    // lens the same way (system prompt and base stay untouched, so the
    // base never depends on the lens); persona turns never do.
    // Issue #393: the lens is the review's Guide persona's — the
    // built-in placement stays exactly (#379), a fork Guide styles the
    // rest of its listed main tasks too.
    if (o.persona) prompt = `# Persona lens\n\n${o.persona.lens.trim()}\n\n${prompt}`;
    else prompt = withGuideStyleForReview(o.template, prompt, guide.lens, guide.id !== GUIDE_PERSONA_ID);

    let resolveResult!: (r: RunInForkResult) => void;
    let rejectResult!: (e: Error) => void;
    const done = new Promise<RunInForkResult>((res, rej) => {
      resolveResult = res;
      rejectResult = rej;
    });

    const enqueued = this.opts.jobs.enqueue({
      reviewId: o.reviewId,
      kind: o.kind,
      provider,
      model,
      effort,
      priority: o.priority,
      ...(o.dedupeKey ? { dedupe: o.dedupeKey } : {}),
      ...(o.cardId ? { cardId: o.cardId } : {}),
      ...(o.annotationId ? { annotationId: o.annotationId } : {}),
      promptSnapshot: prompt,
      run: async (ctx) => {
        // Retryable errors retry inside the job (so the deferred settles
        // once); non-retryable errors reject and mark the job error.
        // A continued session stays across attempts — except the
        // connection retry, which forks fresh (see below).
        let continuedId = o.continueSessionId;
        // Issue #151: the snapshot accumulates every prompt sent, in
        // order (first, repair, connection-retry), like the reader's.
        let snapshotText = prompt;
        for (let attempt = 0; ; attempt++) {
          try {
            ctx.setPromptSnapshot(snapshotText);
            // #122: the base builds here, inside the job — after the job id
            // went out. forkFor ensures the same base again (a live-cache hit).
            // Issue #349 step 2: persona turns ensure and fork the base
            // for their provider/model — main's base when the persona
            // follows the main model (issue #359, option B: the lens
            // travels at the start of the turn prompt instead).
            const base = o.persona
              ? await this.ensureBaseForRole(o.reviewId, o.persona)
              : await this.ensureBase(o.reviewId);
            void base;
            // Issue #136: later turns of a conversation card continue on
            // the card's session instead of forking again. All turns share
            // this path's streaming, citation check, repair turn, usage
            // and contribution handling.
            const forked = continuedId
              ? await this.continueOn(continuedId)
              : o.persona
                ? await this.forkAndTrackForRole(o.reviewId, o.persona, o.conversationKey !== undefined)
                : await this.forkAndTrack(o.reviewId, o.conversationKey !== undefined);
            ctx.setSessionId(forked.session.id);
            let buffer = "";
            // Per-attempt evidence: a retry must observe *its own* turn's
            // tool activity, not the previous attempt's.
            const mcpBefore = this.opts.mcp.activitySnapshot(o.reviewId);
            const { text, usage } = await timedTurn(ctx, "first", () =>
              collectTracked(this.opts.sessions, this.opts.runner,
              forked.session,
              prompt,
              o.signal ?? ctx.signal,
              (delta) => {
                ctx.reportText(delta);
                buffer += delta;
                if (o.onPartial) {
                  try {
                    const partials = parseCardsPartial(buffer);
                    if (partials.length > 0) void o.onPartial(partials);
                  } catch {
                    // ignore mid-stream parse errors
                  }
                }
              },
              (name, detail, extra) => ctx.reportTool(name, detail, extra),
              turnHooks(ctx)),
            );
            // Issue #433: a wrong-shaped trailing block (an array where
            // an object is required, an unparseable block) routes through
            // the existing repair turn in the same session — no new
            // mechanism, and no extra call when the reply is well-formed.
            // The usable text is kept (validated without the dropped
            // block); the repair names the expected shape. A still-bad
            // repair degrades like other actions do, never aborts.
            let first: Awaited<ReturnType<typeof this.parseAndValidateWithCode>>;
            let trailingRepaired = false;
            let trailingRepairText: string | undefined;
            try {
              first = await this.parseAndValidateWithCode(o.reviewId, text, o.echoCandidates);
            } catch (err) {
              const broken = trailingShapeErrorOf(err);
              if (broken === null) throw err;
              // The first reply's usable text, validated without the
              // dropped block (no re-split: the body's own fences are
              // content, never a trailer).
              const body = splitReply(text).body;
              const firstBody = this.validateBody(o.reviewId, body, null, o.echoCandidates);
              const firstBodyBlocks = firstBody.cards.flatMap((c) => c.blocks).length;
              // Rule 1: one combined turn naming each problem — the shape
              // plus the body's citation failures (#434's citation half)
              // and leading narration (#434) when they also apply.
              const narratedBody = hasLeadingNarration(body);
              const shapePart = trailingRepairPrompt(broken, o.template);
              const citationPart = firstBody.validation.needsRepairTurn
                ? citationRepairRequest(firstBody.validation)
                : "";
              const narrationPart = narratedBody ? narrationRepairRequest() : "";
              const repairPrompt = withReplayMark(
                `${shapePart}${citationPart !== "" ? `\n\n${citationPart}` : ""}${narrationPart !== "" ? `\n\n${narrationPart}` : ""}`,
                o.replay && isReplayRunner(this.opts.runner) ? o.replay : undefined,
              );
              snapshotText = appendPromptSnapshot(ctx, snapshotText, "repair turn", repairPrompt);
              const repair = await timedTurn(ctx, "repair", () =>
                collectTracked(this.opts.sessions, this.opts.runner, forked.session, repairPrompt, o.signal ?? ctx.signal, (d) =>
                  ctx.reportText(d),
                  (name, detail, extra) => ctx.reportTool(name, detail, extra),
                turnHooks(ctx)),
              );
              usage.inputTokens += repair.usage.inputTokens;
              usage.cachedReadTokens += repair.usage.cachedReadTokens;
              usage.cachedWriteTokens += repair.usage.cachedWriteTokens;
              usage.outputTokens += repair.usage.outputTokens;
              let repaired: typeof firstBody | null = null;
              try {
                repaired = await this.parseAndValidateWithCode(o.reviewId, repair.text, o.echoCandidates);
              } catch (repairErr) {
                // A still-wrong-shaped repair degrades instead of failing
                // the turn; any other failure still throws.
                if (trailingShapeErrorOf(repairErr) === null) throw repairErr;
              }
              if (repaired && repaired.cards.flatMap((c) => c.blocks).length > 0) {
                first = repaired;
                trailingRepairText = repair.text;
                // No second turn: a still-narrating repair strips the
                // paragraph and keeps the rest (#434's fallback).
                const stripped = await this.stripKeptNarration(repaired.body, (t) =>
                  this.parseAndValidateWithCode(o.reviewId, t, o.echoCandidates),
                );
                if (stripped) {
                  first = stripped.parsed;
                  trailingRepairText = stripped.text;
                }
              } else {
                // Still-bad or empty repair: keep the first reply's
                // usable text (stripped when it narrates — the strip
                // applies to whichever body is kept) and degrade —
                // unless it was empty too (nothing to keep; the
                // disposition below fails the turn as before).
                first = firstBody;
                if (narratedBody) {
                  const stripped = await this.stripKeptNarration(body, (t) =>
                    this.validateBody(o.reviewId, t, null, o.echoCandidates),
                  );
                  if (stripped) first = stripped.parsed;
                }
                if (firstBodyBlocks > 0) {
                  ctx.setDegradedReason(
                    trailingDegradedReason(o.kind, "the result is stored without its trailing data"),
                  );
                }
              }
              trailingRepaired = true;
            }
            // Facts only (#180): the reply's wording is never judged. A
            // kept degraded answer (explicit field + usable body) skips
            // the repair turn — no repair can fix what the agent declared
            // missing, and the answer is shown as written.
            let degradedReason: string | undefined;
            const firstDisp = this.turnDisposition(
              o.reviewId,
              mcpBefore,
              first.data,
              first.cards.flatMap((c) => c.blocks).length,
            );
            if (firstDisp.kind === "fail-conn" || firstDisp.kind === "fail-empty") {
              // The turn did stream (and spend) before failing on facts:
              // keep its usage like any other attempt (#151).
              ctx.reportUsage(usage);
              await this.recordUsage(o.reviewId, usage);
              if (firstDisp.kind === "fail-conn") throw new DegradedConnError(firstDisp.message);
              throw new DegradedTurnError(firstDisp.message);
            }
            if (firstDisp.kind === "keep") degradedReason = firstDisp.reason;
            let finalText = trailingRepairText ?? text;
            let finalCards = first.cards;
            let finalData = first.data;
            let finalValidation = first.validation;
            let repaired = false;
            // Issues #433/#434: one repair turn per run, never two. The
            // wrong-shape repair above already spent it; otherwise the
            // citation and narration halves share this single turn — a
            // narration-only failure carries just the narration request,
            // and all three halves combined in the shape path above.
            const narrated = hasLeadingNarration(first.body);
            if (!trailingRepaired && (first.validation.needsRepairTurn || narrated) && degradedReason === undefined) {
              repaired = true;
              const citationRequest = citationRepairRequest(first.validation);
              const narrationRequest = narrated ? narrationRepairRequest() : "";
              const closing =
                narrationRequest !== ""
                  ? `\nReply with the same content and corrected citation tokens, without the opening narration. End with the same trailing JSON block.`
                  : `\nReply with the same content and corrected citation tokens. End with the same trailing JSON block.`;
              // Issue #417: the repair turn carries the same replay
              // marker as the first turn, so the replay runner resolves
              // it to a recording instead of the unknown placeholder.
              const repairPrompt = withReplayMark(
                first.validation.needsRepairTurn
                  ? `${citationRequest}${narrationRequest !== "" ? `\n\n${narrationRequest}` : ""}${closing}`
                  : narrationRequest,
                o.replay && isReplayRunner(this.opts.runner) ? o.replay : undefined,
              );
              snapshotText = appendPromptSnapshot(ctx, snapshotText, "repair turn", repairPrompt);
              const repair = await timedTurn(ctx, "repair", () =>
                collectTracked(this.opts.sessions, this.opts.runner, forked.session, repairPrompt, o.signal ?? ctx.signal, (d) =>
                  ctx.reportText(d),
                  (name, detail, extra) => ctx.reportTool(name, detail, extra),
                turnHooks(ctx)),
              );
              usage.inputTokens += repair.usage.inputTokens;
              usage.cachedReadTokens += repair.usage.cachedReadTokens;
              usage.cachedWriteTokens += repair.usage.cachedWriteTokens;
              usage.outputTokens += repair.usage.outputTokens;
              finalText = repair.text;
              // Rule 2: a still-wrong-shaped repair trailer degrades with
              // the usable body kept instead of failing the turn; an empty
              // repair falls back to the first reply the same way.
              let second: Awaited<ReturnType<typeof this.parseAndValidateWithCode>> | null = null;
              try {
                second = await this.parseAndValidateWithCode(o.reviewId, repair.text, o.echoCandidates);
              } catch (repairErr) {
                if (trailingShapeErrorOf(repairErr) === null) throw repairErr;
              }
              const secondBlocks = second?.cards.flatMap((c) => c.blocks).length ?? 0;
              if (second && secondBlocks > 0) {
              // Issue #434: the repair still narrated — strip the leading
              // narration paragraph and keep the rest. No second repair
              // turn; a still-unparseable strip keeps the repair as written.
              if (hasLeadingNarration(second.body)) {
                const stripped = stripLeadingNarration(repair.text);
                if (stripped !== repair.text) {
                  try {
                    second = await this.parseAndValidateWithCode(o.reviewId, stripped, o.echoCandidates);
                    finalText = stripped;
                  } catch {
                    // keep the repair as written
                  }
                }
              }
              finalCards = second.cards;
              finalData = second.data;
              finalValidation = second.validation;
              const secondDisp = this.turnDisposition(
                o.reviewId,
                mcpBefore,
                second.data,
                second.cards.flatMap((c) => c.blocks).length,
              );
              if (secondDisp.kind === "fail-conn" || secondDisp.kind === "fail-empty") {
                ctx.reportUsage(usage);
                await this.recordUsage(o.reviewId, usage);
                if (secondDisp.kind === "fail-conn") throw new DegradedConnError(secondDisp.message);
                throw new DegradedTurnError(secondDisp.message);
              }
              if (secondDisp.kind === "keep" && degradedReason === undefined) degradedReason = secondDisp.reason;
              } else if (first.cards.flatMap((c) => c.blocks).length > 0) {
                // Still-bad or empty repair: keep the first reply (strip
                // its narration when it narrates — the strip applies to
                // whichever body is kept) and degrade.
                finalCards = first.cards;
                finalData = first.data;
                finalValidation = first.validation;
                finalText = text;
                if (narrated) {
                  const kept = await this.stripKeptNarration(first.body, (t) =>
                    this.parseAndValidateWithCode(o.reviewId, t, o.echoCandidates),
                  );
                  if (kept) {
                    finalCards = kept.parsed.cards;
                    finalData = kept.parsed.data;
                    finalValidation = kept.parsed.validation;
                    finalText = kept.text;
                  }
                }
                degradedReason = trailingDegradedReason(o.kind, "the result is stored without its trailing data");
              } else {
                // Nothing usable in either reply: fail as before.
                ctx.reportUsage(usage);
                await this.recordUsage(o.reviewId, usage);
                throw new DegradedTurnError("agent reply was empty");
              }
            }
            // Issue #441: no repair turn ran (the reply declared itself
            // degraded, so the repair is skipped) but the body still opens
            // with narration — strip it locally; never an extra call.
            if (!repaired && !trailingRepaired && narrated) {
              const kept = await this.stripKeptNarration(first.body, (t) =>
                this.parseAndValidateWithCode(o.reviewId, t, o.echoCandidates),
              );
              if (kept) {
                finalCards = kept.parsed.cards;
                finalData = kept.parsed.data;
                finalValidation = kept.parsed.validation;
                finalText = kept.text;
              }
            }
            if (degradedReason !== undefined) {
              ctx.setDegradedReason(degradedReason);
            }
            ctx.reportUsage(usage);
            await this.recordUsage(o.reviewId, usage);
            if (o.onPartial) {
              try {
                await o.onPartial(finalCards);
              } catch {
                // ignore
              }
            }
            // #122: the finished answer goes out before post-turn
            // bookkeeping. The job still awaits the bookkeeping below, so a
            // crash in between leaves it visibly interrupted (never silently
            // unbookkept), and the next job drains the chain in forkFor.
            resolveResult({
              job: this.opts.jobs.get(enqueued.id) ?? enqueued,
              text: finalText,
              cards: finalCards,
              data: finalData,
              validation: finalValidation,
              usage,
              viaFork: forked.viaFork,
              repaired,
            });
            await this.finishBookkeeping(o.reviewId, () =>
              this.ingestTurn(o.reviewId, {
                sessionId: forked.session.id,
                ...(o.annotationId ? { annotationId: o.annotationId } : {}),
                ...(o.conversationKey ? { conversationKey: o.conversationKey } : {}),
                ...(o.cardId ? { cardId: o.cardId } : {}),
                ...(o.hunkHash ? { hunkHash: o.hunkHash } : {}),
                data: finalData,
              }),
            );
            return;
          } catch (err) {
            // Issue #151: keep whatever the failed turn already spent.
            await this.reportPartialUsage(ctx, o.reviewId, err);
            // One retry on a fresh session when the turn observably hit a
            // dead review-MCP URL (#51: transient, e.g. slow-starting
            // server). A continued conversation falls back to a fresh fork
            // — retrying on the same dead session could never reconnect —
            // with the full first-turn prompt plus the stored transcript
            // (the short follow-up prompt assumes the live session's
            // history). A second connection failure, and any empty answer,
            // is terminal.
            if (err instanceof DegradedConnError && attempt < 1) {
              continuedId = undefined;
              if (o.retryTemplate && o.retryVariables) {
                const retryVars = changeListVariable(this.wireDeps(), o.reviewId, o.retryTemplate, o.retryVariables, {
                  ...(o.conversationKey ? { conversationKey: o.conversationKey } : {}),
                  ...(o.cardId ? { cardId: o.cardId } : {}),
                  ...(o.hunkHash ? { hunkHash: o.hunkHash } : {}),
                  baseLogSeq,
                });
                prompt = withReplayMark(
                  this.renderFor(o.reviewId, o.retryTemplate, retryVars),
                  o.replay && isReplayRunner(this.opts.runner) ? o.replay : undefined,
                );
                // Issue #359 (owner decision, option B): the retry is a
                // persona turn too, so it carries the lens the same way.
                // Issue #379: a main-writing retry re-renders the full
                // first-turn prompt, so it carries the Guide lens again.
                // Issue #393: the review's Guide persona supplies it.
                if (o.persona) prompt = `# Persona lens\n\n${o.persona.lens.trim()}\n\n${prompt}`;
                else if (o.retryTemplate) {
                  prompt = withGuideStyleForReview(o.retryTemplate, prompt, guide.lens, guide.id !== GUIDE_PERSONA_ID);
                }
                snapshotText = `${snapshotText}\n\n--- retry turn ---\n${prompt}`;
              }
              continue;
            }
            if (err instanceof RetryableError && attempt < 3) {
              await sleepMs(50 * (attempt + 1));
              continue;
            }
            // Issue #458: a turn that outgrew the window fails plain.
            rejectResult(this.overflowMapped(err, model));
            throw this.overflowMapped(err, model);
          }
        }
      },
    });
    // M4: hand the enqueued job to the action handler (jobId + cancel).
    try {
      o.onJob?.(enqueued);
    } catch {
      // ignore
    }
    void enqueued;
    return done;
  }

  async runSmall(o: RunSmallOptions): Promise<RunInForkResult> {
    const settings = await this.effectiveSettings();
    const variables: Record<string, unknown> = { ...(o.variables as Record<string, unknown>) };
    // Issue #252: backfill the glossary block for callers that predate it
    // (tests, older code paths); the hunk pass passes its own explicitly.
    if (variables["glossary"] === undefined && (this.libFor(o.reviewId).get(o.template)?.variables.includes("glossary") ?? false)) {
      const snap = this.opts.reviews.getSnapshot(o.reviewId);
      variables["glossary"] = snap ? this.glossaryForPrompt(snap) : "(no glossary yet)";
    }
    const template = this.renderFor(o.reviewId, o.template, variables);
    const prompt = withReplayMark(template, o.replay && isReplayRunner(this.opts.runner) ? o.replay : undefined);
    const provider = settings.small.provider;
    const model = settings.small.model;
    // Background small-model jobs always run locked down (owner decision
    // #160): the session posture and the job stamp below both say so,
    // regardless of the setting.
    const access = postureFor(settings, o.kind);
    const effort = settings.small.effort;

    let resolveResult!: (r: RunInForkResult) => void;
    let rejectResult!: (e: Error) => void;
    const done = new Promise<RunInForkResult>((res, rej) => {
      resolveResult = res;
      rejectResult = rej;
    });

    const enqueued = this.opts.jobs.enqueue({
      reviewId: o.reviewId,
      kind: o.kind,
      provider,
      model,
      effort,
      priority: o.priority,
      ...(o.dedupeKey ? { dedupe: o.dedupeKey } : {}),
      ...(o.cardId ? { cardId: o.cardId } : {}),
      ...(o.annotationId ? { annotationId: o.annotationId } : {}),
      promptSnapshot: prompt,
      accessMode: access,
      run: async (ctx) => {
        let snapshotText = prompt;
        for (let attempt = 0; ; attempt++) {
          try {
            ctx.setPromptSnapshot(snapshotText);
            const session = await this.startSessionForJob(ctx, o.reviewId, {
              provider,
              model,
              effort,
              cwd: this.worktreeOf(o.reviewId),
              systemPrompt: "",
              readOnly: access !== "full",
              mcpServers: [],
            });
            ctx.setSessionId(session.id);
            try {
              const { text, usage } = await timedTurn(ctx, "first", () =>
                collectTracked(this.opts.sessions, this.opts.runner, session, prompt, o.signal ?? ctx.signal, (d) =>
                  ctx.reportText(d),
                  (name, detail, extra) => ctx.reportTool(name, detail, extra),
                turnHooks(ctx)),
              );
              const first = await this.parseAndValidateWithCode(o.reviewId, text);
              let finalText = text;
              let finalCards = first.cards;
              let finalData = first.data;
              let finalValidation = first.validation;
              let repaired = false;
              if (first.validation.needsRepairTurn) {
                repaired = true;
                // Issue #417: the repair turn carries the same replay
                // marker as the first turn (unknown placeholder otherwise).
                const repairPrompt = withReplayMark(
                  `Some citations could not be verified:\n` +
                  first.validation.tokens
                    .filter((t) => t.status === "unverified")
                    .map((t) => `- ${t.target}: ${t.reason ?? "unknown"}`)
                    .join("\n") +
                  `\nReply with the same one-line summary and corrected citations. End with the same trailing JSON block.`,
                  o.replay && isReplayRunner(this.opts.runner) ? o.replay : undefined,
                );
                snapshotText = appendPromptSnapshot(ctx, snapshotText, "repair turn", repairPrompt);
                const repair = await timedTurn(ctx, "repair", () =>
                  collectTracked(this.opts.sessions, this.opts.runner, session, repairPrompt, o.signal ?? ctx.signal, (d) =>
                    ctx.reportText(d),
                    (name, detail, extra) => ctx.reportTool(name, detail, extra),
                  turnHooks(ctx)),
                );
                usage.inputTokens += repair.usage.inputTokens;
                usage.cachedReadTokens += repair.usage.cachedReadTokens;
                usage.cachedWriteTokens += repair.usage.cachedWriteTokens;
                usage.outputTokens += repair.usage.outputTokens;
                finalText = repair.text;
                const second = await this.parseAndValidateWithCode(o.reviewId, repair.text);
                finalCards = second.cards;
                finalData = second.data;
                finalValidation = second.validation;
              }
              ctx.reportUsage(usage);
              await this.recordUsage(o.reviewId, usage);
              // Issue #480: briefs share the guide's inline-diagram path
              // (#130): the same `finalizeInlineBlocks` the reader, concept
              // and go-deeper fills call — validate + render here, plus
              // exactly one repair turn on this job's own session when a
              // diagram fails (same prompt, same caps, no new job). A
              // failed repair keeps the error-status blocks, as in guides.
              // Usage: the first turns reported above; the repair turn's
              // usage is reported by the callback (job) and recorded inside
              // `repairDiagramsInline` (review totals), so each lands once.
              if (o.finalizeDiagrams) {
                const flat = finalCards.flatMap((c) => c.blocks);
                const finalized = await this.finalizeInlineBlocks(
                  o.reviewId,
                  session,
                  o.signal ?? ctx.signal,
                  o.diagramCardLabel ??
                    `Brief: ${finalCards.map((c) => c.title ?? "(untitled)").join(" / ")}`,
                  flat,
                  (u) => {
                    ctx.reportUsage(u);
                    usage.inputTokens += u.inputTokens;
                    usage.cachedReadTokens += u.cachedReadTokens;
                    usage.cachedWriteTokens += u.cachedWriteTokens;
                    usage.outputTokens += u.outputTokens;
                  },
                  (name, detail, extra) => ctx.reportTool(name, detail, extra),
                  turnHooks(ctx),
                );
                finalCards = splitFinalizedBlocks(finalCards, finalized);
              }
              resolveResult({
                job: this.opts.jobs.get(enqueued.id) ?? enqueued,
                text: finalText,
                cards: finalCards,
                data: finalData,
                validation: finalValidation,
                usage,
                viaFork: false,
                repaired,
              });
            } finally {
              try {
                await this.opts.runner.close(session);
              } catch {
                // ignore
              }
            }
            return;
          } catch (err) {
            await this.reportPartialUsage(ctx, o.reviewId, err);
            if (err instanceof RetryableError && attempt < 3) {
              await sleepMs(50 * (attempt + 1));
              continue;
            }
            // Issue #458: a turn that outgrew the window fails plain.
            rejectResult(this.overflowMapped(err, model));
            throw this.overflowMapped(err, model);
          }
        }
      },
    });
    // M4: hand the enqueued job to the action handler (jobId + cancel).
    try {
      o.onJob?.(enqueued);
    } catch {
      // ignore
    }
    void enqueued;
    return done;
  }

  // -- pipeline stages ------------------------------------------------

  /**
   * M5 shared context (PRD §9.5): merge contributions on a base rebuild via
   * the small model (`consolidate` template). Returns the model's verdict;
   * the caller applies it with `applyConsolidation`. A small-model job, so
   * it carries only the contribution list — never the review, never the log.
   */
  /**
   * Issue #475: build the design brief — one synthesis turn over every
   * pinned PR (description, commits, diffs), stored as the five section
   * cards on the root page. Runs through runSmall like every other
   * single-turn job (parse + validate + repair + usage), with the
   * review's checkout as cwd so the agent can read code to ground
   * claims. The five headings are fixed; anything else fails the stage.
   * Inline `d2` diagrams go through the guide's shared finalize + one
   * repair turn (#480, `finalizeDiagrams`): brief diagrams carry no
   * `diff:` links, which the shared path does not require.
   */
  async enqueueBriefJob(reviewId: string): Promise<Job> {
    const snapshot = this.opts.reviews.getSnapshot(reviewId);
    const brief = snapshot?.brief;
    if (!snapshot || !brief) throw new Error(`unknown brief review ${reviewId}`);
    const material = brief.prs
      .map((p) => {
        // Issue #482 (superseding the #476 `Cite as:` line): the PR
        // heading itself carries the ready-to-use link, in the same
        // `[owner/name#N](url)` form `formatRelatedPrsSection` lists
        // related PRs in, so the brief copies it verbatim instead of
        // rebuilding the URL (or copying the prompt's placeholder)
        // from memory. One link form, not two.
        const head = `## [${p.owner}/${p.name}#${p.prNumber}](${githubPrUrl(p.owner, p.name, p.prNumber)}) — ${p.title}${p.state ? ` (${p.state})` : ""}`;
        const desc = `Description:\n${p.description ?? "(no description)"}`;
        const commits = `Commits (oldest first):\n${(p.commits ?? []).length > 0 ? (p.commits ?? []).map((c) => `- ${c}`).join("\n") : "(none listed)"}`;
        const diff = `Diff:\n${p.diff ?? "(no diff)"}`;
        return [head, desc, commits, diff].join("\n\n");
      })
      .join("\n\n---\n\n");
    this.setStage(reviewId, "brief", "running");
    // Issue #476: the brief rides runSmall with no system prompt, so the
    // access policy travels in the user prompt — the same posture the
    // job itself runs under (postureFor, as runSmall stamps it).
    const settings = await this.effectiveSettings();
    const access = postureFor(settings, "brief");
    const res = await this.runSmall({
      reviewId,
      kind: "brief",
      template: "brief",
      variables: {
        brief_title: brief.title,
        source_material: material,
        access_policy: accessPolicyText(this.libFor(reviewId), access),
      },
      priority: JOB_PRIORITY.visible,
      dedupeKey: { anchor: "brief", requestKind: "brief", baseVersion: "v1" },
      replay: { kind: "brief" },
      finalizeDiagrams: true,
      diagramCardLabel: `Design brief: ${brief.title}`,
    });
    const sections = [
      "The problem",
      "The proposed solution",
      "Decisions made along the way",
      "User-facing consequences",
      "The arc of the PRs",
    ];
    const byTitle = new Map(
      res.cards.map((c) => [(c.title ?? "").trim().toLowerCase(), c] as const),
    );
    const ids: Record<string, string> = {
      "The problem": "brief-problem",
      "The proposed solution": "brief-solution",
      "Decisions made along the way": "brief-decisions",
      "User-facing consequences": "brief-consequences",
      "The arc of the PRs": "brief-arc",
    };
    const cards: { id: string; pageId: string; title: string | null; collapsed: boolean; revision: number; blocks: typeof res.cards[number]["blocks"]; undoStack: never[] }[] = [];
    for (const title of sections) {
      const parsed = byTitle.get(title.toLowerCase());
      if (!parsed || parsed.blocks.length === 0) {
        throw new Error(`brief run did not return the "${title}" section`);
      }
      cards.push({
        id: ids[title],
        pageId: "root",
        title,
        collapsed: false,
        revision: 1,
        blocks: parsed.blocks,
        undoStack: [],
      });
    }
    const briefTitle =
      typeof (res.data as Record<string, unknown> | null)?.title === "string" &&
      ((res.data as Record<string, unknown>).title as string).trim() !== ""
        ? ((res.data as Record<string, unknown>).title as string).trim()
        : brief.title;
    await this.opts.reviews.mutate(reviewId, (draft) => {
      let root = draft.pages.find((p) => p.id === "root");
      if (!root) {
        root = { id: "root", kind: "root", title: briefTitle, cards: [] };
        draft.pages.unshift(root);
      } else {
        root.title = briefTitle;
        root.cards = [];
      }
      root.cards.push(...cards);
      if (draft.brief) draft.brief.title = briefTitle;
    });
    // The Reviews row and the guide heading read the stored + root
    // title: rename to what the brief run named itself.
    if (this.opts.db) {
      try {
        const db = this.opts.db;
        const row = db
          .prepare("SELECT data FROM reviews WHERE id = ?")
          .get(reviewId) as { data: string } | undefined;
        if (row) {
          const data = JSON.parse(row.data) as Record<string, unknown>;
          data.title = briefTitle;
          db.prepare("UPDATE reviews SET title = ?, data = ? WHERE id = ?").run(briefTitle, JSON.stringify(data), reviewId);
        }
      } catch {
        // Best effort: the placeholder title stays.
      }
    }
    this.setStage(reviewId, "brief", "done");
    return res.job;
  }

  async runConsolidateTask(
    reviewId: string,
    contributionsText: string,
  ): Promise<{ kept: { id: string }[]; dropped: { id: string; why: string }[] }> {
    const res = await this.runSmall({
      reviewId,
      kind: "consolidate",
      template: "consolidate",
      variables: { contributions: contributionsText },
      priority: JOB_PRIORITY.background,
    });
    const data = (res.data ?? {}) as Record<string, unknown>;
    const kept = Array.isArray(data["kept"])
      ? (data["kept"] as { id?: unknown }[])
          .filter((k): k is { id: string } => typeof k?.id === "string")
          .map((k) => ({ id: k.id }))
      : [];
    const dropped = Array.isArray(data["dropped"])
      ? (data["dropped"] as { id?: unknown; why?: unknown }[])
          .filter((d): d is { id: string; why: string } => typeof d?.id === "string")
          .map((d) => ({ id: d.id, why: typeof d.why === "string" ? d.why : "dropped by consolidation" }))
      : [];
    return { kept, dropped };
  }

  async startReview(reviewId: string): Promise<void> {
    const snapshot = this.opts.reviews.getSnapshot(reviewId);
    if (!snapshot) throw new Error(`unknown review ${reviewId}`);
    // `UNVIBE_AGENT=none`: the pipeline is disabled. Enqueue nothing, so
    // the review stays at its ingested snapshot and no background job
    // mutates it (comments/diff/versions specs rely on this).
    if (isNoneRunner(this.opts.runner)) return;
    this.ensurePipelineField(reviewId);
    // Issue #475: a brief runs only the brief stage (one synthesis
    // turn over every pinned PR), never the reader pipeline.
    if (isBriefReview(snapshot)) {
      this.setStage(reviewId, "brief", "pending");
      try {
        await this.enqueueBriefJob(reviewId);
      } catch (err) {
        this.setStage(reviewId, "brief", "error", err instanceof Error ? err.message : String(err));
        throw err;
      }
      return;
    }
    this.setStage(reviewId, "reader", "pending");
    this.setStage(reviewId, "base", "pending");
    this.setStage(reviewId, "critic", "pending");
    this.setStage(reviewId, "hunk-pass", "pending");
    try {
      await this.enqueueReader(reviewId);
    } catch (err) {
      // The reader never got a job: surface the failed state with Retry
      // instead of leaving the guide on "Building the guide" forever
      // (#276). Resume retries the reader (its stage isn't done).
      this.setStage(reviewId, "reader", "error", err instanceof Error ? err.message : String(err));
      throw err;
    }
    // #123: the hunk pass needs only the diff, so it starts at ingest
    // instead of waiting for the reader. Small-model jobs run in their own
    // queue bucket, never behind the critics. The CITED-BY-GUIDE hint is
    // absent this early (no guide yet).
    await this.enqueueHunkPass(reviewId);
  }

  async resumeReview(reviewId: string): Promise<{ jobIds: string[]; pendingStages: string[] }> {
    const snapshot = this.opts.reviews.getSnapshot(reviewId);
    if (!snapshot) throw new Error(`unknown review ${reviewId}`);
    // `UNVIBE_AGENT=none`: nothing to resume; report the pending stages.
    if (isNoneRunner(this.opts.runner)) {
      const stages = this.stageStates(reviewId);
      const pendingStages = Object.entries(stages)
        .filter(([, v]) => v !== "done")
        .map(([k]) => k);
      return { jobIds: [], pendingStages };
    }
    this.ensurePipelineField(reviewId);
    // Issue #475: resume a brief the same way it starts — one brief
    // stage, retried when it is not done.
    if (isBriefReview(snapshot)) {
      const briefStage = ((snapshot.pipeline?.stages ?? {}) as Record<string, string>).brief ?? "pending";
      const jobIds: string[] = [];
      if (briefStage !== "done") jobIds.push((await this.enqueueBriefJob(reviewId)).id);
      return { jobIds, pendingStages: briefStage === "done" ? [] : ["brief"] };
    }
    const stages = this.stageStates(reviewId);
    const jobIds: string[] = [];
    if (stages.reader !== "done") {
      jobIds.push((await this.enqueueReader(reviewId)).id);
    } else {
      if (stages.base !== "done") jobIds.push(...(await this.enqueueAfterReader(reviewId)).map((j) => j.id));
      else {
        if (stages.critic !== "done") jobIds.push(...(await this.enqueueCritic(reviewId)).map((j) => j.id));
        if (stages["hunk-pass"] !== "done") jobIds.push(...(await this.enqueueHunkPass(reviewId)).map((j) => j.id));
        // Issue #169: the plotline assign step is not a stage; resume it
        // like the demo fill below (no-op unless the reader named
        // plotlines on a degraded rung with hunks still unassigned).
        // Auto go-deeper (#217) is part of enqueueAfterReader, not a stage:
        // a restart after the base finished would otherwise leave pending
        // placeholders unfilled when the setting is on. No-op otherwise.
        jobIds.push(...(await this.enqueueAutoGoDeeper(reviewId)).map((j) => j.id));
        jobIds.push(...(await this.maybeEnqueuePlotlineAssign(reviewId)).map((j) => j.id));
      }
    }
    const after = this.stageStates(reviewId);
    const pendingStages = Object.entries(after)
      .filter(([, v]) => v !== "done")
      .map(([k]) => k);
    return { jobIds, pendingStages };
  }

  async ensureConceptPage(reviewId: string, slug: string): Promise<Job> {
    const snapshot = this.opts.reviews.getSnapshot(reviewId);
    if (!snapshot) throw new Error(`unknown review ${reviewId}`);
    const existing = snapshot.pages.find((p) => p.id === `c-${slug}`);
    const effective = await this.effectiveSettings();
    if (existing && existing.cards.length > 0 && existing.cards[0].blocks.length > 1) {
      return this.opts.jobs.enqueue({
        reviewId,
        kind: "concept",
        ...roleFields(guidePick(effective)),
        priority: JOB_PRIORITY.userRequested,
        run: async () => {},
      });
    }
    const settings = effective;
    const prompt = withReplayMark(
      this.renderFor(reviewId, "concept_page", {
        concept: `${slug} — ${existing?.title ?? slug}`,
        mentions: this.mentionsOf(snapshot, slug),
        glossary: this.glossaryForPrompt(snapshot),
      }),
      isReplayRunner(this.opts.runner) ? { kind: "concept-page", key: slug } : undefined,
    );
    const base = await this.ensureBase(reviewId);
    void base;
    const job = this.opts.jobs.enqueue({
      reviewId,
      kind: "concept",
      ...roleFields(this.mainRoleFor(settings, snapshot)),
      priority: JOB_PRIORITY.userRequested,
      dedupe: { anchor: `concept:${slug}`, requestKind: "concept-page", baseVersion: `v${snapshot.version.n}` },
      cardId: `cc-${slug}`,
      run: async (ctx) => {
        ctx.setPromptSnapshot(prompt);
        const forked = await this.forkFor(reviewId);
        ctx.setSessionId(forked.session.id);
        const { text, usage } = await collectTracked(this.opts.sessions, this.opts.runner, forked.session, prompt, ctx.signal, (d) =>
          ctx.reportText(d),
          (name, detail, extra) => ctx.reportTool(name, detail, extra),
        turnHooks(ctx));
        ctx.reportUsage(usage);
        await this.recordUsage(reviewId, usage);
        // Issues #433/#434: a wrong-shaped trailing block (an array
        // where an object is required, an unparseable block) and/or a
        // leading process-narration paragraph take ONE combined repair
        // turn on the fill's own session, naming each problem — never two.
        // A still-bad trailer keeps the usable text and degrades; a
        // still-narrating reply strips the paragraph and keeps the rest.
        const echoCandidates = [...(existing?.title ? [existing.title] : []), slug];
        let finalCards: ParsedCard[];
        let finalData: ReplyData | null;
        let finalValidation: ReturnType<typeof validateReply>;
        let shapeBroken: string | null = null;
        let keepParsed: ReturnType<Pipeline["parseAndValidate"]>;
        try {
          // Issue #50: match the page title (an echo of the concept name).
          const first = this.parseAndValidate(reviewId, text, echoCandidates);
          finalCards = first.cards;
          finalData = first.data;
          finalValidation = first.validation;
          keepParsed = first;
        } catch (err) {
          const broken = trailingShapeErrorOf(err);
          if (broken === null) throw err;
          shapeBroken = broken;
          // The usable text, validated without the dropped block (no
          // re-split: the body's own fences are content, never a trailer).
          keepParsed = this.validateBody(reviewId, splitReply(text).body, null, echoCandidates);
          finalCards = keepParsed.cards;
          finalData = keepParsed.data;
          finalValidation = keepParsed.validation;
        }
        const narrated = hasLeadingNarration(keepParsed.body);
        if (shapeBroken !== null || narrated) {
          const shapePart = shapeBroken !== null ? trailingRepairPrompt(shapeBroken, "concept_page") : "";
          const narrationPart = `${narrationRepairRequest()} Write the finished concept page.`;
          const repairPrompt = withReplayMark(
            shapeBroken !== null
              ? `${shapePart}${narrated ? `\n\n${narrationPart}` : ""}`
              : narrationPart,
            isReplayRunner(this.opts.runner) ? { kind: "concept-page", key: slug } : undefined,
          );
          ctx.setPromptSnapshot(`${prompt}\n\n--- repair turn ---\n${repairPrompt}`);
          const repair = await collectTracked(this.opts.sessions, this.opts.runner, forked.session, repairPrompt, ctx.signal, (d) =>
            ctx.reportText(d),
            (name, detail, extra) => ctx.reportTool(name, detail, extra),
          turnHooks(ctx));
          usage.inputTokens += repair.usage.inputTokens;
          usage.cachedReadTokens += repair.usage.cachedReadTokens;
          usage.cachedWriteTokens += repair.usage.cachedWriteTokens;
          usage.outputTokens += repair.usage.outputTokens;
          ctx.reportUsage(repair.usage);
          await this.recordUsage(reviewId, repair.usage);
          let repaired: typeof keepParsed | null = null;
          try {
            repaired = this.parseAndValidate(reviewId, repair.text, echoCandidates);
          } catch (repairErr) {
            if (trailingShapeErrorOf(repairErr) === null) throw repairErr;
          }
          if (repaired && repaired.cards.flatMap((c) => c.blocks).length > 0) {
            finalCards = repaired.cards;
            finalData = repaired.data;
            finalValidation = repaired.validation;
            if (hasLeadingNarration(repaired.body)) {
              const stripped = stripLeadingNarration(repair.text);
              if (stripped !== repair.text) {
                try {
                  const third = this.parseAndValidate(reviewId, stripped, echoCandidates);
                  finalCards = third.cards;
                  finalData = third.data;
                  finalValidation = third.validation;
                } catch {
                  // keep the repair as written
                }
              }
            }
          } else {
            // Still-bad or empty repair: keep the usable text (strip its
            // narration when it narrates — the strip applies to whichever
            // body is kept). Only a still-bad trailer degrades;
            // narration alone never does.
            finalCards = keepParsed.cards;
            finalData = keepParsed.data;
            finalValidation = keepParsed.validation;
            if (narrated) {
              const kept = await this.stripKeptNarration(keepParsed.body, (t) =>
                this.validateBody(reviewId, t, null, echoCandidates),
              );
              if (kept) {
                finalCards = kept.parsed.cards;
                finalData = kept.parsed.data;
                finalValidation = kept.parsed.validation;
              }
            }
            if (shapeBroken !== null && keepParsed.cards.flatMap((c) => c.blocks).length > 0) {
              ctx.setDegradedReason(
                trailingDegradedReason("concept", "the page keeps its working title"),
              );
            }
          }
        }
        // Issue #435: the page title is agent-written JSON — strip link
        // syntax; the single-card body flattens multi-`##` replies, so
        // renumber duplicate block IDs deterministically.
        const title =
          (typeof finalData?.["title"] === "string" ? cleanCardTitle(finalData["title"]) : null) ??
          existing?.title ??
          slug;
        const blocks = this.withValidation(reviewId, flattenCardBlocks(finalCards), finalValidation);
        // Inline diagrams go through finalize + one repair turn on the
        // fill's own session (#130), so stored blocks carry a real status.
        const stored = await this.finalizeInlineBlocks(
          reviewId,
          forked.session,
          ctx.signal,
          `Concept page: ${slug}`,
          blocks,
          (u) => ctx.reportUsage(u),
          (name, detail, extra) => ctx.reportTool(name, detail, extra),
          turnHooks(ctx),
        );
        await this.opts.reviews.mutate(reviewId, (draft) => {
          let page = draft.pages.find((p) => p.id === `c-${slug}`);
          if (!page) {
            page = { id: `c-${slug}`, kind: "concept", title, parent: "root", cards: [] };
            draft.pages.push(page);
          }
          page.title = title;
          page.cards = [
            {
              id: `cc-${slug}`,
              pageId: `c-${slug}`,
              title: null,
              collapsed: false,
              revision: (page.cards[0]?.revision ?? 0) + 1,
              blocks: stored,
              undoStack: [],
            },
          ];
        }, "concept-fill");
        await this.appendLog(reviewId, "new-card", { summary: `concept page ${slug}` }, { scope: "global" });
        // #122: the page changed the guide — rebuild the base ahead.
        this.warmBase(reviewId);
      },
    });
    return job;
  }

  async summarizeHunk(reviewId: string, contentHash: string): Promise<Job | { reused: true; summary: string }> {
    const snapshot = this.opts.reviews.getSnapshot(reviewId);
    if (!snapshot) throw new Error(`unknown review ${reviewId}`);
    const found = snapshot.files.flatMap((f) => f.hunks.map((h) => ({ file: f, hunk: h }))).find(
      (x) => x.hunk.contentHash === contentHash,
    );
    if (!found) throw new Error(`unknown hunk ${contentHash}`);
    // PRD §12 reuse (#10): a hunk that already carries a stored summary for
    // the same content hash returns it with no agent call. Hunk state is
    // keyed by content hash so it survives rebases (PRD §8); a deleted
    // summary (PATCH null) or changed content (new hash) is legitimately a
    // new request.
    const stored = snapshot.hunkStates.find((s) => s.contentHash === contentHash)?.summary;
    if (stored) return { reused: true, summary: stored };
    const settings = await this.effectiveSettings();
    // Issue #393: the on-demand summary is hunk-pass work — template,
    // model and lens resolve through the review's Guide persona.
    const guide = this.guideOf(settings, snapshot);
    const forkGuide = guide.id !== GUIDE_PERSONA_ID;
    const role = this.hunkRoleFor(settings, snapshot);
    const hunkText = this.formatHunkForPrompt(snapshot, found.file.fileKey, found.hunk.contentHash);
    const prompt = withGuideFocus(
      withGuideStyleForReview(
        "hunk_pass",
        withReplayMark(
          this.renderFor(reviewId, "hunk_pass", { hunk: hunkText, path: found.file.path, plotline: this.plotlineForHunk(snapshot, contentHash), glossary: this.glossaryForPrompt(snapshot) }),
          isReplayRunner(this.opts.runner)
            ? { kind: "hunk", key: this.replayKeyForHunk(snapshot, found.file.fileKey, contentHash) ?? undefined }
            : undefined,
        ),
        guide.lens,
        forkGuide,
      ),
      guide.focus,
    );
    return this.opts.jobs.enqueue({
      reviewId,
      kind: "summarize",
      ...roleFields(role),
      priority: JOB_PRIORITY.userRequested,
      dedupe: { anchor: `hunk:${contentHash}`, requestKind: "summarize", baseVersion: `v${snapshot.version.n}` },
      accessMode: postureFor(settings, "summarize"),
      run: async (ctx) => {
        ctx.setPromptSnapshot(prompt);
        // Issue #210 (#194): time the fresh-session start separately from
        // the summary turn, so the Debug page can split setup from model
        // time. For Claude the start includes the shared-cache warm-up
        // turn, which runs inside `runner.start`; its usage lands on this
        // turn (see startSessionForJob), not on the summary turn.
        const session = await this.startSessionForJob(ctx, reviewId, {
          ...roleFields(role),
          cwd: this.worktreeOf(reviewId),
          systemPrompt: "",
          readOnly: postureFor(settings, "summarize") !== "full",
          mcpServers: [],
        });
        ctx.setSessionId(session.id);
        try {
          const { text, usage } = await timedTurn(ctx, "first", () =>
            collectTracked(this.opts.sessions, this.opts.runner, session, prompt, ctx.signal, (d) =>
              ctx.reportText(d),
              (name, detail, extra) => ctx.reportTool(name, detail, extra),
            turnHooks(ctx)),
          );
          ctx.reportUsage(usage);
          await this.recordUsage(reviewId, usage);
          const { data } = this.parseAndValidate(reviewId, text);
          await this.applyHunkSummary(reviewId, contentHash, parseHunkReply(text, data));
        } finally {
          try {
            await this.opts.runner.close(session);
          } catch {
            // ignore
          }
        }
      },
    });
  }

  /**
   * Store one hunk-pass result (#99), shared by `summarizeHunk` and the
   * hunk-pass stage (the two copied parse blocks). A missing summary stores
   * nothing, so the hunk shows the Summarize action again instead of
   * garbage. One-line hunks are never hidden; guide-cited hunks hide
   * like any other (owner decision, #325).
   *
   * Issue #169: the score is stored alongside, resolved against the
   * deterministic rules (`resolveHunkScore`): an unusable value reads as
   * routine, and a one-line change is never mechanical. Hiding still
   * follows `hiddenReason` alone — the score never hides or unhides.
   */
  /**
   * Issue #453: pending hunk summaries per review. A lone summary
   * flushes at once (on-demand clicks stay instant); a burst batches on
   * a short window and always at hunk-pass end — one mutate per flush,
   * each summary still stored exactly once.
   */
  private pendingHunks = new Map<
    string,
    {
      items: Array<{ contentHash: string; summary: string | undefined; hiddenReason: string | null; score: HunkScoreLevel }>;
      timer?: NodeJS.Timeout;
    }
  >();

  private async applyHunkSummary(reviewId: string, contentHash: string, result: HunkReplyResult): Promise<void> {
    let hiddenReason = result.hiddenReason;
    const live = this.opts.reviews.getSnapshot(reviewId);
    const isOneLine = live ? this.isOneLineChange(live, contentHash) : false;
    if (live && isOneLine) {
      hiddenReason = null;
    }
    const score = resolveHunkScore(result.score, { isOneLine });
    const pending = this.pendingHunks.get(reviewId) ?? { items: [] };
    pending.items.push({ contentHash, summary: result.summary, hiddenReason, score });
    this.pendingHunks.set(reviewId, pending);
    // A lone summarizer flushes at once; a burst waits for the window.
    // The current job is still open here, so "one or fewer" means alone.
    const openSummarizers = this.opts.jobs
      .listReviewStates(reviewId)
      .filter(
        (j) =>
          (j.kind === "hunk-pass" || j.kind === "summarize") &&
          (j.state === "queued" || j.state === "running" || j.state === "backing-off"),
      ).length;
    if (openSummarizers <= 1) {
      await this.flushHunks(reviewId);
      return;
    }
    if (pending.timer === undefined) {
      pending.timer = setTimeout(() => {
        pending.timer = undefined;
        void this.flushHunks(reviewId);
      }, HUNK_FLUSH_MS);
      pending.timer.unref?.();
    }
  }

  /** Flush a review's pending hunk summaries in one mutate. Never throws. */
  async flushHunks(reviewId: string): Promise<void> {
    const pending = this.pendingHunks.get(reviewId);
    if (!pending || pending.items.length === 0) return;
    if (pending.timer !== undefined) {
      clearTimeout(pending.timer);
      pending.timer = undefined;
    }
    this.pendingHunks.delete(reviewId);
    const items = pending.items;
    try {
      await this.opts.reviews.mutate(reviewId, (draft) => {
        for (const { contentHash, summary, hiddenReason, score } of items) {
          let state = draft.hunkStates.find((s) => s.contentHash === contentHash);
          if (!state) {
            state = { contentHash, folded: false, reviewed: false };
            draft.hunkStates.push(state);
          }
          if (summary !== undefined) {
            state.summary = summary;
          }
          state.score = score;
          const fileHunk = draft.files.flatMap((f) => f.hunks).find((h) => h.contentHash === contentHash);
          if (fileHunk) {
            if (hiddenReason) fileHunk.hiddenReason = hiddenReason;
            else delete fileHunk.hiddenReason;
          }
        }
      }, "hunk-summary");
    } catch (err) {
      console.warn(
        `Pipeline: flushing ${items.length} hunk summaries for ${reviewId} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // -- internals ------------------------------------------------------

  /**
   * Issue #393: render a template for a review — the shared template
   * with the review's Guide persona fork overlaid. Every review-scoped
   * render goes through here, so a fork replaces its templates whole
   * for every task the review runs.
   */
  private renderFor(reviewId: string, template: string, variables: Record<string, unknown>): string {
    const lib = this.libFor(reviewId);
    const tpl = lib.get(template);
    if (!tpl) throw new Error(`unknown prompt template ${template}`);
    return renderTemplate(tpl, variables);
  }

  private worktreeOf(reviewId: string): string {
    return path.join(this.opts.dataDir, "worktrees", reviewId);
  }

  /**
   * Issue #222: a document review's session cwd — the first context
   * repo's reading location (no managed worktree exists for it). Falls
   * back to the change-review worktree path when unknown.
   */
  private sessionCwd(reviewId: string): string {
    const snapshot = this.opts.reviews.getSnapshot(reviewId);
    if (snapshot && isDocumentReview(snapshot)) {
      const first = snapshot.contextRepos[0];
      if (first && fs.existsSync(first.path)) return first.path;
    }
    return this.worktreeOf(reviewId);
  }

  /** Issue #222: the base pack text — the document pack for document reviews. */
  private async basePackTextFor(
    snapshot: ReviewSnapshot,
    instructions: string,
    settings: Awaited<ReturnType<Pipeline["effectiveSettings"]>>,
  ): Promise<string> {
    if (isDocumentReview(snapshot)) {
      const text = await buildDocumentBaseText(this.opts.commands, snapshot);
      return `Read the base context below and reply with exactly \`ready\` and nothing else.\n\n${text}`;
    }
    // Issue #393: the ladder budgets for the review's Guide persona model.
    const promptSnap = toPromptSnapshot(snapshot, { model: this.mainRoleFor(settings, snapshot).model });
    const pack = buildBasePack(promptSnap, instructions, { inlineBudgetTokens: settings.inlineBudgetTokens, baseCapTokens: settings.promptSizeLimitTokens });
    return `Read the base context below and reply with exactly \`ready\` and nothing else.\n\n${pack.user}`;
  }

  private parseAndValidate(
    reviewId: string,
    text: string,
    echoCandidates?: string[],
    existingFiles?: ReadonlySet<string>,
    existingCodeTargets?: ReadonlySet<string>,
  ): { cards: ParsedCard[]; data: ReplyData | null; validation: ReturnType<typeof validateReply>; body: string } {
    const split = splitReply(text);
    // Malformed / non-object trailers throw (reply-format §10); a
    // missing block is fine (many on-demand replies carry none). The
    // pipeline catches the shape error and routes it through the
    // existing repair turn (#433); only the reader and on-demand fills
    // do so — anything else surfaces it as a job-visible error.
    if (!split.ok && (split.error.kind === "malformed" || split.error.kind === "not-object")) {
      throw new Error(`the agent's reply was not in the expected format (${split.error.kind}: ${split.error.message})`);
    }
    const body = split.body;
    return this.validateBody(reviewId, body, split.ok ? (split.data as ReplyData) : null, echoCandidates, existingFiles, existingCodeTargets);
  }

  /**
   * Issue #433: validate an already-split body with its data (null when
   * the trailing block was wrong-shaped and dropped). Shared by
   * `parseAndValidate` and the wrong-shape repair path, which keeps the
   * usable text without re-splitting it (a re-split would misread the
   * body's own fences, e.g. example code, as a trailer).
   */
  private validateBody(
    reviewId: string,
    body: string,
    data: ReplyData | null,
    echoCandidates?: string[],
    existingFiles?: ReadonlySet<string>,
    existingCodeTargets?: ReadonlySet<string>,
  ): { cards: ParsedCard[]; data: ReplyData | null; validation: ReturnType<typeof validateReply>; body: string } {
    // Issue #50: the echo strip runs here, before validation, so a dropped
    // echo line's citations never enter the report (an echo line carries
    // none — lines with citations are kept).
    const cards =
      echoCandidates === undefined ? parseCards(body) : parseCards(body, { echoCandidates });
    const snapshot = this.opts.reviews.getSnapshot(reviewId);
    if (!snapshot) throw new Error(`unknown review ${reviewId}`);
    const lookup = this.lookupWithAliases(snapshot, existingFiles, existingCodeTargets);
    const blocks = cards.flatMap((c) => c.blocks);
    const anchor = data?.anchor;
    const baseValidation = validateReply(blocks, lookup, {
      ...(anchor?.quote && anchor?.host ? { anchor: { quote: anchor.quote, host: anchor.host } } : {}),
    });
    // Issue #252: glossary citations validate like any other citation.
    // Only the reader sends a glossary; every other turn has none, so
    // this is a no-op everywhere else.
    const glossaryRaw = data?.glossary;
    let validation = baseValidation;
    if (Array.isArray(glossaryRaw) && glossaryRaw.length > 0) {
      const normalized = normalizeGlossary(glossaryRaw);
      const extra = normalized.terms.map((t) => validateTarget(t.citation, lookup));
      if (extra.length > 0) {
        const tokens = [...baseValidation.tokens, ...extra];
        const unverified = tokens.filter((t) => t.status === "unverified").length;
        const repaired = tokens.filter((t) => t.status === "repaired").length;
        validation = {
          ...baseValidation,
          tokens,
          unverified,
          repaired,
          needsRepairTurn: unverified >= 2 || baseValidation.needsRepairTurn,
        };
      }
    }
    return { cards, data, validation, body };
  }

  /**
   * `parseAndValidate` with `code:` files checked for existence at the
   * cited commit (#81, PRD §10: no length check). The snapshot lookup
   * alone only knows diff files, so every `code:` citation to a file
   * outside the diff used to come back unverified and burn a repair turn.
   * Existence is resolved through `git show` (the `get_code` source)
   * first; missing and binary files stay unverified.
   */
  private async parseAndValidateWithCode(
    reviewId: string,
    text: string,
    echoCandidates?: string[],
  ): Promise<ReturnType<typeof this.parseAndValidate>> {
    const snapshot = this.opts.reviews.getSnapshot(reviewId);
    if (!snapshot) throw new Error(`unknown review ${reviewId}`);
    let existingFiles: ReadonlySet<string> | undefined;
    let existingCodeTargets: ReadonlySet<string> | undefined;
    try {
      const split = splitReply(text);
      const cards =
        echoCandidates === undefined ? parseCards(split.body) : parseCards(split.body, { echoCandidates });
      const collected = collectTargets(cards.flatMap((c) => c.blocks));
      const glossaryTargets =
        split.ok && typeof split.data === "object" && split.data !== null
          ? (((split.data as ReplyData).glossary ?? [])
              .map((g) => (typeof g?.citation === "string" ? g.citation : null))
              .filter((c): c is string => c !== null))
          : [];
      const targets = [...collected.citations, ...collected.links, ...glossaryTargets];
      if (targets.some((t) => t.startsWith("code:"))) {
        // Issue #222: document answers cite context-repo files; the repo
        // is resolved from the cited sha (first repo containing it), and
        // existence is keyed by the exact `path@sha`.
        if (isDocumentReview(snapshot)) {
          existingCodeTargets = await resolveDocumentCodeExistence(this.opts.commands, snapshot.contextRepos, targets);
        } else {
          existingFiles = await resolveCodeFileExistence(
            this.opts.commands,
            this.worktreeOf(reviewId),
            snapshot.version.headSha,
            targets,
          );
        }
      }
    } catch {
      existingFiles = undefined;
      existingCodeTargets = undefined;
    }
    return this.parseAndValidate(reviewId, text, echoCandidates, existingFiles, existingCodeTargets);
  }

  /**
   * Issues #433/#434: narration strip fallback applied to whichever
   * body is finally kept. When `body` opens with narration and the
   * stripped text still parses, returns the stripped parse plus the
   * stripped text (the caller stores the text as the reply text);
   * otherwise null (keep the body as written — never a second turn).
   */
  private async stripKeptNarration(
    body: string,
    parse: (text: string) => ReturnType<Pipeline["parseAndValidate"]> | Promise<ReturnType<Pipeline["parseAndValidate"]>>,
  ): Promise<{ parsed: ReturnType<Pipeline["parseAndValidate"]>; text: string } | null> {
    if (!hasLeadingNarration(body)) return null;
    const stripped = stripLeadingNarration(body);
    if (stripped === body) return null;
    try {
      return { parsed: await parse(stripped), text: stripped };
    } catch {
      return null;
    }
  }

  /** Alias-aware lookup for diagram cite validation (demo fixture keys). */
  lookupForDiagrams(reviewId: string): ReturnType<typeof lookupForSnapshot> {
    const snapshot = this.opts.reviews.getSnapshot(reviewId);
    if (!snapshot) throw new Error(`unknown review ${reviewId}`);
    return this.lookupWithAliases(snapshot);
  }

  /**
   * Decide a finished turn's fate from facts the service observes, never
   * from the reply's wording (#180; the phrase matching from #51 is gone):
    * - the trailing `degraded` field is present with a usable body (it
    *   parses and has at least one block): keep the answer as written,
    *   record the raw reason on the job for the Debug page. Never a
    *   failure when there is content;
   * - a review-tool call observably failed to connect this turn (a hit
   *   on an unknown/revoked MCP secret): fail as a connection error,
   *   which the caller retries once on a fresh session;
   * - the answer is empty (no usable block): fail. An explicit
   *   `degraded` reason on an empty answer names the failure.
   * Everything else is kept, whatever words it uses. The fail messages
   * land in the job error, shown on the Debug page.
   */
  private turnDisposition(
    reviewId: string,
    before: { connected: number; toolCalls: number; unknownHits: number },
    data: ReplyData | null,
    blockCount: number,
  ): TurnDisposition {
    const field = data?.degraded;
    const reason =
      typeof field === "string" && field.trim() !== "" ? field.trim().slice(0, 300) : undefined;
    if (reason !== undefined && blockCount > 0) return { kind: "keep", reason };
    const after = this.opts.mcp.activitySnapshot(reviewId);
    if (after.unknownHits > before.unknownHits) {
      return {
        kind: "fail-conn",
        message: `a review-MCP call failed to connect this turn`,
      };
    }
    if (blockCount === 0) {
      return {
        kind: "fail-empty",
        message: reason !== undefined ? `agent reported a degraded turn: ${reason}` : `agent reply was empty`,
      };
    }
    return { kind: "ok" };
  }

  /**
   * ActionContext for diagram finalize/repair from fills that run inside
   * the pipeline itself (go-deeper, concept pages). finalizeFresh takes
   * an ActionContext; the pipeline owns every field it needs.
   */
  private actionContextFor(reviewId: string): ActionContext {
    return {
      pipeline: this,
      jobs: this.opts.jobs,
      reviews: this.opts.reviews,
      reviewId,
      ...(this.opts.sharedctx ? { sharedctx: this.opts.sharedctx } : {}),
      ...(this.opts.fixturesDir ? { fixturesDir: this.opts.fixturesDir } : {}),
      ...(this.promptsDir ? { promptsDir: this.promptsDir } : {}),
    };
  }

  /**
   * Finalize inline diagrams for a fill that already holds its blocks
   * (#130, #145): pre-check + render, plus exactly one repair turn on the
   * fill's own session when needed. A failed repair keeps the
   * error-status blocks; the prose is unaffected. One place decides "this
   * block is a diagram that needs finalizing", used by every job kind.
   * Never touches the shared log (no ingestTurn).
   */
  async finalizeInlineBlocks(
    reviewId: string,
    session: Session,
    signal: AbortSignal | undefined,
    card: string,
    blocks: Block[],
    onUsage?: (u: TokenUsage) => void,
    onTool?: ToolCallback,
    turn?: TurnHooks,
  ): Promise<Block[]> {
    const first = await finalizeFresh(this.actionContextFor(reviewId), blocks);
    if (!first.needsRepair) return first.blocks;
    return this.repairDiagramsInline(reviewId, session, signal, card, first, onUsage, onTool, turn);
  }

  /**
   * One inline diagram-repair turn on an already-forked session (#130).
   * Fills that run inside a job (go-deeper, concept pages) cannot enqueue
   * a nested repair job through runInFork: with every per-provider slot
   * held by fills awaiting repair, the repairs would never start. So the
   * turn runs on the fill's own session with the same prompt shape —
   * exactly one turn, no loop. Content failures keep the error-status
   * blocks; aborts and transient (retryable) errors propagate so the
   * fill's job can cancel or retry whole.
   */
  private async repairDiagramsInline(
    reviewId: string,
    session: Session,
    signal: AbortSignal | undefined,
    card: string,
    first: { blocks: Block[]; messages: string[] },
    onUsage?: (u: TokenUsage) => void,
    onTool?: ToolCallback,
    turn?: TurnHooks,
  ): Promise<Block[]> {
    const actx = this.actionContextFor(reviewId);
    try {
      const variables = buildRepairVariables(card, first.messages, first.blocks);
      const { text, usage } = await collectTracked(this.opts.sessions, this.opts.runner,
        session,
        this.renderFor(reviewId, "diagram", variables),
        signal,
        () => {},
        onTool,
        turn,
      );
      onUsage?.(usage);
      await this.recordUsage(reviewId, usage);
      const second = this.parseAndValidate(reviewId, text);
      const merged = mergeRepairedDiagrams(first.blocks, second.cards.flatMap((c) => c.blocks));
      return (await finalizeFresh(actx, merged)).blocks;
    } catch (err) {
      if (signal?.aborted) throw err;
      if (err instanceof RetryableError) throw err;
      return first.blocks;
    }
  }

  private lookupWithAliases(
    snapshot: ReviewSnapshot,
    existingFiles?: ReadonlySet<string>,
    existingCodeTargets?: ReadonlySet<string>,
  ): ReturnType<typeof lookupForSnapshot> {
    const aliases = aliasesForReview(snapshot, this.opts.fixturesDir);
    if (Object.keys(aliases).length === 0) {
      return lookupForSnapshot(snapshot, { existingFiles, existingCodeTargets });
    }
    const base = lookupForSnapshot(snapshot, { existingFiles, existingCodeTargets });
    const inner = base.resolveFileKey.bind(base);
    return {
      ...base,
      resolveFileKey: (key: string) => inner(key) ?? (aliases[key] ? inner(aliases[key]) : null),
    };
  }

  private withValidation(
    reviewId: string,
    blocks: Block[],
    validation: ReturnType<typeof validateReply>,
  ): Block[] {
    // Stored targets are canonical (real file keys): repaired tokens resolve
    // to their fix, alias-form tokens (`diff:conn:…`) resolve through the
    // lookup, and only truly unknown targets keep their raw form flagged.
    // The web needs no alias table.
    const snapshot = this.opts.reviews.getSnapshot(reviewId);
    const resolve = snapshot
      ? this.lookupWithAliases(snapshot).resolveFileKey.bind(this.lookupWithAliases(snapshot))
      : () => null;
    const byTarget = new Map(validation.tokens.map((t) => [t.target, t]));
    const mark = (citations: { target: string; unverified?: boolean }[]): { target: string; unverified?: boolean }[] =>
      citations.map((c) => {
        const rep = byTarget.get(c.target);
        if (rep?.status === "repaired" && rep.repairedTo) {
          return { target: canonicalizeTarget(rep.repairedTo, resolve) };
        }
        if (rep?.status === "unverified") return { target: c.target, unverified: true };
        return { target: canonicalizeTarget(c.target, resolve) };
      });
    return blocks.map((b) => {
      switch (b.type) {
        case "paragraph":
          return { ...b, citations: mark(b.citations) };
        case "list":
          return {
            ...b,
            items: b.items.map((it) => ({ ...it, citations: mark(it.citations) })),
            citations: mark(b.citations),
          };
        case "heading":
        case "table":
        case "code":
        case "diagram":
        case "finding-link":
        case "follow-up":
          return { ...b, citations: mark((b as { citations: { target: string }[] }).citations) };
        case "comment-link":
          return {
            ...b,
            diffRef: canonicalizeTarget(b.diffRef, resolve),
            citations: mark(b.citations),
          };
        case "aside":
          return { ...b, inner: this.withValidation(reviewId, b.inner, validation), citations: mark(b.citations) };
      }
    });
  }

  private async ensureBase(reviewId: string): Promise<{ sessionId: string; key: string }> {
    return this.ensureBaseForRole(reviewId, undefined);
  }

  /**
   * Issue #349 step 2: ensure the base session for an explicit role —
   * the persona's provider/model with L0 + lens — through the same path
   * as the main base.
   */
  private async ensureBaseForRole(reviewId: string, persona?: Persona): Promise<{ sessionId: string; key: string }> {
    const snapshot = this.opts.reviews.getSnapshot(reviewId);
    if (!snapshot) throw new Error(`unknown review ${reviewId}`);
    const settings = await this.effectiveSettings();
    // Issue #393: the base instructions come from the review's Guide
    // persona fork (card personas layer their lens on top of them); the
    // main role is the review's Guide persona (the built-in resolves
    // exactly as before).
    const lib = this.libFor(reviewId);
    // Issue #468: the base system prompt carries the review's Guide
    // persona Focus (card-persona bases keep the lens-layered
    // instructions without Focus). Empty Focus: unchanged.
    const guide = this.guideOf(settings, snapshot);
    const instructions = withGuideFocus(
      this.instructionsFor(lib, settings, persona),
      persona ? "" : guide.focus,
    );
    const role = this.turnRoleFor(settings, snapshot, persona);
    // Document reviews build their pack from the document + repo maps
    // (#222); change reviews from L1+L1b+L2. The ready prefix is shared.
    const isDocument = isDocumentReview(snapshot);
    const pack = isDocument
      ? null
      : buildBasePack(toPromptSnapshot(snapshot, { model: role.model }), instructions, {
          inlineBudgetTokens: settings.inlineBudgetTokens,
          baseCapTokens: settings.promptSizeLimitTokens,
        });
    const packText = isDocument
      ? await this.basePackTextFor(snapshot, instructions, settings)
      : `Read the base context below and reply with exactly \`ready\` and nothing else.\n\n${pack!.user}`;
    const key = {
      reviewId,
      reviewVersion: `v${snapshot.version.n}`,
      guideRevision: guideRevisionForSnapshot(snapshot),
      provider: role.provider,
      model: role.model,
      access: postureFor(settings),
      effort: role.effort,
      // Issue #468: the resolved Guide persona — see runInFork.
      guidePersona: guide.id,
    };
    const mcp = this.opts.mcp.issueSession(reviewId, `base-${reviewId}`, "session");
    const mcpServers = [{ name: "unvibe", url: `${this.mcpBaseUrl}${mcp.path}` }];
    const handle = await this.opts.sessions.getBase({
      key,
      cwd: this.sessionCwd(reviewId),
      systemPrompt: instructions,
      readOnly: postureFor(settings) !== "full",
      mcpServers,
      pack: packText,
    });
    if (!handle.fresh) {
      // Warm base: the build params (including this call's MCP URL) were
      // ignored, so the just-issued secret was never handed to any session.
      // Revoke it immediately instead of leaking one secret per call.
      this.opts.mcp.revokeSession(mcp.secret);
    }
    if (handle.fresh) {
      try {
        this.opts.sharedctx?.noteBaseBuilt(reviewId, handle.key, pack?.tokens ?? 0);
      } catch {
        // observability is best-effort
      }
    }
    this.setStage(reviewId, "base", "done");
    return { sessionId: handle.session.id, key: handle.key };
  }

  /**
   * #122: rebuild the base in the background when the guide changed, so it
   * is ready before the next click. Fire-and-forget (never fails the
   * caller); at most one warm per review at a time, and `getBase` shares
   * in-flight builds, so each guide state builds at most once. A warm for a
   * guide state nobody acts on costs one base turn — the same turn the next
   * click would have paid.
   */
  private warmBase(reviewId: string): void {
    if (this.warmInFlight.has(reviewId)) return;
    this.warmInFlight.add(reviewId);
    void this.ensureBase(reviewId)
      .catch(() => {})
      .finally(() => {
        this.warmInFlight.delete(reviewId);
      });
  }

  /** #122: tails of per-review post-turn bookkeeping chains (never reject). */
  private bookkeepingTails = new Map<string, Promise<void>>();

  /**
   * #122: wait for the review's pending post-turn bookkeeping, so the next
   * job never forks (or continues) from a stale log. Resolves at once when
   * nothing is pending.
   */
  async drainBookkeeping(reviewId: string): Promise<void> {
    await (this.bookkeepingTails.get(reviewId) ?? Promise.resolve());
  }

  /**
   * #122: run post-turn bookkeeping serialized after the review's pending
   * bookkeeping. Callers resolve their answer first and await this before
   * their job settles. Never rejects (`ingestTurn` is best-effort).
   */
  async finishBookkeeping(reviewId: string, task: () => Promise<void>): Promise<void> {
    // Issue #453: the turn's usage lands with its bookkeeping, before
    // the job settles — totals are never stale past job end.
    await this.flushUsage(reviewId);
    const prev = this.bookkeepingTails.get(reviewId) ?? Promise.resolve();
    const cur = prev.then(task).then(
      () => undefined,
      () => undefined,
    );
    this.bookkeepingTails.set(reviewId, cur);
    try {
      await cur;
    } finally {
      if (this.bookkeepingTails.get(reviewId) === cur) this.bookkeepingTails.delete(reviewId);
    }
  }

  /**
   * Issue #136: continue a later turn on an existing conversation
   * session. The session is ensured (reopened when idle-closed); a
   * rebuild between the caller's probe and this job proceeds on the fresh
   * session — the retry path then forks with the stored transcript.
   */
  private async continueOn(sessionId: string): Promise<{ session: Session; viaFork: boolean }> {
    const { session } = await this.opts.sessions.ensureConversation(sessionId);
    return { session, viaFork: true };
  }

  /**
   * Issue #136: fork for a turn and register the fork when it backs a
   * persistent conversation (`conversationKey`, e.g. a card id).
   * Registration is what makes the session tracked, persisted,
   * idle-closed and reopenable (#143); one-shot forks stay untracked.
   */
  private async forkAndTrack(reviewId: string, track: boolean): Promise<{ session: Session; viaFork: boolean }> {
    const settings = await this.effectiveSettings();
    return this.forkAndTrackForRole(reviewId, undefined, track, settings);
  }

  /**
   * Issue #349 step 2: fork for a turn under an explicit role. The
   * persona's base (its provider/model) is ensured and forked — or the
   * fresh-session fallback below, which replays the base pack
   * byte-identically (PRD §6) — through the normal path.
   */
  private async forkAndTrackForRole(
    reviewId: string,
    persona: Persona | undefined,
    track: boolean,
    settings?: Awaited<ReturnType<Pipeline["effectiveSettings"]>>,
  ): Promise<{ session: Session; viaFork: boolean }> {
    const effective = settings ?? (await this.effectiveSettings());
    const forked = await this.forkForRole(reviewId, persona, effective);
    if (track) {
      const snapshot = this.opts.reviews.getSnapshot(reviewId);
      if (snapshot) {
        const role = this.roleFor(effective, persona);
        // Issue #468: the resolved Guide persona — see runInFork.
        const guide = this.guideOf(effective, snapshot);
        this.opts.sessions.registerConversation(
          forked.session,
          {
            reviewId,
            reviewVersion: `v${snapshot.version.n}`,
            guideRevision: guideRevisionForSnapshot(snapshot),
            provider: role.provider,
            model: role.model,
            access: postureFor(effective),
            effort: role.effort,
            guidePersona: guide.id,
          },
          forked.viaFork,
        );
      }
    }
    return forked;
  }

  private async forkFor(reviewId: string): Promise<{ session: Session; viaFork: boolean }> {
    const settings = await this.effectiveSettings();
    return this.forkForRole(reviewId, undefined, settings);
  }

  /**
   * Issue #349 step 2: ensure + fork under an explicit role (the
   * persona's provider/model and its L0 + lens system prompt), with the
   * same fresh-session fallback as the main path.
   */
  /**
   * Issue #458: swap the base session in place (same key, cursor
   * carried — see `rebuildBaseSession`). Forked conversations keep
   * their own sessions; change lists keep serving the log entries.
   * Returns false when the base vanished underneath (caller proceeds
   * without a rebuild).
   */
  private async rebuildBase(keyString: string): Promise<boolean> {
    return (await this.opts.sessions.rebuildBaseSession(keyString)) !== null;
  }

  /**
   * Issue #458: pre-fork budget check. When the base session (pack plus
   * every growth turn) no longer fits the usable window, the fork would
   * inherit an over-window session — rebuild a fresh base first instead.
   * The existing rebuild path runs when one of its triggers fires
   * (consolidation included); otherwise the base is still dropped and
   * rebuilt fresh, since the growth turns are what pushed it over and
   * change lists keep serving their entries to the new fork. Returns
   * true when the caller must re-resolve the base. No shared context
   * (tests) means no check: fork as today.
   */
  private async rebuildBaseIfOverBudget(
    reviewId: string,
    key: BaseKey,
    packText: string,
  ): Promise<boolean> {
    const sharedctx = this.opts.sharedctx;
    if (!sharedctx) return false;
    const keyString = baseKeyString(key);
    const inherited = this.opts.sessions.baseEstTokens(keyString);
    if (inherited === null) return false;
    if (!inheritedOverBudget({ estTokens: inherited }, packText.length)) return false;
    const rebuilt = await sharedctx.maybeRebuildBase(reviewId, {
      baseKey: keyString,
      onRebuild: async (_reasons, base) => {
        await this.rebuildBase(base.baseKey);
        const tokens = this.opts.sessions.baseEstTokens(base.baseKey) ?? 0;
        return { newBaseKey: base.baseKey, newBaseTokens: tokens };
      },
      pruneBases: (rid, keep) => this.opts.sessions.pruneBases(rid, keep),
    });
    if (!rebuilt.rebuilt) {
      // Over budget but no trigger fired (a huge pack alone does it).
      // Still swap fresh: the growth turns are what pushed it over.
      await this.rebuildBase(keyString);
    }
    return true;
  }

  private async forkForRole(
    reviewId: string,
    persona: Persona | undefined,
    settings?: Awaited<ReturnType<Pipeline["effectiveSettings"]>>,
  ): Promise<{ session: Session; viaFork: boolean }> {
    // #122: never fork from a stale log — wait for the previous turn's
    // bookkeeping (base growth) to land first.
    await this.drainBookkeeping(reviewId);
    const snapshot = this.opts.reviews.getSnapshot(reviewId);
    if (!snapshot) throw new Error(`unknown review ${reviewId}`);
    const effective = settings ?? (await this.effectiveSettings());
    // Issue #393: fork instructions + the review's Guide persona role
    // (see `ensureBaseForRole`).
    const lib = this.libFor(reviewId);
    // Issue #468: same Focus rule as the base (see `ensureBaseForRole`).
    const guide = this.guideOf(effective, snapshot);
    const instructions = withGuideFocus(
      this.instructionsFor(lib, effective, persona),
      persona ? "" : guide.focus,
    );
    const packText = await this.basePackTextFor(snapshot, instructions, effective);
    const role = this.turnRoleFor(effective, snapshot, persona);
    const key = {
      reviewId,
      reviewVersion: `v${snapshot.version.n}`,
      guideRevision: guideRevisionForSnapshot(snapshot),
      provider: role.provider,
      model: role.model,
      access: postureFor(effective),
      effort: role.effort,
      // Issue #468: the resolved Guide persona — see runInFork.
      guidePersona: guide.id,
    };
    const build = {
      key,
      cwd: this.sessionCwd(reviewId),
      systemPrompt: instructions,
      readOnly: postureFor(effective) !== "full",
      mcpServers: [{ name: "unvibe", url: `${this.mcpBaseUrl}/api/mcp/fallback` }],
      pack: packText,
    };
    let base = await this.opts.sessions.getBase(build);
    // Issue #458: never fork an over-window base — rebuild fresh first.
    if (await this.rebuildBaseIfOverBudget(reviewId, key, packText)) {
      base = await this.opts.sessions.getBase(build);
    }
    const baseKey = key;
    const runner = this.opts.runner;
    if (typeof runner.fork === "function") {
      try {
        const session = await runner.fork(base.session);
        // Issue #143: every fork is registered, one-shot forks included,
        // so it is tracked, persisted and idle-swept instead of
        // accumulating in the adapter process until it restarts.
        this.opts.sessions.registerConversation(session, baseKey, true);
        return { session, viaFork: true };
      } catch {
        // fall through
      }
    }
    const mcp = this.opts.mcp.issueSession(reviewId, `fork-${Date.now()}`, "session");
    const session = await runner.start({
      ...roleFields(role),
      cwd: this.sessionCwd(reviewId),
      systemPrompt: instructions,
      readOnly: postureFor(effective) !== "full",
      mcpServers: [{ name: "unvibe", url: `${this.mcpBaseUrl}${mcp.path}` }],
    });
    for await (const ev of runner.prompt(session, packText)) {
      if (ev.type === "error" && ev.retryable) throw new RetryableError(ev.message);
      if (ev.type === "error") throw new Error(ev.message);
    }
    this.opts.sessions.registerConversation(session, baseKey, false);
    return { session, viaFork: false };
  }

  // -- reader ---------------------------------------------------------

  private async enqueueReader(reviewId: string): Promise<Job> {
    const settings = await this.effectiveSettings();
    const snapshot = this.opts.reviews.getSnapshot(reviewId);
    if (!snapshot) throw new Error(`unknown review ${reviewId}`);
    // Issue #393: the reader runs as the review's Guide persona —
    // its model, its fork templates, its lens as the writing style.
    const guide = this.guideOf(settings, snapshot);
    const forkGuide = guide.id !== GUIDE_PERSONA_ID;
    const mainRole = this.mainRoleFor(settings, snapshot);
    const promptSnap = toPromptSnapshot(snapshot, { model: mainRole.model });
    // One ladder call for both halves (issue #107): source + diff come
    // from the same rung, so the reader prompt stays under the hard cap.
    const ladder = buildLadder(promptSnap, { inlineBudgetTokens: settings.inlineBudgetTokens, baseCapTokens: settings.promptSizeLimitTokens });
    const source = ladder.source;
    const diff = ladder.diff;
    const lib = this.libFor(reviewId);
    // Issue #468: the reader's system prompt carries the review's
    // Guide persona Focus below the base instructions (empty: unchanged).
    const instructions = withGuideFocus(
      renderSystemPrompt(lib, postureFor(settings)),
      guide.focus,
    );
    const readerTemplateBody = lib.get("reader")?.body ?? "";
    // Issue #252: the reader-result parser stores only trailing-JSON
    // fields this prompt requested (see `requestedReaderFields`).
    const requestedKeys = requestedReaderFields(readerTemplateBody);
    // Issue #351 step 2: when the reviewer already reviewed this PR on
    // GitHub up to a commit B (accepted before this run), the reader is
    // told so and writes the Changes-since-X section in this same run — one run,
    // not two. Otherwise the variable sends it down the normal path.
    // The baseline may have been picked while the review was still
    // opening (no head diff to compare then): fill the missing hunk set
    // through git before rendering, so the pending run picks it up.
    // Never throws — without the set the run goes down the normal path.
    let readerSnapshot = snapshot;
    if (
      snapshot.sinceBaseline?.kind === "commit" &&
      snapshot.sinceHunks === undefined &&
      snapshot.version?.mergeBaseSha
    ) {
      try {
        const bFiles = await diffFilesAtCommit(
          this.opts.commands,
          this.worktreeOf(reviewId),
          snapshot.version.mergeBaseSha,
          snapshot.sinceBaseline.sha,
        );
        const filled = computeSinceHunks(bFiles, snapshot.files);
        await this.opts.reviews
          .mutate(reviewId, (draft) => {
            draft.sinceHunks = { added: [...filled.added], changed: [...filled.changed] };
            delete draft.sinceError;
          }, "since-hunks")
          .catch(() => {});
        readerSnapshot = this.opts.reviews.getSnapshot(reviewId) ?? snapshot;
      } catch {
        // The context below says the comparison is unavailable; record
        // it too, so the picker names the gone commit inline.
        const gone = snapshot.sinceBaseline;
        if (gone?.kind === "commit") {
          await this.opts.reviews
            .mutate(reviewId, (draft) => {
              draft.sinceError = unfetchableCommitMessage(gone.sha);
            }, "since-error")
            .catch(() => {});
        }
      }
    }
    const reviewed_context = formatReaderReviewedContext(readerSnapshot, readerSnapshot.sinceHunks);
    // Whether this run writes a Changes-since-X section (for the repair message).
    const wantsReaderSinceSection = readerSnapshot.sinceBaseline?.kind === "commit";
    // Issue #443: the related-PRs section (stack + references) rides
    // the prompt only when there are related PRs (empty renders as
    // nothing — the template stays byte-identical without them).
    let prompt = renderTemplate(lib.get("reader")!, {
      source,
      diff_inline: diff.text,
      repo_path: this.worktreeOf(reviewId),
      reviewed_context,
      related_prs: formatRelatedPrsSection(readerSnapshot.relatedPrs),
    });
    if (isReplayRunner(this.opts.runner)) prompt = withReplayMark(prompt, { kind: "reader" });
    // Issue #379: the guide is a main writing turn, so it carries the
    // Guide's writing-style lens up front (empty lens: unchanged). The
    // session's system prompt stays the base alone, like every base.
    // Issue #393: the review's Guide persona supplies the lens.
    prompt = withGuideStyleForReview("reader", prompt, guide.lens, forkGuide);
    this.setStage(reviewId, "reader", "running");
    return this.opts.jobs.enqueue({
      reviewId,
      kind: "reader",
      ...roleFields(mainRole),
      priority: JOB_PRIORITY.visible,
      dedupe: { anchor: "guide", requestKind: "reader", baseVersion: `v${snapshot.version.n}` },
      run: async (ctx) => {
        ctx.setPromptSnapshot(prompt);
        // Card ids present before this turn: a failed turn removes what
        // it streamed, never older cards (#51). Read once: a retry's own
        // streamed cards must clear on a terminal failure too (#146).
        const beforeIds = new Set(
          (this.opts.reviews.getSnapshot(reviewId)?.pages.find((p) => p.id === "root")?.cards ?? []).map((c) => c.id),
        );
        // #146: the reader retries once on a fresh session when a turn
        // observably hit a dead review-MCP connection, like fork jobs. The
        // retry gets a fresh per-run secret and session, never the dead
        // turn's. Anything else (including a second connection failure) is
        // terminal.
        for (let attempt = 0; ; attempt++) {
          const mcp = this.opts.mcp.issueSession(reviewId, `reader-${reviewId}`, "reader");
          const session = await this.opts.runner.start({
            ...roleFields(mainRole),
            cwd: this.worktreeOf(reviewId),
            systemPrompt: instructions,
            readOnly: postureFor(settings) !== "full",
            mcpServers: [{ name: "unvibe", url: `${this.mcpBaseUrl}${mcp.path}` }],
          });
          ctx.setSessionId(session.id);
          try {
            let buffer = "";
            const streamed = new Set<number>();
            const mcpBefore = this.opts.mcp.activitySnapshot(reviewId);
            const { usage } = await timedTurn(ctx, "first", () =>
              collectTracked(this.opts.sessions, this.opts.runner,
              session,
              prompt,
              ctx.signal,
              (delta) => {
                ctx.reportText(delta);
                buffer += delta;
                try {
                  const partials = parseCardsPartial(buffer);
                  // An untitled first section is held back: it is either
                  // preamble (dropped) or settled by the final apply.
                  const skip = partials[0]?.title === null ? 1 : 0;
                  for (let i = skip; i < partials.length; i++) {
                    const p = partials[i];
                    const index = i - skip;
                    if (streamed.has(index)) continue;
                    streamed.add(index);
                    void this.applyReaderCard(reviewId, index, p.title, p.blocks);
                  }
                } catch {
                  // ignore mid-stream
                }
              },
              (name, detail, extra) => {
                // Text written before a tool call and before any card heading
                // is the agent narrating its exploration, not card content.
                ctx.reportTool(name, detail, extra);
                if (extra?.status !== "end" && !/^## /m.test(buffer)) buffer = "";
              },
              turnHooks(ctx)),
            );
            ctx.reportUsage(usage);
            await this.recordUsage(reviewId, usage);
            // Issue #213: a malformed / non-object trailing data block never
            // discards the guide. Keep the cards parsed from the body and
            // run one data-block repair turn below (same session).
            // Fused pre-heading narration hides the first section boundary;
            // the tool-call wipe above only clears it when a tool call lands
            // first. Normalize deterministically instead, so live and replay
            // agree on the problem card no matter the tool timing.
            buffer = unfuseFirstHeading(buffer);
            let brokenDataError: string | undefined;
            let firstParsed: Awaited<ReturnType<typeof this.parseAndValidateWithCode>>;
            try {
              firstParsed = await this.parseAndValidateWithCode(reviewId, buffer, []);
            } catch (err) {
              const msg = (err as Error).message;
              if (!msg.includes("was not in the expected format (malformed") && !msg.includes("was not in the expected format (not-object")) throw err;
              brokenDataError = msg;
              firstParsed = await this.parseAndValidateWithCode(reviewId, splitReply(buffer).body, []);
            }
            const { cards, data, validation } = firstParsed;
            let finalCards = cards;
            let finalData = data;
            let finalValidation = validation;
            // Facts only (#180), same as fork turns: wording never fails
            // the guide. An explicit degraded field with usable cards is
            // kept (reason on the job, no appended note) and
            // skips the repair turn; a connection failure retries once
            // on a fresh session; an empty reply fails.
            let degradedReason: string | undefined;
            const firstDisp = this.turnDisposition(
              reviewId,
              mcpBefore,
              data,
              cards.flatMap((c) => c.blocks).length,
            );
            if (firstDisp.kind === "fail-conn") throw new DegradedConnError(firstDisp.message);
            if (firstDisp.kind === "fail-empty") throw new DegradedTurnError(firstDisp.message);
            if (firstDisp.kind === "keep") degradedReason = firstDisp.reason;
            // Issue #430: after the reply parses, check its required
            // shape (problem + central cards with bodies, 3+ Go-deeper
            // directions). A malformed data block has no checkable shape;
            // that path repairs the block alone below and re-checks after.
            const firstShape =
              brokenDataError === undefined
                ? checkReaderShape(cards, data?.pendingCards, {
                    requireGoDeeper: requestedKeys.includes("pendingCards"),
                  })
                : null;
            if (brokenDataError !== undefined) {
              // #213: one repair turn, same session, just the data block.
              // Issue #252: the field list mirrors what the prompt
              // requested (see `requestedReaderFields`) — an unrequested
              // field is never named here, so the repair turn cannot leak
              // it; no new mechanism.
              // Issue #417: the repair turn carries the reader replay
              // marker, so the replay runner resolves it to a recording
              // instead of the unknown placeholder.
              const repairPrompt = withReplayMark(
                `The trailing JSON block in your previous reply did not parse (${brokenDataError}). ` +
                `Resend just the data block: reply with only one fenced json block carrying the same trailing data ` +
                `(${[...requestedKeys, "any contribute block"].join(", ")}), with no cards and no prose.`,
                isReplayRunner(this.opts.runner) ? { kind: "reader" } : undefined,
              );
              ctx.setPromptSnapshot(`${prompt}\n\n--- repair turn ---\n${repairPrompt}`);
              const repair = await timedTurn(ctx, "repair", () =>
                collectTracked(this.opts.sessions, this.opts.runner, session, repairPrompt, ctx.signal, (d) =>
                  ctx.reportText(d),
                  (name, detail, extra) => ctx.reportTool(name, detail, extra),
                turnHooks(ctx)),
              );
              usage.inputTokens += repair.usage.inputTokens;
              usage.cachedReadTokens += repair.usage.cachedReadTokens;
              usage.cachedWriteTokens += repair.usage.cachedWriteTokens;
              usage.outputTokens += repair.usage.outputTokens;
              ctx.reportUsage(repair.usage);
              await this.recordUsage(reviewId, repair.usage);
              const repaired = splitReply(repair.text);
              if (repaired.ok) {
                finalData = repaired.data as ReplyData;
                // Issue #430: the data-block repair spent the single
                // repair turn, so a still-incomplete guide is stored and
                // marked degraded — never a second turn.
                const afterShape = checkReaderShape(cards, (repaired.data as ReplyData)?.pendingCards, {
                  requireGoDeeper: requestedKeys.includes("pendingCards"),
                });
                if (!afterShape.complete && degradedReason === undefined) {
                  degradedReason = READER_STOPPED_EARLY_MESSAGE;
                }
              } else {
                // Name only what the prompt requested (see above). The
                // Changes-since-X section only when this run had a commit baseline.
                const missing = [
                  ...(requestedKeys.includes("plotlines") ? ["plotlines"] : []),
                  ...(requestedKeys.includes("glossary") ? ["glossary"] : []),
                  ...(requestedKeys.includes("pendingCards") ? ["go-deeper directions"] : []),
                  ...(wantsReaderSinceSection ? ["Changes-since-X section"] : []),
                ];
                degradedReason =
                  "The reader's trailing data block did not parse and the repair reply did not parse either, " +
                  `so the guide has no ${missing.join(", ").replace(/, ([^,]*)$/, " or $1")}.`;
              }
            } else if ((validation.needsRepairTurn || (firstShape && !firstShape.complete)) && degradedReason === undefined) {
              // Issue #430: the citation repair and the shape repair share
              // this single turn — a reader run never sends two. When only
              // citations failed the prompt below is byte-identical to the
              // old one; when the shape is incomplete it names exactly what
              // is missing, and the merge below appends the missing cards
              // (repair wins on a repeated title) and takes the pending
              // cards from the repair's data block.
              const needsShapeRepair = firstShape !== null && !firstShape.complete;
              const anchorProblem =
                validation.anchor && !validation.anchor.ok
                  ? `\nAnchor problem: ${validation.anchor.reason}. Reply with the same cards and a corrected anchor host (the host block's ID).\n`
                  : "";
              const citationRequest =
                `Some citations in your previous reply could not be verified:\n` +
                validation.tokens
                  .filter((t) => t.status === "unverified")
                  .map((t) => `- ${t.target}: ${t.reason ?? "unknown"}`)
                  .join("\n") +
                anchorProblem;
              const shapeRequest =
                needsShapeRepair && firstShape
                  ? readerShapeRepairRequest(firstShape.missingProblem, firstShape.missingCentral, firstShape.goDeeperHave)
                  : "";
              const closing = needsShapeRepair
                ? `\nReply with the corrected cards plus the missing ones. End with the same trailing JSON block.`
                : `\nReply with the same cards and corrected citation tokens. End with the same trailing JSON block.`;
              // Issue #417: the repair turn carries the reader replay
              // marker, so the replay runner resolves it to a recording
              // instead of the unknown placeholder.
              const repairPrompt = withReplayMark(
                validation.needsRepairTurn
                  ? `${citationRequest}${shapeRequest !== "" ? `\n\n${shapeRequest}` : ""}${closing}`
                  : `${shapeRequest}\nReply with only the missing cards and the trailing JSON block.`,
                isReplayRunner(this.opts.runner) ? { kind: "reader" } : undefined,
              );
              // #124: the repair prompt names the failed citations, so keep
              // it on the job's stored prompt — the Debug page then shows
              // what failed (prompt wording, an ID shape, or the validator).
              ctx.setPromptSnapshot(`${prompt}\n\n--- repair turn ---\n${repairPrompt}`);
              const repair = await timedTurn(ctx, "repair", () =>
                collectTracked(this.opts.sessions, this.opts.runner, session, repairPrompt, ctx.signal, (d) =>
                  ctx.reportText(d),
                  (name, detail, extra) => ctx.reportTool(name, detail, extra),
                turnHooks(ctx)),
              );
              usage.inputTokens += repair.usage.inputTokens;
              usage.cachedReadTokens += repair.usage.cachedReadTokens;
              usage.cachedWriteTokens += repair.usage.cachedWriteTokens;
              usage.outputTokens += repair.usage.outputTokens;
              ctx.reportUsage(repair.usage);
              await this.recordUsage(reviewId, repair.usage);
              if (!needsShapeRepair) {
                const second = await this.parseAndValidateWithCode(reviewId, repair.text, []);
                finalCards = second.cards;
                finalData = second.data;
                finalValidation = second.validation;
                const secondDisp = this.turnDisposition(
                  reviewId,
                  mcpBefore,
                  second.data,
                  second.cards.flatMap((c) => c.blocks).length,
                );
                if (secondDisp.kind === "fail-conn") throw new DegradedConnError(secondDisp.message);
                if (secondDisp.kind === "fail-empty") throw new DegradedTurnError(secondDisp.message);
                if (secondDisp.kind === "keep" && degradedReason === undefined) degradedReason = secondDisp.reason;
              }
              // Issue #430 shape path: a failed repair parse must not fail
              // the turn and discard the first reply's usable cards — store
              // them and mark the job degraded instead.
              let secondCards = cards;
              let secondData = data;
              let secondValidation = validation;
              let secondFailed = false;
              try {
                const second = await this.parseAndValidateWithCode(reviewId, repair.text, []);
                secondCards = mergeShapeRepairCards(cards, second.cards);
                // The pending cards come from the repair's data block;
                // when the repair carries no block there is nothing to
                // take, so the first reply's block stands.
                secondData = second.data ?? data;
                secondValidation = second.validation;
              } catch {
                secondFailed = true;
              }
              finalCards = secondCards;
              finalData = secondData;
              finalValidation = secondValidation;
              const secondDisp = this.turnDisposition(
                reviewId,
                mcpBefore,
                secondData,
                secondCards.flatMap((c) => c.blocks).length,
              );
              if (secondDisp.kind === "fail-conn") throw new DegradedConnError(secondDisp.message);
              if (secondFailed && degradedReason === undefined) degradedReason = READER_STOPPED_EARLY_MESSAGE;
              if (secondDisp.kind === "fail-empty" && degradedReason === undefined) {
                degradedReason = READER_STOPPED_EARLY_MESSAGE;
              }
              if (secondDisp.kind === "keep" && degradedReason === undefined) degradedReason = secondDisp.reason;
              const afterShape = checkReaderShape(secondCards, secondData?.pendingCards, {
                requireGoDeeper: requestedKeys.includes("pendingCards"),
              });
              // Still incomplete after the repair: store the guide but mark
              // the job degraded with the plain message, so the review
              // shows the existing Re-do offer instead of a done guide.
              // The model's own degraded reason is kept only when the shape
              // is now complete (the plain message describes the remedy).
              if (!afterShape.complete && degradedReason === undefined) degradedReason = READER_STOPPED_EARLY_MESSAGE;
              if (secondDisp.kind === "keep" && degradedReason === undefined) degradedReason = secondDisp.reason;
            }
            if (degradedReason !== undefined) {
              ctx.setDegradedReason(degradedReason);
            }
            // #145: diagrams the reader wrote inline in guide cards go
            // through the same finalize + one repair turn as every other
            // fill, on the reader's own session. Flattened so a bad
            // diagram costs one shared repair turn, then split back.
            const flat = finalCards.flatMap((c) => c.blocks);
            const finalized = await this.finalizeInlineBlocks(
              reviewId,
              session,
              ctx.signal,
              `Guide: ${finalCards.map((c) => c.title ?? "(untitled)").join(" / ")}`,
              flat,
              (u) => ctx.reportUsage(u),
              (name, detail, extra) => ctx.reportTool(name, detail, extra),
              turnHooks(ctx),
            );
            const withDiagrams = splitFinalizedBlocks(finalCards, finalized);
            await this.applyReaderResult(reviewId, withDiagrams, finalData, finalValidation);
            // #122: the guide cards are already applied above; bookkeeping
            // joins the per-review chain (still awaited before the job ends).
            await this.finishBookkeeping(reviewId, () => this.ingestTurn(reviewId, { sessionId: session.id, data: finalData }));
            this.setStage(reviewId, "reader", "done");
            // Awaited: the reader job ends with its follow-ups enqueued and
            // the cited-hunk repair applied (#123), never floating behind it.
            await this.enqueueAfterReader(reviewId);
            // #122: the guide just landed — build the base before the next click.
            this.warmBase(reviewId);
            return;
        } catch (err) {
          // One retry on a fresh session when the turn observably hit a
          // dead review-MCP connection (#146, like fork jobs): the loop
          // re-issues the secret and session above. Provisional ids are
          // deterministic (`readerCardId`), so the retry's streams overwrite
          // this attempt's partials instead of duplicating them; the final
          // apply drops whatever the winning attempt did not reproduce.
          // Usage already reported + recorded per attempt above lands in the
          // totals exactly once per attempt — never twice, never lost.
          // A turn that died mid-stream carries its counted usage on the
          // error (#151): record that too, once, before any retry.
          await this.reportPartialUsage(ctx, reviewId, err);
          if (err instanceof DegradedConnError && attempt < 1) continue;
          // Terminal. The stage error is reader-facing (plain words, #45:
          // no MCP, no tool names); the raw reason stays on the job error
          // for the Debug page. Retry is the guide's Retry control (#86).
          this.setStage(
            reviewId,
            "reader",
            "error",
            err instanceof DegradedConnError
              ? "The guide couldn't be started because the review details couldn't be reached. Please retry."
              : (err as Error).message,
          );
          if (err instanceof DegradedTurnError) {
            // A failed turn must leave no card behind: provisional cards
            // streamed mid-turn are not a finished guide (#51).
            await this.opts.reviews.mutate(reviewId, (draft) => {
              const root = draft.pages.find((p) => p.id === "root");
              if (!root) return;
              root.cards = root.cards.filter((c) => beforeIds.has(c.id));
            }, "reader-error").catch(() => {});
          }
          throw err;
        } finally {
          try {
            await this.opts.runner.close(session);
          } catch {
            // ignore
          }
          // The reader session is closed: its MCP secret dies with it.
          // Per attempt, so a retry never reuses the dead turn's secret.
          this.opts.mcp.revokeSession(mcp.secret);
          }
        }
      },
    });
  }

  private async applyReaderCard(
    reviewId: string,
    index: number,
    title: string | null,
    blocks: Block[],
  ): Promise<void> {
    const snapshot = this.opts.reviews.getSnapshot(reviewId);
    if (!snapshot) return;
    const lookup = this.lookupWithAliases(snapshot);
    const validation = validateReply(blocks, lookup);
    const fixed = this.withValidation(reviewId, blocks, validation);
    const provisionalId = readerCardId(index, [], title);
    await this.opts.reviews.mutate(reviewId, (draft) => {
      let root = draft.pages.find((p) => p.id === "root");
      if (!root) {
        root = { id: "root", kind: "root", title: DEFAULT_GUIDE_TITLE, cards: [] };
        draft.pages.unshift(root);
      }
      const existing = root.cards.find((c) => c.id === provisionalId);
      if (existing) {
        existing.title = title;
        existing.blocks = fixed;
      } else {
        root.cards.push({
          id: provisionalId,
          pageId: "root",
          title,
          collapsed: false,
          revision: 1,
          blocks: fixed,
          undoStack: [],
        });
      }
      this.markFirstCard(draft);
    }, "reader-partial");
  }

  /**
   * Reader template text the reply answers (keys off
   * `requestedReaderFields`). Issue #393: the review's Guide persona
   * fork decides which fields the reply may carry.
   */
  private readerTemplateBody(reviewId: string): string {
    try {
      return this.libFor(reviewId).get("reader")?.body ?? "";
    } catch {
      return "";
    }
  }

  private async applyReaderResult(
    reviewId: string,
    cards: ParsedCard[],
    data: ReplyData | null,
    validation: ReturnType<typeof validateReply>,
  ): Promise<void> {
    const applied = readerApply(
      cards.map((c) => ({ title: c.title, blocks: c.blocks })),
      (data ?? null) as Record<string, unknown> | null,
      this.readerTemplateBody(reviewId),
    );
    // Issue #169: validate the reader's plotline hunk IDs like any other
    // ID before storing. Unknown IDs are dropped, a twice-claimed hunk
    // keeps its first plotline; hunks left out stay unassigned ("other").
    const knownPlotHunks = new Set<string>();
    for (const f of this.opts.reviews.getSnapshot(reviewId)?.files ?? []) {
      for (const h of f.hunks) knownPlotHunks.add(`h:${f.fileKey}:${h.contentHash}`);
    }
    const plotlines = normalizePlotlines(applied.plotlines, knownPlotHunks);
    const dropped = plotlines.dropped;
    if (dropped.unknown.length > 0 || dropped.duplicates.length > 0 || dropped.extraPlotlines > 0) {
      console.warn(
        `[reader] ${reviewId}: plotlines dropped ` +
          `${dropped.unknown.length} unknown hunk IDs` +
          (dropped.unknown.length > 0 ? ` (${dropped.unknown.slice(0, 5).join(", ")})` : "") +
          `, ${dropped.duplicates.length} duplicates, ${dropped.extraPlotlines} extra plotlines`,
      );
    }
    // Issue #252: validate the reader's glossary shape, then existence
    // like any other citation. Unknown grammar is dropped by
    // `normalizeGlossary`; unverified existence is repaired through the
    // normal citation repair turn (merged into `validation` above), and
    // repaired targets are stored canonical.
    const glossaryNormalized = normalizeGlossary(applied.glossary);
    const glossaryDropped = glossaryNormalized.dropped;
    if (
      glossaryDropped.empty > 0 ||
      glossaryDropped.invalidCitation > 0 ||
      glossaryDropped.duplicates > 0 ||
      glossaryDropped.extra > 0
    ) {
      console.warn(
        `[reader] ${reviewId}: glossary dropped ` +
          `${glossaryDropped.empty} empty, ${glossaryDropped.invalidCitation} invalid citations, ` +
          `${glossaryDropped.duplicates} duplicates, ${glossaryDropped.extra} extra`,
      );
    }
    await this.opts.reviews.mutate(reviewId, (draft) => {
      let root = draft.pages.find((p) => p.id === "root");
      if (!root) {
        root = { id: "root", kind: "root", title: DEFAULT_GUIDE_TITLE, cards: [] };
        draft.pages.unshift(root);
      }
      for (const c of applied.cards) {
        const fixed = this.withValidation(reviewId, c.blocks, validation);
        const existing = root.cards.find((x) => x.id === c.id);
        if (existing) {
          existing.title = c.title;
          existing.blocks = fixed;
          existing.revision += 1;
        } else {
          root.cards.push({
            id: c.id,
            pageId: "root",
            title: c.title,
            collapsed: false,
            revision: 1,
            blocks: fixed,
            undoStack: [],
          });
        }
      }
      const order = applied.cards.map((c) => c.id);
      // The final reply is authoritative: a streamed card it does not
      // contain (preamble, or a card the repair turn dropped) goes.
      root.cards = root.cards.filter((c) => order.includes(c.id) || !isDefaultReaderCardId(c.id));
      root.cards.sort((a, b) => {
        const ia = order.indexOf(a.id);
        const ib = order.indexOf(b.id);
        if (ia >= 0 && ib >= 0) return ia - ib;
        if (ia >= 0) return -1;
        if (ib >= 0) return 1;
        return 0;
      });
      for (const p of applied.pendingCards) {
        if (root.cards.some((c) => c.id === p.id)) continue;
        root.cards.push({
          id: p.id,
          pageId: "root",
          title: p.label,
          collapsed: false,
          revision: 1,
          blocks: [],
          undoStack: [],
          pending: { label: p.label, why: p.why },
        });
      }
      // Issue #169: store the validated plotlines; per-hunk assignment
      // rides `HunkState.plotline` (content-hash keyed, like summaries).
      // Issue #252: store the validated glossary (shared term list).
      const snapshotForGlossary = this.opts.reviews.getSnapshot(reviewId);
      const lookupForGlossary = snapshotForGlossary ? this.lookupWithAliases(snapshotForGlossary) : null;
      const byTarget = new Map(validation.tokens.map((t) => [t.target, t]));
      const resolveGlossary = snapshotForGlossary
        ? this.lookupWithAliases(snapshotForGlossary).resolveFileKey.bind(this.lookupWithAliases(snapshotForGlossary))
        : () => null;
      draft.glossary = glossaryNormalized.terms.map((t) => {
        const rep = lookupForGlossary && byTarget.get(t.citation);
        if (rep?.status === "repaired" && rep.repairedTo) {
          return { ...t, citation: canonicalizeTarget(rep.repairedTo, resolveGlossary) };
        }
        if (rep?.status === "unverified") return { ...t, citation: t.citation };
        return { ...t, citation: canonicalizeTarget(t.citation, resolveGlossary) };
      });
      draft.plotlines = plotlines.plotlines;
      for (const [hid, pid] of Object.entries(plotlines.assignment)) {
        const hash = hid.slice(hid.lastIndexOf(":") + 1);
        let state = draft.hunkStates.find((s) => s.contentHash === hash);
        if (!state) {
          state = { contentHash: hash, folded: false, reviewed: false };
          draft.hunkStates.push(state);
        }
        state.plotline = pid;
      }
      // Issue #351 step 2: the no-review-yet path — the reader wrote the
      // Changes-since-X section in this same run. Stored only when the run had a
      // commit baseline (a stray section without one is dropped, never
      // stored), with resolved feedback links like the update pass.
      const readerBaseline = draft.sinceBaseline;
      if (
        readerBaseline?.kind === "commit" &&
        applied.sinceSection &&
        applied.sinceSection.cards.length > 0
      ) {
        const normalized = normalizeAgentSinceCards({ cards: applied.sinceSection.cards });
        if (normalized && normalized.length > 0) {
          // Issue #411: bodyless model cards fail in the shared builder.
          const cards = buildSinceSectionCards(draft, normalized);
          if (cards.length > 0) {
            draft.sinceSection = {
              baseline: readerBaseline,
              headVersion: draft.review.currentVersion,
              headSha: draft.version.headSha,
              at: Date.now(),
              cards,
            };
          }
        }
      }
      // Issue #421: the guide describes this head — the new-commits
      // banner counts and explains from it. Stamped on every reader
      // landing (a Re-do writes a new review, so it follows one); no
      // other pass touches it.
      draft.guideHead = { version: draft.review.currentVersion, sha: draft.version.headSha };
      this.markFirstCard(draft);
      const seq = draft.logTail.reduce((m, e) => Math.max(m, e.seq), 0) + 1;
      draft.logTail.push({
        seq,
        kind: "new-card",
        payload: { summary: "reader published problem + central", unverified: validation.unverified },
        scope: { scope: "global" },
      });
    }, "reader-final");
    await this.persistPins(reviewId);
  }

  // -- after reader ---------------------------------------------------

  private async enqueueAfterReader(reviewId: string): Promise<Job[]> {
    const out: Job[] = [];
    this.setStage(reviewId, "base", "running");
    out.push(...(await this.enqueueCritic(reviewId)));
    // #123: the hunk pass starts in startReview now (at ingest), not here.
    // Issue #376: the ingest pass covers the top N hunks; now that the
    // reader landed, guide-cited hunks without summaries get priority
    // within the same budget N — only what hasn't started is
    // re-prioritised, never extra jobs beyond N.
    out.push(...(await this.enqueueCitedHunkPass(reviewId)));
    // #217 owner order: auto go-deeper runs after the hunk summaries
    // (enqueued at start) and the critic, before any other background
    // job. The queue is FIFO within the background band, so enqueue
    // order is the run order: critic, go-deeper, then plotline assign.
    out.push(...(await this.enqueueAutoGoDeeper(reviewId)));
    // Issue #169: on degraded reader rungs the follow-up assign step
    // places the hunks the reader never saw; otherwise left-outs stay
    // "other".
    out.push(...(await this.maybeEnqueuePlotlineAssign(reviewId)));
    return out;
  }

  private async enqueueCritic(reviewId: string): Promise<Job[]> {
    const snapshot = this.opts.reviews.getSnapshot(reviewId);
    if (!snapshot) return [];
    this.setStage(reviewId, "critic", "running");
    const settings = await this.effectiveSettings();
    // Issue #393: the critic resolves template, model and lens through
    // the review's Guide persona (the built-in keeps no lens on the
    // critic, exactly as before).
    const guide = this.guideOf(settings, snapshot);
    const forkGuide = guide.id !== GUIDE_PERSONA_ID;
    const lib = this.libFor(reviewId);
    const basePrompt = withGuideStyleForReview("critic", renderTemplate(lib.get("critic")!, {}), guide.lens, forkGuide);
    // #215: one critic job per review; its reply carries its findings (usually 1-3, all kept).
    const replay = isReplayRunner(this.opts.runner);
    const prompt = replay ? withReplayMark(basePrompt, { kind: "critic" }) : basePrompt;
    const job = this.opts.jobs.enqueue({
      reviewId,
      kind: "critic",
      ...roleFields(this.mainRoleFor(settings, snapshot)),
      priority: JOB_PRIORITY.background,
      dedupe: { anchor: "finding:critic", requestKind: "critic", baseVersion: `v${snapshot.version.n}` },
      run: async (ctx) => {
        let snapshotText = prompt;
        ctx.setPromptSnapshot(snapshotText);
        const base = await this.ensureBase(reviewId);
        void base;
        const forked = await this.forkFor(reviewId);
        ctx.setSessionId(forked.session.id);
        try {
          const { text, usage } = await collectTracked(this.opts.sessions, this.opts.runner, forked.session, prompt, ctx.signal, (d) =>
            ctx.reportText(d),
            (name, detail, extra) => ctx.reportTool(name, detail, extra),
          turnHooks(ctx));
          ctx.reportUsage(usage);
          await this.recordUsage(reviewId, usage);
          // Fused pre-heading narration hides the first finding boundary
          // the same way it hides the reader's problem card; normalize
          // deterministically (no-op when clean).
          const unfusedText = unfuseFirstHeading(text);
          // Issue #440: a broken or wrong-shaped trailing block gets ONE
          // repair turn in the same session (the #433 machinery: the repair
          // names the expected findings shape and the parse error, combined
          // with the citation half and #434's narration guard when they
          // also apply — still one turn per run in total). A still-broken
          // repair stores nothing and ends the job degraded (the guide
          // stands, the review is not failed) instead of erroring. A clean
          // trailer applies directly with no extra call.
          let first: ReturnType<Pipeline["parseAndValidate"]> | null = null;
          let broken: string | null = null;
          try {
            first = this.parseAndValidate(reviewId, unfusedText, []);
          } catch (err) {
            const detail = trailingShapeErrorOf(err);
            if (detail === null) throw err;
            broken = detail;
          }
          let finalCards: ParsedCard[];
          let finalData: ReplyData | null;
          let finalValidation: ReturnType<Pipeline["parseAndValidate"]>["validation"];
          let degradedReason: string | undefined;
          if (broken !== null) {
            // The first reply's usable text, validated without the dropped
            // block (no re-split: the body's own fences are content, never
            // a trailer).
            const kept = this.validateBody(reviewId, splitReply(unfusedText).body, null, []);
            const narrated = hasLeadingNarration(kept.body);
            const shapePart = trailingRepairPrompt(broken, "critic");
            const citationPart = kept.validation.needsRepairTurn
              ? citationRepairRequest(kept.validation)
              : "";
            const narrationPart = narrated ? narrationRepairRequest() : "";
            const repairPrompt = withReplayMark(
              `${shapePart}${citationPart !== "" ? `\n\n${citationPart}` : ""}${narrationPart !== "" ? `\n\n${narrationPart}` : ""}`,
              replay ? { kind: "critic" } : undefined,
            );
            snapshotText = appendPromptSnapshot(ctx, snapshotText, "repair turn", repairPrompt);
            const repair = await timedTurn(ctx, "repair", () =>
              collectTracked(this.opts.sessions, this.opts.runner, forked.session, repairPrompt, ctx.signal, (d) =>
                ctx.reportText(d),
                (name, detail, extra) => ctx.reportTool(name, detail, extra),
              turnHooks(ctx)),
            );
            usage.inputTokens += repair.usage.inputTokens;
            usage.cachedReadTokens += repair.usage.cachedReadTokens;
            usage.cachedWriteTokens += repair.usage.cachedWriteTokens;
            usage.outputTokens += repair.usage.outputTokens;
            ctx.reportUsage(repair.usage);
            await this.recordUsage(reviewId, repair.usage);
            let repaired: ReturnType<Pipeline["parseAndValidate"]> | null = null;
            try {
              repaired = this.parseAndValidate(reviewId, repair.text, []);
            } catch (repairErr) {
              // A still-wrong-shaped repair degrades; any other failure
              // still throws.
              if (trailingShapeErrorOf(repairErr) === null) throw repairErr;
            }
            if (repaired && repaired.cards.flatMap((c) => c.blocks).length > 0) {
              finalCards = repaired.cards;
              finalData = repaired.data;
              finalValidation = repaired.validation;
            } else {
              // Still-broken (or empty) repair: no findings were produced.
              // Store nothing — the guide stands — and end degraded.
              finalCards = [];
              finalData = null;
              finalValidation = kept.validation;
              degradedReason = trailingDegradedReason("critic", "no findings were stored");
            }
          } else {
            finalCards = first!.cards;
            finalData = first!.data;
            finalValidation = first!.validation;
          }
          if (degradedReason !== undefined) {
            ctx.setDegradedReason(degradedReason);
          }
          const appliedList = criticApplyAll(
            finalCards.map((c) => ({ title: c.title, blocks: c.blocks })),
            (finalData ?? null) as Record<string, unknown> | null,
            "f-critic",
          );
          await this.opts.reviews.mutate(reviewId, (draft) => {
            for (const applied of appliedList) {
              if (draft.pages.some((p) => p.id === applied.pageId)) continue;
              const fixedCards = applied.cards.map((c) => ({ ...c, blocks: this.withValidation(reviewId, c.blocks, finalValidation) }));
              draft.pages.push({
                id: applied.pageId,
                kind: "finding",
                title: applied.title,
                parent: "root",
                confidence: applied.confidence,
                summary: applied.summary,
                cards: fixedCards.map((c) => ({
                  id: c.id,
                  pageId: applied.pageId,
                  title: c.title,
                  collapsed: false,
                  revision: 1,
                  blocks: c.blocks,
                  undoStack: [],
                })),
              });
              if (applied.suggestedComment) {
                const parsed = parseId(applied.suggestedComment.diff);
                if (parsed?.kind === "diff") {
                  const before = this.opts.reviews.getSnapshot(reviewId);
                  const aliases = aliasesForReview(
                    before ?? (draft as unknown as ReviewSnapshot),
                    this.opts.fixturesDir,
                  );
                  const fileKey = aliases[parsed.fileKey] ?? parsed.fileKey;
                  let quote = "";
                  for (const f of draft.files) {
                    if (f.fileKey !== fileKey) continue;
                    for (const h of f.hunks) {
                      for (const row of h.lines) {
                        if (row.newLine === parsed.start) quote = row.text;
                      }
                    }
                  }
                  try {
                    const thread = createSuggestedCommentInDraft(
                      draft,
                      before ?? (draft as unknown as ReviewSnapshot),
                      {
                        anchor: { where: "diff-line", fileKey, line: parsed.start },
                        quote,
                        suggestionText: applied.suggestedComment.text,
                      },
                    );
                    const page = draft.pages.find((p) => p.id === applied.pageId);
                    const last = page?.cards[page.cards.length - 1];
                    if (last) {
                      const range =
                        parsed.start === parsed.end ? `${parsed.start}` : `${parsed.start}-${parsed.end}`;
                      const diffRef = `diff:${fileKey}:${range}`;
                      last.blocks.push({
                        type: "comment-link",
                        id: "b-comment",
                        diffRef,
                        threadId: thread.id,
                        citations: [{ target: diffRef }],
                      });
                    }
                  } catch {
                    // Unknown file/line: keep the finding, skip the draft.
                  }
                }
              }
              const seq = draft.logTail.reduce((m, e) => Math.max(m, e.seq), 0) + 1;
              draft.logTail.push({
                seq,
                kind: "new-finding",
                payload: { summary: `${applied.title}\n\n${applied.summary}`, unverified: finalValidation.unverified },
                scope: { scope: "global" },
              });
            }
          }, "critic-fill");
          await this.finishBookkeeping(reviewId, () => this.ingestTurn(reviewId, { sessionId: forked.session.id, data: finalData }));
          this.warmBase(reviewId);
          this.maybeMarkStageDone(reviewId, "critic", 1);
        } catch (err) {
          await this.reportPartialUsage(ctx, reviewId, err);
          this.setStage(reviewId, "critic", "error", (err as Error).message);
          throw err;
        }
      },
    });
    return [job];
  }

  /**
   * Issue #209: start a session inside the job's "session start" turn and
   * attribute the runner's session-start (warm-up) usage to that turn —
   * separately from the first real turn. The figures are exact
   * adapter-reported counts, not computed. Job and review totals still sum
   * both turns, so per-job figures are unchanged; only which turn shows
   * them. Runners that report no session-start usage (fakes, Codex,
   * non-empty system prompts) leave the turn without token counts, as
   * before.
   */
  private async startSessionForJob(
    ctx: {
      beginTurn(label: string): void;
      endTurn(): void;
      reportUsage(usage: TokenUsage): void;
      reportTurnUsage(usage: TokenUsage): void;
    },
    reviewId: string,
    opts: Parameters<AgentRunner["start"]>[0],
  ): Promise<Session> {
    ctx.beginTurn("session start");
    try {
      const session = await this.opts.runner.start(opts);
      const warm = this.opts.runner.takeSessionStartUsage?.(session.id);
      if (warm !== undefined) {
        const usage: TokenUsage = {
          inputTokens: warm.inputTokens,
          cachedReadTokens: warm.cachedReadTokens,
          cachedWriteTokens: warm.cachedWriteTokens,
          outputTokens: warm.outputTokens,
        };
        ctx.reportTurnUsage(usage);
        ctx.reportUsage(usage);
        await this.recordUsage(reviewId, usage);
      }
      return session;
    } finally {
      ctx.endTurn();
    }
  }

  /**
   * Issue #376: build the automatic-summary selection input in diff
   * order (file order, then hunk index). Hidden is evaluated at the
   * review's current hide level with the stored scores; files carry
   * their ingest-time category (`generated` never auto-summarises).
   */
  private hunkSummaryCandidates(
    snapshot: ReviewSnapshot,
    liveHashes: ReadonlySet<string>,
  ): HunkSummaryCandidate[] {
    const level = snapshot.viewPrefs?.hideLevel ?? DEFAULT_HIDE_LEVEL;
    const states = new Map(snapshot.hunkStates.map((s) => [s.contentHash, s]));
    const out: HunkSummaryCandidate[] = [];
    let order = 0;
    for (const file of snapshot.files) {
      for (const hunk of file.hunks) {
        const state = states.get(hunk.contentHash);
        out.push({
          contentHash: hunk.contentHash,
          category: file.category,
          hidden: shouldHideAtLevel(
            { hiddenReason: hunk.hiddenReason, score: state?.score, added: hunk.added, removed: hunk.removed },
            level,
          ),
          hasSummary: state?.summary !== undefined,
          hasLiveJob: liveHashes.has(hunk.contentHash),
          order: order++,
        });
      }
    }
    return out;
  }

  /** Content hashes with a live summary job (hunk-pass or on-demand). */
  private liveSummaryHashes(reviewId: string): Set<string> {
    const hashes = new Set<string>();
    for (const job of this.opts.jobs.listByReview(reviewId)) {
      if (job.kind !== "hunk-pass" && job.kind !== "summarize") continue;
      if (job.state !== "queued" && job.state !== "running" && job.state !== "backing-off") continue;
      const anchor = job.dedupeKey?.split("|", 1)[0] ?? "";
      if (anchor.startsWith("hunk:")) hashes.add(anchor.slice("hunk:".length));
    }
    return hashes;
  }

  /**
   * Issue #376: automatic summaries already spent for this review
   * version (non-cancelled hunk-pass jobs carry the version in their
   * dedupe key). A new version gets a fresh N (owner decision):
   * unchanged hunks carry over with summaries, so only new hunks cost
   * budget.
   */
  private autoSummaryBudgetUsed(reviewId: string, versionN: number): number {
    const base = `v${versionN}`;
    let used = 0;
    for (const job of this.opts.jobs.listReviewStates(reviewId)) {
      if (job.kind !== "hunk-pass" || job.state === "cancelled") continue;
      if ((job.dedupeKey?.split("|") ?? [])[3] === base) used++;
    }
    return used;
  }

  private enqueueHunkSummaryBatch(
    reviewId: string,
    snapshot: ReviewSnapshot,
    targets: string[],
    settings: Awaited<ReturnType<Pipeline["effectiveSettings"]>>,
    hunkPassAccess: AccessMode,
  ): Job[] {
    if (targets.length === 0) {
      this.setStage(reviewId, "hunk-pass", "done");
      return [];
    }
    this.setStage(reviewId, "hunk-pass", "running");
    this.hunkPassCompleted.set(reviewId, 0);
    const byHash = new Map<string, { file: ReviewSnapshot["files"][number]; hunk: ReviewSnapshot["files"][number]["hunks"][number] }>();
    for (const file of snapshot.files) {
      for (const hunk of file.hunks) byHash.set(hunk.contentHash, { file, hunk });
    }
    const jobs: Job[] = [];
    for (const hash of targets) {
      const found = byHash.get(hash);
      if (!found) continue;
      jobs.push(
        this.enqueueOneHunkPass(reviewId, snapshot, found.file, found.hunk, settings, targets.length, hunkPassAccess),
      );
    }
    return jobs;
  }

  private async enqueueHunkPass(reviewId: string): Promise<Job[]> {
    const snapshot = this.opts.reviews.getSnapshot(reviewId);
    if (!snapshot) return [];
    this.setStage(reviewId, "hunk-pass", "running");
    const settings = await this.effectiveSettings();
    // Issue #376: at ingest, summarise at most N hunks (the
    // `hunkSummaryLimit` setting, default 50), picked source first —
    // never generated files, never hidden hunks. At ingest no guide
    // exists yet, so the cited set is empty. Resume re-runs this same
    // branch; hunks with summaries or live jobs are skipped, never
    // re-enqueued.
    const targets = selectHunkSummaryTargets(
      this.hunkSummaryCandidates(snapshot, this.liveSummaryHashes(reviewId)),
      { limit: settings.hunkSummaryLimit },
    );
    return this.enqueueHunkSummaryBatch(
      reviewId,
      snapshot,
      targets,
      settings,
      postureFor(settings, "hunk-pass"),
    );
  }

  /**
   * Issue #376: after the reader lands, guide-cited hunks without
   * summaries get priority within the same budget N. No extra jobs
   * beyond N: cited hunks still queued run ahead of the background
   * band, and only the unspent budget enqueues more. Hidden hunks are
   * never auto-summarised, cited or not.
   */
  private async enqueueCitedHunkPass(reviewId: string): Promise<Job[]> {
    const snapshot = this.opts.reviews.getSnapshot(reviewId);
    if (!snapshot) return [];
    const settings = await this.effectiveSettings();
    const candidates = this.hunkSummaryCandidates(snapshot, this.liveSummaryHashes(reviewId));
    const cited = new Set(
      candidates.map((c) => c.contentHash).filter((hash) => this.isCitedByGuide(reviewId, hash)),
    );
    if (cited.size === 0) return [];
    const raiseQueuedCited = (hashes: ReadonlySet<string>): void => {
      for (const job of this.opts.jobs.listReviewStates(reviewId)) {
        if (job.kind !== "hunk-pass" || job.state !== "queued") continue;
        const anchor = job.dedupeKey?.split("|", 1)[0] ?? "";
        if (anchor.startsWith("hunk:") && hashes.has(anchor.slice("hunk:".length))) {
          this.opts.jobs.setPriority(job.id, JOB_PRIORITY.visible);
        }
      }
    };
    // Re-prioritise only what hasn't started: queued cited jobs run
    // ahead of the background band (still behind explicit requests).
    raiseQueuedCited(cited);
    const remaining = settings.hunkSummaryLimit - this.autoSummaryBudgetUsed(reviewId, snapshot.version.n);
    if (remaining <= 0) return [];
    const targets = selectHunkSummaryTargets(candidates, { limit: remaining, cited }).filter((h) =>
      cited.has(h),
    );
    const jobs = this.enqueueHunkSummaryBatch(
      reviewId,
      snapshot,
      targets,
      settings,
      postureFor(settings, "hunk-pass"),
    );
    raiseQueuedCited(new Set(targets));
    return jobs;
  }

  /**
   * Issue #376: on-demand "Summarize more" — queue the next N hunks
   * lacking summaries, in the same order as the automatic pass. Same
   * eligibility (hidden and generated excluded, live jobs skipped). An
   * explicit user request, so it draws on no auto budget.
   */
  async summarizeMore(reviewId: string): Promise<Job[]> {
    const snapshot = this.opts.reviews.getSnapshot(reviewId);
    if (!snapshot) throw new Error(`unknown review ${reviewId}`);
    const settings = await this.effectiveSettings();
    const targets = selectHunkSummaryTargets(
      this.hunkSummaryCandidates(snapshot, this.liveSummaryHashes(reviewId)),
      { limit: settings.hunkSummaryLimit },
    );
    return this.enqueueHunkSummaryBatch(
      reviewId,
      snapshot,
      targets,
      settings,
      postureFor(settings, "hunk-pass"),
    );
  }

  private enqueueOneHunkPass(
    reviewId: string,
    snapshot: ReviewSnapshot,
    file: ReviewSnapshot["files"][number],
    hunk: ReviewSnapshot["files"][number]["hunks"][number],
    settings: Awaited<ReturnType<Pipeline["effectiveSettings"]>>,
    expectedJobs: number,
    access: AccessMode,
  ): Job {
    // Issue #393: the hunk pass resolves template, model and lens
    // through the review's Guide persona.
    const guide = this.guideOf(settings, snapshot);
    const forkGuide = guide.id !== GUIDE_PERSONA_ID;
    const role = this.hunkRoleFor(settings, snapshot);
    const hunkText = this.formatHunkForPrompt(snapshot, file.fileKey, hunk.contentHash);
    const cited = this.isCitedByGuide(reviewId, hunk.contentHash);
    const body = cited ? `${hunkText}\n\nCITED-BY-GUIDE` : hunkText;
    const replayKey = this.replayKeyForHunk(snapshot, file.fileKey, hunk.contentHash);
    // Issue #417: hunk prompts always carry the marker under replay —
    // kind-only when no alias key exists (scratch repos). Without it the
    // kind guess reads "to a reader" in the template and serves the
    // reader recording as the summary.
    // Issue #468: hunk turns run on fresh sessions with an empty
    // system prompt, so the review's Guide persona Focus rides at the
    // end of the turn prompt instead (empty: unchanged).
    const prompt = withGuideFocus(
      withGuideStyleForReview(
        "hunk_pass",
        withReplayMark(
          this.renderFor(reviewId, "hunk_pass", { hunk: body, path: file.path, plotline: this.plotlineForHunk(snapshot, hunk.contentHash), glossary: this.glossaryForPrompt(snapshot) }),
          isReplayRunner(this.opts.runner) ? { kind: "hunk", key: replayKey ?? undefined } : undefined,
        ),
        guide.lens,
        forkGuide,
      ),
      guide.focus,
    );
    return this.opts.jobs.enqueue({
      reviewId,
      kind: "hunk-pass",
      ...roleFields(role),
      priority: JOB_PRIORITY.background,
      dedupe: { anchor: `hunk:${hunk.contentHash}`, requestKind: "hunk-pass", baseVersion: `v${snapshot.version.n}` },
      accessMode: access,
      run: async (ctx) => {
        ctx.setPromptSnapshot(prompt);
        // Issue #210 (#194): time the fresh-session start separately from
        // the summary turn, so the Debug page can split setup from model
        // time. For Claude the start includes the shared-cache warm-up
        // turn, which runs inside `runner.start`; its usage lands on this
        // turn (see startSessionForJob), not on the summary turn.
        const session = await this.startSessionForJob(ctx, reviewId, {
          ...roleFields(role),
          cwd: this.worktreeOf(reviewId),
          systemPrompt: "",
          readOnly: access !== "full",
          mcpServers: [],
        });
        ctx.setSessionId(session.id);
        try {
          const { text, usage } = await timedTurn(ctx, "first", () =>
            collectTracked(this.opts.sessions, this.opts.runner, session, prompt, ctx.signal, (d) =>
              ctx.reportText(d),
              (name, detail, extra) => ctx.reportTool(name, detail, extra),
            turnHooks(ctx)),
          );
          ctx.reportUsage(usage);
          await this.recordUsage(reviewId, usage);
          const { data } = this.parseAndValidate(reviewId, text);
          await this.applyHunkSummary(reviewId, hunk.contentHash, parseHunkReply(text, data));
          this.markHunkPassComplete(reviewId, expectedJobs);
        } catch (err) {
          await this.reportPartialUsage(ctx, reviewId, err);
          this.setStage(reviewId, "hunk-pass", "error", (err as Error).message);
          throw err;
        } finally {
          try {
            await this.opts.runner.close(session);
          } catch {
            // ignore
          }
        }
      },
    });
  }

  /**
   * Record one hunk-pass job's success; mark the stage done once every job
   * of the last fan-out completed. Never overwrites an error set by a
   * failed sibling (resume retries it).
   */
  private markHunkPassComplete(reviewId: string, expectedJobs: number): void {
    try {
      const completed = (this.hunkPassCompleted.get(reviewId) ?? 0) + 1;
      this.hunkPassCompleted.set(reviewId, completed);
      if (completed < expectedJobs) return;
      const errored = this.opts.jobs
        .listReviewStates(reviewId)
        .some((j) => j.kind === "hunk-pass" && j.state === "error");
      if (!errored) this.setStage(reviewId, "hunk-pass", "done");
    } catch {
      // ignore
    }
  }

  /**
   * Issue #169 large-PR fallback (#107): the reader names plotlines and
   * assigns the hunks it saw, by hunk ID in one go. On degraded rungs it
   * never saw every ID (uninteresting files collapse to one line, then
   * files-only/counts-only drop hunk rows), so one small-model step
   * assigns the hunks whose IDs stayed invisible. Hunks the reader saw
   * and left out stay "other" by choice; past `PLOTLINE_ASSIGN_CAP`
   * invisible hunks the rest also stay "other" — classifying thousands
   * of hunks would cost a second hunk pass, exactly what the fan-out
   * limit refuses to pay. At most one attempt per review version (a
   * finished job is never re-enqueued; an errored one retries through
   * resume).
   */
  private async maybeEnqueuePlotlineAssign(reviewId: string): Promise<Job[]> {
    const snapshot = this.opts.reviews.getSnapshot(reviewId);
    if (!snapshot) return [];
    const plotlines = snapshot.plotlines ?? [];
    if (plotlines.length === 0) return [];
    const attempted = this.opts.jobs
      .listReviewStates(reviewId)
      .some(
        (j) =>
          j.kind === "plotline-assign" &&
          (j.state === "queued" || j.state === "running" || j.state === "backing-off" || j.state === "done"),
      );
    if (attempted) return [];
    const assigned = new Set(
      snapshot.hunkStates.filter((s) => s.plotline !== undefined).map((s) => s.contentHash),
    );
    const settings = await this.effectiveSettings();
    // The ladder is deterministic: rebuild it to learn exactly which hunk
    // IDs the reader saw (inlined + summarized). Anything assigned or
    // visible stays out of the follow-up.
    const promptSnap = toPromptSnapshot(snapshot, { model: this.mainRoleFor(settings, snapshot).model });
    const ladder = buildLadder(promptSnap, { inlineBudgetTokens: settings.inlineBudgetTokens, baseCapTokens: settings.promptSizeLimitTokens });
    const seen = new Set([...ladder.inlinedHunkIds, ...ladder.summarizedHunkIds]);
    const unassigned = snapshot.files.flatMap((f) =>
      f.hunks
        .filter((h) => !assigned.has(h.contentHash) && !seen.has(`h:${f.fileKey}:${h.contentHash}`))
        .map((h) => ({ file: f, hunk: h })),
    );
    if (unassigned.length === 0) return [];
    if (unassigned.length > PLOTLINE_ASSIGN_CAP) {
      console.warn(
        `[reader] ${reviewId}: ${unassigned.length} hunks left out of plotlines past the assign cap (${PLOTLINE_ASSIGN_CAP}); leaving them in "other"`,
      );
      return [];
    }
    const plotlineList = plotlines
      .map(
        (p) =>
          `- ${p.id}: ${p.name}${p.description ? ` — ${p.description}` : ""}${p.buildsOn ? ` (builds on ${p.buildsOn})` : ""}`,
      )
      .join("\n");
    const hunkList = unassigned
      .map(({ file, hunk }) => {
        const summary = snapshot.hunkStates.find((s) => s.contentHash === hunk.contentHash)?.summary;
        return `- h:${file.fileKey}:${hunk.contentHash} ${file.path}: ${summary ?? hunk.header}`;
      })
      .join("\n");
    // Issue #193: commit evidence for closest-fit (subject + its hunks).
    const commitList =
      (snapshot.commits ?? []).length > 0
        ? (snapshot.commits ?? [])
            .map(
              (c) =>
                `- \`${c.sha.slice(0, 7)}\` ${c.subject.replace(/\s+/g, " ").trim()}${c.hunks.length > 0 ? ` — hunks: ${c.hunks.join(", ")}` : ""}`,
            )
            .join("\n")
        : "(no commit list)";
    const prompt = this.renderFor(reviewId, "plotline_assign", { plotlines: plotlineList, hunks: hunkList, commits: commitList });
    const job = this.opts.jobs.enqueue({
      reviewId,
      kind: "plotline-assign",
      provider: settings.small.provider,
      model: settings.small.model,
      effort: settings.small.effort,
      accessMode: postureFor(settings, "plotline-assign"),
      priority: JOB_PRIORITY.background,
      dedupe: { anchor: "plotlines", requestKind: "plotline-assign", baseVersion: `v${snapshot.version.n}` },
      run: async (ctx) => {
        ctx.setPromptSnapshot(prompt);
        const session = await this.opts.runner.start({
          provider: settings.small.provider,
          model: settings.small.model,
          effort: settings.small.effort,
          cwd: this.worktreeOf(reviewId),
          systemPrompt: "",
          readOnly: postureFor(settings, "plotline-assign") !== "full",
          mcpServers: [],
        });
        ctx.setSessionId(session.id);
        try {
          const { text, usage } = await collectTracked(this.opts.sessions, this.opts.runner, session, prompt, ctx.signal, (d) =>
            ctx.reportText(d), undefined, turnHooks(ctx));
          ctx.reportUsage(usage);
          await this.recordUsage(reviewId, usage);
          // Malformed trailing JSON fails the job (visible on Debug);
          // a missing block or zero usable assignments keeps "other".
          const { data } = this.parseAndValidate(reviewId, text);
          const raw = (data as Record<string, unknown> | null)?.["assignments"];
          const live = this.opts.reviews.getSnapshot(reviewId);
          if (typeof raw !== "object" || raw === null || Array.isArray(raw) || !live) return;
          const ids = new Set(plotlines.map((p) => p.id));
          const known = new Set<string>();
          for (const f of live.files) for (const h of f.hunks) known.add(`h:${f.fileKey}:${h.contentHash}`);
          const taken = new Set(
            live.hunkStates.filter((s) => s.plotline !== undefined).map((s) => s.contentHash),
          );
          let applied = 0;
          let dropped = 0;
          await this.opts.reviews.mutate(reviewId, (draft) => {
            for (const [hid, pid] of Object.entries(raw as Record<string, unknown>)) {
              const parsed = parseId(hid);
              if (parsed?.kind !== "h") {
                dropped += 1;
                continue;
              }
              const canonical = `h:${parsed.fileKey}:${parsed.contentHash}`;
              if (!known.has(canonical) || typeof pid !== "string" || !ids.has(pid)) {
                dropped += 1;
                continue;
              }
              if (taken.has(parsed.contentHash)) {
                dropped += 1;
                continue;
              }
              taken.add(parsed.contentHash);
              let state = draft.hunkStates.find((s) => s.contentHash === parsed.contentHash);
              if (!state) {
                state = { contentHash: parsed.contentHash, folded: false, reviewed: false };
                draft.hunkStates.push(state);
              }
              state.plotline = pid;
              applied += 1;
            }
          }, "plotlines");
          if (dropped > 0) {
            console.warn(`[reader] ${reviewId}: plotline assign step applied ${applied}, dropped ${dropped}`);
          }
        } finally {
          try {
            await this.opts.runner.close(session);
          } catch {
            // ignore
          }
        }
      },
    });
    return [job];
  }

  private async enqueueAutoGoDeeper(reviewId: string): Promise<Job[]> {
    const snapshot = this.opts.reviews.getSnapshot(reviewId);
    if (!snapshot) return [];
    const effective = await this.effectiveSettings();
    if (!effective.autoGoDeeper) return [];
    const root = snapshot.pages.find((p) => p.id === "root");
    const pending = root?.cards.filter((c) => c.pending) ?? [];
    return pending.map((card) =>
      this.opts.jobs.enqueue({
        reviewId,
        kind: "go-deeper",
        ...roleFields(guidePick(effective)),
        priority: JOB_PRIORITY.background,
        dedupe: { anchor: `go-deeper:${card.id}`, requestKind: "go-deeper", baseVersion: `v${snapshot.version.n}` },
        cardId: card.id,
        run: async (ctx) => {
          await this.fillGoDeeper(reviewId, card.id, ctx.signal, (d) => ctx.reportText(d), ctx, { collapseWhenFilled: true });
        },
      }),
    );
  }

  async fillGoDeeper(
    reviewId: string,
    cardId: string,
    signal: AbortSignal | undefined,
    onText: (delta: string) => void,
    ctx?: {
      setPromptSnapshot: (s: string) => void;
      setSessionId: (s: string) => void;
      reportUsage: (u: TokenUsage) => void;
      reportTool?: ToolCallback;
      setTurnPrompt?: (text: string) => void;
      reportTurnUsage?: (usage: TokenUsage, raw?: unknown) => void;
      setDegradedReason?: (reason: string) => void;
    },
    opts?: { collapseWhenFilled?: boolean },
  ): Promise<void> {
    const snapshot = this.opts.reviews.getSnapshot(reviewId);
    if (!snapshot) throw new Error(`unknown review ${reviewId}`);
    const root = snapshot.pages.find((p) => p.id === "root");
    const card = root?.cards.find((c) => c.id === cardId);
    if (!card?.pending) throw new Error(`no pending card ${cardId}`);
    const direction = `${card.pending.label}\n${card.pending.why}`;
    // Issue #379: card fills are main writing turns — they carry the
    // Guide's lens up front (empty: unchanged). `fillGoDeeper` renders
    // outside `runInFork`, so it prefixes through the same helper.
    // Issue #393: the review's Guide persona supplies template + lens.
    const settings = await this.effectiveSettings();
    const guide = this.guideOf(settings, snapshot);
    const prompt = withGuideStyleForReview(
      "go_deeper",
      withReplayMark(
        this.renderFor(reviewId, "go_deeper", { direction, glossary: this.glossaryForPrompt(snapshot) }),
        isReplayRunner(this.opts.runner) ? { kind: "go-deeper", key: cardId.replace(/^g-/, "") } : undefined,
      ),
      guide.lens,
      guide.id !== GUIDE_PERSONA_ID,
    );
    ctx?.setPromptSnapshot(prompt);
    const base = await this.ensureBase(reviewId);
    void base;
    const forked = await this.forkFor(reviewId);
    ctx?.setSessionId(forked.session.id);
    const { text, usage } = await collectTracked(this.opts.sessions, this.opts.runner, forked.session, prompt, signal, onText, (name, detail, extra) =>
      ctx?.reportTool?.(name, detail, extra),
    turnHooks(ctx));
    // Issues #433/#434: a wrong-shaped trailing block (an array where
    // an object is required, an unparseable block) and/or a leading
    // process-narration paragraph take ONE combined repair turn on the
    // fill's own session, naming each problem — never two. A still-bad
    // trailer keeps the usable text and degrades — never aborts the fill;
    // a still-narrating reply strips the paragraph and keeps the rest.
    const labelEcho = [card.pending.label];
    let finalCards: ParsedCard[];
    let finalData: ReplyData | null;
    let finalValidation: ReturnType<typeof validateReply>;
    let shapeBroken: string | null = null;
    let keepParsed: ReturnType<Pipeline["parseAndValidate"]>;
    try {
      // Issue #50: match the placeholder label (the card's future title).
      const first = this.parseAndValidate(reviewId, text, labelEcho);
      finalCards = first.cards;
      finalData = first.data;
      finalValidation = first.validation;
      keepParsed = first;
    } catch (err) {
      const broken = trailingShapeErrorOf(err);
      if (broken === null) throw err;
      shapeBroken = broken;
      // The usable text, validated without the dropped block (no
      // re-split: the body's own fences are content, never a trailer).
      keepParsed = this.validateBody(reviewId, splitReply(text).body, null, labelEcho);
      finalCards = keepParsed.cards;
      finalData = keepParsed.data;
      finalValidation = keepParsed.validation;
    }
    ctx?.reportUsage(usage);
    await this.recordUsage(reviewId, usage);
    const narrated = hasLeadingNarration(keepParsed.body);
    if (shapeBroken !== null || narrated) {
      const shapePart = shapeBroken !== null ? trailingRepairPrompt(shapeBroken, "go_deeper") : "";
      const narrationPart = `${narrationRepairRequest()} Write the finished "${card.pending.label}" card.`;
      const repairPrompt = withReplayMark(
        shapeBroken !== null
          ? `${shapePart}${narrated ? `\n\n${narrationPart}` : ""}`
          : narrationPart,
        isReplayRunner(this.opts.runner)
          ? { kind: "go-deeper", key: cardId.replace(/^g-/, "") }
          : undefined,
      );
      ctx?.setPromptSnapshot(`${prompt}\n\n--- repair turn ---\n${repairPrompt}`);
      const repair = await collectTracked(this.opts.sessions, this.opts.runner, forked.session, repairPrompt, signal, onText, (name, detail, extra) =>
        ctx?.reportTool?.(name, detail, extra),
      turnHooks(ctx));
      usage.inputTokens += repair.usage.inputTokens;
      usage.cachedReadTokens += repair.usage.cachedReadTokens;
      usage.cachedWriteTokens += repair.usage.cachedWriteTokens;
      usage.outputTokens += repair.usage.outputTokens;
      ctx?.reportUsage(repair.usage);
      await this.recordUsage(reviewId, repair.usage);
      let repaired: typeof keepParsed | null = null;
      try {
        repaired = this.parseAndValidate(reviewId, repair.text, labelEcho);
      } catch (repairErr) {
        if (trailingShapeErrorOf(repairErr) === null) throw repairErr;
      }
      if (repaired && repaired.cards.flatMap((c) => c.blocks).length > 0) {
        finalCards = repaired.cards;
        finalData = repaired.data;
        finalValidation = repaired.validation;
        if (hasLeadingNarration(repaired.body)) {
          const stripped = stripLeadingNarration(repair.text);
          if (stripped !== repair.text) {
            try {
              const third = this.parseAndValidate(reviewId, stripped, labelEcho);
              finalCards = third.cards;
              finalData = third.data;
              finalValidation = third.validation;
            } catch {
              // keep the repair as written
            }
          }
        }
      } else {
        // Still-bad or empty repair: keep the usable text (strip its
        // narration when it narrates — the strip applies to whichever
        // body is kept). Only a still-bad trailer degrades; narration
        // alone never does.
        finalCards = keepParsed.cards;
        finalData = keepParsed.data;
        finalValidation = keepParsed.validation;
        if (narrated) {
          const kept = await this.stripKeptNarration(keepParsed.body, (t) =>
            this.validateBody(reviewId, t, null, labelEcho),
          );
          if (kept) {
            finalCards = kept.parsed.cards;
            finalData = kept.parsed.data;
            finalValidation = kept.parsed.validation;
          }
        }
        if (shapeBroken !== null && keepParsed.cards.flatMap((c) => c.blocks).length > 0) {
          ctx?.setDegradedReason?.(
            trailingDegradedReason("go-deeper", "the card keeps its placeholder title"),
          );
        }
      }
    }
    // Issue #435: as in the concept fill — strip link syntax from the
    // agent-written title, renumber duplicates from multi-`##` replies.
    const blocks = this.withValidation(reviewId, flattenCardBlocks(finalCards), finalValidation);
    // Inline diagrams go through finalize + one repair turn on the fill's
    // own session (#130), so stored blocks carry a real status.
    const stored = await this.finalizeInlineBlocks(
      reviewId,
      forked.session,
      signal,
      direction,
      blocks,
      (u) => ctx?.reportUsage(u),
      reportToolFrom(ctx),
      turnHooks(ctx),
    );
    const title =
      (typeof finalData?.["title"] === "string" ? cleanCardTitle(finalData["title"]) : null) ??
      card.pending.label;
    await this.opts.reviews.mutate(reviewId, (draft) => {
      const r = draft.pages.find((p) => p.id === "root");
      const c = r?.cards.find((x) => x.id === cardId);
      if (!c) return;
      c.title = title;
      c.blocks = stored;
      // #217: a card written automatically (not by a Generate click)
      // stays collapsed — title and why-line, as the placeholder
      // looked — until the reader opens it; opening is the ordinary
      // expand, so the written content shows with no new job.
      if (opts?.collapseWhenFilled) {
        c.collapsed = true;
        if (c.pending?.why) c.why = c.pending.why;
      }
      delete c.pending;
      c.revision += 1;
      const seq = draft.logTail.reduce((m, e) => Math.max(m, e.seq), 0) + 1;
      draft.logTail.push({
        seq,
        kind: "new-card",
        payload: { summary: `go-deeper ${cardId}`, unverified: finalValidation.unverified },
        scope: { scope: "global" },
      });
      // On-demand stage bookkeeping: once the last placeholder is filled,
      // the go-deeper stage is done (readiness ignores a pending go-deeper,
      // but the stored stage should still settle).
      if (r && !r.cards.some((x) => x.pending)) {
        if (!draft.pipeline) {
          draft.pipeline = {
            stages: { reader: "pending", base: "pending", critic: "pending", "hunk-pass": "pending", "go-deeper": "pending" },
          };
        }
        (draft.pipeline.stages as Record<string, string>)["go-deeper"] = "done";
      }
    }, "go-deeper-fill");
    // #122: the fill is applied above; bookkeeping joins the chain.
    await this.finishBookkeeping(reviewId, () => this.ingestTurn(reviewId, { sessionId: forked.session.id, cardId, data: finalData }));
    // #122: the fill changed the guide — rebuild the base ahead.
    this.warmBase(reviewId);
  }

  // -- helpers --------------------------------------------------------

  /**
   * Issue #198: the hunk's plotline name and purpose for the hunk-pass
   * prompt, when the reader has assigned one; a plain "none yet" line
   * otherwise (the ingest-time pass runs before the reader).
   */
  private plotlineForHunk(snapshot: ReviewSnapshot, contentHash: string): string {
    const id = snapshot.hunkStates.find((s) => s.contentHash === contentHash)?.plotline;
    const plotline = id ? (snapshot.plotlines ?? []).find((p) => p.id === id) : undefined;
    if (!plotline) return "(none assigned yet)";
    return plotline.description ? `${plotline.name} — ${plotline.description}` : plotline.name;
  }

  /**
   * Issue #252: the glossary context block for later card-writing turns
   * (per-hunk jobs, Ask, Go deeper, concept pages). Compact: names +
   * one-line definitions with the instruction to use those exact terms.
   * `(no glossary yet)` when the reader named none (ingest-time hunk pass).
   */
  private glossaryForPrompt(snapshot: ReviewSnapshot): string {
    const formatted = formatGlossaryForPrompt(snapshot.glossary ?? []);
    return formatted === "" ? "(no glossary yet)" : formatted;
  }

  private formatHunkForPrompt(snapshot: ReviewSnapshot, fileKey: string, contentHash: string): string {
    const file = snapshot.files.find((f) => f.fileKey === fileKey);
    const hunk = file?.hunks.find((h) => h.contentHash === contentHash);
    if (!file || !hunk) return `(unknown hunk ${contentHash})`;
    const lines = hunk.lines
      .map((l) => (l.kind === "add" ? `+${l.text}` : l.kind === "del" ? `-${l.text}` : ` ${l.text}`))
      .join("\n");
    return `### [[h:${fileKey}:${contentHash}]] ${file.path}\n${hunk.header}\n${lines}`;
  }

  private replayKeyForHunk(snapshot: ReviewSnapshot, fileKey: string, contentHash: string): string | null {
    const aliases = aliasesForReview(snapshot, this.opts.fixturesDir);
    const rev = Object.entries(aliases).find(([, v]) => v === fileKey)?.[0];
    const file = snapshot.files.find((f) => f.fileKey === fileKey);
    if (!file) return null;
    const index = file.hunks.findIndex((h) => h.contentHash === contentHash);
    if (index < 0) return null;
    if (rev) return `${rev}:${index}`;
    return null;
  }

  /**
   * Issue #453: content hashes cited by the guide, rebuilt only when the
   * snapshot rev moves. `isCitedByGuide` runs per hunk (hundreds of calls
   * per pass over an unchanged guide); only card edits change the answer.
   */
  private citedHunksCache = new Map<string, { rev: number; hashes: Set<string> }>();

  private citedHunks(reviewId: string, snapshot: ReviewSnapshot): Set<string> {
    const hit = this.citedHunksCache.get(reviewId);
    if (hit && hit.rev === snapshot.rev) return hit.hashes;
    const hashes = new Set<string>();
    const targets = new Set<string>();
    for (const page of snapshot.pages) {
      for (const card of page.cards) {
        for (const b of card.blocks) {
          for (const c of citationsOf(b)) targets.add(c);
        }
      }
    }
    const aliases = aliasesForReview(snapshot, this.opts.fixturesDir);
    for (const t of targets) {
      const parsed = parseId(t);
      if (!parsed) continue;
      if (parsed.kind === "h") {
        hashes.add(parsed.contentHash);
        continue;
      }
      if (parsed.kind === "diff") {
        const fk = aliases[parsed.fileKey] ?? parsed.fileKey;
        const file = snapshot.files.find((f) => f.fileKey === fk);
        if (!file) continue;
        for (const hunk of file.hunks) {
          if (parsed.start <= hunk.newEnd && parsed.end >= hunk.newStart) hashes.add(hunk.contentHash);
        }
      }
    }
    this.citedHunksCache.set(reviewId, { rev: snapshot.rev, hashes });
    return hashes;
  }

  private isCitedByGuide(reviewId: string, contentHash: string): boolean {
    const snapshot = this.opts.reviews.getSnapshot(reviewId);
    if (!snapshot) return false;
    return this.citedHunks(reviewId, snapshot).has(contentHash);
  }

  private isOneLineChange(snapshot: ReviewSnapshot, contentHash: string): boolean {
    for (const f of snapshot.files) {
      const h = f.hunks.find((x) => x.contentHash === contentHash);
      if (h) return h.added + h.removed <= 1;
    }
    return false;
  }

  private mentionsOf(snapshot: ReviewSnapshot, slug: string): string {
    const hits: string[] = [];
    for (const page of snapshot.pages) {
      for (const card of page.cards) {
        if (JSON.stringify(card.blocks).includes(`concept:${slug}`)) hits.push(`card:${card.id}`);
      }
    }
    return hits.length > 0 ? hits.slice(0, 5).join("\n") : "(mentioned in the guide)";
  }

  /**
   * Persist the reader's `pin_context` pins (PRD §9.1 L1b) with their
   * excerpt text resolved at the version head — via the same `git show`
   * source the `get_code` tool serves (`readCodeSlice`, through the
   * injectable command runner). Best-effort per pin: an unresolvable pin
   * is still stored (location + `needsRepining`) so the reader's intent
   * stays visible, and L1b renders it honestly instead of an empty fence.
   * Never throws: one bad pin must not fail the reader stage.
   */
  private async persistPins(reviewId: string): Promise<void> {
    const pins = this.opts.mcp.listPins(reviewId);
    if (pins.length === 0) return;
    const snapshot = this.opts.reviews.getSnapshot(reviewId);
    if (!snapshot) return;
    const headSha = snapshot.version.headSha;
    const cwd = this.worktreeOf(reviewId);
    // Resolve text before the snapshot mutate below (recipes are sync).
    const resolved: { path: string; start: number; end: number; text: string | null }[] = [];
    for (const pin of pins) {
      const [rawStart, rawEnd] = pin.lines.split("-").map(Number);
      const start = rawStart;
      const end = rawEnd ?? rawStart;
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) continue;
      let text: string | null = null;
      try {
        McpRegistry.checkPathInRepo(cwd, pin.path);
        const slice = await readCodeSlice(this.opts.commands, cwd, headSha, pin.path, start, end);
        // A range that resolves to nothing but whitespace carries no
        // excerpt: treat it like an unresolvable pin so it renders
        // honestly instead of as an empty fence.
        if ("text" in slice && slice.text.trim() !== "") text = slice.text;
      } catch {
        text = null;
      }
      resolved.push({ path: pin.path, start, end, text });
    }
    if (resolved.length === 0) return;
    await this.opts.reviews.mutate(reviewId, (draft) => {
      const byKey = new Map((draft.pinnedCode ?? []).map((p) => [`${p.path}:${p.start}-${p.end}`, p]));
      for (const r of resolved) {
        const key = `${r.path}:${r.start}-${r.end}`;
        const prev = byKey.get(key);
        const language = languageForPath(r.path);
        if (prev) {
          // Re-pin of a range whose stored excerpt is empty (on disk from
          // before text was persisted, or never resolvable until now):
          // refill it in place. Entries that already have text are left
          // alone, as are empty entries the text still does not resolve for.
          if (prev.text === "" && r.text !== null) {
            prev.text = r.text;
            prev.sha = headSha;
            if (language !== undefined) prev.language = language;
            else delete prev.language;
            delete prev.needsRepining;
            delete prev.remappedSha;
            delete prev.remappedStart;
            delete prev.remappedEnd;
          }
          continue;
        }
        const entry = {
          path: r.path,
          start: r.start,
          end: r.end,
          sha: headSha,
          text: r.text ?? "",
          ...(language !== undefined ? { language } : {}),
          ...(r.text === null ? { needsRepining: true as const } : {}),
        };
        (draft.pinnedCode ??= []).push(entry);
        byKey.set(key, entry);
      }
    }, "pinned-code");
  }

  /**
   * Issue #151: record a failed/aborted turn's already-counted usage
   * (carried on the error by `collectStreaming`) on the job and the
   * review totals, exactly once however often the error is rethrown.
   */
  async reportPartialUsage(
    ctx: { reportUsage(usage: Partial<TokenUsage>): void },
    reviewId: string,
    err: unknown,
  ): Promise<void> {
    const usage = partialUsageOf(err);
    if (!usage) return;
    const carrier = err as PartialUsageCarrier;
    if (carrier.partialUsageReported) return;
    carrier.partialUsageReported = true;
    ctx.reportUsage(usage);
    this.recordUsage(reviewId, usage);
    // Issue #453: an erroring turn's counted usage lands before the job
    // settles as error (the partial-usage test reads it right after).
    await this.flushUsage(reviewId);
  }

  /**
   * Issue #453: pending usage totals per review. `recordUsage` only
   * accumulates; one `usage-record` mutate flushes at most every
   * `USAGE_FLUSH_MS`, at job end (`finishBookkeeping`,
   * `reportPartialUsage`) and at stage transitions — never lost, rarely
   * written. Callers may keep awaiting it (resolves at once).
   */
  private pendingUsage = new Map<
    string,
    { inputTokens: number; cachedReadTokens: number; cachedWriteTokens: number; outputTokens: number; timer?: NodeJS.Timeout }
  >();
  private lastUsageFlush = new Map<string, number>();

  private recordUsage(reviewId: string, usage: TokenUsage): void {
    const p = this.pendingUsage.get(reviewId) ?? {
      inputTokens: 0,
      cachedReadTokens: 0,
      cachedWriteTokens: 0,
      outputTokens: 0,
    };
    p.inputTokens += usage.inputTokens;
    p.cachedReadTokens += usage.cachedReadTokens;
    p.cachedWriteTokens += usage.cachedWriteTokens;
    p.outputTokens += usage.outputTokens;
    this.pendingUsage.set(reviewId, p);
    const last = this.lastUsageFlush.get(reviewId) ?? 0;
    if (Date.now() - last >= USAGE_FLUSH_MS) {
      void this.flushUsage(reviewId);
    } else if (p.timer === undefined) {
      p.timer = setTimeout(() => {
        p.timer = undefined;
        void this.flushUsage(reviewId);
      }, USAGE_FLUSH_MS);
      p.timer.unref?.();
    }
  }

  /** Flush a review's pending usage totals in one mutate. Never throws. */
  async flushUsage(reviewId: string): Promise<void> {
    const p = this.pendingUsage.get(reviewId);
    if (!p) return;
    if (p.timer !== undefined) {
      clearTimeout(p.timer);
      p.timer = undefined;
    }
    this.pendingUsage.delete(reviewId);
    this.lastUsageFlush.set(reviewId, Date.now());
    try {
      await this.opts.reviews.mutate(reviewId, (draft) => {
        const t = draft.usageTotals ?? {
          inputTokens: 0,
          cachedReadTokens: 0,
          cachedWriteTokens: 0,
          outputTokens: 0,
          createdAt: draft.review.createdAt,
        };
        t.inputTokens += p.inputTokens;
        t.cachedReadTokens += p.cachedReadTokens;
        t.cachedWriteTokens += p.cachedWriteTokens;
        t.outputTokens += p.outputTokens;
        // Read share (#125, M0 pitfall #2): input counts uncached input
        // only; writes never count as hits.
        const total = t.inputTokens + t.cachedReadTokens + t.cachedWriteTokens;
        t.cacheHitRate = total > 0 ? t.cachedReadTokens / total : undefined;
        draft.usageTotals = t;
      }, "usage-record");
    } catch {
      // best-effort
    }
  }

  private markFirstCard(draft: ReviewSnapshot): void {
    if (!draft.usageTotals?.firstCardAt) {
      draft.usageTotals = {
        inputTokens: draft.usageTotals?.inputTokens ?? 0,
        cachedReadTokens: draft.usageTotals?.cachedReadTokens ?? 0,
        cachedWriteTokens: draft.usageTotals?.cachedWriteTokens ?? 0,
        outputTokens: draft.usageTotals?.outputTokens ?? 0,
        createdAt: draft.review.createdAt,
        firstCardAt: Date.now(),
      };
    }
  }

  private async appendLog(
    reviewId: string,
    kind: string,
    payload: unknown,
    scope: { scope: "global" } | { scope: "card"; cardId: string },
  ): Promise<void> {
    try {
      await this.opts.reviews.mutate(reviewId, (draft) => {
        const seq = draft.logTail.reduce((m, e) => Math.max(m, e.seq), 0) + 1;
        draft.logTail.push({ seq, kind, payload, scope });
      }, `log:${kind}`);
    } catch {
      // ignore
    }
  }

  private ensurePipelineField(reviewId: string): void {
    const snapshot = this.opts.reviews.getSnapshot(reviewId);
    if (!snapshot || snapshot.pipeline) return;
    void this.opts.reviews
      .mutate(reviewId, (draft) => {
        if (!draft.pipeline) {
          draft.pipeline = {
            stages: { reader: "pending", base: "pending", critic: "pending", "hunk-pass": "pending", "go-deeper": "pending" },
          };
        }
      }, "pipeline-init")
      .catch(() => {});
  }

  private stageStates(reviewId: string): Record<string, string> {
    const snapshot = this.opts.reviews.getSnapshot(reviewId);
    const stages = (snapshot?.pipeline?.stages ?? {}) as Record<string, string>;
    return {
      reader: stages.reader ?? "pending",
      base: stages.base ?? "pending",
      critic: stages.critic ?? "pending",
      "hunk-pass": stages["hunk-pass"] ?? "pending",
      "go-deeper": stages["go-deeper"] ?? "pending",
    };
  }

  private setStage(reviewId: string, stage: string, state: "pending" | "running" | "done" | "error", error?: string): void {
    // Issue #453: a settling stage flushes pending usage and hunk
    // summaries, so totals and summaries are current when the stage
    // (and the guide build) ends. No-ops when nothing is pending.
    if (state === "done" || state === "error") {
      void this.flushUsage(reviewId);
      void this.flushHunks(reviewId);
    }
    void this.opts.reviews
      .mutate(reviewId, (draft) => {
        if (!draft.pipeline) {
          draft.pipeline = {
            stages: { reader: "pending", base: "pending", critic: "pending", "hunk-pass": "pending", "go-deeper": "pending" },
          };
        }
        (draft.pipeline.stages as Record<string, string>)[stage] = state;
        if (state === "error" && error) {
          draft.pipeline.errors = { ...(draft.pipeline.errors ?? {}), [stage]: error };
        }
      }, `stage-${stage}`)
      .catch(() => {});
  }

  private maybeMarkStageDone(reviewId: string, stage: "critic" | "hunk-pass", expectedJobs: number): void {
    try {
      const jobs = this.opts.jobs.listReviewStates(reviewId);
      const kinds: Record<string, JobKind[]> = { critic: ["critic"], "hunk-pass": ["hunk-pass"] };
      const relevant = jobs.filter((j) => (kinds[stage] as string[]).includes(j.kind));
      // Called on the success path inside a relevant job's run(), before the
      // queue flips it to done — so the caller is still "running". Count it
      // as completing (+1); without this the last job always sees
      // done = expected-1 and the stage stays "running" forever. Never
      // overwrite an error set by a failed sibling.
      const done = relevant.filter((j) => j.state === "done").length;
      const errored = relevant.some((j) => j.state === "error");
      if (!errored && done + 1 >= expectedJobs) this.setStage(reviewId, stage, "done");
    } catch {
      // ignore
    }
  }

  explainRunner(): {
    runExplainPrompt: (
      prompt: string,
      opts: {
        reviewId: string;
        toVersion: number;
        signal?: AbortSignal;
        hooks?: {
          setSessionId(id: string): void;
          reportText(delta: string): void;
          reportTool: ToolCallback;
          reportUsage(usage: TokenUsage): void;
          setTurnPrompt?: (text: string) => void;
          reportTurnUsage?: (usage: TokenUsage, raw?: unknown) => void;
        };
      },
    ) => Promise<string>;
  } {
    return {
      // The versions module renders `explain_pass.md` already and encloses
      // this call in the single `explain-pass` job. Run directly in that
      // job — enqueuing a second explain-pass job here deadlocked on the
      // enclosing job's dedupe key (issue #194: RUNNING forever, no
      // token counts). Retryable errors retry the turn in place.
      runExplainPrompt: async (prompt, opts) => {
        for (let attempt = 0; ; attempt++) {
          try {
            const base = await this.ensureBase(opts.reviewId);
            void base;
            const forked = await this.forkFor(opts.reviewId);
            opts.hooks?.setSessionId(forked.session.id);
            const { text, usage } = await collectTracked(this.opts.sessions, this.opts.runner,
              forked.session,
              prompt,
              opts.signal,
              (d) => opts.hooks?.reportText(d),
              (name, detail, extra) => opts.hooks?.reportTool(name, detail, extra),
            turnHooks(opts.hooks));
            opts.hooks?.reportUsage(usage);
            await this.recordUsage(opts.reviewId, usage);
            return text;
          } catch (err) {
            if (err instanceof RetryableError && attempt < 3) {
              await sleepMs(50 * (attempt + 1));
              continue;
            }
            throw err;
          }
        }
      },
    };
  }
}
