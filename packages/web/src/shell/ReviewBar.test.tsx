/**
 * ReviewBar tests (issue #31 round 2): review identity, the GitHub
 * link (PR reviews only, #235: no separate open-externally button, no
 * PR title, no preview/full-access badges), the Debug icon button, the
 * Guide|Source selector, and the fixed-width Submit icon + count link
 * (issue #466: no Comments menu, no Submit button in the bar).
 * Issue #427: no version selector anywhere (the old #120 switcher is
 * gone); the history menu owns the timeline now.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { api } from "../api/client.js";
import { resetMockState } from "../mock/index.js";
import { GUIDE_PERSONA, SECOND_OPINION_PERSONA } from "@unvibe/shared";
import { useReview } from "../state/store.js";
import { ReviewBar } from "./ReviewBar.js";

beforeEach(() => {
  localStorage.clear();
  resetMockState();
  useReview.getState().clear();
});

afterEach(() => {
  cleanup();
});

const noop = (): void => {};

async function renderBar(reviewId: string, identity: string): Promise<void> {
  // ReviewBar reads the snapshot from the store (loaded by the panes in
  // the app); seed it here the same way.
  useReview.getState().setSnapshot(await api.review(reviewId));
  render(
    <MemoryRouter initialEntries={[`/review/${reviewId}`]}>
      <ReviewBar reviewId={reviewId} guideOpen sourceOpen onToggleGuide={noop} onToggleSource={noop} onOpenSubmit={noop} />
    </MemoryRouter>,
  );
  // The identity falls back to the review id until the summary arrives;
  // wait for the PR identity instead.
  await screen.findByText(identity, {}, { timeout: 5000 });
}

/** Store a modified copy of the demo snapshot under another review id. */
async function seedReview(review: Record<string, unknown>): Promise<void> {
  const snap = await api.review("demo");
  // Issue #450: the served identity always matches the snapshot, so a
  // modified copy drops it and falls back to its own branch/root title
  // exactly like a snapshot served without one.
  const rest: Record<string, unknown> = { ...snap };
  delete rest.identity;
  useReview.getState().setSnapshot({
    ...rest,
    review: { ...snap.review, ...review },
  } as typeof snap);
}

describe("ReviewBar", () => {
  it("shows identity, GitHub link, Debug icon, Guide|Source and the Submit icon + count", async () => {
    // r-old is a PR review (urllib3/urllib3#5011); the demo hides its
    // GitHub link (see below), so the present-case uses r-old.
    await renderBar("r-old", "urllib3/urllib3#5011");
    const bar = document.getElementById("reviewbar");
    expect(bar).not.toBeNull();
    // Issue #141: the home control is the bar's first control; no
    // Settings gear on a review (Settings is reached from the start page).
    const home = screen.getByRole("link", { name: "Back to the start page" });
    expect(home).toHaveAttribute("href", "/");
    expect(home).toHaveAttribute("title", "Back to the start page");
    expect(screen.queryByRole("link", { name: "Settings" })).toBeNull();
    // #235: the PR title lives in the guide heading, not the bar.
    expect(bar).not.toHaveTextContent("Fix retry backoff on 429s");
    // #235: the GitHub link (owner/repo#N) opens the PR — no separate
    // open-externally button — and preview/full-access badges live on
    // the front page only. #244: the link is boxed with the shared
    // Button styling, like the Comments button (secondary/sm). #245:
    // the PR status icon sits INSIDE the link box, after owner/repo#N
    // (not as a sibling in the row).
    const github = screen.getByRole("link", { name: /urllib3\/urllib3#5011/ });
    expect(github).toHaveAttribute("href", "https://github.com/urllib3/urllib3/pull/5011");
    expect(github).toHaveAttribute("target", "_blank");
    expect(github).toHaveAttribute("rel", "noreferrer");
    expect(github).toHaveAttribute("title", "Open PR on GitHub");
    expect(github.className).toContain("ui-btn");
    expect(github).toHaveAttribute("data-variant", "secondary");
    expect(github).toHaveAttribute("data-size", "sm");
    expect(bar?.querySelector('a[aria-label="Open PR on GitHub"]')).toBeNull();
    // #245: no sibling badges in the row — any badges live inside the link.
    expect(bar?.querySelector(':scope > .rid > [data-testid="pr-badges"]')).toBeNull();
    expect(screen.queryByTestId("preview-marker")).toBeNull();
    expect(screen.queryByTestId("full-access-marker")).toBeNull();
    const debug = screen.getByRole("link", { name: "Debug" });
    expect(debug).toHaveAttribute("href", "/review/r-old/debug");
    expect(debug).toHaveAttribute("title", "Debug");
    // #241: Refresh lives in the bar now (next to the status icon),
    // tooltip says it pulls new commits from GitHub (#420).
    const refresh = screen.getByRole("button", { name: "Pull new commits from GitHub" });
    expect(refresh).toHaveAttribute("data-tip", "Pull new commits from GitHub");
    expect(document.getElementById("reviewbar")).toContainElement(refresh);
    expect(screen.getByRole("button", { name: "Guide" })).toHaveAttribute("aria-pressed", "true");
    expect(document.getElementById("toggleRight")).toHaveTextContent("Source");
    // Issue #466: the bar's only review action is the Submit icon link
    // (fixed width, icon + pending-inline count, no words). No Comments
    // menu, no Submit button, no submit slot anywhere on the bar.
    expect(screen.queryByRole("button", { name: /Comments/ })).toBeNull();
    expect(document.querySelector("#submitSlot")).toBeNull();
    expect(document.querySelector(".cmenu")).toBeNull();
    const submit = screen.getByRole("button", { name: "Open the Submit tab" });
    expect(submit).toHaveAttribute("data-submitlink", "");
    expect(submit).toHaveAttribute("title", "Open the Submit tab");
    expect(submit.className).toContain("racount");
    // r-old's seeded snapshot has no pending inline comments: icon only.
    expect(submit).toHaveTextContent("");
    fireEvent.click(submit);
  });

  it("Submit icon calls onOpenSubmit (#466)", async () => {
    const onOpenSubmit = vi.fn();
    useReview.getState().setSnapshot(await api.review("r-old"));
    render(
      <MemoryRouter initialEntries={["/review/r-old"]}>
        <ReviewBar reviewId="r-old" guideOpen sourceOpen onToggleGuide={noop} onToggleSource={noop} onOpenSubmit={onOpenSubmit} />
      </MemoryRouter>,
    );
    await screen.findByText("urllib3/urllib3#5011", {}, { timeout: 5000 });
    fireEvent.click(screen.getByRole("button", { name: "Open the Submit tab" }));
    expect(onOpenSubmit).toHaveBeenCalledOnce();
  });

  it("PR status icon sits inside the GitHub link with its own tooltip (#245)", async () => {
    // Force badges: merged + approved on the snapshot description, so
    // PrBadges renders inside the link even in mock mode.
    const snap = await api.review("r-old");
    useReview.getState().setSnapshot({
      ...snap,
      description: {
        ...snap.description,
        source: "pr",
        state: "MERGED",
        isDraft: false,
        reviewDecision: "approved",
      },
    } as typeof snap);
    render(
      <MemoryRouter initialEntries={["/review/r-old"]}>
        <ReviewBar reviewId="r-old" guideOpen sourceOpen onToggleGuide={noop} onToggleSource={noop} onOpenSubmit={noop} />
      </MemoryRouter>,
    );
    const github = await screen.findByRole("link", { name: /urllib3\/urllib3#5011/ });
    const badges = github.querySelector('[data-testid="pr-badges"]');
    expect(badges).not.toBeNull();
    // No sibling badges in the row.
    expect(document.querySelector('#reviewbar > .rid > [data-testid="pr-badges"]')).toBeNull();
    const imgs = badges!.querySelectorAll('[role="img"]');
    expect(imgs.length).toBeGreaterThanOrEqual(1);
    // The icon keeps its shared data-tip tooltip inside the link, which
    // keeps its own title — hovering the icon shows the icon label.
    const labels = [...imgs].map((el) => el.getAttribute("aria-label"));
    expect(labels).toContain("Merged");
    expect(labels).toContain("Approved");
    for (const el of imgs) {
      expect(el.getAttribute("data-tip")).toBe(el.getAttribute("aria-label"));
    }
    expect(github).toHaveAttribute("title", "Open PR on GitHub");
    cleanup();
    useReview.getState().clear();
  });

  it("shows no GitHub link for a branch review", async () => {
    await seedReview({ id: "branch-x", repoId: "urllib3", prNumber: undefined, branch: "feature" });
    render(
      <MemoryRouter initialEntries={["/review/branch-x"]}>
        <ReviewBar reviewId="branch-x" guideOpen sourceOpen onToggleGuide={noop} onToggleSource={noop} onOpenSubmit={noop} />
      </MemoryRouter>,
    );
    await screen.findByText("feature");
    expect(screen.queryByRole("link", { name: "Open PR on GitHub" })).toBeNull();
  });

  it("shows no GitHub link for the demo", async () => {
    // The mock demo snapshot carries repoId "demo" like the real demo, so
    // the PR link-out stays hidden even though the summary names the PR.
    await renderBar("demo", "urllib3/urllib3#5020");
    expect(screen.queryByRole("link", { name: "Open PR on GitHub" })).toBeNull();
  });

  it("shows Refresh in the bar, hidden for document reviews (#241)", async () => {
    await renderBar("r-old", "urllib3/urllib3#5011");
    expect(screen.getByRole("button", { name: "Pull new commits from GitHub" })).toHaveAttribute("data-tip", "Pull new commits from GitHub");
    cleanup();
    useReview.getState().clear();
    const snap = await api.review("demo");
    useReview.getState().setSnapshot({
      ...snap,
      review: { ...snap.review, id: "doc-1", branch: "document" },
      document: { title: "Doc", markdown: "# Doc", blocks: [] },
    } as typeof snap);
    render(
      <MemoryRouter initialEntries={["/review/doc-1"]}>
        <ReviewBar reviewId="doc-1" guideOpen sourceOpen onToggleGuide={noop} onToggleSource={noop} onOpenSubmit={noop} />
      </MemoryRouter>,
    );
    await screen.findByRole("button", { name: "Guide" });
    expect(screen.queryByRole("button", { name: "Pull new commits from GitHub" })).toBeNull();
  });

  it("document reviews show a document icon plus the short name, not the first context repo (#254)", async () => {
    const snap = await api.review("demo");
    useReview.getState().setSnapshot({
      ...snap,
      review: { ...snap.review, id: "doc-1", branch: "document", repoId: "urllib3" },
      document: { title: "Design note", markdown: "# Design note", blocks: [] },
    } as typeof snap);
    render(
      <MemoryRouter initialEntries={["/review/doc-1"]}>
        <ReviewBar reviewId="doc-1" guideOpen sourceOpen onToggleGuide={noop} onToggleSource={noop} onOpenSubmit={noop} />
      </MemoryRouter>,
    );
    await screen.findByRole("button", { name: "Guide" });
    const bar = document.getElementById("reviewbar");
    expect(bar).not.toBeNull();
    // Icon plus name, full name on hover, truncated by CSS.
    const docid = bar!.querySelector(".docid");
    expect(docid).not.toBeNull();
    expect(docid).toHaveAttribute("title", "Design note");
    expect(docid!.querySelector(".docname")).toHaveTextContent("Design note");
    // The document icon renders inside the identity (not a PR badge row).
    expect(docid!.querySelector("svg.ic")).not.toBeNull();
    expect(bar).not.toHaveTextContent("urllib3/urllib3");
    expect(screen.queryByRole("link", { name: "Open PR on GitHub" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Pull new commits from GitHub" })).toBeNull();
    // The browser tab names the document.
    expect(document.title).toBe("Design note");
    cleanup();
    useReview.getState().clear();
  });

  it("hides the Debug icon while the review is still opening (#92)", async () => {
    // A loading review has no finished open (version 0); the Debug page
    // refuses earlier states, so the icon waits. The rest of the bar stays
    // usable: identity from the hints, harmless pane selector, no Submit.
    const snap = await api.review("demo");
    useReview.getState().setSnapshot({
      ...snap,
      review: { ...snap.review, id: "opening-1", branch: "feature" },
      version: { ...snap.version, n: 0 },
      files: [],
      pages: [],
      ingest: { status: "loading", step: "fetching" },
    } as typeof snap);
    render(
      <MemoryRouter initialEntries={["/review/opening-1"]}>
        <ReviewBar reviewId="opening-1" guideOpen sourceOpen onToggleGuide={noop} onToggleSource={noop} onOpenSubmit={noop} />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("link", { name: "Debug" })).toBeNull();
    expect(screen.getByRole("button", { name: "Guide" })).toBeInTheDocument();
    expect(document.getElementById("toggleRight")).toHaveTextContent("Source");
    expect(document.querySelector(".submit")).toBeNull();
    expect(document.querySelector(".cmenu")).toBeNull();
    // The open finishing (loading → ready) must not break the hook order:
    // the Debug icon appears without throwing.
    const { act } = await import("@testing-library/react");
    const ready = await api.review("demo");
    await act(async () => {
      useReview.getState().setSnapshot({ ...ready, review: { ...ready.review, id: "opening-1" } });
    });
    expect(screen.getByRole("link", { name: "Debug" })).toHaveAttribute("href", "/review/opening-1/debug");
  });

  it("Collapse threads icon button toggles collapseAll (#326)", async () => {
    await renderBar("demo", "urllib3/urllib3#5020");
    const btn = screen.getByRole("button", { name: "Collapse threads" });
    expect(btn).toHaveAttribute("data-tip", "Collapse threads");
    expect(btn).toHaveAttribute("aria-pressed", "false");
    expect(document.getElementById("reviewbar")).toContainElement(btn);
    // Icon only: no visible text label.
    expect(btn.textContent?.trim()).toBe("");
    expect(btn.querySelector("svg.ic")).not.toBeNull();
    fireEvent.click(btn);
    expect(useReview.getState().collapseAll).toBe(true);
    const expanded = screen.getByRole("button", { name: "Expand threads" });
    expect(expanded).toHaveAttribute("data-tip", "Expand threads");
    expect(expanded).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(expanded);
    expect(useReview.getState().collapseAll).toBe(false);
    expect(screen.getByRole("button", { name: "Collapse threads" })).toHaveAttribute("aria-pressed", "false");
  });

  it("hides Collapse threads when the review has no threads (#326)", async () => {
    const snap = await api.review("demo");
    useReview.getState().setSnapshot({ ...snap, annotations: [] });
    render(
      <MemoryRouter initialEntries={["/review/demo"]}>
        <ReviewBar reviewId="demo" guideOpen sourceOpen onToggleGuide={noop} onToggleSource={noop} onOpenSubmit={noop} />
      </MemoryRouter>,
    );
    await screen.findByText("urllib3/urllib3#5020", {}, { timeout: 5000 });
    expect(screen.queryByRole("button", { name: "Collapse threads" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Expand threads" })).toBeNull();
  });

  it("stack badge sits inside the PR button and opens the popover (#321)", async () => {
    const spy = vi.spyOn(api, "repoStacks").mockResolvedValue({
      stacks: {
        5011: {
          position: 1, size: 3, rootNumber: 5011, colorIndex: 0, source: "inferred",
          baseRefName: "main",
          members: [
            { number: 5011, title: "Base change", headRefName: "feat-a" },
            { number: 5012, title: "Middle change", headRefName: "feat-b" },
            { number: 5013, title: "Top change", headRefName: "feat-c" },
          ],
        },
      },
    } as never);
    try {
      const snap = await api.review("r-old");
      useReview.getState().setSnapshot({
        ...snap,
        review: { ...snap.review, id: "r-old", repoId: "urllib3", prNumber: 5011 },
      } as typeof snap);
      render(
        <MemoryRouter initialEntries={["/review/r-old"]}>
          <ReviewBar reviewId="r-old" guideOpen sourceOpen onToggleGuide={noop} onToggleSource={noop} onOpenSubmit={noop} />
        </MemoryRouter>,
      );
      // Inside the GitHub PR button, right after the PR number. Query
      // the link first, then the badge inside it (the identity summary
      // arriving re-renders the bar, detaching earlier nodes).
      const github = await screen.findByRole("link", { name: /urllib3\/urllib3#5011/ }, { timeout: 5000 });
      const badge = await screen.findByTestId("stack-badge", {}, { timeout: 5000 });
      expect(badge).toHaveTextContent("1/3");
      expect(github).toContainElement(badge);
      expect(github.getAttribute("href")).toBe("https://github.com/urllib3/urllib3/pull/5011");
      // Same height as before: the bar button keeps its small height.
      // Clicking the badge opens the popover, not the PR link.
      fireEvent.click(badge);
      expect(await screen.findByTestId("stack-popover")).toBeInTheDocument();
      expect(screen.getByTestId("stack-entry-5013")).toHaveTextContent("Top change");
    } finally {
      spy.mockRestore();
    }
  });

  it("toggles call their handlers", async () => {
    const onToggleGuide = vi.fn();
    const onToggleSource = vi.fn();
    const snap = await api.review("demo");
    useReview.getState().setSnapshot(snap);
    render(
      <MemoryRouter initialEntries={["/review/demo"]}>
        <ReviewBar
          reviewId="demo"
          guideOpen={false}
          sourceOpen
          onToggleGuide={onToggleGuide}
          onToggleSource={onToggleSource}
          onOpenSubmit={noop}
        />
      </MemoryRouter>,
    );
    await screen.findByText("urllib3/urllib3#5020", {}, { timeout: 5000 });
    screen.getByRole("button", { name: "Guide" }).click();
    screen.getByRole("button", { name: "Source" }).click();
    expect(onToggleGuide).toHaveBeenCalledOnce();
    expect(onToggleSource).toHaveBeenCalledOnce();
  });

  describe("alternate persona mark (issue #468)", () => {
    const TUTOR = {
      id: "tutor",
      name: "Tutor",
      followMain: false,
      provider: "codex",
      model: "mock-second",
      lens: "You are a tutor.",
      cardInstruction: "",
      enabled: true,
      color: "#15803D",
      guideCapable: true,
      focus: "",
      emoji: "🦉",
    };

    function seedTutorSettings(): void {
      localStorage.setItem(
        "unvibe.mock.settings",
        JSON.stringify({ personas: [GUIDE_PERSONA, SECOND_OPINION_PERSONA, TUTOR] }),
      );
    }

    async function seedAlternateReview(): Promise<void> {
      const snap = await api.review("r-old");
      const rest: Record<string, unknown> = { ...snap };
      delete rest.identity;
      useReview.getState().setSnapshot({
        ...rest,
        review: { ...snap.review, id: "r-alt", guidePersonaId: "tutor" },
      } as typeof snap);
      render(
        <MemoryRouter initialEntries={["/review/r-alt"]}>
          <ReviewBar reviewId="r-alt" guideOpen sourceOpen onToggleGuide={noop} onToggleSource={noop} onOpenSubmit={noop} />
        </MemoryRouter>,
      );
      await screen.findByRole("button", { name: "Guide" });
    }

    it("shows only the emoji on an alternate bar, with title and aria-label", async () => {
      seedTutorSettings();
      await seedAlternateReview();
      const mark = screen.getByRole("img", { name: "by Tutor" });
      expect(mark).toHaveTextContent("🦉");
      expect(mark).toHaveAttribute("title", "by Tutor");
      // No name text anywhere on the bar.
      expect(document.getElementById("reviewbar")).not.toHaveTextContent("Tutor");
    });

    it("shows nothing on the default review's bar", async () => {
      seedTutorSettings();
      await renderBar("r-old", "urllib3/urllib3#5011");
      expect(screen.queryByRole("img", { name: /by / })).toBeNull();
    });

    it("never offers Re-do with Guide, and excludes the review's own persona", async () => {
      seedTutorSettings();
      localStorage.setItem(
        "unvibe.mock.forks",
        JSON.stringify({
          forks: [
            { personaId: "guide", name: "Guide", enabled: true, guideCapable: false, drifted: [] },
            { personaId: "tutor", name: "Tutor", enabled: true, guideCapable: true, drifted: [] },
            { personaId: "edge", name: "Edge", enabled: true, guideCapable: true, drifted: [] },
          ],
        }),
      );
      await seedAlternateReview();
      fireEvent.click(screen.getByRole("button", { name: "Re-do guide" }));
      const menu = await screen.findByTestId("redo-menu");
      const items = within(menu);
      expect(items.getByRole("menuitem", { name: "Re-do guide" })).toBeInTheDocument();
      expect(items.getByRole("menuitem", { name: "Re-do with Edge" })).toBeInTheDocument();
      expect(items.queryByRole("menuitem", { name: "Re-do with Guide", exact: true })).toBeNull();
      expect(items.queryByRole("menuitem", { name: "Re-do with Tutor", exact: true })).toBeNull();
      expect(menu).toHaveTextContent(
        "Re-do with … opens that persona's own review of this PR (replacing its earlier one). This one stays as it is.",
      );
    });
  });

  describe("Re-do guide (#345)", () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    function Location(): React.JSX.Element {
      const loc = useLocation();
      return <div data-testid="loc">{loc.pathname}</div>;
    }

    async function renderBarWithLocation(reviewId: string): Promise<void> {
      useReview.getState().setSnapshot(await api.review(reviewId));
      render(
        <MemoryRouter initialEntries={[`/review/${reviewId}`]}>
          <Location />
          <ReviewBar reviewId={reviewId} guideOpen sourceOpen onToggleGuide={noop} onToggleSource={noop} onOpenSubmit={noop} />
        </MemoryRouter>,
      );
      await screen.findByRole("button", { name: "Guide" });
    }

    it("sits in the bar after Debug as an icon button with tooltip Re-do guide", async () => {
      // r-old is a PR review; the demo hides its GitHub link, so the
      // present-case uses r-old.
      await renderBarWithLocation("r-old");
      const redo = screen.getByRole("button", { name: "Re-do guide" });
      expect(document.getElementById("reviewbar")).toContainElement(redo);
      expect(redo).toHaveAttribute("data-tip", "Re-do guide");
      expect(redo).toHaveAttribute("title", "Re-do guide");
      // Icon only: no visible text label.
      expect(redo.textContent?.trim()).toBe("");
      expect(redo.querySelector("svg.ic")).not.toBeNull();
      // After the Debug icon: the other review actions stay in order.
      const debug = screen.getByRole("link", { name: "Debug" });
      expect(debug.compareDocumentPosition(redo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it("is not offered for the demo review", async () => {
      await renderBarWithLocation("demo");
      await screen.findByText("urllib3/urllib3#5020", {}, { timeout: 5000 });
      expect(screen.queryByRole("button", { name: "Re-do guide" })).toBeNull();
    });

    it("is disabled with the reason while the review is still opening", async () => {
      const snap = await api.review("demo");
      useReview.getState().setSnapshot({
        ...snap,
        review: { ...snap.review, id: "opening-1", repoId: "urllib3", branch: "feature" },
        version: { ...snap.version, n: 0 },
        files: [],
        pages: [],
        ingest: { status: "loading", step: "fetching" },
      } as typeof snap);
      render(
        <MemoryRouter initialEntries={["/review/opening-1"]}>
          <ReviewBar reviewId="opening-1" guideOpen sourceOpen onToggleGuide={noop} onToggleSource={noop} onOpenSubmit={noop} />
        </MemoryRouter>,
      );
      await screen.findByRole("button", { name: "Guide" });
      const redo = screen.getByRole("button", { name: "Re-do guide" });
      expect(redo).toBeDisabled();
      expect(redo).toHaveAttribute("title", "The review is still opening.");
    });

    it.each([
      { status: "failed", ingest: { status: "failed", error: "boom" } },
      { status: "empty", ingest: { status: "empty" } },
    ])("is not offered when ingest $status", async ({ ingest }) => {
      const snap = await api.review("demo");
      useReview.getState().setSnapshot({
        ...snap,
        review: { ...snap.review, id: "r-bad", repoId: "urllib3", branch: "feature" },
        ingest,
      } as unknown as typeof snap);
      render(
        <MemoryRouter initialEntries={["/review/r-bad"]}>
          <ReviewBar reviewId="r-bad" guideOpen sourceOpen onToggleGuide={noop} onToggleSource={noop} onOpenSubmit={noop} />
        </MemoryRouter>,
      );
      await screen.findByRole("button", { name: "Guide" });
      expect(screen.queryByRole("button", { name: "Re-do guide" })).toBeNull();
    });

    it("confirms, then navigates to the new loading review", async () => {
      await renderBarWithLocation("r-old");
      fireEvent.click(screen.getByRole("button", { name: "Re-do guide" }));
      // #346: the shared inline confirm; the what-is-lost copy lives in
      // the pill's accessible name.
      await screen.findByText("Confirm re-do guide");
      expect(screen.getByRole("group", { name: /Anything already on GitHub stays there/ })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Confirm re-do guide" }));
      await waitFor(() => expect(screen.getByTestId("loc")).not.toHaveTextContent("/review/r-old"));
      expect(screen.getByTestId("loc").textContent).toMatch(/^\/review\/mock-loading-/);
    });

    it("offers Re-do with for a guide-capable persona and records it", async () => {
      // Issue #393: the mock hook simulates a forked setup (fresh
      // installs have no guide-capable persona, so no menu).
      localStorage.setItem(
        "unvibe.mock.forks",
        JSON.stringify({
          forks: [
            { personaId: "guide", name: "Guide", enabled: true, guideCapable: false, drifted: [] },
            { personaId: "tutor", name: "Tutor", enabled: true, guideCapable: true, drifted: [] },
            { personaId: "quiet", name: "Quiet", enabled: false, guideCapable: true, drifted: [] },
          ],
        }),
      );
      await renderBarWithLocation("r-old");
      fireEvent.click(screen.getByRole("button", { name: "Re-do guide" }));
      const menu = await screen.findByTestId("redo-menu");
      const items = within(menu);
      // The plain choice stays; disabled personas are never offered.
      expect(items.getByRole("menuitem", { name: "Re-do guide" })).toBeInTheDocument();
      expect(items.getByRole("menuitem", { name: "Re-do with Tutor" })).toBeInTheDocument();
      expect(items.queryByRole("menuitem", { name: "Re-do with Quiet" })).toBeNull();
      const redo = vi.spyOn(api, "redoReview");
      fireEvent.click(items.getByRole("menuitem", { name: "Re-do with Tutor" }));
      await screen.findByText("Confirm re-do with Tutor");
      fireEvent.click(screen.getByRole("button", { name: "Confirm re-do with Tutor" }));
      await waitFor(() => expect(screen.getByTestId("loc")).not.toHaveTextContent("/review/r-old"));
      expect(redo).toHaveBeenCalledWith("r-old", "tutor");
      const newId = (screen.getByTestId("loc").textContent ?? "").replace("/review/", "");
      expect((await api.review(newId)).review.guidePersonaId).toBe("tutor");
    });

    it("Escape closes the menu without calling", async () => {
      localStorage.setItem(
        "unvibe.mock.forks",
        JSON.stringify({
          forks: [
            { personaId: "guide", name: "Guide", enabled: true, guideCapable: false, drifted: [] },
            { personaId: "tutor", name: "Tutor", enabled: true, guideCapable: true, drifted: [] },
          ],
        }),
      );
      await renderBarWithLocation("r-old");
      const redo = vi.spyOn(api, "redoReview");
      fireEvent.click(screen.getByRole("button", { name: "Re-do guide" }));
      await screen.findByTestId("redo-menu");
      fireEvent.keyDown(document, { key: "Escape" });
      await waitFor(() => expect(screen.queryByTestId("redo-menu")).toBeNull());
      expect(redo).not.toHaveBeenCalled();
      expect(screen.getByTestId("loc")).toHaveTextContent("/review/r-old");
    });

    it("cancel closes the confirmation without calling", async () => {
      await renderBarWithLocation("r-old");
      const redo = vi.spyOn(api, "redoReview");
      fireEvent.click(screen.getByRole("button", { name: "Re-do guide" }));
      await screen.findByText("Confirm re-do guide");
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByText("Confirm re-do guide")).toBeNull());
      expect(redo).not.toHaveBeenCalled();
      expect(screen.getByTestId("loc")).toHaveTextContent("/review/r-old");
    });

    it("Escape closes the confirmation without calling", async () => {
      await renderBarWithLocation("r-old");
      const redo = vi.spyOn(api, "redoReview");
      fireEvent.click(screen.getByRole("button", { name: "Re-do guide" }));
      await screen.findByText("Confirm re-do guide");
      fireEvent.keyDown(document, { key: "Escape" });
      await waitFor(() => expect(screen.queryByText("Confirm re-do guide")).toBeNull());
      expect(redo).not.toHaveBeenCalled();
      expect(screen.getByTestId("loc")).toHaveTextContent("/review/r-old");
    });

    it("shows a refusal reason inline when the service refuses", async () => {
      await renderBarWithLocation("r-old");
      vi.spyOn(api, "redoReview").mockRejectedValue(new Error("POST /api/reviews/r-old/redo: 409 busy"));
      fireEvent.click(screen.getByRole("button", { name: "Re-do guide" }));
      await screen.findByText("Confirm re-do guide");
      fireEvent.click(screen.getByRole("button", { name: "Confirm re-do guide" }));
      await screen.findByText(/Couldn't re-do the guide/);
      expect(screen.getByTestId("loc")).toHaveTextContent("/review/r-old");
    });
  });

  describe("job count (#98)", () => {
    function renderCountBar(reviewId: string): void {
      render(
        <MemoryRouter initialEntries={[`/review/${reviewId}`]}>
          <ReviewBar
            reviewId={reviewId}
            guideOpen
            sourceOpen
            onToggleGuide={noop}
            onToggleSource={noop}
            onOpenSubmit={noop}
          />
        </MemoryRouter>,
      );
    }

    it("shows running and queued jobs and links to the Debug jobs list", async () => {
      // The mock demo seeds 1 running + 1 queued + 1 backing-off job.
      await renderBar("demo", "urllib3/urllib3#5020");
      const count = screen.getByRole("link", { name: "1 running, 2 queued" });
      expect(count).toHaveTextContent("1 · 2");
      expect(count).toHaveAttribute("href", "/review/demo/debug");
      expect(count).toHaveAttribute("title", "1 running, 2 queued");
      // Something runs: the animated gradient.
      expect(count.className).toContain("live");
    });

    it("is quiet with only queued jobs and hidden when idle", async () => {
      const snap = await api.review("demo");
      const live = (snap.jobs ?? []).filter(
        (j) => j.state === "running" || j.state === "queued" || j.state === "backing-off",
      );
      expect(live.length).toBeGreaterThan(0);
      // Queued-only: still shown, but quiet (no animated gradient).
      useReview.getState().setSnapshot({
        ...snap,
        jobs: live.map((j) => ({ ...j, state: "queued" as const })),
      });
      renderCountBar("demo");
      const quiet = screen.getByRole("link", { name: `0 running, ${live.length} queued` });
      expect(quiet).toHaveAttribute("href", "/review/demo/debug");
      expect(quiet.className).not.toContain("live");
      cleanup();
      // Idle: nothing renders, so no space is reserved.
      useReview.getState().setSnapshot({ ...snap, jobs: [] });
      renderCountBar("demo");
      expect(screen.queryByRole("link", { name: /running, .* queued/ })).toBeNull();
    });

    it("stays hidden while the review is still opening, even with live jobs", async () => {
      // The open itself is not a job (ingest state), so the count waits
      // for the finished open like the Debug icon does.
      const snap = await api.review("demo");
      useReview.getState().setSnapshot({
        ...snap,
        review: { ...snap.review, id: "opening-2", branch: "feature" },
        version: { ...snap.version, n: 0 },
        files: [],
        pages: [],
        ingest: { status: "loading", step: "fetching" },
        jobs: [{ id: "j1", kind: "ask", model: "m", effort: "", priority: 1, state: "running" }],
      } as typeof snap);
      renderCountBar("opening-2");
      expect(screen.queryByRole("link", { name: /running, .* queued/ })).toBeNull();
    });
  });

  describe("no version selector (#427)", () => {
    it("never renders a version switcher, even for a multi-version review", async () => {
      // r-old carries two versions; the demo only one — neither shows one.
      await renderBar("r-old", "urllib3/urllib3#5011");
      expect(screen.queryByTestId("version-switcher")).toBeNull();
      expect(screen.queryByLabelText("View version")).toBeNull();
      cleanup();
      useReview.getState().clear();
      await renderBar("demo", "urllib3/urllib3#5020");
      expect(screen.queryByTestId("version-switcher")).toBeNull();
    });
  });
});
