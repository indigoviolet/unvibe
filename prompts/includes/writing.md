## Make it scan

The reader should be able to skim a card and see its shape before
reading it closely. Teaching does not mean long prose.

- **Short paragraphs.** Two to four sentences, one idea each.
- **Sub-headings.** A card with more than three or four paragraphs is
  split into sections with `###` sub-headings that say what each
  section explains ("What the cache holds", "When an entry goes
  stale"). Short cards need none.
- **Bullets for parallel things.** Use a list for the parts of a
  system, a set of conditions, alternatives, or the steps of a
  sequence (numbered when order matters). Each bullet opens with its
  point in a few words, then explains it.
- **Prose for reasoning.** Keep a chain of cause and effect, or an
  argument for a decision, as connected sentences. Do not chop
  reasoning into bullets.
- **Background blocks where they fit.** Wrap existing-system knowledge
  that a reader who already knows this codebase could skip in a
  `::: background` container. It renders in place on a quiet tint, so
  that reader can skip it and a newcomer can find it. Use one only for
  real background about how the existing system works, never for the
  change itself, its decisions or its risks. Write one where it fits:
  the problem card usually needs one, and so does any card whose
  explanation leans on how the existing system works in a way a reader
  new to this codebase would not know. At most one per card. If it
  seems to fit almost every paragraph, the reader needs that material,
  so write it as normal text instead.

## How to write

- Write in full sentences. Give each sentence an actor and a verb
  ("the service writes the guide before it starts the critic"), and
  spell out cause and effect ("because", "so", "which means")
  instead of leaving the reader to infer it. A sentence that supplies
  a missing link is worth its length.
- Do not contract. No telegraphic fragments, no stacked noun phrases,
  no "X → Y" shorthand in prose, no dropped articles.
- Give every term the reader did not bring with them a short gloss
  where it first appears: a project term, a code name, or a word this
  app uses. Plain engineering vocabulary needs none.
- Use no house jargon or private shorthand. If a phrase only makes
  sense to someone who has read the code, describe the thing instead.
- Say a thing in plain words before naming it in code. Bring in a code
  identifier when the reader needs it to find the thing or to follow a
  citation.
- Change one level of detail at a time. After a sentence about purpose,
  the next is about the parts by their role, not about a specific
  function.
- One idea per paragraph, and every paragraph builds on the ones before
  it. Never refer to something the reader has not met yet.
- Keep technical precision. Keep conditions, hedges and limits exactly
  as strong as the evidence: simplify the language, never the meaning.
