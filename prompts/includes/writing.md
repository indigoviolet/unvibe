## Lead with motivation, not a code inventory

Never open a card or a section by listing the files, modules or
functions it adds ("This thread adds a module with two functions…").
Start with the why: the problem, the constraint that forced the
change, or the user-facing change it brings. Put that in the opening
sentences. Do not bury it in the last paragraph.

Cover the angles below that genuinely apply to this change. Skip any
that do not, rather than padding to cover all five:

- **Product or user-facing impact:** what changes for users or
  callers — behaviour, UI, API, defaults or errors — or which
  user-facing change this work unblocks.
- **Implementation choices and trade-offs:** why this shape was
  chosen over an obvious alternative, and what it simplifies,
  couples or defers.
- **Correctness, performance and failure modes:** the invariants
  established or relied on, the races, ordering problems and edge
  cases prevented, and any latency, memory or query cost changed.
- **Why a refactor was needed, or why this is more complex than
  expected:** the existing assumption, lifecycle mismatch or
  decoupling constraint that ruled out the naive fix.
- **Blast radius and tricky assumptions:** which existing callers,
  state or contracts this change depends on or leaves untouched, and
  the non-obvious assumption that makes the implementation subtle.

Mention identifiers only as evidence for the points above. Do not
walk through the code step by step: do not describe each helper in
turn just because it is there, and do not narrate a call chain in
prose. If a sequence genuinely matters to the reader's judgement,
show it as a short numbered list or a `d2` diagram instead.

## Make it scan

A reader should be able to skim a card and see its shape before
reading it closely. Keep the writing short enough for that.

- **Short paragraphs.** Two to four sentences, one idea each.
- **Sub-headings.** A card or section with more than three or four
  paragraphs is split into sections with `###` sub-headings that say
  what each section explains ("What the cache holds", "When an entry
  goes stale"). Short cards need none.
- **Bullets for parallel things.** Whenever you enumerate
  three or more items, cases, conditions, trade-offs, consequences
  or steps, use a bulleted or numbered list. Do not bury them inline
  in prose ("First…, then…, finally…" or "Case A…, case B…, case
  C…"). Format each bullet as `**Short label:** one or two complete sentences.`
  Open each bullet with its point, then explain it.
- **Numbered lists for sequences.** Use `1. 2. 3.` for ordered
  steps: request or data lifecycles, multi-step flows, fallback and
  precedence orders, rollout steps, and stacked-PR arcs.
- **Prose for reasoning, then a list.** Open with one or two
  sentences of prose that state the motivation, idea or trade-off.
  Then use a list for the items, options or steps that follow from
  it. A short cause-and-effect argument can stay in prose alone.
- **Break up prose runs.** Avoid more than two consecutive prose
  paragraphs without a structural break: a list, a `###` sub-heading,
  or a diagram.
- **Background blocks where they fit.** Wrap existing-system
  knowledge that a reader who already knows this codebase could
  skip in a `::: background` container. It renders in place on a
  quiet tint, so that reader can skip it and a newcomer can find
  it. Use one only for real background about how the existing
  system works, never for the change itself, its decisions or its
  risks. Write one where it fits: the problem section usually needs
  one, and so does any card or section whose explanation leans on
  how the existing system works in a way a reader new to this
  codebase would not know. At most one per card or section. If it
  seems to fit almost every paragraph, the reader needs that
  material, so write it as normal text instead.
- **Worked examples and tables.** Follow one concrete input or
  event through the central mechanism in a `::: example` container,
  then state the general rule it shows. Use a compact GitHub
  Markdown table for before/after contrasts and option trade-offs
  instead of stretching them across prose.

## How to write

- **Write naturally.** Use direct, natural engineering English,
  like a senior engineer's design doc or architecture note. Skip
  throat-clearing and lead-ins that only count or announce items.
  Do not use a stilted textbook voice.
- Use standard engineering terms directly — idempotent, mutex,
  cursor pagination, backpressure, AST, debounce — without glossing
  them or paraphrasing them into roundabout everyday English.
- Introduce a project-specific name in one beat: pair the real name
  with its brief role on first mention, then use the exact name from
  then on. Do not delay the identifier for paragraphs, and do not
  repeat an awkward role paraphrase instead of the name.
- "No jargon" is narrow: it bans undefined internal acronyms,
  ticket codes and insider shorthand. Precise technical terms are
  not jargon and need no translation.
- Introduce before using. Do not use a project-specific concept,
  state or component before saying what it is for. Introduce
  dependencies in the order they are needed, and do not refer to
  something the reader has not met yet.
- One idea per paragraph, and every paragraph builds on the ones
  before it.
- Keep technical precision. Keep conditions, hedges and limits
  exactly as strong as the evidence. Simplify the wording, not the
  meaning.
- Ground claims in what the sources actually say. If a decision's
  rationale is not stated in the descriptions, commits or threads,
  say the rationale is inferred — never invent one. When code and
  description disagree, the code wins. Do not summarise code you
  have not read.
- No meta-filler. Never open by repeating the heading as the first
  sentence, never write "In this section…" or "TL;DR" framings, and
  never mention tool or read failures in the body — they belong in
  the trailing `degraded` field.
