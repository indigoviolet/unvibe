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
  /^\s*(writing|building|digging|going deeper|pulling|checking|looking|diving|fetching|reading|reviewing|examining|exploring|tracing|walking|starting|probing|re-fetching|refetching|stress-testing|answering|drafting|grounding)\b/i;

/**
 * Status-line openers that aren't a work verb (issue #441): "Ready to
 * output the finished card — …", "Critic pass — probing…", "Now
 * checking… —". Still gated by the status-line signal below, so a real
 * sentence ("Now the parser keeps the value, so …") is left alone.
 */
const STATUS_OPEN = /^\s*(ready to\b|critic pass\b|first pass\b|second pass\b|now [a-z-]+ing\b|next,? [a-z-]+ing\b)/i;

/** Status-line signal: an em/en dash or an ellipsis in the paragraph. */
const STATUS_SIGNAL = /—|–|…|\.\.\./;

/**
 * Issue #441: a dash followed by a work verb reads as a status line even
 * after a plain opener ("That listing missed — trying the worktree
 * root…", "Found the layout — now fetching the hunks…"). The verb list
 * is specific on purpose, so a content sentence such as "HTTPMessage
 * keeps the value — each fold stays verbatim" is left alone.
 */
const DASH_WORK = /[—–]\s*(?:(?:now|first|then|next)\s+[a-z-]+ing\b|(?:pulling|trying|fetching|checking|reading|looking|drafting|grounding|re-fetching|refetching|probing|digging)\b)/i;

/**
 * Sentences of one paragraph. Live models sometimes fuse status lines
 * without a space ("…ground the fix.That listing missed — …"), so a
 * sentence break is end punctuation followed by an optional space and a
 * capital, quote, backtick or bracket.
 */
export function splitSentences(paragraph: string): string[] {
  return paragraph.split(/(?<=[.!?…])\s*(?=[A-Z"“`([])/).filter((x) => x.trim() !== "");
}

/** True for one sentence that is process narration, not content (#434, #441). */
export function isNarrationSentence(sentence: string): boolean {
  if (DASH_WORK.test(sentence)) return true;
  if (!STATUS_SIGNAL.test(sentence)) return false;
  return FIRST_PERSON_OPEN.test(sentence) || WORK_VERB_OPEN.test(sentence) || STATUS_OPEN.test(sentence);
}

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
  const lead = splitSentences(first.trim())[0] ?? "";
  if (isNarrationSentence(lead)) return true;
  // Whole-paragraph form (#434): a status paragraph whose signal sits
  // past its first sentence.
  if (!STATUS_SIGNAL.test(first)) return false;
  return FIRST_PERSON_OPEN.test(first) || WORK_VERB_OPEN.test(first) || STATUS_OPEN.test(first);
}

/**
 * Drop the leading narration and keep the rest. Fused status sentences
 * at the start of the first paragraph go one by one (#441); a first
 * paragraph left empty is dropped whole. A body with no leading
 * narration is returned unchanged, so the call is safe without a prior
 * check.
 */
export function stripLeadingNarration(body: string): string {
  if (!hasLeadingNarration(body)) return body;
  const parts = body.split(/\n\s*\n/);
  const sentences = splitSentences(parts[0].trim());
  let i = 0;
  while (i < sentences.length && isNarrationSentence(sentences[i])) i++;
  if (i === 0) {
    // Whole-paragraph narration (#434): the paragraph goes.
    parts.shift();
  } else {
    const rest = sentences.slice(i).join(" ").trim();
    if (rest === "") parts.shift();
    else parts[0] = rest;
  }
  return parts.join("\n\n").trimStart();
}

/**
 * Split a card heading fused onto the end of the first paragraph.
 * A model that narrates first sometimes runs its opening status line
 * straight into the first `## ` heading on the same line
 * ("…bare breaks.## Evidence", "…ground.## The problem"), which hides
 * the card boundary from the section splitter. The first mid-line `## `
 * (never a line-start one, which the splitter already saw) starts its
 * own section, so a preceding narration paragraph becomes droppable and
 * the card keeps its title. Runs before any narration strip: the strip
 * would otherwise eat a fused title along with the narration.
 * Deliberately unguarded by `hasLeadingNarration` — the live tool-wipe
 * clears pre-heading text whenever a tool call lands first, so the
 * fixture builder and the live reader both normalize deterministically
 * instead of depending on tool timing. Anything without a fused first
 * heading is returned unchanged.
 */
export function unfuseFirstHeading(body: string): string {
  const end = body.indexOf("\n\n");
  const head = end < 0 ? body : body.slice(0, end);
  const m = head.match(/[^\n]## /);
  if (!m || m.index === undefined) return body;
  const cut = head.indexOf("## ", m.index);
  return `${head.slice(0, cut).replace(/\s+$/, "")}\n\n${head.slice(cut)}${end < 0 ? "" : body.slice(end)}`;
}
