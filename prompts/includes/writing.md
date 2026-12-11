## Make it scan

The reader should be able to skim a card and see its shape before
reading it closely. Teaching does not mean long prose.

- **Short paragraphs.** Two to four sentences, one idea each.
- **Sub-headings.** A card or section with more than three or four
  paragraphs is split into sections with `###` sub-headings that say
  what each section explains ("What the cache holds", "When an entry
  goes stale"). Short cards need none.
- **Bullets for parallel things.** Whenever you enumerate three or
  more items, cases, conditions, trade-offs, consequences or steps,
  use a bulleted or numbered list — never bury them inline in prose
  ("First…, then…, finally…" or "Case A…, case B…, case C…"). Format
  each bullet as `**Short label:** one or two complete sentences.`
  Full sentences apply inside bullets too; that is no reason to avoid
  lists. Open each bullet with its point, then explain it.
- **Numbered lists for sequences.** Use `1. 2. 3.` for ordered
  steps: request or data lifecycles, multi-step flows, fallback and
  precedence orders, rollout steps, and stacked-PR arcs.
- **Prose for reasoning, then the parts.** Open with one or two
  sentences of prose that state the idea or trade-off, then break out
  the parts, options or steps as a list. Pure connected prose stays
  right for short cause-and-effect arguments.
- **Break up prose runs.** Avoid more than two consecutive prose
  paragraphs without a structural break: a list, a `###` sub-heading,
  or a diagram.
- **Background blocks where they fit.** Wrap existing-system knowledge
  that a reader who already knows this codebase could skip in a
  `::: background` container. It renders in place on a quiet tint, so
  that reader can skip it and a newcomer can find it. Use one only for
  real background about how the existing system works, never for the
  change itself, its decisions or its risks. Write one where it fits:
  the problem section usually needs one, and so does any card or
  section whose explanation leans on how the existing system works in
  a way a reader new to this codebase would not know. At most one per card
  or section. If it seems to fit almost every paragraph, the reader needs
  that material, so write it as normal text instead.

- **Worked examples and tables.** Follow one concrete input or event
  through the central mechanism in a `::: example` container, then
  state the general rule it shows. Use a compact GitHub Markdown
  table for before/after contrasts and option trade-offs instead of
  stretching them across prose.

## How to write

- Write in full sentences. Give each sentence an actor and a verb
  ("the service writes the guide before it starts the critic"), and
  spell out cause and effect ("because", "so", "which means")
  instead of leaving the reader to infer it. A sentence that supplies
  a missing link is worth its length.
- Do not contract. No telegraphic fragments, no stacked noun phrases,
  no "X → Y" shorthand in prose, no dropped articles.
- Use standard engineering terms directly — idempotent, mutex,
  cursor pagination, backpressure, AST, debounce — without glossing
  them or paraphrasing them into roundabout everyday English.
- Introduce a project-specific name in one beat: pair the real name
  with its brief role on first mention, then use the exact name from
  then on. Never delay the identifier for paragraphs, and never
  repeat an awkward role paraphrase instead of the name.
- "No jargon" is narrow: it bans undefined internal acronyms, ticket
  codes and insider shorthand. Precise technical terms are not jargon
  and need no translation.
- Introduce before using. Never drop a project-specific concept,
  state or component into the text before saying what it is for, and
  introduce dependencies in the order they are needed. Never refer to
  something the reader has not met yet.
- Change one level of detail at a time. After a sentence about purpose,
  the next is about the parts by their role, not about a specific
  function.
- One idea per paragraph, and every paragraph builds on the ones before
  it.
- Keep technical precision. Keep conditions, hedges and limits exactly
  as strong as the evidence: simplify the language, never the meaning.
- Ground claims in what the sources actually say. If a decision's
  rationale is not stated in the descriptions, commits or threads,
  say the rationale is inferred — never invent one. When code and
  description disagree, the code wins. Do not summarise code you have
  not read.
- No meta-filler. Never open by repeating the heading as the first
  sentence, never write "In this section…" or "TL;DR" framings, and
  never mention tool or read failures in the body — they belong in
  the trailing `degraded` field.
