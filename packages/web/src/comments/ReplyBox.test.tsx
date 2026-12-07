/**
 * Reply-box drafts (issue #444): unsent text lives in the browser's
 * localStorage (keyed by review + annotation + box), never in the
 * snapshot. Keystrokes make no server calls at all, so no save echo can
 * overwrite newer text and no per-keystroke patch re-renders the review.
 *
 * Guarantees kept from the #195/#203 generation rule: once a send or
 * discard is accepted the box is empty and stays empty — a stale
 * debounced write can never resurrect the sent text, including across
 * unmount while the send is in flight (#203). A failed send keeps the
 * text. Unsent text still persists (debounce + blur + unmount flush)
 * and restores on remount, so drafts survive reloads.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { api } from "../api/client.js";
import { ReplyBox } from "./ReplyBox.js";

const REVIEW_ID = "reply-test";

let annSeq = 0;
function annId(): string {
  annSeq += 1;
  return `ann_reply_${annSeq}`;
}

function key(ann: string, slot = "reply"): string {
  return `unvibe:draft:${REVIEW_ID}:${ann}:${slot}`;
}

function show(
  ann: string,
  over: Partial<React.ComponentProps<typeof ReplyBox>> = {},
): {
  resolveSend: (v: unknown) => void;
  rejectSend: (e: unknown) => void;
} {
  let resolveSend!: (v: unknown) => void;
  let rejectSend!: (e: unknown) => void;
  const sendGate = new Promise<unknown>((res, rej) => {
    resolveSend = res;
    rejectSend = rej;
  });
  render(
    <ReplyBox
      reviewId={REVIEW_ID}
      annotationId={ann}
      placeholder="Ask a follow-up…"
      ariaLabel="Ask a follow-up"
      sendLabel="Reply"
      discardLabel="Discard"
      onSend={() => sendGate}
      onDiscard={() => Promise.resolve()}
      {...over}
    />,
  );
  return { resolveSend, rejectSend };
}

function box(): HTMLTextAreaElement {
  return screen.getByLabelText("Ask a follow-up") as HTMLTextAreaElement;
}

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  vi.spyOn(api, "updateComment").mockResolvedValue({ ok: true });
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("ReplyBox localStorage drafts", () => {
  test("typing persists through the debounce, with no server draft write", async () => {
    const ann = annId();
    show(ann);
    fireEvent.change(box(), { target: { value: "And why?" } });
    expect(api.updateComment).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(key(ann))).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(250);
    });
    expect(window.localStorage.getItem(key(ann))).toBe("And why?");
    expect(api.updateComment).not.toHaveBeenCalled();
  });

  test("blur flushes the draft at once", async () => {
    const ann = annId();
    show(ann);
    fireEvent.change(box(), { target: { value: "half typed" } });
    fireEvent.blur(box());
    expect(window.localStorage.getItem(key(ann))).toBe("half typed");
  });

  test("a late debounce tick cannot write the sent text back", async () => {
    const ann = annId();
    const { resolveSend } = show(ann);
    fireEvent.change(box(), { target: { value: "And why?" } });
    // Send before the 250ms debounce fires.
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    await act(async () => {
      resolveSend({});
    });
    expect(box().value).toBe("");
    expect(window.localStorage.getItem(key(ann))).toBeNull();
    // Past the debounce: nothing resurrects the sent text.
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(window.localStorage.getItem(key(ann))).toBeNull();
    expect(box().value).toBe("");
  });

  test("a failed send keeps the text and still persists it", async () => {
    const ann = annId();
    const { rejectSend } = show(ann);
    fireEvent.change(box(), { target: { value: "And why?" } });
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    await act(async () => {
      rejectSend(new Error("no agent"));
    });
    // Nothing the reader typed is lost.
    expect(box().value).toBe("And why?");
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(window.localStorage.getItem(key(ann))).toBe("And why?");
  });

  test("discard wins over a pending persist", async () => {
    const ann = annId();
    show(ann);
    fireEvent.change(box(), { target: { value: "never mind" } });
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    await act(async () => {});
    expect(box().value).toBe("");
    expect(window.localStorage.getItem(key(ann))).toBeNull();
    expect(api.updateComment).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(window.localStorage.getItem(key(ann))).toBeNull();
  });

  test("send in flight, then unmount (answer being written): the sent text is never resurrected", async () => {
    const ann = annId();
    const { resolveSend } = show(ann);
    fireEvent.change(box(), { target: { value: "And why?" } });
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    // #203: the card hides its reply box while the answer is written, so
    // the box unmounts before the send settles. The unmount flush must
    // not persist the consumed text — that would resurrect it as a
    // draft, and the remounted box would show it again.
    cleanup();
    await act(async () => {
      resolveSend({});
    });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(window.localStorage.getItem(key(ann))).toBeNull();
    // The remounted box (answer arrived) is empty.
    show(ann);
    expect(box().value).toBe("");
  });

  test("unsent text flushes on unmount and restores on remount", async () => {
    const ann = annId();
    show(ann);
    fireEvent.change(box(), { target: { value: "half typed" } });
    cleanup();
    expect(window.localStorage.getItem(key(ann))).toBe("half typed");

    show(ann);
    expect(box().value).toBe("half typed");
  });

  test("the reply and followup boxes keep separate drafts", async () => {
    const ann = annId();
    show(ann, { slot: "followup" });
    fireEvent.change(box(), { target: { value: "followup text" } });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(window.localStorage.getItem(key(ann, "followup"))).toBe("followup text");
    expect(window.localStorage.getItem(key(ann, "reply"))).toBeNull();
  });
});
