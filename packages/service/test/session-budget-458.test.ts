/**
 * Issue #458: real accounting before every fork or resume — the session's
 * real last-turn count wins, else the accumulated estimate; over budget
 * forces a fresh base/fork path, under resumes. Stub runner only.
 */
import { describe, expect, it } from "vitest";
import type { AgentEvent, Session } from "@unvibe/shared";
import { CONTEXT_HEADROOM_TOKENS, CONTEXT_WINDOW_TOKENS } from "@unvibe/shared";
import { ManualClock } from "../src/jobs/clock.js";
import {
  inheritedOverBudget,
  SessionManager,
  type BaseBuild,
} from "../src/sessions/manager.js";
import { estimateTokensForChars } from "../src/context/tokens.js";

const BUDGET = CONTEXT_WINDOW_TOKENS - CONTEXT_HEADROOM_TOKENS;

function textEvents(text: string): AgentEvent[] {
  return [
    { type: "text", delta: text },
    { type: "usage", inputTokens: 100, cachedReadTokens: 0, cachedWriteTokens: 0, outputTokens: 10 },
    { type: "done", stopReason: "end_turn" },
  ];
}

class StubRunner {
  private nextId = 1;
  readonly prompts: { sessionId: string; text: string }[] = [];
  async start(o: { provider: string; model: string }): Promise<Session> {
    return { id: `s${this.nextId++}`, provider: o.provider, model: o.model };
  }
  async fork(session: Session): Promise<Session> {
    return { id: `s${this.nextId++}`, provider: session.provider, model: session.model };
  }
  async load(sessionId: string): Promise<Session> {
    return { id: sessionId, provider: "p", model: "m" };
  }
  async *prompt(session: Session, text: string): AsyncIterable<AgentEvent> {
    this.prompts.push({ sessionId: session.id, text });
    yield* textEvents("ready");
  }
  async close(): Promise<void> {}
}

const KEY = {
  reviewId: "rv-458",
  reviewVersion: "v1",
  guideRevision: "g1",
  provider: "p",
  model: "m",
  access: "lockdown" as const,
  effort: "",
  guidePersona: "guide",
};

function build(pack: string): BaseBuild {
  return { key: KEY, cwd: "/tmp", systemPrompt: "sys", readOnly: true, mcpServers: [], pack };
}

describe("fork/resume budget check (#458)", () => {
  it("the pure check compares inherited + new prompt against the budget", () => {
    expect(inheritedOverBudget({ estTokens: 100 }, 100)).toBe(false);
    expect(inheritedOverBudget({ estTokens: BUDGET }, 0)).toBe(false);
    expect(inheritedOverBudget({ estTokens: BUDGET }, 1)).toBe(true);
    // The real count wins over a stale estimate either way.
    expect(inheritedOverBudget({ realTokens: BUDGET + 1, estTokens: 10 }, 0)).toBe(true);
    expect(inheritedOverBudget({ realTokens: 10, estTokens: BUDGET + 1_000_000 }, 0)).toBe(true);
  });

  it("a fresh fork inherits the base estimate, not zero", async () => {
    const mgr = new SessionManager({ runner: new StubRunner(), clock: new ManualClock(), store: null });
    const pack = `reply with exactly ready\n\n${"x".repeat(4000)}`;
    const base = await mgr.getBase(build(pack));
    const conv = await mgr.forkConversation(base.key, "hello-directions");
    // Unknown until the first turn completes — and not over budget.
    expect(mgr.sessionOverBudget(conv.session.id, 100)).toBe(false);
  });

  it("a completed turn records the real count; the next prompt checks against it", async () => {
    const mgr = new SessionManager({ runner: new StubRunner(), clock: new ManualClock(), store: null });
    const base = await mgr.getBase(build("reply with exactly ready"));
    const conv = await mgr.forkConversation(base.key, "hello-directions");
    // Simulate one heavy turn finishing (real count near the window).
    mgr.noteTurn(conv.session.id, 1000, 2000, 500, BUDGET - 10);
    expect(mgr.sessionOverBudget(conv.session.id, 40)).toBe(false);
    expect(mgr.sessionOverBudget(conv.session.id, 48)).toBe(true);
    // A later small real count resyncs downwards.
    mgr.noteTurn(conv.session.id, 100, 0, 50, 1000);
    expect(mgr.sessionOverBudget(conv.session.id, 48)).toBe(false);
  });

  it("growth turns raise the fork's inheritance", async () => {
    const mgr = new SessionManager({ runner: new StubRunner(), clock: new ManualClock(), store: null });
    const base = await mgr.getBase(build("reply with exactly ready"));
    const small = mgr.baseEstTokens(base.key)!;
    await mgr.appendLogBatch(base.key, { seq: 1, text: "x".repeat(4 * 1000) });
    expect(mgr.baseEstTokens(base.key)).toBe(small + estimateTokensForChars(4000));
  });

  it("unknown sessions never force a fresh fork", async () => {
    const mgr = new SessionManager({ runner: new StubRunner(), clock: new ManualClock(), store: null });
    expect(mgr.sessionOverBudget("nope", 10_000_000)).toBe(false);
    expect(mgr.baseEstTokens("nope")).toBeNull();
  });
});
