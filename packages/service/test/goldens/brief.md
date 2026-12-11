# Design brief

Write a retrospective design brief across every PR below, as one guide.
The reader is an engineer who was not on these PRs and wants the design
story: what problem the stack attacked, what was decided along the way,
and what it means for callers now.

## The set

Folded response headers, end to end

## acme/related#11 — Folded base value (OPEN)
URL: https://github.com/acme/related/pull/11

Description:
Folded base.

Commits (oldest first):
- abc1234 base work

Diff:
--- a/src/app.py
+++ b/src/app.py
@@
+def beta():
+    return 2

## Structure

Write exactly these five `##` sections, in this order, with these
exact headings:

1. `## The problem`
2. `## The proposed solution`
3. `## Decisions made along the way`
4. `## User-facing consequences`
5. `## The arc of the PRs`

The body is finished design prose, not a code review: no diffs, no
hunk walk-through, no file-by-file notes. The agent may read code in
the checkout to ground claims, but the brief itself shows no diffs.

- Section 1 states the problem the stack attacked, grounded in the
  PR descriptions.
- Section 2 states the proposed or implemented solution as a design,
  not as a list of changes.
- Section 3 names the most important decisions made or changed along
  the way — approaches considered and dropped, trade-offs taken —
  grounded in descriptions, commit messages and review threads.
- Section 4 states new user-facing consequences: behaviour callers
  will observe, including anything that breaks or deprecates.
- Section 5 tells the arc of the PRs and how they relate: which PR
  is the base, what each one adds, and how the companion work fits.

## Citations

Cite pull requests as Markdown links of the form
`[owner/name#N](https://github.com/owner/name/pull/N)` and files as
code spans (for example `src/urllib3/connection.py`). Never write
`[[...]]` citation tokens and never write a trailing source list:
links live inline in the prose, pointing at the PRs above.

Keep it to what this set needs. The body is the finished brief — no
narration about the work being done. End with the trailing `json`
block carrying the brief title.
