/**
 * Pane-visibility events for the review shell (issue #83).
 *
 * `SHOW_GUIDE_EVENT` ("unvibe:show-guide"): fired when something navigates
 * to guide content while the guide pane may be hidden — `AppShell` turns
 * the guide back on without touching the source pane. Mirrors the
 * `REVEAL_EVENT` (guide → source) direction.
 */
export const SHOW_GUIDE_EVENT = "unvibe:show-guide";

export function showGuidePane(): void {
  window.dispatchEvent(new CustomEvent(SHOW_GUIDE_EVENT));
}

/**
 * Open-submit event (issue #466): the review bar's Submit link fires it.
 * `SourcePane` answers by closing any open file tab and switching to
 * the Submit tab (the tab buttons can't reach it: they clear the file
 * tab themselves, but the bar link lives outside the pane).
 */
export const OPEN_SUBMIT_EVENT = "unvibe:open-submit";

export function openSubmitTab(): void {
  window.dispatchEvent(new CustomEvent(OPEN_SUBMIT_EVENT));
}
