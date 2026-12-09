/**
 * Comment thread behaviour against the mock API (`VITE_MOCK=1`):
 * typed text survives unrelated WS patches, Discard clears the box on an
 * existing comment (deletes a new one), Cmd/Ctrl+Enter sends through the
 * comments route. Issue #301 removed the "Ask about this" header button:
 * the Reply box at the end of every thread is the way to ask the agent.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import type { Reply, Thread, ReviewSnapshot } from "@unvibe/shared";
import { api } from "../api/client.js";
import { NEW_THREAD_EVENT } from "../floating/SelectionToolbar.js";
import { useReview } from "../state/store.js";
import { ThreadView } from "./ThreadView.js";

const REVIEW_ID = "thread-test";

function mkReply(who: "you" | "agent", text: string, opts: { suggested?: boolean; suggestedQuestion?: boolean } = {}): import("@unvibe/shared").Reply {
  const esc = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return {
    id: `ans_${who}_${Math.random().toString(36).slice(2, 6)}`, seq: 1,
    kind: "comment",
    who,
    question: null,
    blocks: [{ type: "paragraph", id: "b1", text: esc, citations: [] }],
    revision: 1,
    undoStack: [],
    ...(opts.suggested ? { suggested: true } : {}),
    ...(opts.suggestedQuestion ? { suggestedQuestion: true } : {}),
  };
}

function thread(over: Partial<Thread> = {}): Thread {
  return {
    id: "ann_thread_test",
    type: "thread",
    anchor: {
      host: { kind: "block", blockId: "central#b1" },
      quotedText: "optional",
      prefix: "",
      suffix: "",
      position: 0,
      version: 1,
    },
    open: true,
    pinned: false,
    replies: [mkReply("you", "First message")],
    post: false,
    ...over,
  };
}

function seedSnapshot(): void {
  useReview.getState().clear();
  useReview.getState().setSnapshot({
    review: { id: REVIEW_ID, repoId: "r", branch: "b", versions: [], currentVersion: 1, guidePersonaId: "guide", createdAt: 0 },
    version: { n: 1, headSha: "abc", mergeBaseSha: "def", baseRef: "main", fetchedAt: 0, idMapping: {} },
    files: [],
    pages: [],
    annotations: [thread()],
    hunkStates: [],
    jobs: [],
    contributions: [],
    logTail: [],
    rev: 1,
  } as unknown as ReviewSnapshot);
}

beforeEach(() => {
  vi.useFakeTimers();
  seedSnapshot();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("ThreadView reply box", () => {
  test("typed text survives an unrelated WS patch", async () => {
    const found = useReview.getState().snapshot?.annotations[0] as Thread;
    render(<MemoryRouter><ThreadView reviewId={REVIEW_ID} thread={found} /></MemoryRouter>);
    const box = screen.getByLabelText("Reply") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "unsent draft" } });
    expect(box).toHaveValue("unsent draft");
    // An unrelated patch (jobs list) re-renders everything else on the page.
    const snap = useReview.getState().snapshot!;
    useReview.getState().applyEvent({
      type: "patch",
      baseRev: snap.rev,
      headRev: snap.rev + 1,
      ops: [{ op: "replace", path: "/jobs", value: [] }],
    });
    expect(screen.getByLabelText("Reply")).toHaveValue("unsent draft");
  });

  test("Discard clears the follow-up draft locally, with no server draft write", async () => {
    const found = useReview.getState().snapshot?.annotations[0] as Thread;
    const updateSpy = vi.spyOn(api, "updateComment").mockResolvedValue({ ok: true });
    render(<MemoryRouter><ThreadView reviewId={REVIEW_ID} thread={found} /></MemoryRouter>);
    try {
      const box = screen.getByLabelText("Reply") as HTMLTextAreaElement;
      fireEvent.change(box, { target: { value: "to clear" } });
      fireEvent.click(screen.getByRole("button", { name: "Clear" }));
      // Issue #444: the draft lives in localStorage now — Discard never
      // PATCHes a draft field, and clears the stored value.
      expect(updateSpy).not.toHaveBeenCalled();
      expect(window.localStorage.getItem(`unvibe:draft:${REVIEW_ID}:${found.id}:followup`)).toBeNull();
      await vi.advanceTimersByTimeAsync(500);
      expect(screen.getByLabelText("Reply")).toHaveValue("");
    } finally {
      updateSpy.mockRestore();
    }
  });

  test("a reply asks the agent, never the comments route", async () => {
    const commenting = thread({ replies: [mkReply("you", "Nit")] });
    useReview.getState().setSnapshot({ ...useReview.getState().snapshot!, annotations: [commenting] });
    const actionSpy = vi.spyOn(api, "action").mockResolvedValue({ accepted: true, annotationId: "ann_new" });
    const replySpy = vi.spyOn(api, "replyComment").mockResolvedValue({ ok: true });
    render(<MemoryRouter><ThreadView reviewId={REVIEW_ID} thread={commenting} /></MemoryRouter>);
    try {
      const box = screen.getByLabelText("Reply") as HTMLTextAreaElement;
      fireEvent.change(box, { target: { value: "And then?" } });
      fireEvent.click(screen.getByRole("button", { name: "Reply" }));
      expect(actionSpy).toHaveBeenCalledWith(REVIEW_ID, {
        kind: "reply",
        annotationId: commenting.id,
        message: "And then?",
      });
      expect(replySpy).not.toHaveBeenCalled();
    } finally {
      actionSpy.mockRestore();
      replySpy.mockRestore();
    }
  });

  test("a new comment offers Save and deletes on Discard", async () => {
    const fresh = thread({ replies: [] });
    useReview.getState().setSnapshot({ ...useReview.getState().snapshot!, annotations: [fresh] });
    const deleteSpy = vi.spyOn(api, "deleteComment").mockResolvedValue({ ok: true });
    render(<MemoryRouter><ThreadView reviewId={REVIEW_ID} thread={fresh} /></MemoryRouter>);
    try {
      expect(screen.getByLabelText("New comment")).toHaveAttribute("placeholder", "Write a comment…");
      expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Discard" }));
      expect(deleteSpy).toHaveBeenCalledWith(REVIEW_ID, fresh.id);
    } finally {
      deleteSpy.mockRestore();
    }
  });

  test("comments carry the Outbox control", async () => {
    const commenting = thread({ replies: [mkReply("you", "Nit")], post: true });
    useReview.getState().setSnapshot({ ...useReview.getState().snapshot!, annotations: [commenting] });
    render(<MemoryRouter><ThreadView reviewId={REVIEW_ID} thread={commenting} /></MemoryRouter>);
    expect(screen.getByRole("button", { name: /Remove from the Outbox/ })).toBeVisible();
  });
});

describe("ThreadView ask-about removal (issue #301)", () => {
  test("no Ask about this button: the Reply box already asks the agent", async () => {
    const commenting = thread({ replies: [mkReply("you", "Why is this so?")] });
    useReview.getState().setSnapshot({ ...useReview.getState().snapshot!, annotations: [commenting] });
    const actionSpy = vi.spyOn(api, "action");
    render(<MemoryRouter><ThreadView reviewId={REVIEW_ID} thread={commenting} /></MemoryRouter>);
    try {
      expect(screen.queryByRole("button", { name: "Ask about this" })).toBeNull();
      expect(actionSpy).not.toHaveBeenCalled();
      // The Reply box is the way to ask.
      expect(screen.getByLabelText("Reply")).toBeInTheDocument();
    } finally {
      actionSpy.mockRestore();
    }
  });
});
describe("Ask thread entries (issue #315)", () => {
  function mkAgent(kind: "ask" | "explain", question: string): Reply {
    return {
      id: `ans_${kind}_${Math.random().toString(36).slice(2, 6)}`, seq: 1,
      kind,
      who: "agent",
      question,
      blocks: [{ type: "paragraph", id: "b1", text: "An answer.", citations: [] }],
      revision: 1,
      undoStack: [],
    };
  }

  function seedAsk(): { q: Element | null; a: Element | null } {
    const asking = thread({ replies: [mkAgent("ask", "What is line folding?")] });
    useReview.getState().setSnapshot({ ...useReview.getState().snapshot!, annotations: [asking] });
    const found = useReview.getState().snapshot?.annotations[0] as Thread;
    const { container } = render(<MemoryRouter><ThreadView reviewId={REVIEW_ID} thread={found} /></MemoryRouter>);
    return {
      q: container.querySelector("[data-ask-question]"),
      a: container.querySelector("[data-ask-answer]"),
    };
  }

  test("the question entry is the reviewer avatar plus text, named for screen readers", () => {
    const { q } = seedAsk();
    expect(q).not.toBeNull();
    expect(q?.querySelector(".av.you")).not.toBeNull();
    expect(q).toHaveTextContent("What is line folding?");
    // No comment chip, no "Reviewer comment" label — the avatar says
    // who's speaking; the accessible name keeps them distinguishable.
    expect(q?.querySelector(".kind")).toBeNull();
    expect(q?.querySelector(".ans-q")).toBeNull();
    expect(q).not.toHaveTextContent("Reviewer comment");
    expect(q?.getAttribute("aria-label")).toBe("Your question");
  });

  test("the answer entry is the AI avatar plus body, named for screen readers", () => {
    const { a } = seedAsk();
    expect(a).not.toBeNull();
    expect(a?.querySelector(".av.ai")).not.toBeNull();
    expect(a).toHaveTextContent("An answer.");
    // No ask chip, no question heading; the toolbar stays.
    expect(a?.querySelector(".kind")).toBeNull();
    expect(a?.querySelector(".ans-q")).toBeNull();
    expect(a?.getAttribute("aria-label")).toBe("Agent answer");
    expect(a?.querySelector(".ctl")).not.toBeNull();
  });

  test("explain replies show the avatar only, named for screen readers", () => {
    const explaining = thread({ replies: [mkAgent("explain", "Why is this so?")] });
    useReview.getState().setSnapshot({ ...useReview.getState().snapshot!, annotations: [explaining] });
    const found = useReview.getState().snapshot?.annotations[0] as Thread;
    const { container } = render(<MemoryRouter><ThreadView reviewId={REVIEW_ID} thread={found} /></MemoryRouter>);
    const reply = container.querySelector('[data-reply][data-kind="explain"]');
    expect(reply?.querySelector(".av.ai")).not.toBeNull();
    expect(reply?.querySelector(".kind")).toBeNull();
    expect(reply?.querySelector(".ans-q")).toBeNull();
    expect(reply?.getAttribute("aria-label")).toBe("Agent explanation");
    expect(reply?.querySelector(".ctl")).not.toBeNull();
  });

  test("real reviewer comments show the avatar only", () => {
    const found = useReview.getState().snapshot?.annotations[0] as Thread;
    const { container } = render(<MemoryRouter><ThreadView reviewId={REVIEW_ID} thread={found} /></MemoryRouter>);
    const reply = container.querySelector('[data-reply][data-kind="comment"]');
    expect(reply?.querySelector(".av.you")).not.toBeNull();
    expect(reply?.querySelector(".kind")).toBeNull();
    expect(reply?.querySelector(".ans-q")).toBeNull();
    expect(reply?.querySelector(".outbox-mark")).toBeNull();
    expect(reply).not.toHaveTextContent("Reviewer comment");
    expect(reply?.getAttribute("aria-label")).toBe("Reviewer comment");
  });
});

describe("ThreadView authorship (owner decision: icons, not text)", () => {
  test("the user's avatar is a person icon with a screen-reader name, and no visible author text", () => {
    const found = useReview.getState().snapshot?.annotations[0] as Thread;
    const { container } = render(<MemoryRouter><ThreadView reviewId={REVIEW_ID} thread={found} /></MemoryRouter>);
    const avatar = container.querySelector(".av.you");
    expect(avatar?.getAttribute("aria-label")).toBe("You");
    expect(avatar?.querySelector("svg")).not.toBeNull();
    // No visible "Me"/"You" text: the icon alone is the marker.
    expect(avatar?.textContent).toBe("");
    expect(container.querySelector(".msg .who")).toBeNull();
  });

  test("avatars float inline in the reply's first line; no heading row (issue #331)", () => {
    const found = useReview.getState().snapshot?.annotations[0] as Thread;
    const { container } = render(<MemoryRouter><ThreadView reviewId={REVIEW_ID} thread={found} /></MemoryRouter>);
    const reply = container.querySelector(".spike-reply");
    expect(reply).not.toBeNull();
    // No two-column avatar layout and no heading row: the avatar is a
    // direct child of the reply (floated inline by CSS) and the text
    // starts on its line.
    expect(reply?.querySelector(".spike-reply-main")).toBeNull();
    expect(reply?.querySelector(".spike-reply-head")).toBeNull();
    expect(reply?.firstElementChild?.classList.contains("av")).toBe(true);
  });
});

describe("ThreadView suggested comments (issue #163)", () => {
  function suggested(over: Partial<Thread> = {}): Thread {
    return thread({
      anchor: {
        host: { kind: "diff-line", fileKey: "conn", line: 82 },
        quotedText: "_OBSOLETE_FOLD_RE",
        prefix: "",
        suffix: "",
        position: 82,
        version: 1,
      },
      replies: [mkReply("agent", "Consider a boundary test.", { suggested: true })],
      post: false,
      ...over,
    });
  }

  function seedSuggested(s: Thread): void {
    useReview.getState().setSnapshot({ ...useReview.getState().snapshot!, annotations: [s] });
  }

  test("an AI-suggested comment has no reply box", () => {
    const s = suggested();
    seedSuggested(s);
    const { container } = render(<MemoryRouter><ThreadView reviewId={REVIEW_ID} thread={s} /></MemoryRouter>);
    // No composer at all: no textarea, no Reply/Save/Discard.
    expect(container.querySelector("textarea")).toBeNull();
    expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Discard" })).toBeNull();
    // The suggestion text itself still shows.
    expect(screen.getByText("Consider a boundary test.")).toBeInTheDocument();
  });

  test("a suggestion keeps Outbox, delete and close (no ask-about)", () => {
    const s = suggested();
    seedSuggested(s);
    render(<MemoryRouter><ThreadView reviewId={REVIEW_ID} thread={s} /></MemoryRouter>);
    expect(screen.queryByRole("button", { name: "Ask about this" })).toBeNull();
    expect(screen.getByRole("button", { name: /Add to Outbox/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete thread" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
  });

  test("a user comment keeps its reply box", () => {
    const commenting = thread({ replies: [mkReply("you", "Nit")] });
    useReview.getState().setSnapshot({ ...useReview.getState().snapshot!, annotations: [commenting] });
    render(<MemoryRouter><ThreadView reviewId={REVIEW_ID} thread={commenting} /></MemoryRouter>);
    expect(screen.getByLabelText("Reply")).toBeInTheDocument();
  });

  test("a suggested question is tagged apart from findings, with no reply box", () => {
    const s = suggested({
      replies: [mkReply("agent", "Is this covered?", { suggested: true, suggestedQuestion: true })],
    });
    seedSuggested(s);
    const { container } = render(<MemoryRouter><ThreadView reviewId={REVIEW_ID} thread={s} /></MemoryRouter>);
    expect(screen.getByText("Suggested question")).toBeInTheDocument();
    expect(container.querySelector("textarea")).toBeNull();
    // Same suggestion controls as findings minus ask-about (#301):
    // Outbox, delete, close.
    expect(screen.queryByRole("button", { name: "Ask about this" })).toBeNull();
  });

  test("a finding suggestion carries no question tag", () => {
    const s = suggested();
    seedSuggested(s);
    render(<MemoryRouter><ThreadView reviewId={REVIEW_ID} thread={s} /></MemoryRouter>);
    expect(screen.queryByText("Suggested question")).toBeNull();
  });

  test("code-anchored quotes render upright mono; prose quotes stay italic", () => {
    const code = thread({
      anchor: {
        host: { kind: "diff-line", fileKey: "conn", line: 86 },
        quotedText: '"\\r\\n" not in value',
        prefix: "",
        suffix: "",
        position: 0,
        version: 1,
      },
    });
    const first = render(<MemoryRouter><ThreadView reviewId={REVIEW_ID} thread={code} /></MemoryRouter>);
    expect(first.container.querySelector(".mq")).not.toBeNull();
    expect(first.container.querySelector(".mq")).toHaveClass("code");
    first.unmount();
    cleanup();
    const prose = thread();
    const second = render(<MemoryRouter><ThreadView reviewId={REVIEW_ID} thread={prose} /></MemoryRouter>);
    expect(second.container.querySelector(".mq")).not.toBeNull();
    expect(second.container.querySelector(".mq")).not.toHaveClass("code");
  });
});

describe("ThreadView per-reply delete + quote chip (issue #364)", () => {
  function askThread(): Thread {
    return thread({
      replies: [
        {
          id: "ans_ask1",
          kind: "ask",
          who: "agent",
          seq: 1,
          question: "What does this do?",
          blocks: [{ type: "paragraph", id: "b1", text: "It folds lines.", citations: [] }],
          revision: 1,
          undoStack: [],
        } as Reply,
        mkReply("you", "Thanks"),
      ],
    });
  }

  test("every reply has a delete control; deleting calls deleteReply with no confirm", async () => {
    const t = askThread();
    const delSpy = vi.spyOn(api, "deleteReply").mockResolvedValue({ ok: true });
    try {
      render(<MemoryRouter><ThreadView reviewId={REVIEW_ID} thread={t} /></MemoryRouter>);
      // Question entry + answer + comment reply: three delete controls.
      const dels = screen.getAllByRole("button", { name: "Delete reply" });
      expect(dels).toHaveLength(3);
      fireEvent.click(dels[0]);
      expect(delSpy).toHaveBeenCalledWith(REVIEW_ID, t.id, "ans_ask1");
    } finally {
      delSpy.mockRestore();
    }
  });

  test("Ask inside a thread shows its quote as a chip in the Reply box; removing drops it", () => {
    const t = askThread();
    render(<MemoryRouter><ThreadView reviewId={REVIEW_ID} thread={t} /></MemoryRouter>);
    expect(screen.queryByText("selected words", { exact: false })).toBeNull();
    act(() => {
      window.dispatchEvent(
        new CustomEvent(NEW_THREAD_EVENT, {
        detail: { threadId: t.id, quote: "selected words", kind: "ask", anchor: { where: "block", blockId: "central#b1" } },
        }),
      );
    });
    expect(screen.getByText("selected words", { exact: false })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remove quote" }));
    expect(screen.queryByText("selected words", { exact: false })).toBeNull();
  });

  test("sending with a quote chip asks in-thread; without it replies", async () => {
    const t = askThread();
    const actionSpy = vi.spyOn(api, "action").mockResolvedValue({ accepted: true } as never);
    try {
      render(<MemoryRouter><ThreadView reviewId={REVIEW_ID} thread={t} /></MemoryRouter>);
      window.dispatchEvent(
        new CustomEvent(NEW_THREAD_EVENT, {
          detail: { threadId: t.id, quote: "selected words", kind: "ask", anchor: { where: "block", blockId: "central#b1" } },
        }),
      );
      fireEvent.change(screen.getByLabelText("Reply"), { target: { value: "my question" } });
      fireEvent.click(screen.getByRole("button", { name: "Reply" }));
      expect(actionSpy).toHaveBeenCalledWith(
        REVIEW_ID,
        expect.objectContaining({ kind: "ask", threadId: t.id, quote: "selected words", message: "my question" }),
      );
    } finally {
      actionSpy.mockRestore();
    }
  });

  test("the quote line (not each answer) links back to the quoted passage", () => {
    // Issue #457: the per-answer eye button is gone — the whole quote
    // line is the passage link (jump icon + muted quote, one per thread).
    const t = askThread();
    const { container } = render(<MemoryRouter><ThreadView reviewId={REVIEW_ID} thread={t} /></MemoryRouter>);
    expect(container.querySelector("[data-src-link]")).toBeNull();
    const jump = container.querySelector(`[data-jump-thread="${t.id}"]`);
    expect(jump).not.toBeNull();
    expect(jump?.getAttribute("aria-label")).toBe("Show in guide");
    expect(jump?.getAttribute("data-tip")).toBe("Show in guide");
    expect(jump?.querySelector("svg")).not.toBeNull();
    expect(jump?.textContent).toContain("On \u201c");
  });

  test("a tombstoned turn stays in place with Undelete; counts skip it", () => {
    const t = askThread();
    t.replies.push(mkReply("you", "Third"));
    (t.replies[1] as Reply).deletedAt = 123;
    const secondId = t.replies[1].id;
    const undeleteSpy = vi.spyOn(api, "undeleteReply").mockResolvedValue({ ok: true });
    try {
      const { container } = render(<MemoryRouter><ThreadView reviewId={REVIEW_ID} thread={t} /></MemoryRouter>);
      // Same turn wrapper and position, tombstone instead of the comment.
      const turns = container.querySelectorAll(":scope .turn");
      expect(turns).toHaveLength(3);
      const tomb = container.querySelector(`[data-tombstone="${secondId}"]`);
      expect(tomb).not.toBeNull();
      expect(tomb).toHaveTextContent(/Reply deleted/);
      // The tombstone keeps the reply id so in-thread links still land.
      expect(tomb?.getAttribute("id")).toBe(secondId);
      // Live-turn count only (2 live turns -> "1 reply").
      expect(container.querySelector(".count")?.textContent).toMatch(/1 reply/);
      fireEvent.click(screen.getByRole("button", { name: "Undelete" }));
      expect(undeleteSpy).toHaveBeenCalledWith(REVIEW_ID, t.id, secondId);
    } finally {
      undeleteSpy.mockRestore();
    }
  });
});
