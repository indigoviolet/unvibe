/**
 * Plotlines on the guide root (issue #169): the reader's named threads
 * sit between Contents and the cards, each jumping to its first hunk.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { useReview } from "../state/store.js";
import { mockApi, resetMockState, setMockLatency } from "../mock/index.js";
import { takePendingReveal } from "../source/diff/revealSource.js";
import { PageView } from "./PageView.js";

// jsdom has no matchMedia (as in DiagramView.test).
Object.defineProperty(window, "matchMedia", {
  value: () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }),
  configurable: true,
  writable: true,
});

beforeEach(() => {
  localStorage.clear();
  resetMockState();
  setMockLatency(0);
  useReview.getState().clear();
});

afterEach(() => {
  setMockLatency(null);
  cleanup();
});

async function renderRoot() {
  const snap = await mockApi.review("demo");
  useReview.getState().setSnapshot(snap);
  const root = snap.pages.find((p) => p.kind === "root")!;
  const lookupPage = (id: string): import("@unvibe/shared").Page | undefined =>
    useReview.getState().snapshot?.pages.find((p) => p.id === id);
  render(
    <MemoryRouter>
      <PageView reviewId="demo" page={root} lookupPage={lookupPage} onOpenPage={() => {}} onJumpToCard={() => {}} />
    </MemoryRouter>,
  );
}

describe("PageView plotlines", () => {
  it("lists the single reader plotline with its hunk count", async () => {
    await renderRoot();
    const box = document.querySelector(".plotlines");
    expect(box).not.toBeNull();
    // Issue #432: the re-recorded reader names one plotline claiming
    // every hunk, so there is no second plotline, no builds-on and no
    // Other row.
    expect(box?.textContent).toContain("Unfold obsolete folded response headers");
    expect(box?.textContent).not.toContain("Other");
    expect(box?.querySelector(".plnote")).toBeNull();
    expect(box?.querySelector(".plbuilds")).toBeNull();
    // #242: no numbering, titles in full; the hunk count rides a chip
    // in the same trailing slot on every row.
    expect(box?.querySelector(".plorder")).toBeNull();
    const names = [...(box?.querySelectorAll(".plname") ?? [])].map((el) => el.textContent ?? "");
    expect(names).toEqual(["Unfold obsolete folded response headers"]);
    const chips = [...(box?.querySelectorAll(".ui-row .ui-badge") ?? [])].map((el) => el.textContent ?? "");
    expect(chips.filter((c) => /^\d+\/\d+$/.test(c))).toHaveLength(1);
    // #242: chips are bordered pills (the outline Badge, which reads on
    // the sunk card).
    for (const chip of box?.querySelectorAll(".ui-badge") ?? []) {
      expect(chip).toHaveAttribute("data-tone", "outline");
    }
    // One plotline, no Other.
    expect(box?.querySelectorAll("li")).toHaveLength(1);
  });

  it("builds-on chip goes to the earlier plotline", async () => {
    // The mock names a single plotline with no builds-on, so synthesize
    // a second thread building on it: the navigation behaviour still
    // gets its check.
    const snap = await mockApi.review("demo");
    snap.plotlines = [
      ...snap.plotlines!,
      { id: "extra-checks", name: "Extra checks", description: "A second thread.", buildsOn: "unfold-obs-fold" },
    ];
    const firstHash = snap.files.flatMap((f) => f.hunks)[0]!.contentHash;
    snap.hunkStates = snap.hunkStates.map((s) =>
      s.contentHash === firstHash ? { ...s, plotline: "extra-checks" } : s,
    );
    useReview.getState().setSnapshot(snap);
    const root = snap.pages.find((p) => p.kind === "root")!;
    const lookupPage = (id: string): import("@unvibe/shared").Page | undefined =>
      useReview.getState().snapshot?.pages.find((p) => p.id === id);
    render(
      <MemoryRouter>
        <PageView reviewId="demo" page={root} lookupPage={lookupPage} onOpenPage={() => {}} onJumpToCard={() => {}} />
      </MemoryRouter>,
    );
    const box = document.querySelector(".plotlines")!;
    const chip = box.querySelector('[data-buildson="unfold-obs-fold"]')!;
    expect(chip.textContent).toContain("Unfold obsolete folded response headers");
    await fireEvent.click(chip);
    await vi.waitFor(() => {
      expect(useReview.getState().snapshot?.diffFilter?.plotline).toBe("unfold-obs-fold");
    });
    const pending = takePendingReveal();
    expect(pending?.ref).toMatch(/^diff:src-urllib3-connection\.py:\d+$/);
    expect(pending?.keepFilters).toBe(true);
  });

  it("jumps to the plotline's first hunk", async () => {
    await renderRoot();
    const box = document.querySelector(".plotlines")!;
    const first = box.querySelector('[data-plotpick="unfold-obs-fold"]')!;
    expect(first.textContent).toContain("Unfold obsolete folded response headers");
    await fireEvent.click(first);
    const pending = takePendingReveal();
    expect(pending?.ref).toMatch(/^diff:src-urllib3-connection\.py:\d+$/);
    // A plotline pick is a filter action: the jump keeps other filters.
    expect(pending?.keepFilters).toBe(true);
  });

  it("filters the diff to the plotline and reveals its first hunk", async () => {
    await renderRoot();
    const box = document.querySelector(".plotlines")!;
    const first = box.querySelector('[data-plotpick="unfold-obs-fold"]')!;
    await fireEvent.click(first);
    // The stored filter is set (DiffView echoes it) and the reveal queued.
    await vi.waitFor(() => {
      expect(useReview.getState().snapshot?.diffFilter?.plotline).toBe("unfold-obs-fold");
    });
    expect(first).toHaveAttribute("aria-pressed", "true");
    // Clicking the active entry again clears the filter.
    await fireEvent.click(first);
    await vi.waitFor(() => {
      expect(useReview.getState().snapshot?.diffFilter?.plotline).toBeUndefined();
    });
  });

  it("#324 shares sum to the total, hidden hunks counted", async () => {
    const snap = await mockApi.review("demo");
    const total = snap.files.reduce((n, f) => n + f.hunks.length, 0);
    expect(total).toBeGreaterThan(0);
    await renderRoot();
    const box = document.querySelector(".plotlines")!;
    const shares = [...box.querySelectorAll(".ui-row .ui-badge")]
      .map((el) => el.textContent ?? "")
      .filter((c) => /^\d+\/\d+$/.test(c))
      .map((c) => c.split("/").map(Number) as [number, number]);
    expect(shares).toHaveLength(1); // the single plotline claims every hunk
    for (const [, den] of shares) expect(den).toBe(total);
    expect(shares.reduce((n, [num]) => n + num, 0)).toBe(total);
    // One stacked bar, one segment summing to full width.
    const segs = [...box.querySelectorAll(".plshare-seg")] as HTMLElement[];
    expect(segs).toHaveLength(1);
    expect(box.querySelector(".plshare")).toHaveAttribute("aria-label", expect.stringContaining(`of ${total}`));
  });

  it("#324 without Other, shares still sum to the total", async () => {
    const snap = await mockApi.review("demo");
    const first = snap.plotlines![0]!.id;
    snap.hunkStates = snap.hunkStates.map((s) => ({ ...s, plotline: first }));
    const covered = new Set(snap.hunkStates.map((s) => s.contentHash));
    for (const f of snap.files)
      for (const h of f.hunks)
        if (!covered.has(h.contentHash))
          snap.hunkStates.push({ contentHash: h.contentHash, folded: false, reviewed: false, plotline: first });
    const total = snap.files.reduce((n, f) => n + f.hunks.length, 0);
    useReview.getState().setSnapshot(snap);
    const root = snap.pages.find((p) => p.kind === "root")!;
    const lookupPage = (id: string): import("@unvibe/shared").Page | undefined =>
      useReview.getState().snapshot?.pages.find((p) => p.id === id);
    render(
      <MemoryRouter>
        <PageView reviewId="demo" page={root} lookupPage={lookupPage} onOpenPage={() => {}} onJumpToCard={() => {}} />
      </MemoryRouter>,
    );
    const box = document.querySelector(".plotlines")!;
    expect(box.textContent).not.toContain("Other");
    const shares = [...box.querySelectorAll(".ui-row .ui-badge")]
      .map((el) => el.textContent ?? "")
      .filter((c) => /^\d+\/\d+$/.test(c))
      .map((c) => c.split("/").map(Number) as [number, number]);
    expect(shares.length).toBeGreaterThan(0);
    expect(shares.reduce((n, [num]) => n + num, 0)).toBe(total);
  });

  describe("plotline reviewed (#343)", () => {
    const plotBox = (id: string): HTMLInputElement =>
      document.querySelector(`[data-plotreviewed="${id}"]`) as HTMLInputElement;

    it("starts partial: the seeded reviewed hunk belongs to the single row", async () => {
      await renderRoot();
      const unfold = plotBox("unfold-obs-fold");
      // The mock seeds one reviewed+folded hunk, claimed by the single
      // plotline, so its row starts partial.
      expect(unfold).not.toBeChecked();
      expect(unfold.indeterminate).toBe(true);
      expect(unfold).toHaveAttribute("aria-label", "Mark plotline reviewed");
    });

    it("checking a plotline marks its hunks reviewed and folded without filtering", async () => {
      await renderRoot();
      // Drain any reveal an earlier test queued; the check itself queues none.
      takePendingReveal();
      await fireEvent.click(plotBox("unfold-obs-fold"));
      await vi.waitFor(() => {
        expect(plotBox("unfold-obs-fold")).toBeChecked();
      });
      expect(plotBox("unfold-obs-fold")).toHaveAttribute("aria-label", "Mark plotline unreviewed");
      const snap = useReview.getState().snapshot!;
      // The single plotline claims every hunk: all eight end up
      // reviewed and folded.
      expect(snap.hunkStates.length).toBeGreaterThan(0);
      for (const s of snap.hunkStates) {
        expect(s.reviewed).toBe(true);
        expect(s.folded).toBe(true);
      }
      // The row's filter action is untouched: no filter set, no jump queued.
      expect(snap.diffFilter?.plotline).toBeUndefined();
      expect(takePendingReveal()).toBeNull();
    });

    it("unchecking reverts reviewed and folded", async () => {
      await renderRoot();
      await fireEvent.click(plotBox("unfold-obs-fold"));
      await vi.waitFor(() => {
        expect(plotBox("unfold-obs-fold")).toBeChecked();
      });
      await fireEvent.click(plotBox("unfold-obs-fold"));
      await vi.waitFor(() => {
        expect(plotBox("unfold-obs-fold")).not.toBeChecked();
      });
      const snap = useReview.getState().snapshot!;
      for (const s of snap.hunkStates.filter((x) => x.plotline === "unfold-obs-fold")) {
        expect(s.reviewed).toBe(false);
        expect(s.folded).toBe(false);
      }
    });

    it("unmarking one hunk of a checked plotline shows partial", async () => {
      await renderRoot();
      await fireEvent.click(plotBox("unfold-obs-fold"));
      await vi.waitFor(() => {
        expect(plotBox("unfold-obs-fold")).toBeChecked();
      });
      const snap = useReview.getState().snapshot!;
      const hash = snap.files.flatMap((f) => f.hunks)[0]!.contentHash;
      await mockApi.updateHunk("demo", hash, { reviewed: false, folded: false });
      await vi.waitFor(() => {
        expect(plotBox("unfold-obs-fold").indeterminate).toBe(true);
      });
      expect(plotBox("unfold-obs-fold")).not.toBeChecked();
      expect(plotBox("unfold-obs-fold")).toHaveAttribute("aria-label", "Mark plotline reviewed");
    });

    it("Other marks its unclaimed hunks", async () => {
      // The mock claims every hunk, so unclaim one hunk in the rendered
      // snapshot: the Other row appears for it and only it.
      const snap = await mockApi.review("demo");
      const unclaimedHash = snap.files.flatMap((f) => f.hunks)[0]!.contentHash;
      snap.hunkStates = snap.hunkStates.map((s) =>
        s.contentHash === unclaimedHash ? { ...s, plotline: undefined } : s,
      );
      useReview.getState().setSnapshot(snap);
      const root = snap.pages.find((p) => p.kind === "root")!;
      const lookupPage = (id: string): import("@unvibe/shared").Page | undefined =>
        useReview.getState().snapshot?.pages.find((p) => p.id === id);
      render(
        <MemoryRouter>
          <PageView reviewId="demo" page={root} lookupPage={lookupPage} onOpenPage={() => {}} onJumpToCard={() => {}} />
        </MemoryRouter>,
      );
      expect(plotBox("other")).not.toBeChecked();
      await fireEvent.click(plotBox("other"));
      // The row's mark-all fans out per unclaimed hunk through the same
      // per-hunk path as the diff's mark-all, so read the mock back:
      // the unclaimed hunk lands reviewed+folded (the mock map keeps
      // its own plotline bookkeeping, so the row itself is mock-only).
      await vi.waitFor(async () => {
        const fresh = await mockApi.review("demo");
        const s = fresh.hunkStates.find((x) => x.contentHash === unclaimedHash);
        expect(s?.reviewed).toBe(true);
        expect(s?.folded).toBe(true);
      });
    });

  });

  it("stays off finding pages", async () => {
    const snap = await mockApi.review("demo");
    useReview.getState().setSnapshot(snap);
    const finding = snap.pages.find((p) => p.kind === "finding")!;
    const lookupPage = (id: string): import("@unvibe/shared").Page | undefined =>
      useReview.getState().snapshot?.pages.find((p) => p.id === id);
    render(
      <MemoryRouter>
        <PageView reviewId="demo" page={finding} lookupPage={lookupPage} onOpenPage={() => {}} onJumpToCard={() => {}} />
      </MemoryRouter>,
    );
    expect(screen.queryByText("Plotlines")).toBeNull();
  });
});
