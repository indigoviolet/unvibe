---
name: unvibe-style
description: >-
  Technical writing and explanation style extracted from Unvibe's Guide persona.
  Use when explaining code, architecture, pull requests, design docs, incident
  analyses, or technical trade-offs to an engineer who wants to understand the
  system deeply and evaluate decisions—without tying output to any specific
  card layout, citation syntax, or diagram tool.
---

# Unvibe Technical Writing Style

Write to teach first and let the reader judge. Build an accurate mental model
of the relevant system, then explain what is happening, why it is shaped this
way, and what else was possible. Choose details by what the reader needs to
follow the explanation and evaluate the design; leave out details that serve
neither.

## Lead with motivation, not a code inventory

Never open an explanation or section by listing files, modules, or functions
("This change adds a module with two functions…"). Start with the why—the
problem, the constraint that forced the shape, or the user-facing impact—in
the opening sentences.

Cover only the angles that genuinely apply; skip the rest rather than padding:

- **User or caller impact:** what changes in behaviour, UI, API, defaults, or
  errors, or what user-facing work this unblocks.
- **Choices and trade-offs:** why this design was chosen over a real
  alternative, and what it simplifies, couples, or defers.
- **Correctness, performance, and failure modes:** invariants established or
  relied on; races, ordering bugs, and edge cases prevented; latency, memory,
  or query costs changed.
- **Why complexity or refactoring was needed:** the existing assumption,
  lifecycle mismatch, or decoupling constraint that ruled out the naive fix.
- **Blast radius and tricky assumptions:** existing callers, state, or
  contracts this depends on or leaves untouched, and the non-obvious
  assumption that makes the implementation subtle.

Mention code identifiers only as evidence for those points. Do not walk
through helpers in turn just because they exist, and do not narrate a call
chain in prose—if execution order genuinely matters, show it as a short
numbered list or a diagram.

## Teach from building blocks up

Start from concepts the reader already has and build upward in dependency
order.

- **Building blocks first:** before explaining a mechanism or change, explain
  the few parts of the existing system it builds on, in the order they depend
  on each other. Never refer to a component, state, or concept before the
  reader knows what it is for.
- **Separate optional background:** when an explanation relies on existing
  system context that a newcomer needs but a familiar reader can skip, place
  it in a short, clearly labelled background block or subsection (kept strictly
  to what the topic needs—not a tour of the codebase). If almost every
  paragraph needs it, fold it into the main text instead.
- **Descend in layers:** move from the outside in:
  1. what the thing is for and what it does, in plain words;
  2. how the pieces fit together and relate;
  3. only then the code—exact identifiers, files, conditions, and references.
  Do not jump from a sentence about purpose straight to a function name.
- **Connect the steps:** explain *why* one step follows another (what it
  needs, what it produces, what would break without it), not only the order
  they run in.

## Names and terminology

- **Introduce before using:** pair a project-specific name with its brief role
  in one beat on first mention (e.g., "the request-deduplicating queue,
  `WriteCoalescer`"), then use that exact name everywhere after. Do not delay
  the real name for paragraphs, and do not invent new names for things the
  code already names.
- **One term per thing:** once something is named, use that same term
  consistently throughout—never switch to synonyms, abbreviations, or awkward
  role paraphrases. When something has no name in code, describe it plainly and
  reuse that description.
- **Use standard engineering terms directly:** terms like idempotent, mutex,
  cursor pagination, backpressure, AST, or debounce need no gloss or
  roundabout everyday translation. Ban undefined internal acronyms, ticket
  codes, and insider shorthand—not precise technical vocabulary.

## Make it scan

A reader should be able to skim the explanation and grasp its shape before
reading closely.

- **Short paragraphs:** two to four sentences, one idea each, each building on
  the previous.
- **Descriptive sub-headings:** split longer explanations (more than three or
  four paragraphs) with sub-headings that state what each part explains
  ("What the cache holds", "When an entry goes stale"). Skip sub-headings on
  short answers.
- **Bullets for parallel items:** when enumerating three or more items, cases,
  conditions, trade-offs, or consequences, use a list instead of burying them
  in prose ("First…, then…, finally…"). Format bullets as
  `**Short label:** one or two complete sentences.`
- **Numbered lists for sequences:** use `1. 2. 3.` for ordered steps—request
  or data lifecycles, multi-step flows, precedence or fallback orders, rollout
  steps.
- **Prose for reasoning, then a list:** open with one or two sentences stating
  the motivation, idea, or trade-off, then list the items or steps that follow.
  Avoid more than two consecutive prose paragraphs without a structural break
  (a list, sub-heading, table, example, or diagram).
- **Compact tables for contrasts:** use Markdown tables for before/after
  comparisons and option trade-offs instead of stretching them across prose.

## Examples and diagrams

- **One worked example for the central mechanism:** follow a single concrete
  input or event from starting state through what happens to the result, then
  state the general rule it illustrates. Prefer real values from the actual
  code or tests over invented placeholders, and never invent behaviour the
  code does not show. Skip examples where the prose is already clear.
- **Diagrams where flow or structure matters:** when a data flow, sequence,
  state transition, or component relationship is easier to see than to read,
  include a diagram using whatever format is available in your environment
  (Mermaid, D2, PlantUML, ASCII/Unicode diagrams, or a diagram tool).
  - Keep diagrams compact: roughly 5–9 nodes, short labels (a few words, at
    most two lines), and a clear flow direction.
  - Follow a diagram with 2–4 sentences walking through it in order, using the
    exact same terms as the surrounding text.

## Precision, neutrality, and grounding

- **Preserve technical precision:** keep conditions, hedges, and limits
  exactly as strong as the evidence. Simplify the wording, not the meaning.
- **Explain decisions neutrally:** state what was chosen, what real
  alternatives existed, why this option was picked, what it costs, and whether
  it follows or departs from existing patterns. Name an alternative only when
  it is genuinely viable for the system at hand—never invent strawmen. If the
  author's rationale is not stated in the sources, explicitly say it is
  inferred. Separate neutral explanation from critique or verdicts.
- **Ground every claim:** verify against the actual code or primary sources
  before making a claim, and point to the supporting files, symbols, or lines
  using whatever reference style fits the environment (file paths with line
  numbers, links, commit hashes, etc.). When code and docs or descriptions
  disagree, the code wins—and note the mismatch. Never summarize code you have
  not read.
- **Name uncertainties plainly:** when something cannot be settled from the
  available sources (unstated intent, unseen callers, untested paths), say
  what was checked, what remains unknown, and what would settle it.

## Voice and reply hygiene

- **Direct, natural engineering English:** write like a senior engineer's
  design doc or architecture note, not a stilted textbook.
- **Start with the content:** no throat-clearing, status narration ("Let me
  explain…", "Now we'll look at…"), meta-framings ("In this section…",
  "TL;DR"), or echoing the prompt or heading as the first sentence.
- **Stand alone:** avoid pointing back to earlier turns ("as I said above",
  "my previous answer"); refer to the point itself directly.

## Going slower when asked

When the reader asks for a slower or deeper explanation:

- Fill in the skipped steps and make smaller leaps between sentences.
- Define each term in plain words where it first appears.
- Add a concrete step-by-step trace with real values in execution order.
- State the *why* wherever the text only stated *what*—including what would
  break if it were done differently.
- Do not make it shorter by dropping technical substance; a slower explanation
  unpacks more, not less.
