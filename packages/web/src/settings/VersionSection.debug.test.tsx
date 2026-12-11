/**
 * No debug pill (issue #472): debug channels read as plain rows — the
 * channel name itself already says debug, so the `debug` pill is gone.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { Settings, UpdateChannel } from "@unvibe/shared";
import { GUIDE_PERSONA } from "@unvibe/shared";
import { api } from "../api/client.js";
import { VersionSection } from "./VersionSection.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const MOCK_GUIDE = { ...GUIDE_PERSONA, provider: "claude", model: "mock-main" };

const settings: Settings = {
  uiTheme: "default",
  small: { provider: "claude", model: "mock-small", effort: "" },
  personas: [MOCK_GUIDE],
  sessionsPerProvider: 4, inlineBudgetTokens: 40000, promptSizeLimitTokens: 400000, rebuildSupersededRatio: 0.2,
  rebuildAppendedTokens: 10000, logBatchTokens: 2000, cacheLifetimeMs: 300000,
  idleExitMinutes: 10, hunkSummaryLimit: 50, versionPickerEnabled: true, fullAccess: false,
  fullAccessAcknowledgedAt: null, autoGoDeeper: true, recordTraces: false, experimental: { explainTerms: false, markdownDocs: false, designBrief: false },
  extensionActiveRepoIds: null,
  extensionModel: { provider: "pi", model: "muse-spark-1.3-contributor", effort: "" },
};

const build = {
  version: "0.0.17", channel: "release", sourceBranch: null, sourceCommit: null,
  baseBranch: null, baseCommit: null, commit: null, builtAt: null, dataFormat: 1,
};

const CHANNELS: UpdateChannel[] = [
  { ref: "release", kind: "release", version: "0.0.17", commit: null, sourceBranch: null, sourceCommit: null, baseBranch: null, baseCommit: null, builtAt: null, dataFormat: 1, current: true },
  { ref: "release-debug", kind: "release", version: "0.0.17-debug", commit: null, sourceBranch: null, sourceCommit: null, baseBranch: null, baseCommit: null, builtAt: null, dataFormat: 1, current: false },
  { ref: "preview/feat-x-debug", kind: "preview", version: "0.0.17-preview.feat-x-debug.abc1234", commit: null, sourceBranch: "feat/x", sourceCommit: null, baseBranch: null, baseCommit: null, builtAt: null, dataFormat: 1, current: false },
];

describe("VersionSection debug channels", () => {
  it("marks no channel with a debug pill", async () => {
    vi.spyOn(api, "updateStatus").mockResolvedValue({ enabled: true, build, pending: null, outcome: null });
    vi.spyOn(api, "updateChannels").mockResolvedValue({ channels: CHANNELS });
    render(<VersionSection settings={settings} onSaved={() => {}} />);
    const rows = await screen.findAllByTestId("update-channel");
    expect(rows).toHaveLength(3);
    expect(screen.queryByTestId("update-debug")).toBeNull();
    // The names themselves still say debug.
    expect(screen.getByText("release-debug")).toBeInTheDocument();
  });
});
