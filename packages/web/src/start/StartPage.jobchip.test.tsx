/**
 * Row job chip (issue #463): the start-page row renders the same
 * `jcount` chip as the review bar while a guide runs, and nothing when
 * counts are 0 · 0.
 */
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReviewSummary } from "@unvibe/shared";
import { SessionRow } from "./StartPage.js";

afterEach(() => cleanup());

function summary(over: Partial<ReviewSummary> = {}): ReviewSummary {
  return {
    id: "r1",
    repoId: "demo",
    repoOwner: "urllib3",
    repoName: "urllib3",
    title: "Unfold obsolete folded response headers",
    guidePersonaId: "guide",
    branch: "fix-obs-fold",
    prNumber: 5020,
    createdAt: Date.now(),
    lastOpened: Date.now(),
    versionCount: 1,
    currentVersion: 1,
    stale: false,
    totalHunks: 41,
    reviewedHunks: 0,
    pendingComments: 0,
    guideStatus: "running",
    ingestStatus: "ready",
    jobs: { running: 0, queued: 0 },
    ...over,
  };
}

function renderRow(s: ReviewSummary): void {
  render(
    <MemoryRouter>
      <SessionRow
        s={s}
        opening={null}
        deleting={false}
        confirmDelete={null}
        onConfirmDeleteChange={() => {}}
        removeSession={async () => {}}
        sessionRemoved={() => {}}
        onOpen={() => {}}
      />
    </MemoryRouter>,
  );
}

describe("SessionRow job chip (#463)", () => {
  it("shows the bar's chip text and aria-label while jobs are live", () => {
    renderRow(summary({ jobs: { running: 1, queued: 0 } }));
    const chip = screen.getByRole("link", { name: "1 running, 0 queued" });
    expect(chip).toHaveTextContent("1 · 0");
    expect(chip).toHaveClass("jcount");
    expect(screen.queryByText("Guide didn't finish")).not.toBeInTheDocument();
  });

  it("renders nothing at 0 · 0", () => {
    const { container } = render(
      <MemoryRouter>
        <SessionRow
          s={summary({ guideStatus: "ready" })}
          opening={null}
          deleting={false}
          confirmDelete={null}
          onConfirmDeleteChange={() => {}}
          removeSession={async () => {}}
          sessionRemoved={() => {}}
          onOpen={() => {}}
        />
      </MemoryRouter>,
    );
    expect(container.querySelector(".jcount")).toBeNull();
    expect(screen.getByTestId("row-progress")).toHaveTextContent("0/41 hunks reviewed");
  });

  it("keeps Guide didn't finish with no chip on error", () => {
    renderRow(summary({ guideStatus: "error" }));
    expect(screen.getByText("Guide didn't finish")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /running, .* queued/ })).not.toBeInTheDocument();
  });
});
