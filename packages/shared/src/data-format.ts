/**
 * Data format (#311): one integer bumped by hand in any change that
 * makes existing stored data unreadable (the no-backward-compatibility
 * rule in the working agreement). This constant is the source of truth
 * for the current format; record each bump in the history below. The
 * service stores it in the data dir (SQLite `user_version`) when it
 * creates data. Data with no stored value, or a
 * different value, needs a reset: it is moved aside, never converted
 * and never deleted.
 *
 * Format history:
 * - 1: flat-threads shape (#273), shipped in v0.0.12.
 * - 2: personas (#349 step 1): `Settings` gains `personas` and loses the
 *   `secondOpinion` role; stored guide content loses `secondOpinions`.
 * - 3: since-B (#351 step 1): cards gain dated `addenda` (with resolved
 *   `answers` feedback links), the snapshot gains `sinceBaseline` /
 *   `sinceHunks` / `sinceSection`.
 * - 4: commit baselines (#351 step 2): `sinceBaseline` gains the commit
 *   kind, `sinceSection.baseline` / `addenda[].baseline` become the
 *   baseline union, and the snapshot gains `sinceError`.
 * - 5: personas gain required `followMain` (#359): Clarity runs on the
 *   main model at run time; older stored persona rows (no flag) need a
 *   reset.
 * - 6: replies gain required `seq` (stable per-thread sequence, #365):
 *   stored rows without one need a reset.
 * - 7: the main agent becomes the built-in Guide persona (#379):
 *   `Settings` loses `main` (the Guide persona owns the provider +
 *   model) and gains the fixed Guide entry in `personas`; stored rows
 *   without it need a reset.
 * - 8: one repeatable "Help me understand" rewrite replaces the depth
 *   levels (#387): `level` fields and per-level paragraph text go away;
 *   stored rows without the new shape need a reset.
 * - 9: reviews record which Guide persona wrote them (#393):
 *   `Review` gains required `guidePersonaId` (no fallback); stored
 *   reviews without it need a reset.
 * - 10: explain-since-X (#413): addenda are gone (`Card` loses
 *   `stale`/`staleChangedHunks`/`staleHunks`/`addenda`, pages lose
 *   `needsRecheck`/`recheckStatus`/`recheckNote`, `VersionStatus` loses
 *   `stale`); stored reviews with since/addendum data need a reset.
 * - 11: explain toolbar (#421): `SinceSection` gains required `headSha`
 *   (the head the section was written at) and the snapshot gains
 *   required `guideHead` (the head the guide was written at); stored
 *   reviews without them need a reset.
 * - 12: history menu commit dates (#431): `ReviewCommit` gains required
 *   `committedAt` (the commit's date, for the row's relative time);
 *   stored reviews without it need a reset.
 * - 13: batch B storage overhaul (#454): `files` leave the snapshot
 *   (served from `review_version_files`), summary columns on `reviews`
 *   replace snapshot parsing for the list, job prompts and turn records
 *   move to `job_blobs` (written once per turn), `idMapping` lives only
 *   in the `versions` table, `sharedctx_cursors` gains `review_id`, and
 *   the `files`/`hunks`/`pages`/`contributions`/`log_entries` tables are
 *   gone; stored data needs a reset.
 * - 14: guide personas (#468): `Persona` gains required `guideCapable`
 *   (who can write a whole guide), `focus` (guide-only, empty by
 *   default) and `emoji` (every persona, auto-assigned, editable);
 *   `Settings` loses `defaultGuidePersonaId` (the default review is
 *   always the Guide); reviews grow a `guide_persona_id` summary
 *   column; stored data needs a reset.
 */
export const DATA_FORMAT = 14;

/** Stored format of a data dir: `null` when no stamp is present. */
export type DataFormatState = "none" | "match" | "mismatch";

export interface DataFormatStatus {
  state: DataFormatState;
  /** This build's format (`DATA_FORMAT`). */
  expected: number;
  /** Format stored in the data dir; null when absent or unstamped. */
  stored: number | null;
  /** True when the data dir holds any stored data at all. */
  hasData: boolean;
}

/** Result of comparing a target build's format against the current one. */
export type DataFormatChange = "same" | "changed" | "unknown";

/**
 * Pre-update comparison (#311): a target whose format is unreadable from
 * its package metadata is `unknown` — callers warn only on `changed`
 * and say the format could not be read otherwise.
 */
export function compareDataFormat(
  current: number,
  target: number | null | undefined,
): DataFormatChange {
  if (target === null || target === undefined || !Number.isInteger(target)) return "unknown";
  return target === current ? "same" : "changed";
}

/** Plain-words pre-update warning for `compareDataFormat === "changed"`. */
export function dataFormatResetWarning(current: number, target: number): string {
  return (
    `This update changes the data format (${current} → ${target}) and cannot read your ` +
    `existing reviews. Your data will need a reset before the new build can start; ` +
    `unposted Outbox drafts will be lost unless you export them first.`
  );
}
