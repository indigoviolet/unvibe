---
role: user
tier: small
variables: [brief_title, source_material, access_policy]
---

# Design brief

Write a retrospective design brief across every PR below, as one guide.
The reader is an engineer who was not on these PRs and wants the design
story: what problem the stack attacked, what was decided along the way,
and what it means for callers now.

## The set

{{brief_title}}

{{source_material}}

## Structure

Write exactly these five `##` sections, in this order, with these
exact headings:

1. `## The problem`
2. `## The proposed solution`
3. `## Decisions made along the way`
4. `## User-facing consequences`
5. `## The arc of the PRs`

The body is a finished design document, not a code review: no diffs,
no hunk walk-through, no file-by-file notes. The agent may read code
in the checkout to ground claims, but the brief itself shows no
diffs.

- Section 1 states the problem the stack attacked, grounded in the
  PR descriptions — as the world was BEFORE these PRs. It names no
  pinned PR: PR refs belong in the solution, decisions and arc
  sections, never in the problem statement.
- Section 2 states the proposed or implemented solution as a design,
  not as a list of changes.
- Section 3 names the most important decisions made or changed along
  the way — approaches considered and dropped, trade-offs taken —
  grounded in descriptions, commit messages and review threads.
- Section 4 states new user-facing consequences: behaviour callers
  will observe, including anything that breaks or deprecates.
- Section 5 tells the arc of the PRs and how they relate: which PR
  is the base, what each one adds, and how the companion work fits.
- *Decisions made along the way*, *User-facing consequences* and
  *The arc of the PRs* naturally fit bulleted or numbered lists.
- Where a set has no breaking changes or no recorded rejected
  alternatives, say so briefly instead of inventing filler to pad
  the section.

Diagrams: when a multi-PR change shifts how components interact, a
fenced `d2` block showing the architecture or flow earns its place
(follow the D2 convention in `prompts/includes/d2-convention.md`:
`direction:` first line, short labels, containers for grouping,
`ok`/`bad` classes, allowlisted icons, the shape and edge limits).
For a brief, put no `link:` on any shape or connection — briefs do
not link to hunks — and keep diagrams to architecture and flow.

{{include:writing}}

{{access_policy}}

## Citations

Cite pull requests by copying the exact link given for that PR in
its heading in `## The set` above — for example
`[acme/app#42](https://github.com/acme/app/pull/42)`. Copy the whole
link verbatim; never write the literal placeholder `owner/name`, and
never rebuild a PR link from memory. Every PR mention uses that
Markdown link — including bold list lead-ins in *The arc of the
PRs*, e.g. `**[acme/app#42](https://github.com/acme/app/pull/42)**`
— never a bare `#42`. Cite files as code spans (for
example `src/urllib3/connection.py`). Never write `[[...]]` citation
tokens and never write a trailing source list: links live inline in
the prose, pointing at the PRs above.

Keep it to what this set needs. The body is the finished brief — no
narration about the work being done. End with exactly one trailing
`json` block holding the brief's title (and `degraded` when something
could not be checked):

```json
{"title": "Short plain title"}
```

The title is a short plain title for the brief itself — never prefix
it with "Design brief:".
