/**
 * WS patch replay across a version change (issue #454): files leave the
 * stored snapshot, so patches must carry them if and only if they
 * change. Client-applied patches equal the server snapshot — including
 * after a Refresh-style mutate that replaces the files — and per-tick
 * patches never carry file ops.
 */
import { describe, expect, it } from "vitest";
import type { ReviewEvent, ReviewSnapshot, StatePatchOp } from "@unvibe/shared";
import { createApp } from "../src/server.js";

const authed = { authorization: "Bearer tok" };

/** Minimal RFC 6902 applier mirroring the web client's patch semantics. */
function applyOps(doc: unknown, ops: StatePatchOp[]): unknown {
  const root = JSON.parse(JSON.stringify(doc)) as unknown;
  for (const op of ops) {
    const segments = op.path
      .split("/")
      .slice(1)
      .map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"));
    let node: unknown = root;
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i];
      if (Array.isArray(node)) node = node[Number(seg)];
      else node = (node as Record<string, unknown>)[seg];
    }
    const last = segments[segments.length - 1];
    if (Array.isArray(node)) {
      const idx = last === "-" ? node.length : Number(last);
      if (op.op === "remove") node.splice(idx, 1);
      else if (op.op === "add") node.splice(idx, 0, (op as { value: unknown }).value);
      else node[idx] = (op as { value: unknown }).value;
    } else {
      const obj = node as Record<string, unknown>;
      if (op.op === "remove") delete obj[last];
      else obj[last] = (op as { value: unknown }).value;
    }
  }
  return root;
}

function replay(initial: ReviewSnapshot, patches: Extract<ReviewEvent, { type: "patch" }>[]): unknown {
  let rev = initial.rev;
  let replayed: unknown = initial;
  for (const p of patches) {
    expect(p.baseRev).toBe(rev);
    replayed = applyOps(replayed, p.ops);
    (replayed as ReviewSnapshot).rev = p.headRev;
    rev = p.headRev;
  }
  return replayed;
}

function hunk(hash: string) {
  return {
    contentHash: hash,
    header: "@@ -1 +1 @@",
    newStart: 1,
    newEnd: 1,
    oldStart: 1,
    oldEnd: 1,
    added: 1,
    removed: 0,
    lines: [{ kind: "add", newLine: 1, text: "x" }],
  };
}

describe("WS patch replay across a version change (#454)", () => {
  it("per-tick patches carry no file ops; a version change replays exactly", async () => {
    const { app, ctx } = await createApp("tok");
    try {
      const created = await app.inject({ method: "POST", url: "/api/reviews", headers: authed, payload: { repoId: "demo" } });
      expect(created.statusCode).toBe(201);
      const id = (created.json() as ReviewSnapshot).review.id;

      const patches: Extract<ReviewEvent, { type: "patch" }>[] = [];
      const unsub = ctx.bus.subscribe(id, (event) => {
        if (event.type === "patch") patches.push(event);
      });
      const initial = JSON.parse(JSON.stringify(ctx.reviews.getSnapshot(id))) as ReviewSnapshot;
      try {
        // A per-tick style write (no file change).
        await ctx.reviews.mutate(id, (draft) => {
          draft.logTail.push({ seq: 1, kind: "note", payload: {}, scope: { scope: "global" } });
        }, "tick");
        expect(patches.length).toBeGreaterThan(0);
        for (const p of patches) {
          for (const o of p.ops) {
            expect(o.path === "/files" || o.path.startsWith("/files/")).toBe(false);
          }
        }
        // A Refresh-style version change: new files + new version.
        const v2files = [
          { fileKey: "f1", path: "a.py", category: "source", hunks: [hunk("h-new")] },
        ] as ReviewSnapshot["files"];
        await ctx.reviews.mutate(id, (draft) => {
          draft.version = { n: 2, headSha: "new", mergeBaseSha: "m", baseRef: "main", fetchedAt: 2, idMapping: {} };
          draft.files = v2files;
        }, "refresh");
        const filePatches = patches.filter((p) => p.ops.some((o) => o.path === "/files" || o.path.startsWith("/files/")));
        expect(filePatches.length).toBeGreaterThan(0);
      } finally {
        unsub();
      }

      const final = ctx.reviews.getSnapshot(id);
      expect(final).not.toBeNull();
      expect(replay(initial, patches)).toEqual(JSON.parse(JSON.stringify(final)));
      expect(final!.files.map((f) => f.path)).toEqual(["a.py"]);
      expect(final!.version.n).toBe(2);
    } finally {
      await app.close();
    }
  });
});
