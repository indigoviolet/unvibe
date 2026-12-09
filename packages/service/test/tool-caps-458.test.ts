/**
 * Issue #458: every Unvibe MCP tool result is capped (~25k tokens) with a
 * "narrow your request" note; get_code pages through line ranges.
 * Fake commands only; no agents, no network beyond loopback.
 */
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { FakeCommandRunner } from "../src/exec/runner.js";
import { McpRegistry, type IssuedSession } from "../src/mcp/index.js";
import type { McpReviewData } from "../src/mcp/index.js";
import { createApp } from "../src/server.js";

const BIG = "code line ".repeat(400).trim(); // ~4k chars per card

function review(): McpReviewData {
  const cards = Array.from({ length: 40 }, (_, i) => ({
    id: `c${i}`,
    title: `Card ${i}`,
    text: `${BIG} (${i})`,
    pageId: "root",
    blocks: [{ id: "b1", type: "paragraph", text: `${BIG} (${i})` }],
  }));
  return {
    reviewId: "r1",
    headSha: "abc123",
    hunks: [
      {
        fileKey: "big",
        path: "src/big.py",
        contentHash: "huge",
        header: "@@ -1 +1 @@",
        newStart: 1,
        newEnd: 3000,
        text: Array.from({ length: 3000 }, (_, i) => `+line ${i} ${"x ".repeat(40)}`).join("\n"),
      },
    ],
    cards,
    pages: [{ id: "root", title: "Guide", kind: "root", cardIds: cards.map((c) => c.id) }],
    annotations: [],
    contributions: [],
    description: [{ id: "d1", text: "big PR" }],
  };
}

function makeRegistry(): { registry: McpRegistry; commands: FakeCommandRunner } {
  const commands = new FakeCommandRunner();
  const registry = new McpRegistry({
    reader: {
      getReview: async (id) => (id === "r1" ? review() : null),
      getWorktreePath: () => "/repo",
    },
    commands,
  });
  return { registry, commands };
}

const live: { base: string; close: () => Promise<void> }[] = [];
afterEach(async () => {
  while (live.length > 0) await live.pop()!.close();
});

async function serve(registry: McpRegistry): Promise<string> {
  const { app } = await createApp("test-token", { mcp: registry });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const addr = app.server.address() as AddressInfo;
  const base = `http://127.0.0.1:${addr.port}`;
  live.push({ base, close: () => app.close() });
  return base;
}

async function connect(base: string, issued: IssuedSession): Promise<Client> {
  const client = new Client({ name: "test", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(base + issued.path)));
  return client;
}

function textOf(result: unknown): string {
  const r = result as { content: { type: string; text: string }[]; isError?: boolean };
  return r.content.map((c) => c.text).join("\n");
}

describe("tool result caps (#458)", () => {
  it("get_item on a huge page truncates with a narrow-your-request note", async () => {
    const { registry } = makeRegistry();
    const base = await serve(registry);
    const client = await connect(base, registry.issueSession("r1", "s", "session"));
    try {
      const res = await client.callTool({ name: "get_item", arguments: { id: "page:root" } });
      expect((res as { isError?: boolean }).isError ?? false).toBe(false);
      const text = textOf(res);
      expect(text.length).toBeLessThan(120_000);
      expect(text).toMatch(/truncated: \d+ more lines; narrowing|narrow/);
      expect(text).toContain("card:");
    } finally {
      await client.close();
    }
  });

  it("get_code pages a huge range with a truncation note", async () => {
    const { registry, commands } = makeRegistry();
    const file = Array.from({ length: 5000 }, (_, i) => `line ${i}`).join("\n") + "\n";
    commands.enqueue({ cmd: "git", args: ["show", "abc123:src/big.py"], stdout: file, stderr: "", code: 0 });
    const base = await serve(registry);
    const client = await connect(base, registry.issueSession("r1", "s", "session"));
    try {
      const res = await client.callTool({
        name: "get_code",
        arguments: { path: "src/big.py", lines: "1-5000" },
      });
      expect((res as { isError?: boolean }).isError ?? false).toBe(false);
      const text = textOf(res);
      expect(text).toMatch(/truncated: \d+ more lines/);
      expect(text).toContain("narrow the range");
      // First lines served; far tail withheld.
      expect(text).toContain("line 0");
      expect(text).not.toContain("line 4999");
    } finally {
      await client.close();
    }
  });

  it("get_hunk on a huge hunk truncates with a fetch hint", async () => {
    const { registry } = makeRegistry();
    const base = await serve(registry);
    const client = await connect(base, registry.issueSession("r1", "s", "session"));
    try {
      const res = await client.callTool({ name: "get_hunk", arguments: { id: "h:big:huge" } });
      expect((res as { isError?: boolean }).isError ?? false).toBe(false);
      const text = textOf(res);
      expect(text.length).toBeLessThan(120_000);
      expect(text).toMatch(/truncated: \d+ more lines/);
      expect(text).toContain("get_code");
    } finally {
      await client.close();
    }
  });

  it("small results pass through untouched", async () => {
    const { registry } = makeRegistry();
    const base = await serve(registry);
    const client = await connect(base, registry.issueSession("r1", "s", "session"));
    try {
      const res = await client.callTool({ name: "search_review", arguments: { query: "big PR" } });
      const text = textOf(res);
      expect(text).not.toContain("truncated:");
    } finally {
      await client.close();
    }
  });
});
