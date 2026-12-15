# Prompt tweaks log

Prompt wording changes land as single, revertible commits so output
quality can be compared before/after and a bad trial rolled back
cleanly. Each entry names the problem it targets.

## 2026-12-15 — natural engineering English, no formulaic phrasing (#487)

**Problem:** generated guides and briefs opened with counted,
formulaic lead-ins ("Four parts of the existing X… All four are
Y:") and read in a stiff textbook voice. Three prompt habits pushed
that output: repeated "the parts by their role" phrasing, rigid
sentence-mechanics rules (an actor and a verb for every sentence,
no contractions), and an aphoristic prompt voice that models
mirror.

**Content-tweak commit:** `#487: prompt tweak — natural engineering
English in the shared writing guidance` (this entry's commit; revert
by the commit subject).

**Roll back:** `git revert <that commit>` — it is self-contained
(the shared writing guidance, the teaching and reader layering
lines, and the goldens they change), so reverting it restores the
previous wording without touching the loader or the brief plumbing.

**What changed, and why:**

- **One voice rule:** the sentence-mechanics rules are replaced by
  a single rule — write in direct, natural engineering English,
  like a senior engineer's design doc or architecture note; skip
  throat-clearing and lead-ins that only count or announce items;
  no stilted textbook voice.
- **The writing guidance itself is rewritten** in the same plain
  style: short direct instructions, no aphorisms. Every substantive
  rule is kept with its thresholds and formats — lead with
  motivation, the five reviewer angles (including blast radius and
  tricky assumptions), no call-graph narration, the list trigger at
  three or more items with `**Short label:**` bullets, numbered
  lists for sequences, the two-paragraph prose cap, `::: background`
  / `::: example` blocks and tables, precise technical terms,
  introducing names and concepts before use, grounding, and reply
  hygiene.
- **Parts-by-role phrasing dropped:** the writing guidance's
  "prose, then the parts" and "the parts by their role" rules are
  gone, as are the matching lines in *How to teach* (layer 2 now
  describes how the pieces fit together) and the reader prompt.

## 2026-12-11 — lead with motivation, not code inventories (#477)

**Content-tweak commit:** `#477: prompt tweak — lead with
motivation, reviewer angles, no call-graph narration` (sha
`a01de9ee9f5801e0a0b3cebdbaf00294aaa61be8` on the feature branch;
if the sha changes when the branch is merged or rebased, revert by
the commit subject instead).

**Roll back:** `git revert <sha>` (that commit) — it is
self-contained (shared writing guidance, the reader prompt and the
goldens they change), so reverting it restores the previous wording
without touching the loader or the brief plumbing.

**What changed, and why:**

- **Lead with motivation, never a code inventory:** the shared
  writing guidance (all guide cards, design briefs and
  go-deeper/concept pages) now forbids opening a card or section by
  listing the files, modules or functions it adds, and requires the
  why — the problem, the constraint that forced the change, or the
  user-facing change it brings — in the opening sentences, never
  buried in the last paragraph. Targets openings that read as an
  inventory of what was added, with the significance left to infer.
- **Five reviewer angles:** a card or section covers the angles that
  genuinely apply and skips the rest without padding — product or
  user-facing impact; implementation choices and trade-offs;
  correctness, performance and failure modes; why a refactor was
  needed or why this is more complex than expected; and blast
  radius and tricky assumptions (which existing callers, state or
  contracts the change depends on or leaves untouched, and the
  non-obvious assumption that makes the implementation subtle).
  Targets guides that described the code without giving the reader
  the material to judge it.
- **No call-graph or mechanical narration:** identifiers appear only
  as evidence for those angles, never as a walk through "A calls B,
  which passes X to C" or each helper in turn; a sequence that
  genuinely matters goes in a short numbered list or a `d2`
  diagram. Targets narration that restated the code's plumbing
  instead of explaining it.
- **Reader reinforcement:** per-plotline cards open the same way for
  their thread (why that step was needed now, under whichever of
  the five angles apply, then what it changes), replacing the
  mechanical parts-by-role-then-code phrasing; every card leads
  with its motivation before descending in layers. The one-line
  plotline `description` (and the plotline `name`) now state the
  capability, behaviour change or constraint introduced, not the
  code it touches, with identifiers only as evidence. Targets
  per-plotline cards and descriptions that named code instead of
  saying what a reader or caller gains.

## 2026-12-11 — briefs share the guide's writing craft (#476)

**Content-tweak commit:** `#476: prompt tweak — scannability,
precision, grounding and brief craft` (sha `fdb627d` on the feature
branch; if the sha changes when the branch is merged or rebased,
revert by the commit subject instead).

**Roll back:** `git revert <that commit>` — it is self-contained
(prompt wording plus the goldens it changes), so reverting it restores
the previous wording without touching the loader, the citation fix or
the access-policy plumbing, which are separate commits.

**What changed, and why:**

- **Scannability:** enumerating 3+ items/cases/steps now requires a
  bulleted or numbered list (never inline "First…, then…, finally…"),
  bullets take bold lead-ins with full sentences, numbered lists get
  their own rule for ordered sequences, prose runs are capped at two
  paragraphs without a structural break, and reasoning opens with a
  short prose summary before the parts break out as a list. Targets
  guides and briefs that buried parallel material in prose.
- **Precision:** standard engineering terms are used directly without
  everyday-English paraphrase; project names are introduced in one
  beat (real name + brief role) and then used exactly; "no jargon" is
  narrowed to undefined internal acronyms, ticket codes and insider
  shorthand. Targets wording that translated precise terms into
  vaguer ones and delayed identifiers behind role paraphrases.
- **Introduce before using:** a concept, state or component is
  introduced by what it is for before it is used, with dependencies
  in order.
- **Shared containers:** `::: background` (at most one per card or
  section), `::: example` worked examples and compact tables are
  available to briefs as well as guides.
- **Grounding and reply hygiene:** an unstated rationale is called
  inferred, never invented; code wins over description; unread code
  is not summarised; no meta-filler, no heading-echo openings, and
  tool/read failures stay in the trailing `degraded` field.
- **Brief craft:** the brief is a finished design document; the
  decisions, consequences and arc sections naturally fit lists; a
  set with no breaking changes or rejected alternatives says so
  briefly instead of padding; `d2` diagrams may show architecture or
  flow (with no `diff:` links — briefs do not link to hunks); the
  trailing JSON shows the exact `{"title": "..."}` shape and forbids
  a "Design brief:" title prefix.

Separate commits on the same branch (not part of the revert above):
the mechanical `{{include:<name>}}` extraction, the exact `Cite as:`
citation-link fix, and the `{{access_policy}}` plumbing for briefs.

## 2026-12-11 — every PR mention in a brief is a link (#482)

**Problem:** generated briefs sometimes mentioned a pinned PR as a
bare `#42`, especially in bold numbered-list lead-ins in *The arc of
the PRs* (`1. **#42 (base main)**`), instead of a Markdown link.

**Content-tweak commit:** `#482: prompt tweak — every PR mention is a
link` (this entry's commit; revert by the commit subject).

**Roll back:** `git revert <that commit>` — it is self-contained (the
brief prompt's Citations sentence, the linked PR headings in the
brief job's source material, and the tests/docs pinning them), so
reverting it restores the plain headings, the separate `Cite as:`
line and the previous prompt wording in one step.

**What changed:** the brief prompt now says every PR mention uses the
Markdown link — including bold list lead-ins in *The arc of the PRs*
(e.g. `**[acme/app#42](https://github.com/acme/app/pull/42)**`) —
never a bare `#42`. To make the link copyable, `enqueueBriefJob` puts
it in each PR's `## The set` heading itself (the same
`[owner/name#N](url)` form the Related PRs card uses), replacing the
separate `Cite as:` line: one link form, not two. This supersedes the
exact-`Cite as:` fix noted above.
