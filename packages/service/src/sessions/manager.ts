/**
 * Session manager (PRD §9.2, §12) on top of the `AgentRunner` interface.
 *
 * - `getBase(key, build)`: builds the base session once per
 *   (review, review version, guide revision, model) by starting a session and
 *   sending the base pack, waiting for "ready". Concurrent callers share
 *   the same in-flight build. One base per model (caches are per model).
 * - `forkConversation(base, message)`: `runner.fork` when available,
 *   otherwise a fresh session whose first message is byte-identical to
 *   the base pack (PRD §6). Callers get the same shape either way.
 * - `fanOut`: warm the base first, then fork in parallel.
 * - `appendLogBatch`: grow the base with new turns; per-session
 *   "last log entry seen" tracked via `markSeen` / `lastSeen`.
 * - Idle sessions close after the provider cache lifetime and reopen
 *   with `load`; a failed `load` rebuilds from the base. Restarts reopen
 *   lazily through the same path.
 * - `invalidateBase` (+ `pruneBases`) drops superseded bases; the
 *   rebuild *decision* belongs to the caller (context agent).
 * - `closeReview` closes and forgets every session of a removed review.
 */
import type {
  AgentEvent,
  AgentRunner,
  McpServerConfig,
  Session,
  TokenUsage,
} from "@unvibe/shared";
import type { AccessMode } from "@unvibe/shared";
import { CONTEXT_HEADROOM_TOKENS, CONTEXT_WINDOW_TOKENS } from "@unvibe/shared";
import { RetryableError } from "../jobs/errors.js";
import { charTokenEstimator, estimateTokensForChars } from "../context/tokens.js";
import type { Clock } from "../jobs/clock.js";
import { RealClock } from "../jobs/clock.js";
import type { SessionStore } from "./store.js";

/**
 * Base identity: (review, review version, guide revision, model, effort, access, guide persona).
 * Per-model caches. The review id is part of the key: every new review
 * starts at `v1` with the same (empty) guide revision, so without it
 * reviews would share one base session.
 *
 * Issue #160: the agent-access posture is part of the key. Flipping the
 * setting keys a new base with the new posture; live sessions keep the
 * posture they started with until they close or rebuild.
 * Effort is part of the key (#172): a changed thinking level builds a
 * new base instead of reusing one that runs at another level.
 * Issue #468: the review's Guide persona id is part of the key: a
 * persona with a Focus must never share the default Guide's base
 * session (its system prompt carries the Focus section).
 */
export interface BaseKey {
  reviewId: string;
  reviewVersion: string;
  guideRevision: string;
  provider: string;
  model: string;
  access: AccessMode;
  /** Thinking level ("": adapter default). */
  effort: string;
  /** Issue #468: the review's Guide persona id. */
  guidePersona: string;
}

export function baseKeyString(key: BaseKey): string {
  return [key.reviewId, key.reviewVersion, key.guideRevision, key.provider, key.model, key.effort, key.access, key.guidePersona].join("|");
}

/**
 * Issue #458: pure fork/resume budget check. The inherited session holds
 * `realTokens` (the adapter's last-turn count, authoritative) or falls
 * back to `estTokens`; the new prompt rides on top. Over when the sum
 * exceeds the usable window.
 */
export function inheritedOverBudget(
  inherited: { realTokens?: number; estTokens: number },
  newPromptChars: number,
  budgetTokens: number = CONTEXT_WINDOW_TOKENS - CONTEXT_HEADROOM_TOKENS,
): boolean {
  const held = Math.max(inherited.realTokens ?? 0, inherited.estTokens);
  return held + estimateTokensForChars(newPromptChars) > budgetTokens;
}

/** Review id of a base key string (its first component). */
export function reviewIdOfBaseKey(keyString: string): string {
  return keyString.split("|")[0] ?? "";
}

export interface BaseBuild {
  key: BaseKey;
  cwd: string;
  systemPrompt: string;
  /** Issue #160: posture for the session (false = full access). */
  readOnly: boolean;
  mcpServers: McpServerConfig[];
  /** Base pack text (L1 + L1b + L2); the agent answers "ready". */
  pack: string;
  signal?: AbortSignal;
}

export interface BaseHandle {
  key: string;
  session: Session;
  /**
   * True when this call started the base session from `build` (first
   * build, or a rebuild of a closed base that could not be reloaded), so
   * the session now holds this call's `mcpServers`. False when a live or
   * reloaded base was reused and `build` was ignored.
   */
  fresh: boolean;
}

export interface ForkResult {
  session: Session;
  /** True when `runner.fork` was used (false = fresh session + base pack). */
  viaFork: boolean;
  /** The agent's reply to `firstMessage`. */
  text: string;
  usage: TokenUsage;
}

interface BaseRecord {
  key: BaseKey;
  keyString: string;
  session: Session;
  build: { cwd: string; systemPrompt: string; readOnly: boolean; mcpServers: McpServerConfig[]; effort: string };
  pack: string;
  logSeq: number;
  live: boolean;
  lastUsedAt: number;
  /** Turns currently streaming on this session; never swept mid-turn. */
  inUse: number;
  /**
   * Issue #458: estimated tokens appended as growth turns since the
   * base was built (in-memory; the persisted row rebuilds it from
   * scratch). Together with the pack it sizes a fork's inheritance.
   */
  growthEst: number;
  /**
   * Loaded from the store and not reopened since: `build.mcpServers` was
   * issued by a previous process, so its MCP secret is gone (#68).
   */
  restored?: boolean;
}

interface ConversationRecord {
  session: Session;
  baseKey: string;
  viaFork: boolean;
  lastSeenSeq: number;
  live: boolean;
  lastUsedAt: number;
  /** Turns currently streaming on this session; never swept mid-turn. */
  inUse: number;
  /**
   * Issue #458: estimated session size in tokens (seeded from the base
   * at fork, plus every turn's prompt, tool results and reply).
   * In-memory; restored rows reseed from the base below.
   */
  estTokens: number;
  /**
   * Issue #458: the adapter's real token count for the last completed
   * turn (input + cached + output) — the authoritative session size.
   * Absent until the first turn completes on this process.
   */
  lastRealTokens?: number;
  /**
   * Issue #160: the posture this session started with. A follow-up
   * continues the stored session only when it matches the current
   * setting; on a mismatch the probe drops it and forks fresh.
   * Undefined on rows persisted before posture tracking — treated as a
   * mismatch (fork fresh once, then re-anchored).
   */
  readOnly?: boolean;
}

export interface SessionManagerOptions {
  runner: AgentRunner;
  clock?: Clock;
  store?: SessionStore | null;
}

export class SessionManager {
  private readonly runner: AgentRunner;
  private readonly clock: Clock;
  private readonly store: SessionStore | null;
  private readonly bases = new Map<string, BaseRecord>();
  private readonly building = new Map<string, Promise<{ record: BaseRecord; fresh: boolean }>>();
  private readonly conversations = new Map<string, ConversationRecord>();
  private restored = false;

  constructor(opts: SessionManagerOptions) {
    this.runner = opts.runner;
    this.clock = opts.clock ?? new RealClock();
    this.store = opts.store ?? null;
  }

  /** Load persisted records (all closed); sessions reopen lazily. */
  restore(): void {
    if (this.restored || !this.store) return;
    this.restored = true;
    const { bases, conversations } = this.store.loadAll();
    for (const b of bases) {
      // A row whose data does not match its kind (a session id reused
      // across processes wrote conversation data under a base row, or
      // vice versa) cannot be told apart per review: forget it, it
      // rebuilds from the pack. Never crash startup over a stored row.
      if (!b.key || typeof b.key !== "object" || !b.build || typeof b.build !== "object" || !b.session?.id) {
        this.store.remove(b.session?.id ?? "");
        continue;
      }
      // Bases persisted before the key carried a review id cannot be told
      // apart per review: forget them, they rebuild from the pack.
      if (!b.key.reviewId) {
        this.store.remove(b.session.id);
        continue;
      }
      // No backward compatibility (issues #160/#172): rows stored before
      // the access posture or effort existed cannot name their variant —
      // drop them so the sessions rebuild under an explicit key.
      if (!b.key.access || typeof b.build.readOnly !== "boolean" || typeof (b.key as { effort?: unknown }).effort !== "string" || typeof (b.build as { effort?: unknown }).effort !== "string") {
        this.store.remove(b.session.id);
        continue;
      }
      this.bases.set(baseKeyString(b.key), {
        key: b.key,
        keyString: baseKeyString(b.key),
        session: b.session,
        build: { ...b.build, mcpServers: b.build.mcpServers as McpServerConfig[] },
        pack: b.pack,
        logSeq: b.logSeq,
        live: false,
        lastUsedAt: b.updatedAt,
        inUse: 0,
        restored: true,
        // Issue #458: growth turns from the previous process are not
        // retained; the estimate restarts from the pack.
        growthEst: 0,
      });
    }
    for (const c of conversations) {
      // Rows whose data does not match their kind (see bases above) are
      // forgotten the same way, never a startup crash.
      if (!c.session?.id || typeof c.baseKey !== "string") {
        this.store.remove(c.session?.id ?? "");
        continue;
      }
      // Conversations keyed to a pre-#468 base (fewer than 8 parts,
      // or an empty persona part) belong to a dropped base: forget
      // them, the next turn forks fresh.
      const parts = c.baseKey.split("|");
      if (parts.length < 8 || parts[parts.length - 1] === "") {
        this.store.remove(c.session.id);
        continue;
      }
      this.conversations.set(c.session.id, {
        session: c.session,
        baseKey: c.baseKey,
        viaFork: c.viaFork,
        lastSeenSeq: c.lastSeenSeq,
        live: false,
        lastUsedAt: c.updatedAt,
        inUse: 0,
        // Issue #458: restored rows reseed from the base below (the
        // base may itself be restored); unknown until then.
        estTokens: this.baseEstTokens(c.baseKey) ?? 0,
        // Issue #143: the stored posture must survive a restart, or the
        // follow-up probe treats every restored session as a mode
        // mismatch and drops it without ever trying `load`.
        ...(c.readOnly !== undefined ? { readOnly: c.readOnly } : {}),
      });
    }
  }

  // -- base -----------------------------------------------------------

  /**
   * Return the live base for `key`, building it once. Concurrent callers
   * share the in-flight build. A closed base (idle close or restart)
   * reopens with `load`, falling back to a rebuild from the pack.
   */
  async getBase(build: BaseBuild): Promise<BaseHandle> {
    const key = baseKeyString(build.key);
    const existing = this.bases.get(key);
    if (existing?.live) {
      existing.lastUsedAt = this.clock.now();
      return { key, session: existing.session, fresh: false };
    }
    let inflight = this.building.get(key);
    if (!inflight) {
      inflight = this.ensureBase(build, existing);
      this.building.set(key, inflight);
      try {
        const done = await inflight;
        return { key, session: done.record.session, fresh: done.fresh };
      } finally {
        this.building.delete(key);
      }
    }
    const done = await inflight;
    return { key, session: done.record.session, fresh: false };
  }

  private async ensureBase(
    build: BaseBuild,
    closed?: BaseRecord,
  ): Promise<{ record: BaseRecord; fresh: boolean }> {
    if (closed) {
      try {
        const session = await this.runner.load(closed.session.id);
        closed.session = session;
        closed.live = true;
        closed.lastUsedAt = this.clock.now();
        this.persistBase(closed);
        return { record: closed, fresh: false };
      } catch {
        await this.closeQuietly(closed.session);
      }
    }
    const session = await this.openBaseSession(
      { cwd: build.cwd, systemPrompt: build.systemPrompt, readOnly: build.readOnly, mcpServers: build.mcpServers, effort: build.key.effort },
      build.pack,
      build.signal,
      build.key,
    );
    const record: BaseRecord = {
      key: build.key,
      keyString: baseKeyString(build.key),
      session,
      build: { cwd: build.cwd, systemPrompt: build.systemPrompt, readOnly: build.readOnly, mcpServers: build.mcpServers, effort: build.key.effort },
      pack: build.pack,
      logSeq: closed?.logSeq ?? 0,
      live: true,
      lastUsedAt: this.clock.now(),
      inUse: 0,
      // A rebuilt base starts a new session: growth turns from the old
      // session are not in it (change lists still serve the entries).
      growthEst: 0,
    };
    this.bases.set(record.keyString, record);
    this.persistBase(record);
    // Rebuilt from `build`, also when a closed record existed: the session
    // holds this call's MCP URL, so the caller must keep its secret.
    return { record, fresh: true };
  }

  /** Start a session and send the base pack, waiting for "ready". */
  private async openBaseSession(
    build: { cwd: string; systemPrompt: string; readOnly: boolean; mcpServers: McpServerConfig[]; effort: string },
    pack: string,
    signal: AbortSignal | undefined,
    key: BaseKey,
  ): Promise<Session> {
    const session = await this.runner.start({
      provider: key.provider,
      model: key.model,
      cwd: build.cwd,
      systemPrompt: build.systemPrompt,
      readOnly: build.readOnly,
      mcpServers: build.mcpServers,
      effort: build.effort,
    });
    const { text } = await this.sendText(session, pack, signal);
    if (!/ready/i.test(text)) {
      await this.closeQuietly(session);
      throw new Error("SessionManager: base session did not acknowledge ready");
    }
    return session;
  }

  /**
   * Issue #458: rebuild the base session in place (PRD §9.4 swap). The
   * record — and its log cursor — survives: the fresh session absorbs
   * the log up to `logSeq`, so growth resumes after it instead of
   * re-appending everything (which would re-trip the appended-tokens
   * trigger every turn). The durable content of the absorbed entries
   * lives on in the consolidated contributions and the current guide.
   * `growthEst` restarts from zero for the fresh session. Forked
   * conversations are untouched (their own sessions). Returns the
   * carried cursor, or null when the base is unknown.
   */
  async rebuildBaseSession(baseKey: BaseKey | string): Promise<{ logSeq: number } | null> {
    const keyString = typeof baseKey === "string" ? baseKey : baseKeyString(baseKey);
    const base = this.bases.get(keyString);
    if (!base) return null;
    await this.closeQuietly(base.session);
    base.session = await this.openBaseSession(base.build, base.pack, undefined, base.key);
    base.live = true;
    base.lastUsedAt = this.clock.now();
    base.growthEst = 0;
    this.persistBase(base);
    return { logSeq: base.logSeq };
  }

  /**
   * Drop a base (caller-triggered rebuild decision, PRD §9.4). Forked
   * conversations survive; the base session is closed.
   */
  async invalidateBase(key: BaseKey | string): Promise<void> {
    const keyString = typeof key === "string" ? key : baseKeyString(key);
    const record = this.bases.get(keyString);
    if (record) {
      await this.closeQuietly(record.session);
      this.bases.delete(keyString);
      this.store?.remove(record.session.id);
      this.store?.removeBase(keyString);
    }
  }

  /**
   * Drop the review's bases that are not in `keep` (cleanup of superseded
   * bases). Other reviews' bases are never touched.
   */
  async pruneBases(reviewId: string, keep: Set<string>): Promise<void> {
    for (const key of [...this.bases.keys()]) {
      if (reviewIdOfBaseKey(key) === reviewId && !keep.has(key)) await this.invalidateBase(key);
    }
  }

  /**
   * Close and forget every session of a review (front screen "Remove"):
   * its bases and the conversations forked from them. A review added again
   * later starts from new sessions.
   */
  async closeReview(reviewId: string): Promise<void> {
    for (const [sessionId, record] of [...this.conversations]) {
      if (reviewIdOfBaseKey(record.baseKey) !== reviewId) continue;
      await this.closeQuietly(record.session);
      this.conversations.delete(sessionId);
      this.store?.remove(record.session.id);
    }
    for (const key of [...this.bases.keys()]) {
      if (reviewIdOfBaseKey(key) === reviewId) await this.invalidateBase(key);
    }
  }

  /**
   * Inspect a base without touching it (shared-context growth/rebuild
   * decisions): its log seq (batches at or below are already in the base),
   * last-use time (cache-expiry tracking, PRD §9.4), and liveness.
   */
  baseInfo(key: BaseKey | string): { logSeq: number; lastUsedAt: number; live: boolean } | null {
    const keyString = typeof key === "string" ? key : baseKeyString(key);
    const record = this.bases.get(keyString);
    if (!record) return null;
    return { logSeq: record.logSeq, lastUsedAt: record.lastUsedAt, live: record.live };
  }

  /** Every known base key (observability sweeps). */
  baseKeys(): string[] {
    return [...this.bases.keys()];
  }

  // -- conversations ----------------------------------------------------

  /**
   * Fork the base and send `firstMessage` (L4). Uses `runner.fork` when
   * the runner has it, else a fresh session whose first message is
   * byte-identical to the base pack. Same result shape either way.
   */
  async forkConversation(
    baseKey: BaseKey | string,
    firstMessage: string,
    opts: { signal?: AbortSignal } = {},
  ): Promise<ForkResult> {
    const keyString = typeof baseKey === "string" ? baseKey : baseKeyString(baseKey);
    const base = this.bases.get(keyString);
    if (!base) throw new Error(`SessionManager: unknown base ${keyString}`);
    await this.ensureBaseLive(base);
    base.lastUsedAt = this.clock.now();

    let session: Session;
    let viaFork = false;
    if (typeof this.runner.fork === "function") {
      session = await this.runner.fork(base.session);
      viaFork = true;
    } else {
      session = await this.runner.start({
        provider: base.key.provider,
        model: base.key.model,
        cwd: base.build.cwd,
        systemPrompt: base.build.systemPrompt,
        readOnly: base.build.readOnly,
        mcpServers: base.build.mcpServers,
        effort: base.key.effort,
      });
      await this.sendText(session, base.pack, opts.signal);
    }
    const { text, usage } = await this.sendText(session, firstMessage, opts.signal);
    const record: ConversationRecord = {
      session,
      baseKey: keyString,
      viaFork,
      lastSeenSeq: base.logSeq,
      live: true,
      lastUsedAt: this.clock.now(),
      inUse: 0,
      readOnly: base.build.readOnly,
      // Issue #458: the fork inherits the base's whole history.
      estTokens: this.baseEstTokens(keyString) ?? 0,
    };
    this.conversations.set(session.id, record);
    this.persistConversation(record);
    return { session, viaFork, text, usage };
  }

  /**
   * Warm the base first, then fork every conversation in parallel
   * (PRD §9.2 fan-out).
   */
  async fanOut(build: BaseBuild, firstMessages: string[]): Promise<ForkResult[]> {
    const base = await this.getBase(build);
    return Promise.all(firstMessages.map((m) => this.forkConversation(base.key, m)));
  }

  /**
   * Issue #136: register a conversation session forked outside
   * `forkConversation` (the pipeline forks, then streams on the session
   * itself). Registration is what makes the session tracked, persisted,
   * idle-closed and reopenable — unregistered forks accumulate in the
   * adapter process until it restarts (#143).
   */
  registerConversation(session: Session, baseKey: BaseKey | string, viaFork: boolean): void {
    const keyString = typeof baseKey === "string" ? baseKey : baseKeyString(baseKey);
    const base = this.bases.get(keyString);
    const record: ConversationRecord = {
      session,
      baseKey: keyString,
      viaFork,
      lastSeenSeq: base?.logSeq ?? 0,
      live: true,
      lastUsedAt: this.clock.now(),
      inUse: 0,
      // The fork inherits its base's posture. A missing base should not
      // happen here (the caller just ensured it); fall back to lockdown.
      readOnly: base?.build.readOnly ?? true,
      // Issue #458: the fork inherits the base's whole history.
      estTokens: this.baseEstTokens(keyString) ?? 0,
    };
    this.conversations.set(session.id, record);
    this.persistConversation(record);
  }

  /** Send one text turn on a conversation session; returns the reply. */
  async sendOnConversation(
    sessionId: string,
    text: string,
    opts: { signal?: AbortSignal } = {},
  ): Promise<{ text: string; usage: TokenUsage; rebuilt: boolean }> {
    const ensured = await this.ensureConversation(sessionId);
    const out = await this.sendText(ensured.session, text, opts.signal);
    const record = this.conversations.get(ensured.session.id) ?? this.conversations.get(sessionId);
    if (record) {
      record.lastUsedAt = this.clock.now();
      this.persistConversation(record);
    }
    return { ...out, rebuilt: ensured.rebuilt };
  }

  /**
   * The posture a tracked conversation session started with (issue
   * #160), or undefined when unknown (rows persisted before posture
   * tracking, or untracked ids). The follow-up probe treats unknown as
   * a mismatch and forks fresh once.
   */
  conversationAccess(sessionId: string): boolean | undefined {
    return this.conversations.get(sessionId)?.readOnly;
  }

  /**
   * Reopen a conversation after an idle close or restart (`load`), or
   * rebuild it as a fresh fork of the current base when `load` fails.
   * A rebuild loses conversation history past the base and lands under a
   * NEW session id; the caller stores the new id and re-sends what the
   * agent needs (it owns L4) — see `rebuilt` and `session`.
   */
  async ensureConversation(sessionId: string): Promise<{ session: Session; rebuilt: boolean }> {
    const record = this.conversations.get(sessionId);
    if (record?.live) {
      record.lastUsedAt = this.clock.now();
      return { session: record.session, rebuilt: false };
    }
    if (record) {
      try {
        record.session = await this.runner.load(sessionId);
        record.live = true;
        record.lastUsedAt = this.clock.now();
        this.persistConversation(record);
        return { session: record.session, rebuilt: false };
      } catch {
        await this.closeQuietly(record.session);
      }
      const base = this.bases.get(record.baseKey);
      if (base) {
        await this.ensureBaseLive(base);
        const rebuilt =
          record.viaFork && typeof this.runner.fork === "function"
            ? await this.runner.fork(base.session)
            : await this.fallbackSession(base);
        record.session = rebuilt;
        record.live = true;
        record.lastUsedAt = this.clock.now();
        record.readOnly = base.build.readOnly;
        this.conversations.delete(sessionId);
        this.conversations.set(rebuilt.id, record);
        this.persistConversation(record);
        return { session: rebuilt, rebuilt: true };
      }
      record.live = false;
      throw new Error(`SessionManager: cannot reopen ${sessionId}: base ${record.baseKey} is gone`);
    }
    return { session: await this.runner.load(sessionId), rebuilt: false };
  }

  async closeConversation(sessionId: string): Promise<void> {
    const record = this.conversations.get(sessionId);
    if (!record) return;
    await this.closeQuietly(record.session);
    record.live = false;
    this.persistConversation(record);
  }

  // -- log --------------------------------------------------------------

  /**
   * Append a log batch to the base as a new turn (keeps the cached
   * prefix valid, PRD §9.3). `seq` is the log's sequence number; the
   * base remembers the highest seen.
   */
  async appendLogBatch(
    baseKey: BaseKey | string,
    batch: { seq: number; text: string },
    opts: { signal?: AbortSignal } = {},
  ): Promise<void> {
    const keyString = typeof baseKey === "string" ? baseKey : baseKeyString(baseKey);
    const base = this.bases.get(keyString);
    if (!base?.live) throw new Error(`SessionManager: base ${keyString} is not live`);
    await this.sendText(base.session, batch.text, opts.signal);
    base.logSeq = Math.max(base.logSeq, batch.seq);
    base.growthEst += estimateTokensForChars(batch.text.length);
    base.lastUsedAt = this.clock.now();
    this.persistBase(base);
  }

  /**
   * Issue #458: estimated size of a base session in tokens — its pack
   * plus every growth turn appended since. Null when the base is
   * unknown. A fork inherits this whole history.
   */
  baseEstTokens(baseKey: BaseKey | string): number | null {
    const keyString = typeof baseKey === "string" ? baseKey : baseKeyString(baseKey);
    const base = this.bases.get(keyString);
    if (!base) return null;
    return charTokenEstimator.estimateTokens(base.pack) + base.growthEst;
  }

  /**
   * Issue #458: record one completed turn on a conversation session.
   * The estimate grows by the turn's prompt, tool results and reply;
   * the adapter's real count (`input + cached + output`) is the
   * authoritative size. Unknown sessions (small-model one-shots) are a
   * no-op. Failed turns never report here — the next turn's real count
   * resyncs instead.
   */
  noteTurn(
    sessionId: string,
    promptChars: number,
    toolChars: number,
    replyChars: number,
    realTotalTokens: number,
  ): void {
    const record = this.conversations.get(sessionId);
    if (!record) return;
    record.estTokens +=
      estimateTokensForChars(promptChars) +
      estimateTokensForChars(toolChars) +
      estimateTokensForChars(replyChars);
    record.lastRealTokens = realTotalTokens;
    record.lastUsedAt = this.clock.now();
    this.persistConversation(record);
  }

  /**
   * Issue #458: would resuming this session plus a new prompt of
   * `newPromptChars` exceed the usable window? The inherited size is
   * the real last-turn count when one completed here, else the
   * accumulated estimate. Unknown sessions never force a fresh fork —
   * the error mapping stays the backstop.
   */
  sessionOverBudget(sessionId: string, newPromptChars: number, budgetTokens?: number): boolean {
    const record = this.conversations.get(sessionId);
    if (!record) return false;
    const budget = budgetTokens ?? CONTEXT_WINDOW_TOKENS - CONTEXT_HEADROOM_TOKENS;
    return inheritedOverBudget(
      { realTokens: record.lastRealTokens, estTokens: record.estTokens },
      newPromptChars,
      budget,
    );
  }

  /** Record that a session has seen log entries up to `seq`. */
  markSeen(sessionId: string, seq: number): void {
    const record = this.conversations.get(sessionId);
    if (!record) return;
    record.lastSeenSeq = Math.max(record.lastSeenSeq, seq);
    this.persistConversation(record);
  }

  /** Last log entry a session has seen (for filtered change lists). */
  lastSeen(sessionId: string): number {
    return (
      this.conversations.get(sessionId)?.lastSeenSeq ??
      0
    );
  }

  // -- idle ---------------------------------------------------------------

  /**
   * Mark a turn as streaming on a session. While any turn is in flight
   * the session is never swept, however long the turn runs; when the
   * last in-flight turn ends, `lastUsedAt` refreshes, so idle means
   * time since the last turn finished. Untracked ids are a no-op (a
   * session being built is not a record yet, so it cannot be swept).
   */
  beginSessionUse(sessionId: string): void {
    const record = this.conversations.get(sessionId) ?? [...this.bases.values()].find((b) => b.session.id === sessionId);
    if (record) record.inUse += 1;
  }

  /** End a turn started with {@link beginSessionUse}. */
  endSessionUse(sessionId: string): void {
    const conv = this.conversations.get(sessionId);
    if (conv) {
      conv.inUse = Math.max(0, conv.inUse - 1);
      if (conv.inUse === 0) {
        conv.lastUsedAt = this.clock.now();
        this.persistConversation(conv);
      }
      return;
    }
    const base = [...this.bases.values()].find((b) => b.session.id === sessionId);
    if (base) {
      base.inUse = Math.max(0, base.inUse - 1);
      if (base.inUse === 0) {
        base.lastUsedAt = this.clock.now();
        this.persistBase(base);
      }
    }
  }

  /**
   * Close sessions idle longer than `idleAfterMs` (provider cache
   * lifetime setting). They reopen lazily via `load`/rebuild. A session
   * with a turn in flight is never closed, however long it has been
   * since the turn started.
   */
  async sweepIdle(now: number, idleAfterMs: number): Promise<{ closed: string[] }> {
    const closed: string[] = [];
    for (const record of this.bases.values()) {
      if (record.live && record.inUse === 0 && now - record.lastUsedAt >= idleAfterMs) {
        await this.closeQuietly(record.session);
        record.live = false;
        this.persistBase(record);
        closed.push(record.session.id);
      }
    }
    for (const record of this.conversations.values()) {
      if (record.live && record.inUse === 0 && now - record.lastUsedAt >= idleAfterMs) {
        await this.closeQuietly(record.session);
        record.live = false;
        this.persistConversation(record);
        closed.push(record.session.id);
      }
    }
    return { closed };
  }

  /** Live session counts per provider (for the concurrency cap). */
  countsByProvider(): Record<string, number> {
    const out: Record<string, number> = {};
    const count = (s: Session): void => {
      out[s.provider] = (out[s.provider] ?? 0) + 1;
    };
    for (const b of this.bases.values()) if (b.live) count(b.session);
    for (const c of this.conversations.values()) if (c.live) count(c.session);
    return out;
  }

  // -- internals ----------------------------------------------------------

  private async fallbackSession(base: BaseRecord): Promise<Session> {
    const session = await this.runner.start({
      provider: base.key.provider,
      model: base.key.model,
      cwd: base.build.cwd,
      systemPrompt: base.build.systemPrompt,
      readOnly: base.build.readOnly,
      mcpServers: base.build.mcpServers,
      effort: base.key.effort,
    });
    await this.drainEvents(session, base.pack);
    return session;
  }

  /** Bring a closed base record back to live: `load`, else rebuild. */
  private async ensureBaseLive(base: BaseRecord): Promise<void> {
    if (base.live) return;
    try {
      base.session = await this.runner.load(base.session.id);
      base.live = true;
      base.lastUsedAt = this.clock.now();
      this.persistBase(base);
      return;
    } catch {
      await this.closeQuietly(base.session);
    }
    if (base.restored) {
      // The persisted MCP URL died with the previous process; only
      // `getBase` gets a fresh one from its caller.
      throw new Error(`SessionManager: base ${base.keyString} must be rebuilt with getBase after a restart`);
    }
    base.session = await this.openBaseSession(base.build, base.pack, undefined, base.key);
    base.live = true;
    base.lastUsedAt = this.clock.now();
    this.persistBase(base);
  }

  private async drainEvents(session: Session, text: string, signal?: AbortSignal): Promise<void> {
    await this.sendText(session, text, signal);
  }

  /** One prompt turn: collect text + usage; map error events to throws. */
  private async sendText(
    session: Session,
    text: string,
    signal?: AbortSignal,
  ): Promise<{ text: string; usage: TokenUsage }> {
    let out = "";
    const usage: TokenUsage = { inputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0, outputTokens: 0 };
    this.beginSessionUse(session.id);
    try {
      for await (const event of this.runner.prompt(session, text, signal)) {
        const e: AgentEvent = event;
        if (e.type === "text") out += e.delta;
        else if (e.type === "usage") {
          usage.inputTokens += e.inputTokens;
          usage.cachedReadTokens += e.cachedReadTokens;
          usage.cachedWriteTokens += e.cachedWriteTokens;
          usage.outputTokens += e.outputTokens;
        } else if (e.type === "error") {
          if (e.retryable) throw new RetryableError(e.message);
          throw new Error(e.message);
        }
      }
    } finally {
      this.endSessionUse(session.id);
    }
    return { text: out, usage };
  }

  private async closeQuietly(session: Session): Promise<void> {
    try {
      await this.runner.close(session);
    } catch {
      // closing is best-effort
    }
  }

  private persistBase(record: BaseRecord): void {
    this.store?.saveBase({
      key: record.key,
      session: record.session,
      build: record.build,
      pack: record.pack,
      logSeq: record.logSeq,
      live: record.live,
      updatedAt: record.lastUsedAt,
    });
  }

  private persistConversation(record: ConversationRecord): void {
    this.store?.saveConversation({
      session: record.session,
      baseKey: record.baseKey,
      viaFork: record.viaFork,
      lastSeenSeq: record.lastSeenSeq,
      live: record.live,
      updatedAt: record.lastUsedAt,
      ...(record.readOnly !== undefined ? { readOnly: record.readOnly } : {}),
    });
  }
}
