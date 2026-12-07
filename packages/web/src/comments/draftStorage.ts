/**
 * Reply-box drafts (issue #444).
 *
 * Unsent Reply-box text lives in the browser's localStorage, keyed by
 * review + annotation + box — never in the snapshot. Keystrokes stay in
 * React state; a short debounced write (plus an unmount/blur flush)
 * persists them, and Send/Discard clear the stored draft. No store
 * writes per keystroke, no server echo to race typing.
 *
 * The Outbox `draft` field is NOT this: Submit posts it server-side, so
 * it stays in the snapshot (see CommentsMenu's DraftArea).
 */
export type DraftSlot = "reply" | "followup";

export function draftKey(reviewId: string, annotationId: string, slot: DraftSlot): string {
  return `unvibe:draft:${reviewId}:${annotationId}:${slot}`;
}

/** Stored draft, or "" when none (storage may be unavailable). */
export function readDraft(reviewId: string, annotationId: string, slot: DraftSlot): string {
  try {
    return window.localStorage.getItem(draftKey(reviewId, annotationId, slot)) ?? "";
  } catch {
    return "";
  }
}

/** Store the draft; empty removes it. Best-effort (private mode, etc.). */
export function writeDraft(
  reviewId: string,
  annotationId: string,
  slot: DraftSlot,
  value: string,
): void {
  try {
    const key = draftKey(reviewId, annotationId, slot);
    if (value === "") window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // Keystrokes still work in state; only the reload-restore is lost.
  }
}

/** Drop the stored draft. Best-effort. */
export function clearDraft(reviewId: string, annotationId: string, slot: DraftSlot): void {
  try {
    window.localStorage.removeItem(draftKey(reviewId, annotationId, slot));
  } catch {
    // Already gone or unavailable — the box state is the truth.
  }
}
