/**
 * Leading process-narration guard (issue #434).
 *
 * A live model once opened all four Go-deeper cards with its working
 * narration as the first body paragraph ("Writing your message-rewrite
 * safety card — pulling the code to judge…", "Digging into the fold
 * pattern — checking spec coverage…"). The prompts now say the body is
 * the finished card; this cheap pure-logic check catches a leading
 * narration paragraph when one still appears, so the pipeline can ask
 * for the card again — and strip the paragraph when the repair still
 * narrates.
 *
 * The rule is deliberately conservative: the first paragraph must open
 * with a first-person or progressive work verb (Writing, Building,
 * Digging, Going deeper, Pulling, Checking, Let me, I'll, I'm going to)
 * AND carry a status-line signal (an em/en dash or an ellipsis) in that
 * same paragraph. A real opening sentence ("Building on this idea, …"
 * with a comma, "Checking the caller's contract requires…") trips
 * neither half, and a narration line without its dash or trailing
 * ellipsis is left alone — a miss just stores the paragraph, as before.
 */

/** First-person openers that never open a finished card. */
const FIRST_PERSON_OPEN = /^\s*(let me|i'll|i will|i'm going to|i've)\b/i;

/** Progressive work verbs that open a status line, not a card. */
const WORK_VERB_OPEN =
  /^\s*(writing|building|digging|going deeper|pulling|checking|looking|diving|fetching|reading|reviewing|examining|exploring|tracing|walking|starting|probing|re-fetching|refetching|stress-testing)\b/i;

/**
 * Status-line openers that aren't a work verb (issue #441): "Ready to
 * output the finished card — …", "Critic pass — probing…", "Now
 * checking… —". Still gated by the status-line signal below, so a real
 * sentence ("Now the parser keeps the value, so …") is left alone.
 */
const STATUS_OPEN = /^\s*(ready to\b|critic pass\b|first pass\b|second pass\b|now [a-z-]+ing\b|next,? [a-z-]+ing\b)/i;

/** Status-line signal: an em/en dash or an ellipsis in the paragraph. */
const STATUS_SIGNAL = /—|–|…|\.\.\./;

/** The first paragraph of a reply body (blank-line separated). */
export function firstParagraph(body: string): string {
  return body.split(/\n\s*\n/)[0] ?? "";
}

/**
 * True when the reply body opens with a process-narration paragraph.
 * Pure: no I/O, no review access — callers pass the parsed body.
 */
export function hasLeadingNarration(body: string): boolean {
  const first = firstParagraph(body);
  if (first.trim() === "") return false;
  if (!STATUS_SIGNAL.test(first)) return false;
  return FIRST_PERSON_OPEN.test(first) || WORK_VERB_OPEN.test(first) || STATUS_OPEN.test(first);
}

/**
 * Drop the leading narration paragraph and keep the rest. A body with
 * no leading narration is returned unchanged, so the call is safe
 * without a prior check.
 */
export function stripLeadingNarration(body: string): string {
  if (!hasLeadingNarration(body)) return body;
  const parts = body.split(/\n\s*\n/);
  parts.shift();
  return parts.join("\n\n").trimStart();
}

/**
 * Split a card heading fused onto the end of a narration paragraph.
 * A model that narrates first sometimes runs its opening status line
 * straight into the first `## ` heading on the same line
 * ("…bare breaks.## Evidence {#f1-evidence}"), which hides the card
 * boundary from the section splitter. When — and only when — the first
 * paragraph is leading narration, the first mid-line `## ` starts its
 * own line, so the narration becomes a droppable first section and the
 * card keeps its title. Anything else is returned unchanged.
 */
export function splitFusedHeading(body: string): string {
  if (!hasLeadingNarration(body)) return body;
  const nl = body.indexOf("\n");
  const head = nl < 0 ? body : body.slice(0, nl);
  const at = head.search(/[^\n]\s*## /);
  if (at < 0) return body;
  const cut = head.indexOf("## ", at);
  const before = body.slice(0, cut).replace(/\s+$/, "");
  const after = body.slice(cut);
  return `${before}\n\n${after}`;
}
