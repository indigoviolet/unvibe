/**
 * Issue #458: a rebuild never swaps the base out from under an action
 * mid-flight — forks taken before the rebuild keep working on their own
 * session. Stub runner only; no agents.
 */
import { describe, expect, it } from "vitest";
import type { AgentEvent, AgentRunner, McpServerConfig, Session } from "@unvibe/shared";
import { ManualClock } from "../src/jobs/clock.js";
import { SessionManager, type BaseBuild } from "../src/sessions/manager.js";

function textEvents(text: string): AgentEvent[] {
  return [
    { type: "text", delta: text },
    { type: "usage", inputTokens: 100, cachedReadTokens: 0, cachedWriteTokens: 0, outputTokens: 10 },
    { type: "done", stopReason: "end_turn" },
  ];
}

/** Runner whose turns on a matching prompt wait for an explicit release. */
class GatedRunner implements AgentRunner {
  private nextId = 1;
  readonly prompts: { sessionId: string; text: string }[] = [];
  readonly closed: string[] = [];
  private release: (() => void) | null = null;
  private gate: Promise<void> | null = null;

  private spawn(provider: string, model: string): Session {
    return { id: `s${this.nextId++}`, provider, model };
  }

  async start(o: { provider: string; model: string; cwd: string; systemPrompt: string; mcpServers: McpServerConfig[] }): Promise<Session> {
    void o;
    return this.spawn(o.provider, o.model);
  }

  async fork(session: Session): Promise<Session> {
    return this.spawn(session.provider, session.model);
  }

  async load(sessionId: string): Promise<Session> {
    return { id: sessionId, provider: "p", model: "m" };
  }

  async *prompt(session: Session, text: string): AsyncIterable<AgentEvent> {
    this.prompts.push({ sessionId: session.id, text });
    if (text.includes("FIRST-MESSAGE") && this.gate) await this.gate;
    if (text.includes("reply with exactly")) {
      yield* textEvents("ready");
    } else {
      yield* textEvents("fork-reply");
    }
  }

  async close(session: Session): Promise<void> {
    this.closed.push(session.id);
  }

  hold(): void {
    this.gate = new Promise<void>((res) => {
      this.release = res;
    });
  }

  free(): void {
    this.release?.();
    this.gate = null;
  }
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
  return {
    key: KEY,
    cwd: "/tmp",
    systemPrompt: "sys",
    readOnly: true,
    mcpServers: [],
    pack: `reply with exactly ready\n\n${pack}`,
  };
}

describe("rebuild while a fork is in flight (#458)", () => {
  it("the in-flight fork lands on its own session; the new base serves later forks", async () => {
    const runner = new GatedRunner();
    const mgr = new SessionManager({ runner, clock: new ManualClock(), store: null });
    const first = await mgr.getBase(build("pack-one"));
    const oldBaseId = first.session.id;

    runner.hold();
    const forkPromise = mgr.forkConversation(first.key, "FIRST-MESSAGE hello");
    // Wait until the fork's first message is inside the turn.
    for (let i = 0; i < 200 && !runner.prompts.some((p) => p.text.includes("FIRST-MESSAGE")); i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(runner.prompts.some((p) => p.text.includes("FIRST-MESSAGE"))).toBe(true);

    // The rebuild swaps the base mid-flight: drop + rebuild fresh.
    await mgr.invalidateBase(first.key);
    expect(runner.closed).toContain(oldBaseId);
    const second = await mgr.getBase(build("pack-one"));
    expect(second.fresh).toBe(true);
    expect(second.session.id).not.toBe(oldBaseId);

    runner.free();
    const forked = await forkPromise;
    // The fork completed on its own (pre-rebuild) session, untouched by
    // the swap — and it stays usable afterwards.
    expect(runner.closed).not.toContain(forked.session.id);
    expect(forked.text).toContain("fork-reply");
    const after = await mgr.sendOnConversation(forked.session.id, "follow-up");
    expect(after.text).toContain("fork-reply");
    // Later forks come from the new base.
    const later = await mgr.forkConversation(second.key, "SECOND hello");
    expect(later.session.id).not.toBe(forked.session.id);
    expect(runner.prompts.filter((p) => p.text.includes("SECOND"))).toHaveLength(1);
  });

  it("rebuild carries the log cursor: no re-append loop, no double count", async () => {
    const runner = new GatedRunner();
    const mgr = new SessionManager({ runner, clock: new ManualClock(), store: null });
    const first = await mgr.getBase(build("pack-one"));
    await mgr.appendLogBatch(first.key, { seq: 5, text: "batch-one" });
    await mgr.appendLogBatch(first.key, { seq: 9, text: "batch-two" });
    const before = mgr.baseEstTokens(first.key);
    expect(before).toBeGreaterThan(0);

    const swapped = await mgr.rebuildBaseSession(first.key);
    expect(swapped).not.toBeNull();
    // Old session closed, new session live under the same key.
    expect(runner.closed).toContain(first.session.id);
    const info = mgr.baseInfo(first.key);
    expect(info?.live).toBe(true);
    // The cursor carries: the fresh session absorbs the log, so growth
    // resumes after seq 9 instead of re-appending it (which would
    // re-trigger the appended-tokens threshold every turn).
    expect(info).not.toBeNull();
    expect(info?.logSeq).toBe(9);
    const afterEst = mgr.baseEstTokens(first.key);
    expect(afterEst).not.toBeNull();
    expect(afterEst!).toBeLessThan(before!);
  });
});
