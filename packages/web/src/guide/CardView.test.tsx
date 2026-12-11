/**
 * Card immediate feedback (issue #46) against the mock API (`VITE_MOCK=1`):
 * Generate on a pending card and follow-up chips react on click — the
 * request is held open so the immediate state is asserted before it
 * returns. Plus footnote chips (issue #72): closed expansions render as
 * hidden chips on the citations line, never as full-width linkstub rows.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import type { Thread, Card, Job, ReviewSnapshot } from "@unvibe/shared";
import { api } from "../api/client.js";
import { Toast } from "../floating/Toast.js";
import { useReview } from "../state/store.js";
import { resetPersonasCache } from "../settings/usePersonas.js";
import { performFollowUp } from "./actions.js";
import { CardView } from "./CardView.js";

const REVIEW_ID = "card-test";

function card(over: Partial<Card> = {}): Card {
  return {
    id: "c1",
    pageId: "root",
    title: "Card",
    collapsed: false,
    revision: 1,
    blocks: [],
    undoStack: [],
    ...over,
  } as unknown as Card;
}

function seedSnapshot(cards: Card[], jobs: Job[] = [], annotations: Thread[] = []): void {
  useReview.getState().clear();
  useReview.getState().setSnapshot({
    review: { id: REVIEW_ID, repoId: "r", branch: "b", versions: [], currentVersion: 1, guidePersonaId: "guide", createdAt: 0 },
    version: { n: 1, headSha: "abc", mergeBaseSha: "def", baseRef: "main", fetchedAt: 0, idMapping: {} },
    files: [],
    pages: [{ id: "root", kind: "root", title: "Root", cards }],
    annotations,
    hunkStates: [],
    jobs,
    contributions: [],
    logTail: [],
    rev: 1,
  } as unknown as ReviewSnapshot);
}

function holdAction(): {
  resolveAction: (res: { accepted: boolean }) => void;
  restore: () => void;
} {
  let resolveAction!: (res: { accepted: boolean }) => void;
  const spy = vi.spyOn(api, "action").mockImplementation(
    () =>
      new Promise((resolve) => {
        resolveAction = resolve as never;
      }),
  );
  return { resolveAction: (res) => resolveAction(res), restore: () => spy.mockRestore() };
}

beforeEach(() => {
  vi.useRealTimers();
});

afterEach(() => {
  cleanup();
  useReview.getState().clear();
  vi.restoreAllMocks();
});

describe("CardView immediate feedback", () => {
  test("Generate on a pending card shows Writing… on click", () => {
    const pending = card({ pending: { label: "Go deeper", why: "More to say" } });
    seedSnapshot([pending]);
    const held = holdAction();
    try {
      render(
        <MemoryRouter>
        <CardView
          reviewId={REVIEW_ID}
          card={pending}
          lookupPage={() => undefined}
          onOpenPage={() => {}}
          onFollowUp={() => {}}
        />,
        </MemoryRouter>
      );
      fireEvent.click(screen.getByRole("button", { name: "Generate" }));
      // The Generate button is replaced by the placeholder indicator.
      expect(screen.queryByRole("button", { name: "Generate" })).toBeNull();
      expect(screen.getByRole("status")).toHaveTextContent("Writing…");
    } finally {
      held.restore();
    }
  });

  describe("pending cards while generating (issue #84)", () => {
    function renderPending(p: Card): void {
      render(
        <MemoryRouter>
        <CardView
          reviewId={REVIEW_ID}
          card={p}
          lookupPage={() => undefined}
          onOpenPage={() => {}}
          onFollowUp={() => {}}
        />,
        </MemoryRouter>
      );
    }

    test("a generating placeholder keeps its title and description", () => {
      const pending = card({
        title: "Go deeper",
        pending: { label: "Go deeper", why: "More to say" },
      });
      seedSnapshot([pending]);
      const held = holdAction();
      try {
        renderPending(pending);
        fireEvent.click(screen.getByRole("button", { name: "Generate" }));
        // Only the button gives way to the indicator; the label and the
        // one-line description stay visible in the same place.
        expect(screen.queryByRole("button", { name: "Generate" })).toBeNull();
        expect(screen.getByRole("status")).toHaveTextContent("Writing…");
        expect(document.querySelector("#C-c1 .pl")).toHaveTextContent("Go deeper");
        expect(document.querySelector("#C-c1 .why")).toHaveTextContent("More to say");
      } finally {
        held.restore();
      }
    });

    test("several generating placeholders each show their own title", () => {
      const first = card({
        id: "c1",
        title: "First card",
        pending: { label: "First card", why: "Why first" },
      });
      const second = card({
        id: "c2",
        title: "Second card",
        pending: { label: "Second card", why: "Why second" },
      });
      seedSnapshot([first, second]);
      render(
        <MemoryRouter>
        <>
          <CardView
            reviewId={REVIEW_ID}
            card={first}
            lookupPage={() => undefined}
            onOpenPage={() => {}}
            onFollowUp={() => {}}
          />
          <CardView
            reviewId={REVIEW_ID}
            card={second}
            lookupPage={() => undefined}
            onOpenPage={() => {}}
            onFollowUp={() => {}}
          />
        </>,
        </MemoryRouter>
      );
      act(() => {
        useReview.getState().beginInflight("c1", "generate");
        useReview.getState().beginInflight("c2", "generate");
      });
      expect(document.querySelector("#C-c1 .pl")).toHaveTextContent("First card");
      expect(document.querySelector("#C-c2 .pl")).toHaveTextContent("Second card");
      expect(screen.getAllByRole("status")).toHaveLength(2);
    });

    test("a placeholder with no stored title shows the pending label while busy", () => {
      const untitled = card({
        title: null,
        pending: { label: "Go deeper", why: "More to say" },
      });
      seedSnapshot([untitled]);
      renderPending(untitled);
      act(() => {
        useReview.getState().beginInflight("c1", "generate");
      });
      // The shared display title (issue #49): stored title, else the
      // pending label — never a blank row.
      expect(document.querySelector("#C-c1 .pl")).toHaveTextContent("Go deeper");
      expect(document.querySelector("#C-c1 .why")).toHaveTextContent("More to say");
    });

    test("a failed generate brings back the button with title and description", async () => {
      const pending = card({
        title: "Go deeper",
        pending: { label: "Go deeper", why: "More to say" },
      });
      seedSnapshot([pending]);
      const actionSpy = vi.spyOn(api, "action").mockRejectedValue(new Error("boom"));
      const reviewSpy = vi
        .spyOn(api, "review")
        .mockResolvedValue(useReview.getState().snapshot!);
      try {
        render(
          <MemoryRouter>
          <>
            <Toast />
            <CardView
              reviewId={REVIEW_ID}
              card={pending}
              lookupPage={() => undefined}
              onOpenPage={() => {}}
              onFollowUp={() => {}}
            />
          </>,
          </MemoryRouter>
        );
        fireEvent.click(screen.getByRole("button", { name: "Generate" }));
        // The error surfaces the way every other card action error does.
        expect(await screen.findByText(/Couldn't do that/)).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Generate" })).toBeEnabled();
        expect(document.querySelector("#C-c1 .pl")).toHaveTextContent("Go deeper");
        expect(document.querySelector("#C-c1 .why")).toHaveTextContent("More to say");
      } finally {
        actionSpy.mockRestore();
        reviewSpy.mockRestore();
      }
    });
  });

  test("a follow-up chip goes disabled/busy on click with an answer placeholder", () => {
    const withFollow = card({
      blocks: [
        { type: "paragraph", id: "b-p", text: "Some text.", citations: [] },
        { type: "follow-up", id: "b-f", items: [{ label: "Why?" }], citations: [] },
      ],
    });
    seedSnapshot([withFollow]);
    const held = holdAction();
    try {
      render(
        <MemoryRouter>
        <CardView
          reviewId={REVIEW_ID}
          card={withFollow}
          lookupPage={() => undefined}
          onOpenPage={() => {}}
          onFollowUp={(cardId, blockId, i) => performFollowUp(REVIEW_ID, cardId, blockId, i)}
        />,
        </MemoryRouter>
      );
      const chip = screen.getByRole("button", { name: "Why?" });
      fireEvent.click(chip);
      // The clicked chip cannot be double-clicked; the answer placeholder
      // shows where the expansion will land.
      expect(screen.getByRole("button", { name: "Working…" })).toBeDisabled();
      expect(screen.getByRole("status")).toHaveTextContent("Writing answer");
    } finally {
      held.restore();
    }
  });

  test("a live card job with no in-flight entry still shows busy (reload mid-rewrite)", () => {
    const live = {
      id: "job-slower-1",
      kind: "slower",
      provider: "claude",
      model: "m",
      reviewId: REVIEW_ID,
      priority: 100,
      state: "running",
      cardId: "c1",
    } as Job;
    seedSnapshot([card()], [live]);
    expect(useReview.getState().inflight).toEqual({});
    render(
      <MemoryRouter>
      <CardView
        reviewId={REVIEW_ID}
        card={card()}
        lookupPage={() => undefined}
        onOpenPage={() => {}}
        onFollowUp={() => {}}
      />,
      </MemoryRouter>
    );
    expect(document.getElementById("C-c1")?.className).toMatch(/rewriting/);
    expect(screen.getByRole("status")).toHaveTextContent("Rewriting…");
    expect(screen.getByRole("button", { name: "Use examples" })).toBeDisabled();
  });

  test("once the answer thread arrives, the chip placeholder is gone", () => {
    const withFollow = card({
      blocks: [
        { type: "paragraph", id: "b-p", text: "Some text.", citations: [] },
        { type: "follow-up", id: "b-f", items: [{ label: "Why?" }], citations: [] },
      ],
    });
    seedSnapshot([withFollow], [], [
      {
        id: "ann_ans",
        type: "thread",
        anchor: {
          host: { kind: "block", blockId: "c1#b-f" },
          quotedText: "Why?",
          prefix: "",
          suffix: "",
          position: 0,
          version: 1,
        },
        open: true,
        replies: [],
        post: false,
        working: "Writing answer",
      } as unknown as Thread,
    ]);
    render(
      <MemoryRouter>
      <CardView
        reviewId={REVIEW_ID}
        card={withFollow}
        lookupPage={() => undefined}
        onOpenPage={() => {}}
        onFollowUp={() => {}}
      />,
      </MemoryRouter>
    );
    // Chip entry set (answer thread arrived before the response
    // retargets): no second indicator under the chips. The answer
    // thread itself carries the working state (#273: expansions are
    // threads now, covered by journeys J15/J271) — nothing renders
    // here.
    act(() => {
      useReview.getState().beginInflight("followup:c1:b-f:0", "followup");
    });
    expect(document.querySelector(".ui-card.child.placeholder")).toBeNull();
  });

  test("Help me understand marks the card as rewriting on click", async () => {
    // Issue #422: the #418 menu needs the Explain-terms gate on.
    vi.spyOn(api, "settings").mockResolvedValue({
      experimental: { explainTerms: true, markdownDocs: false, designBrief: false },
    } as unknown as Awaited<ReturnType<typeof api.settings>>);
    seedSnapshot([card()]);
    const held = holdAction();
    try {
      render(
        <MemoryRouter>
        <CardView
          reviewId={REVIEW_ID}
          card={card()}
          lookupPage={() => undefined}
          onOpenPage={() => {}}
          onFollowUp={() => {}}
        />,
        </MemoryRouter>
      );
      // Issue #418: the button opens the menu; Simplify is today's press.
      const button = screen.getByRole("button", { name: "Help me understand" });
      await waitFor(() => expect(button).toHaveAttribute("aria-haspopup", "menu"));
      fireEvent.click(button);
      fireEvent.click(screen.getByRole("menuitem", { name: "Simplify" }));
      const section = document.getElementById("C-c1");
      expect(section?.className).toMatch(/rewriting/);
      expect(section?.getAttribute("aria-busy")).toBe("true");
      expect(screen.getByRole("status")).toHaveTextContent("Rewriting…");
      // Conflicting controls go disabled; the local collapse toggle stays on.
      expect(screen.getByRole("button", { name: "Use examples" })).toBeDisabled();
      expect(screen.getByRole("button", { name: "Collapse" })).toBeEnabled();
    } finally {
      held.restore();
    }
  });

  test("Help me understand is a plain Simplify press while the gate is off (issue #422)", async () => {
    vi.spyOn(api, "settings").mockResolvedValue({
      experimental: { explainTerms: false, markdownDocs: false, designBrief: false },
    } as unknown as Awaited<ReturnType<typeof api.settings>>);
    seedSnapshot([card()]);
    const held = holdAction();
    try {
      render(
        <MemoryRouter>
        <CardView
          reviewId={REVIEW_ID}
          card={card()}
          lookupPage={() => undefined}
          onOpenPage={() => {}}
          onFollowUp={() => {}}
        />,
        </MemoryRouter>
      );
      // One click runs Simplify at once: never a menu.
      const button = screen.getByRole("button", { name: "Help me understand" });
      await waitFor(() => expect(api.settings).toHaveBeenCalled());
      expect(button).not.toHaveAttribute("aria-haspopup", "menu");
      fireEvent.click(button);
      expect(screen.queryByRole("menuitem", { name: "Simplify" })).toBeNull();
      expect(document.getElementById("C-c1")?.className).toMatch(/rewriting/);
    } finally {
      held.restore();
    }
  });

describe("CardView titles (issue #49)", () => {
  test("an untitled card shows the fallback title in its header, never a blank row", () => {
    const untitled = card({
      title: null,
      blocks: [
        {
          type: "paragraph",
          id: "b1",
          text: "A single microphone cannot tell who is speaking because the childrens voices all sound the same in this recording",
          citations: [],
        },
      ],
    });
    seedSnapshot([untitled]);
    render(
      <MemoryRouter>
      <CardView
        reviewId={REVIEW_ID}
        card={untitled}
        lookupPage={() => undefined}
        onOpenPage={() => {}}
        onFollowUp={() => {}}
      />,
      </MemoryRouter>
    );
    const head = document.querySelector(".chead");
    expect(head).not.toBeNull();
    const h2 = head?.querySelector("h2.ct");
    expect(h2).not.toBeNull();
    expect(h2?.textContent?.endsWith("…")).toBe(true);
    // No body-prefix preview paragraph in the header.
    expect(head?.querySelector("p.cprev")).toBeNull();
  });

  test("a collapsed untitled card shows the fallback title", () => {
    const untitled = card({ title: null, collapsed: true });
    seedSnapshot([untitled]);
    render(
      <MemoryRouter>
      <CardView
        reviewId={REVIEW_ID}
        card={untitled}
        lookupPage={() => undefined}
        onOpenPage={() => {}}
        onFollowUp={() => {}}
      />,
      </MemoryRouter>
    );
    // Empty blocks: no title and no preview — but the row is just the
    // chevron, never a blank-looking preview.
    expect(document.querySelector("p.cprev")).toBeNull();
  });

  test("a titled card keeps its title", () => {
    const titled = card({ title: "The problem" });
    seedSnapshot([titled]);
    render(
      <MemoryRouter>
      <CardView
        reviewId={REVIEW_ID}
        card={titled}
        lookupPage={() => undefined}
        onOpenPage={() => {}}
        onFollowUp={() => {}}
      />,
      </MemoryRouter>
    );
    expect(document.querySelector("h2.ct")).toHaveTextContent("The problem");
  });
});

  test("closed expansions render footnote chips, not linkstub rows (issue #72)", () => {
    const withPara = card({
      blocks: [
        {
          type: "paragraph",
          id: "b-p",
          text: "The USB stream stays at 48 kHz.",
          citations: [{ target: "diff:conn:82" }],
        },
      ],
    });
    const closed: Thread = {
      id: "ann_closed",
      type: "thread",
      anchor: {
        host: { kind: "block", blockId: "c1#b-p" },
        quotedText: "Draw the Stereo vs mono-mixdown with a very long quote",
        prefix: "",
        suffix: "",
        position: 0,
        version: 1,
      },
      open: false,
      replies: [],
      post: false,
    } as unknown as Thread;
    seedSnapshot([withPara], [], [closed]);
    render(
      <MemoryRouter>
      <CardView
        reviewId={REVIEW_ID}
        card={withPara}
        lookupPage={() => undefined}
        onOpenPage={() => {}}
        onFollowUp={() => {}}
      />,
      </MemoryRouter>
    );
    // No full-width fallback rows.
    expect(document.querySelector(".linkstub")).toBeNull();
    // One citations row holding the <> chip plus the footnote chip.
    const row = document.querySelector(".lo");
    expect(row).not.toBeNull();
    expect(row?.querySelector("button.lk[data-refs]")).not.toBeNull();
    const chip = row?.querySelector("mark.fnote.exl[data-jump='ann_closed']");
    expect(chip).not.toBeNull();
    expect(chip?.getAttribute("data-fallback")).toBe("ann_closed");
    expect(chip?.getAttribute("title")).toMatch(/Stereo/);
  });
});

/**
 * Persona versions (issue #349 step 2) against the mock API
 * (`VITE_MOCK=1`): the mock settings seed the built-in Second opinion,
 * and the mock `persona` action stores a variant. Tabs appear once both
 * are in; the persona tab shows its own text under its own colour.
 */
describe("CardView persona versions", () => {
  test("two tabs; the persona tab shows its text under the persona colour", async () => {
    resetPersonasCache();
    const guide = card({
      id: "c1",
      title: "Card",
      blocks: [
        {
          type: "paragraph",
          id: "b1",
          text: "Guide version text.",
          citations: [],
        },
      ],
      variants: {
        "second-opinion": {
          personaId: "second-opinion",
          blocks: [
            {
              type: "paragraph",
              id: "b1",
              text: "Persona version text.",
              citations: [],
            },
          ],
          revision: 1,
          undoStack: [],
          working: null,
          error: null,
        },
      },
    });
    seedSnapshot([guide]);
    render(
      <MemoryRouter>
        <CardView
          reviewId={REVIEW_ID}
          card={guide}
          lookupPage={() => undefined}
          onOpenPage={() => {}}
          onFollowUp={() => {}}
        />
        <Toast />
      </MemoryRouter>,
    );
    // Tabs appear once the personas load (mock settings seed the
    // built-in Second opinion).
    const tabs = await screen.findByTestId("versions-c1");
    expect(tabs).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Guide" })).toBeInTheDocument();
    const personaTab = screen.getByRole("tab", { name: /Second opinion/ });
    expect(personaTab).toBeInTheDocument();
    expect(screen.queryByText("Persona version text.")).toBeNull();
    fireEvent.click(personaTab);
    expect(await screen.findByText("Persona version text.")).toBeInTheDocument();
    expect(screen.queryByText("Guide version text.")).toBeNull();
    const section = document.getElementById("C-c1");
    expect(section?.getAttribute("style")).toContain("#0E7C86");
    expect(section?.getAttribute("data-persona")).toBe("second-opinion");
  });

  test("mock persona action stores a variant on the mock card", async () => {
    const res = await api.action("demo", { kind: "persona", cardId: "central", personaId: "second-opinion" });
    expect(res.accepted).toBe(true);
    const snap = await api.review("demo");
    const central = snap.pages.flatMap((p) => p.cards).find((c) => c.id === "central");
    const variant = central?.variants?.["second-opinion"];
    expect(variant).toBeTruthy();
    expect(variant?.blocks.length).toBeGreaterThan(0);
    expect(variant?.revision).toBeGreaterThanOrEqual(1);
  });
});
