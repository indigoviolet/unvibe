/**
 * Expected trailing-JSON shapes per on-demand template (issue #433).
 *
 * When an action's trailing data block has the wrong shape (an array
 * where an object is required, an unparseable block), the pipeline
 * routes it through the existing repair turn in the same session. The
 * repair message names the expected shape via `trailingShapeHint`, and
 * a still-bad repair degrades with `trailingDegradedReason` — the job
 * never aborts for a fixable shape error.
 *
 * Pure (no Node/DOM APIs): unit-tested in `trailing-shapes.test.ts`.
 */

/** On-demand template names that end their reply with a trailing block. */
export type TrailingTemplate =
  | "examples"
  | "slower"
  | "diagram"
  | "go_deeper"
  | "concept_page"
  | "ask"
  | "ask_turn"
  | "persona_card"
  | "critic";

/**
 * The shape the repair turn asks for, naming the meaningful keys for the
 * template (per `prompts/` + `docs/reply-format.md` §9). Every shape is
 * an object — never an array.
 */
export function trailingShapeHint(template: string): string {
  switch (template as TrailingTemplate) {
    case "slower":
      return `{"slower": {"cardId": "<the card>"}}`;
    case "go_deeper":
      return `{"title": "<card title>"}`;
    case "concept_page":
      return `{"title": "<page title>"}`;
    case "ask":
    case "ask_turn":
      return `{"anchor": {"quote": "<selected quote>", "host": "<host block ID>"}}`;
    case "persona_card":
      return `{"title": "<card title>"}`;
    case "critic":
      return `{"findings": [{"title": "<finding>", "confidence": "high|medium|low", "summary": "<one line>"}]}`;
    case "examples":
    case "diagram":
    default:
      return `{} (an object — a "title" key is welcome but nothing is required)`;
  }
}

/**
 * Repair-turn message for a wrong-shaped trailing block. Names the
 * parse failure and the expected shape ("End with one trailing json
 * OBJECT shaped {…}, not an array"). `kind`/`message` come from the
 * `SplitError` that rejected the first reply.
 */
export function trailingRepairPrompt(brokenError: string, template: string): string {
  return (
    `The trailing JSON block in your previous reply did not parse (${brokenError}). ` +
    `End with one trailing json OBJECT shaped ${trailingShapeHint(template)}, not an array. ` +
    `Reply with the same content and the corrected trailing block.`
  );
}

/**
 * Plain degraded reason stored on the job when the repair reply's
 * trailing block is still wrong-shaped. The usable text is kept; only
 * the trailing data is lost (`whatWasLost` names it per action).
 */
export function trailingDegradedReason(kind: string, whatWasLost: string): string {
  return (
    `The ${kind} reply's trailing data block did not parse and the repair reply did not parse either, ` +
    `so ${whatWasLost}.`
  );
}
