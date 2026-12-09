/**
 * Issue #458: the follow-up "changed hunks" block lists only hunks this
 * thread is about (the anchor's hunk + hunks cited in the thread's turns);
 * everything else collapses to one count line. Fake data only.
 */
import { describe, expect, it } from "vitest";
import type { ReviewSnapshot, Thread } from "@unvibe/shared";
import { changedHunksSection } from "../src/interaction/l4.js";

function snapshotWithSince(): { snap: ReviewSnapshot; anchor: Thread["anchor"]; thread: Thread } {
  const files: ReviewSnapshot["files"] = [];
  for (let f = 0; f < 300; f++) {
    files.push({
      fileKey: `src-mod${f}-ts`,
      path: `src/mod${f}.ts`,
      category: "source",
      hunks: [
        {
          contentHash: `hash${f}`,
          header: `@@ -1,3 +1,4 @@ f`,
          newStart: 1,
          newEnd: 4,
          oldStart: 1,
          oldEnd: 3,
          added: 1,
          removed: 0,
          lines: [
            { kind: "ctx", oldLine: 1, newLine: 1, text: "a" },
            { kind: "add", newLine: 2, text: "b" },
          ],
        },
      ],
    });
  }
  const anchor: Thread["anchor"] = {
    version: 1,
    quotedText: "processItems",
    prefix: "",
    suffix: "",
    position: 0,
    host: { kind: "hunk", fileKey: "src-mod0-ts", contentHash: "hash0" },
  };
  const thread = {
    id: "ann_1",
    type: "thread",
    anchor,
    replies: [
      {
        id: "ans_a1",
        seq: 1,
        kind: "answer",
        who: "agent",
        revision: 1,
        question: "Why retry?",
        blocks: [
          {
            type: "paragraph",
            id: "t1b1",
            text: "Because of the queue.",
            citations: [{ target: "h:src-mod1-ts:hash1" }, { target: "h:src-mod2-ts:hash2" }],
          },
        ],
      },
    ],
    jobId: undefined,
    working: null,
    error: null,
  } as unknown as Thread;
  const snap = {
    review: {
      id: "rv-458c", repoId: "demo", branch: "b", prNumber: 1, versions: [],
      currentVersion: 1, guidePersonaId: "guide", createdAt: 0,
    },
    version: {
      n: 3, headSha: "abc", mergeBaseSha: "000", baseRef: "main", fetchedAt: 0, idMapping: {},
    },
    guideHead: { version: 1, sha: "abc" },
    files,
    ingest: { status: "ready" },
    pages: [],
    annotations: [thread],
    hunkStates: [],
    fileStates: [],
    viewPrefs: { showExistingComments: true, existingCommentsCollapsed: false, hideLevel: "uninteresting" },
    jobs: [],
    contributions: [],
    logTail: [],
    rev: 1,
    sinceHunks: {
      added: Array.from({ length: 180 }, (_, i) => `h:src-mod${i}-ts:hash${i}`),
      changed: Array.from({ length: 120 }, (_, i) => `h:src-mod${i + 180}-ts:hash${i + 180}`),
    },
  } as unknown as ReviewSnapshot;
  return { snap, anchor, thread };
}

describe("changed hunks section (#458)", () => {
  it("lists only thread-relevant hunks plus one count line", () => {
    const { snap, anchor, thread } = snapshotWithSince();
    const section = changedHunksSection(snap, anchor, thread);
    const lines = section.split("\n");
    // Anchor hunk + 2 cited hunks, then the count line for the other 297.
    expect(lines).toContain("h:src-mod0-ts:hash0");
    expect(lines).toContain("h:src-mod1-ts:hash1");
    expect(lines).toContain("h:src-mod2-ts:hash2");
    expect(lines).toHaveLength(4);
    expect(lines[3]).toMatch(/297 other hunks changed since this turn's version/);
    expect(lines[3]).toContain("get_hunk/get_code");
  });

  it("keeps (no changes) when nothing changed", () => {
    const { snap, anchor, thread } = snapshotWithSince();
    const quiet = { ...snap, version: { ...snap.version, n: 1 } } as ReviewSnapshot;
    expect(changedHunksSection(quiet, anchor, thread)).toBe("(no changes)");
  });

  it("emits only the count line when no relevant hunk changed", () => {
    const { snap, anchor } = snapshotWithSince();
    const farThread = {
      id: "ann_9", type: "thread", anchor,
      replies: [],
      jobId: undefined, working: null, error: null,
    } as unknown as Thread;
    // Anchor hunk hash0 IS in since (added[0]) — use an anchor outside since.
    const elsewhere: Thread["anchor"] = {
      version: 1, quotedText: "x", prefix: "", suffix: "", position: 0,
      host: { kind: "hunk", fileKey: "src-mod999-ts", contentHash: "nope" },
    };
    const section = changedHunksSection(snap, elsewhere, farThread);
    expect(section).toMatch(/^300 other hunks changed since this turn's version/);
  });
});
