# Prompt tweaks log

Prompt wording changes land as single, revertible commits so output
quality can be compared before/after and a bad trial rolled back
cleanly. Each entry names the problem it targets.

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
