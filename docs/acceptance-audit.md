# Acceptance audit (hardening pass, branch `hardening`; audit-10 update 2026-10-11)

> #273 flat threads (branch `feat/273-flat-threads`, unmerged): Explain/Ask
> answers and reviewer comments are now replies in one flat `Thread`
> (`anchor`, `replies[]`, kind `ask`/`explain`/`comment`, `persona`
> reserved). Nested ExpansionCard recursion, the separate comment ThreadView,
> per-annotation sessions, old action payloads and the `ans_…` host form are
> gone. **Stored reviews must be reset (no migration; wipe the data dir).**
> Journeys j2/j15/j214/j265/j266/j206/j6 reworked to the new behaviour; new
> journey j273 covers ask → explain-inside → comment, reply link,
> collapse-all/expand-one.

Method: every verdict below is backed by code (`file:line`), a named test,
or a command run against the **built** service (`mise run build` output) in
demo mode (`UNVIBE_AGENT=replay`, recorded pipeline, no tokens) against real
temporary git repos, plus Playwright (61 e2e green at audit time, plus a manual UI walk
with 0 console errors; audit-10 adds 2 principle specs + 6 reuse unit tests —
see §4.4/§12). A test that exists is cited as evidence only with
its name; behaviours were re-run where marked “ran”.

Verdicts: **met / partly / not met / cannot verify here**.

## Summary table

| PRD section | met | partly | not met | cannot verify |
|---|---|---|---|---|
| §0 constraints (5) | 4 | 0 | 0 | 1 |
| §4.1 layout (4) | 4 | 0 | 0 | 0 |
| §4.2 start page (5) | 5 | 0 | 0 | 0 |
| §4.3 pages (7) | 7 | 0 | 0 | 0 |
| §4.4 cards (5) | 5 | 0 | 0 | 0 |
| §4.5 links/citations (8) | 8 | 0 | 0 | 0 |
| §4.6 selecting text (4) | 4 | 0 | 0 | 0 |
| §4.7 explanations (5) | 5 | 0 | 0 | 0 |
| §4.8 comments (9) | 9 | 0 | 0 | 0 |
| §4.9 findings (4) | 4 | 0 | 0 | 0 |
| §4.10 second opinion (4) | 4 | 0 | 0 | 0 |
| §4.11 PR description (6) | 6 | 0 | 0 | 0 |
| §4.12 submit (4) | 4 | 0 | 0 | 0 |
| §4.13 diff (19) | 19 | 0 | 0 | 0 |
| §4.14 settings (5) | 5 | 0 | 0 | 0 |
| §4.15 conventions (7) | 7 | 0 | 0 | 0 |
| §6 agent runner (8) | 8 | 0 | 0 | 0 |
| §7 data model + IDs (6) | 6 | 0 | 0 | 0 |
| §8 versions table (6) | 6 | 0 | 0 | 0 |
| §9 context layers/log/rebuild/contributions (12) | 12 | 0 | 0 | 0 |
| §10 linking/MCP/validation (9) | 9 | 0 | 0 | 0 |
| §11 pipelines (7) | 7 | 0 | 0 | 0 |
| §12 models/concurrency (9) | 9 | 0 | 0 | 0 |
| §13 prompts (5) | 5 | 0 | 0 | 0 |
| §14 shell/install/security/storage (8) | 8 | 0 | 0 | 0 |
| §14.1 endpoints (17) | 17 | 0 | 0 | 0 |
| §15 gh/git (10) | 10 | 0 | 0 | 0 |
| §16 non-functional (5) | 5 | 0 | 0 | 0 |
| §17 M0–M6 done-when (7) | 7 | 0 | 0 | 0 |
| §18 test kinds (4) | 4 | 0 | 0 | 0 |
| **Total** | **213** | **0** | **0** | **1** |

(Audit-10 correction: the prior total (204/2) was stale — the row values
already summed to 208 met + 3 partly + 1 cannot-verify = 212 requirements.
After closing the three partly items below, the rows sum to 211 met + 0
partly + 1 cannot-verify = 212.)
(Issue #133 stage 1 adds one §4.13 requirement — expand beyond hunks —
so the rows now sum to 212 met + 1 cannot-verify = 213.)
(Issue #133 stage 2 adds two more §4.13 requirements — expand by unit,
no file content — so the rows now sum to 214 met + 1 cannot-verify = 215.)
(Issue #136 slice 1 removes the read state as a feature — one fewer §4.4
requirement — so the rows now sum to 213 met + 1 cannot-verify = 214.)

Fixed in this branch (was failing/missing before): stale-dist `check`
failure; missing Host/Origin gate; MCP secrets never revoked; submit
double-post window on crash; resume dead after restart (orphan dedupe
block); reply-after-restart failure; demo-fill missing from resume;
demo refresh 502 on UI auto-refresh; cryptic refresh error for deleted
checkouts; job-list snapshot bloat; doctor port diagnosis; broken
`prepare` under global installs (3 bugs); untested git-URL install path
(now guarded + diagnosed).

## §0 Hand-off constraints

- **No new logins** — met. `gh` via keyring (`exec/gh.ts:12` unsets
  `GITHUB_TOKEN`; `readiness/checks.ts:109` probes auth); agents via the
  user's `claude`/`codex` CLIs on the login-shell PATH
  (`agent/acp/connection.ts:41`, `exec/shell-path.ts`). `doctor` reports
  each login state.
- **Diagnostics + Doctor + Reload (#20)** — met: one diagnostics module for
  doctor + service (scrubbed login+interactive PATH probe with delimiters,
  timeout, fallback; every candidate with shim/symlink/version-only-from-
  success/choice; `unvibe doctor --strict` + service-view diff); Doctor page
  (`/doctor`) with full errors, PATH diff, service identity, warnings, Copy
  diagnostics (home+token redacted); Reload everything re-probes PATH,
  restarts adapters (in-flight fail as retryable, jobs retry), clears
  caches, re-checks d2, without restart.
- **Nothing hosted publicly** — met. Fastify binds `127.0.0.1` plus a
  `::1` companion on the same port (issue #108; answers however the
  browser resolves `unvibe.localhost`, still loopback only, no host
  setting); static network guards (`network-guards.test.ts`,
  `network-privacy.test.ts`, Playwright `network-privacy.spec.ts`,
  `network-guard.ts` fixture) fail the suite on any non-loopback contact.
- **Nothing posted until Submit** — met. `gh-writes.test.ts` proves only
  `src/submit/**` + `routes/submit.ts` contain write-shaped `gh` calls;
  this branch adds the submit lease so even a crash cannot double-post
  (`submit/lease.ts`, `submit-m6.test.ts` “crash safety”).
- **Starts at login, stays local** (issue #108) — met. `setup` writes a
  launchd agent (macOS) / systemd user unit (Linux) running
  `start --foreground` with port + data dir baked in and
  `UNVIBE_IDLE_MS=0`, so the login-started service never idle-exits; a
  manually started service keeps the 10-minute idle exit. Follow-up:
  while the unit is installed, `stop`/`start`/`open` go through the
  service manager (crash-only restart: launchd `KeepAlive
  SuccessfulExit:false`, systemd `Restart=on-failure` — a deliberate
  stop stays down, updates can't race a restart); `status` says `starts
  at login`; failed manager starts unload again (no crash-loop, no port
  fight) and fall back to a direct spawn with a warning. Both update
  paths refresh the unit with the just-installed paths; `doctor` warns
  on stale baked paths, and a unit left behind by a reinstall into
  another prefix prints one re-run-setup line on `start`/`open` stderr
  and in `doctor` (issue #438: gone vs foreign-install wording, shared
  `staleInstallWarning`, silent when the unit already points here); the
  login-shell PATH probe (headless-safe) is
  how manager-started services find their tools. `managed-cli` +
  `service-manager` tests pin the matrix with a stub runner + fake HOME
  (`e2e-*.mjs` use `--no-login` to stay hermetic). macOS
  enable + Safari still need a human (see `macos-testing.md`).
- **New repos under the team org** — cannot verify here (process rule, no
  org access from this machine).

## §4 Product behaviour

Web evidence abbreviations: `e2e/<spec>.spec.ts`, `ui-walk` = manual
Playwright walk of the built service 2026-10-10 (start, guide, submit
panel screenshots, 0 console errors). The web agent is concurrently
editing `packages/web/src` (expansion cards, card controls, corrections
UI); nothing below was edited by this pass.

### §4.1 Layout — all met

- Top bar (app-wide, every screen but reviews: Unvibe home link,
  breadcrumb trail, badge on start/Settings, gear Settings icon in the same
  place; Settings screen has none; no Tips anywhere per #141) — met
  (`ScreenTopBar.tsx`, `journeys/j245-reviewbar-pr.spec.ts` one-bar/home
  cases, `doctor.spec.ts` / `debug.spec.ts` breadcrumb cases; issues #31/#55
  round 2, #141).
- Review bar (the only bar on a review per #141: home control first, then
  identity + version selector next to it per #120 + GitHub link-out + Debug
  icon + compact preview marker, [ Guide | Source ] pane toggles incl.
  full-width source per #83, Submit icon + pending count link (fixed
  width; #466 removed the Comments menu and the Submit button); at narrow
  widths the title gives way first and the selector never truncates; no
  Settings gear) — met
  (`ReviewBar.tsx`, `AppShell.test.tsx`,
  `journeys/j245-reviewbar-pr.spec.ts`; old-version viewing removed in
  #427; `docs/screenshots/55-review.png`,
  `55-review-800px.png`, `55-review-dark.png`,
  `83-source-full-width.png`, `120-wide-light.png`,
  `120-narrow-light.png`, `120-wide-dark.png`, `120-narrow-dark.png`,
  `120-narrow-light-readonly.png`,
  `120-narrow-dark-readonly.png`, `141-review-800-light.png`,
  `141-review-800-dark.png`, `141-review-1440-light.png`,
  `141-review-1440-dark.png`,
  `141-review-readonly-800-light.png`,
  `141-review-readonly-800-dark.png`).
- Guide left / Source pane right (PR description + Diff + Submit N
  tabs), drag resize, arrow keys on handle — met (`e2e/diff.spec.ts`,
  `journeys/l17-submit-tab.spec.ts`; walk shows pane + tabs).
  Default split is even at every width (#479: source pane =
  (window − 6px handle) / 2 until the user resizes; only a real user
  resize — drag, Arrow keys, Split widen — persists, under
  `localStorage["unvibe.paneWidth.v2"]`; the pre-#479 key, which
  auto-saved the old computed default on every open, is deliberately
  unread, so every install gets the even default once. The displayed
  width is clamped to the current window on load and on resize
  without overwriting the stored width (a wide stored pane shrinks
  on a narrow window and restores on widening). Card headings wrap
  over the full heading-row width — the hover actions are out of
  flow (#479 follow-up), so short headings stay on one line in a
  477px guide; the actions stay hit-testable above the heading
  (their buttons receive pointer events while hidden, and the
  revealed bar carries an opaque chip backing like #457) so the
  heading box spanning the row cannot intercept them) — met
  (`journeys/l15-topbar.spec.ts` even-split + drag + stored-clamp
  test, `journeys/j475-brief.spec.ts` brief-page split measure,
  `journeys/l6-diff.spec.ts` plotline clamp at 900px,
  `journeys/l3-reading.spec.ts` card-controls `elementFromPoint`
  guard;
  `docs/mockups/479/`).
- Docked ≥900px, overlay below — met (`App.tsx` responsive layout,
  covered by `guide.spec.ts` viewport cases).
- Nothing lost when narrow (wrap/icons/pinned) — met (`diff.spec.ts`
  pinned-row cases; `source/diff/DiffView.test.tsx` 300-file case).

### §4.2 Start page — all met

- Repo selector centred above Reviews with remembered + detected checkouts —
  met (Base UI `Select` in `StartPage.tsx`: remembered
  under "Repos", detected under "Found on this machine" with the local path
  as the title; selection persisted in `unvibe.start.repoId`, demo never
  selectable; `e2e/start.spec.ts` "repo selector lists remembered and
  detected repos, persisted" + "sits centered above Reviews"; quiet
  "Ready · gh + agents ok" content line when healthy; issues #31/#55 round 2).
- Everything follows the chosen repo — met: the Reviews list shows only
  the selected repo's reviews (filtered on `ReviewSummary.repoId`, which
  the service populates from the review row — `reviews/list.ts:151` — so
  no owner/name matching in web code, correct for remembered and
  `detected-<sha1>` ids alike); PR / branch lists and "Open a PR by URL
  or number" stay scoped as before; a pasted PR URL for a different known
  repo opens it and switches the selector; while a new selection loads,
  the old repo's lists stay hidden behind a loading hint (`listsFor`
  gate in `StartPage.tsx`; `e2e/start.spec.ts` "reviews list follows the
  selected repo").
- No "New review" / "Try the demo" sections — met: no divider,
  scroll-to button or `newReviewRef` plumbing; the PR / branch sections
  follow the Reviews list; the demo is a row inside Reviews ("Demo · no
  tokens", `{ repoId: "demo" }`, shown regardless of the selected repo;
  an existing demo session row replaces the second entry —
  `e2e/start.spec.ts` "demo row opens the fixture review").
  `newreview-agent-hint` sits by Reviews, `newreview-gh-hint` by the PR
  lists (same `data-testid`s).
- No repos: short empty state linking to `/settings#repositories` (demo
  row still shows) — met (`data-testid="no-repos"`; exercised by
  `e2e/real-service.spec.ts`, whose fresh data dir starts repo-less).
  A failed `GET /api/repos` keeps sessions visible instead (offline copy
  in the same box).
- List loads are per-selection loading / loaded / failed — met: the PR
  input never waits on the lists; switching repos clears the old lists
  synchronously (no stale frame) behind a loading hint, and a nonce
  guarantees every selection pairs with a fresh load (re-selecting the
  current repo still fires `change` and reloads — without this the
  effect's id-equality bail-out stuck the page on "Loading…", found via
  a 3-minute e2e hang whose trace showed completed responses); a 30 s
  timeout bounds the loading state regardless; a total failure shows an
  inline error with Retry; one failed filter shows its error in that
  section while the others render (`Promise.allSettled` in
  `StartPage.tsx`; the service already degrades gh/git failures to empty
  per source in `repos/changes.ts`, so gh being down never rejects —
  whole-request failures are unknown-repo 404s or an unreachable
  service). Covered by `e2e/start.spec.ts` (fail-all + Retry recovery,
  fail-two section errors with branches intact, deterministic held-load
  with release, same-value reselect reloads).
- Reviews whose repo is in neither list stay reachable — met: sessions
  with an unknown non-demo `repoId` render in a labelled orphan group at
  the end of Reviews with working open and Remove (`e2e/start.spec.ts`
  "reviews for checkouts no longer listed").
- Repos are added in Settings — met (`RepositoriesSection.tsx`:
  remembered repos with owner/name + path, add-by-path input with an
  empty-field hint; `#repositories` anchor; repos add/remove covered in
  `journeys/j11-settings-combos.spec.ts` (invalid inline); removing a
  repo removes its reviews too (#428, `l9-settings`).
  Remove is covered by the #27 bullet below (`DELETE /api/repos/:id` +
  per-kind confirms in the same section).
- Add by GitHub URL (#27, complete) — met end to end: `POST /api/repos`
  accepts a URL / `owner/name` / PR URL / `owner/name#N` (shared `repos.ts`
  parsing + table tests), clones blobless into
  `<dataDir>/repos/<owner>/<name>` via `gh repo clone`
  (`GITHUB_TOKEN` unset, prompt-free env), remembers the repo marked
  `managed`, reuses it on repeat adds (lowercase-canonical, one row per
  spelling), and refuses/degrades distinctly (400/404/403/gh-login/502);
  `DELETE /api/repos/:id` forgets the repo and deletes the clone for
  managed repos only (guarded); its reviews are removed first (#428).
  UI: Settings → Repositories has a separate add-by-URL row (client-side
  validation with the same parser, "Cloning owner/name…" busy state,
  service errors via toast), marks managed clones ("Cloned by Unvibe",
  "(cloned)" in the start-page selector), and removes with per-kind
  confirm copy (409 surfaces as is). The start page offers to clone on a
  pasted PR URL for an unknown repo (confirm selects the repo and opens
  the PR; cancel keeps the input) and shows the service's `fetchError`
  note once above the lists.
- Authoring / review-requested / branches / prior reviews with
  unread+stale (“new commits · Update”) — met (`repos/changes.ts`,
  `reviews/list.ts`, `e2e/start.spec.ts`).
- Reviews-list statuses fresh on load/Refresh (#298) — met
  (`repos/review-statuses.ts`: one batched GraphQL query per repo
  covers every PR-backed review — state, displayed decision and head
  SHA, including merged/closed PRs absent from the open PR lists;
  branch reviews use the local git tip; only the stored state and
  the `pendingHeadSha` tag change, no re-ingest; runs only from the
  start page's load/Refresh via `POST /api/repos/:id/review-statuses`;
  `review-statuses-298.test.ts`, journey
  `j298-refresh-review-statuses.spec.ts`).
<- Selections remembered — met (selector in `localStorage`,
  `start.spec.ts` persistence round-trip; last-opened ordering in
  `reviews/list.ts`).
- Kept PR/branch lists (#90) — met (web-only: `start/keptChanges.ts`
  keeps the last successful fetch per repo in versioned `localStorage`
  with an in-memory copy, validated reads, a 10-repo cap, and graceful
  degradation; `StartPage.tsx` shows the kept rows at once on load,
  switch and return, refreshes underneath with a quiet "Updated …"
  line, keeps the rows on a failed refresh with the error note, leaves
  the first load unchanged, and ignores stale responses; opening a kept
  row goes through the fresh open path; entries for unlisted repos are
  pruned and a changed login clears them. No contract change.
  `start/keptChanges.test.ts`, `start/StartPage.kept.test.tsx`,
  `e2e/start.spec.ts` kept-rows section).
- Kept whole start page (#447) — met: the same module now keeps every
  start-page section in one versioned store
  (`unvibe.start.keptChanges.v2`; the v1 shape and the old
  `unvibe.start.keptReviews.v1` key are never read): per-repo lists +
  stack markers, and global repos list, Reviews list, readiness checks
  and demo entry. First paint renders the kept copies; the network
  refresh replaces them underneath and a failed refresh keeps what is
  shown. Load-more pages join the kept rows without moving the fetch
  time; typed author searches never touch the kept lists. Writes are
  per-section, so a late response from a previous page load can never
  resurrect cleared data. Covered by `start/keptChanges.test.ts`,
  `start/StartPage.kept.test.tsx` and the `l1-start.spec.ts` #383
  "reload keeps every section" journey.
- Native folder picker (#26) — met: `POST /api/repos/pick-folder`
  (frontmost osascript dialog / zenity→kdialog with cancelled/unavailable
  outcomes, `pick-folder.test.ts`) plus the `BrowseFolderButton`
  (`BrowseFolderButton.test.tsx`), mounted in the Settings Repositories
  section beside the path field: picking fills the input (the user still
  clicks "Add by path"), the unavailable reason shows inline
  (`RepositoriesSection.test.tsx`), and the text field stays as the
  fallback.

Conformance note: this matches PRD §4.2 ("For the selected repo: …")
more closely than the previous all-repos Reviews list did — no PRD edit
needed (that deviation is closed, not added).

### §4.3 Pages — all met

- Kinds (root/concept/finding/opened-expansion), root+finding labels only
  — met (walk shows “GUIDED REVIEW”; `reply-format.md` §7 finding refs).
- Header (label only where it matters on its own row; no empty label
  row) — met (`PageView.tsx` `.title-row`, `PageView.test.tsx` header
  cases, `guide.spec.ts` finding-label case).
- Trail breadcrumb off-root — met (`guide.spec.ts` “pages navigate”).
- Contents box (cards jump + linked pages, no other labels)
  — met (walk screenshot shows CONTENTS with linked pages;
  `guide.spec.ts` “renders cards, contents and generated go-deeper cards”).
  Card entries show the title (real or the shared #49 fallback), never a
  body prefix cut mid-word (`guideUtils.ts` `contentsModel`,
  `guideUtils.test.ts`).
- Go deeper placeholders + Generate fills + follow-ups — met
  (`pipeline/demo.ts` auto-fill, `actions/generate.ts`,
  `guide-service.spec.ts`).
- Saved-pages sharing stays deferred (PRD §2, §19) — no page-saved state
  (#240 removed the bookmark button, the `bookmark` action and
  `Page.saved`).

### §4.4 Cards — all met (audit-10; #136 slice 1)

- Collapse chevron, title-row-only collapsed — met (`guide.spec.ts`).
  Every page card shows a title: the prompts require one for every card
  (issues #49/#50), and when the agent omits it the header and Contents
  share one derived fallback — the first sentence or clause of the body,
  cut on a word boundary with an ellipsis (`shared/src/content/titles.ts`,
  `CardView.test.tsx`). Explanation cards keep their quoted-selection
  header with no derived second title. Replies never repeat what the reader
   already sees (shared "Reply hygiene" guidance in `instructions.md`;
   the `explain` "quote it back" rule is removed), with a deterministic
   exact-match strip of a leading echo line at parse time
   (`actions-echo.test.ts`, `content-titles.test.ts`). Replies never
   address the reader about how to read the guide or whether to keep
   reading (#175): no "if you only need…", "in short…" or "TL;DR"
   framings (prompt rule in `instructions.md`; the problem card's first
   paragraph states the problem only, and the central idea has its own
   card after it). Card replies never open with process narration (#434):
   the go-deeper, examples, concept-page, slower and persona templates say
   the body is the finished card (plus the shared Reply-hygiene line), and
   a conservative pure-logic check (`hasLeadingNarration` in
   `packages/shared`, unit-tested) flags a first paragraph that opens with
   a first-person or progressive work verb plus a status-line dash or
   ellipsis — a narrow, owner-ordered exception to the #180 no-wording rule
   above. A flagged reply gets one repair turn on the same session (the
   existing turn inside `runInFork`, combined with the citation half when
   both fire; go-deeper and concept fills had no repair turn, so theirs is
   new); a repair that still narrates is stored with the leading paragraph
   stripped, never a second turn, and a clean reply costs no extra call
   (`narration.test.ts`, `narration-434.test.ts`). Agent process
   chatter never reaches the reader (#51): the body never mentions
   tools, connections, refusals or what could not be looked up (prompt
   rule; failures go in the trailing `degraded` field). The service
   never judges a reply by its wording (#180: the #51 phrase matching
   is deleted, no replacement heuristic): whatever the agent writes is
   shown. A turn fails only on facts the service observes itself — the
   turn errored or was cancelled, the answer is empty, or a review-tool
   call failed to connect. A trailing `degraded` field with a usable body
   (it parses and has at least one block) keeps the answer: it shows as
   written with no appended note (issue #264) and the raw reason lands on
   the job (`degradedReason`) for the Debug page; it is never a failure when
   there is content, and only an empty degraded answer fails the turn.
   Connection failures retry once on a fresh session (fork jobs since
   #51, the reader since #146: fresh per-run secret + session,
   deterministic provisional ids so the retry overwrites rather than
   duplicates, each attempt's usage recorded once; a continued
   conversation turn falls back to a fresh fork with the full
   first-turn prompt plus the stored transcript, since the short
   follow-up prompt assumes the live session's history); a retry that
   still reports degraded keeps its usable body the same way. A
   twice-failed reader sets a plain-words stage
   error ("The guide couldn't be started because the review details
   couldn't be reached. Please retry.") with Retry, the raw reason
   staying on the job error for the Debug page. Failed jobs keep the
   agent's reply (`replySnapshot`, served at
   `GET /api/jobs/:id/reply`) so the Debug page shows it next to the
   prompt. Streamed partials are cleared on failure and the reason
   lands in the job error on the Debug page
   (   `degraded-turn-51.test.ts`, `reader-146-124.test.ts`). Job dedupe is
   scoped per review (#276): a review whose reader is queued while
   another review's reader (same base version) is still open gets its
   own reader job instead of attaching to the foreign one (which left
   the review with hunk passes, no reader row and "Building" forever).
   A reader that cannot be queued marks the reader stage failed with
   Retry instead of stalling (`reader-dedupe-276.test.ts`,
   `jobs.test.ts` dedupe). A reply anchor
   that names only the card gets one repair turn carrying the reason
   (`validate.test.ts`). The reader's citation-repair prompt (naming the
   failed citations) is kept on the job's stored prompt, so the Debug
   page shows what failed (#124). A reader turn that stops after its
   first card is caught by the required-shape check (#430): the reply
   must carry a "The problem" card and a "The central idea" card,
   each with a non-empty body, plus at least 3 Go-deeper directions
   (`checkReaderShape` in `packages/shared`, unit-tested). When anything
   is missing the run's single repair turn names exactly what is
   missing ("You stopped early. Write the missing cards: …") — combined
   with the citation half when citations also failed, never a second
   turn; the missing cards append in prompt order and the directions come
   from the repair's data block. A repair that is still incomplete stores
   the guide but marks the reader job degraded with the plain message
   "The guide stopped early; Re-do to write the rest." The guide page
   shows that line under the title in the existing hint style with the
   existing Re-do control (same confirm path), detected from the shared
   constant, so the partial guide is never presented as done; the
   Debug-page degraded line carries the same reason
   (`reader-shape-430.test.ts`, the `j430` journey, the `stopped-early`
   tour frame). A wrong-shaped trailing block on an on-demand reply (an
   array where an object is required, an unparseable block — #433: the
   live Examples failure) routes through the existing repair turn in
   the same session instead of aborting the job: the repair message
   names the expected object shape per template ("End with one
   trailing json OBJECT shaped {…}, not an array"; shapes in
   `packages/shared/src/content/trailing-shapes.ts`, unit-tested). No
   extra call when the reply is well-formed, and the shape repair
   spends the run's single turn (no citation turn after it). A repair
   that is still wrong-shaped — or parses but carries nothing while
   the first body was usable — keeps the first reply's text and marks
   the job degraded with a plain message (per action: the result is
   stored without its trailing data; go-deeper keeps its placeholder
   title; concept keeps its working title), never an abort; only two
   empty bodies fail the turn as before. Fixed in `runInFork`
   (examples, slower incl. terms, diagram, persona, all explain/ask
   conversation turns incl. reply/retry/follow-ups) plus
   `fillGoDeeper` and `ensureConceptPage`, which render outside
   `runInFork` (`trailing-433.test.ts`: array tail → one repair turn
   → stored result; bad repair → degraded, never aborted; clean reply
   → no repair turn, per action). The critic gets the same treatment
   (#440: the live trailing-block parse failure): a broken or
   wrong-shaped trailer gets ONE repair turn in the critic session
   naming the expected findings-array object (`trailingShapeHint`
   `"critic"`) and the parse error, combined with the citation half
   and the narration guard when they also apply — still one turn per
   run. A still-broken repair stores nothing and ends the job degraded
   with "…so no findings were stored" (stage done, review not failed;
   the note surfaces on the Debug Jobs tab, where the critic's status
   shows — no in-guide findings area or Re-run exists to hang it on).
   Clean critic replies take no extra call (`critic-440.test.ts`).
   Hunk-pass and the
   versions explain pass are unchanged: a background hunk
   failure already stays retryable without aborting the review
   (stage error / Summarize action), and the hunk reply keeps its
   bare-JSON tolerance.
   The instructions example now shows more than one card (problem plus
   central idea) before the trailing block. The instructions and reader prompts
   now state the exact `diff:<fileKey>:<start>[-<end>]` grammar with
   bundled-demo examples, so malformed `diff:` IDs (the 6 failures in
   the #124 re-measure) are less likely to need a repair turn
   (`prompts.test.ts` pins every concrete `diff:` example to the parser).
- Help me understand (replaces the depth stepper, #387): one icon button
  per card toolbar rewrites the card more slowly than its current text —
  repeatable and relative, no levels; undo steps back through the
  presses. Applies to page cards, thread replies and persona variants;
  card/guide copy copies the shown text. Stored `level` and per-level
  paragraph text are gone (`DATA_FORMAT` 8).
  Supersedes the depth-stepper verdict below.
- ? mode (#388): superseded by #418 below — the top-bar toggle, the
  guide-wide picking, the global tray, `question-rewrite` and their
  journeys/frames are removed, nothing left over.
- Examples / Add diagram inserts, never duplicated — met
  (`actions/examples.ts`, `diagram.ts`, dedupe in apply; audit-10 adds
  upfront `reused:true` short-circuit so repeats cost no agent call —
  `reuse.test.ts`).
- Diagrams expand (#47) — met: every rendered diagram block carries an
  Expand control opening a full-window overlay (dialog, focus in/out,
  Esc/close, page scroll locked) with wheel/pinch zoom, drag pan, +/−
  buttons and reset-to-fit on a CSS transform (no new dependency, no CSP
  change); citation hover/click work inside it and a drag never counts
  as a click (`guide/DiagramOverlay.tsx`, `e2e/d2-diagram-overlay.spec.ts`,
  `guide/DiagramOverlay.test.tsx`). The overlay opens on the measured
  fit (whole content incl. badges, equal margins, never above 100%). A
  diagram that did not render carries no zoom, Reset or Expand controls
  (#130) — only the fallback's own retry.
- Failed diagrams (#130) — met: the endpoint answers `error` with the
  compiler message only when `d2` ran and failed, and `unavailable` only
  when the binary is really missing (never inferred from a stale
  snapshot; `DiagramStatusBody` contract in `packages/shared/src/api.ts`
  — `diagrams.test.ts` failing-script cases). Reader-facing text is
  plain ("Couldn't draw this diagram." + Retry; no compiler quote, no
  "out of scope"); the raw reason is stored on the block and shown on
  the Debug Jobs tab. A block with no render result yet shows
  "Drawing diagram…". Inline Explain diagrams run the same finalize +
  one repair turn as Add-diagram blocks
  (`pipeline/actions/diagram-finalize.ts`); unambiguous `steps:`-like
  shapes are renamed (`steps_box`) and inline `{.class: …}` is rejected
  with the legal line form named (`myid.class: [ok]`), with the prompts
  updated to match. Since #286 the bans are lifted for `|md` / `|latex`
  labels, `vars:`, `d2-config:`, `classes:` stanzas, `tooltip:`,
  containers, edge styles, grids, `sql_table`/`class` and sequence
  features (caps 40 shapes / 48 connections); icons render embedded from
  `icons.terrastruct.com` only (pre-fetched, staged, kept as `data:` — a
  failed fetch strips the icon with a countable `render.notes` entry,
  never a repair). Animation and boards stay banned.
- Diagrams zoom inline (#47, round two) — met: blocks fit by default
  (no scrollbars, never above natural size) with +/−/Reset beside
  Expand on the same shared hook (`panZoom.ts`, `usePanZoom.ts`,
  `ZoomControls.tsx`); trackpad pinch and Ctrl/Cmd+wheel zoom, a plain
  wheel scrolls the page, drag pans once zoomed. With spare pane room
  the block breaks out past the text column, centered, up to the usable
  width (ResizeObserver; caption and citations stay column-aligned;
  cards and Explain expansions alike). Citations work at any zoom
  (`e2e/d2-diagram-inline.spec.ts`,
  `guide/DiagramInlineZoom.test.tsx`).
- Diagrams stay legible inline (#16) — met: multi-line labels no longer
  collapse (the service allowlist dropped tspan `x`/`dy`, collapsing
  every line onto one baseline; `dx` and edge-mask `maskUnits` were
  dropped too — all kept now, plus `url()` rewrites in every adopted
  attribute client-side so masks/markers/clips survive namespacing).
  Data-dir cache filenames carry `DIAGRAM_POSTPROCESS_VERSION` with a
  legacy sweep, and the demo seeds were re-recorded (`d2-seed-check
  --strict` green; snapshot hashes unchanged). The uniform D2
  blue is remapped to the guide palette by stylesheet rules over D2's
  shape classes, with `.class: [ok]` / `[bad]` for ok/warn states
  (`journeys/j14-diagrams-debug-redo.spec.ts` seeded light/dark renders;
  `docs/d2-diagrams.md` "Look"). Uneven letter
  spacing (#16) reproduces identically in headed Chromium, so it is not
  a session artifact: D2's embedded subset font carries no kerning
  tables (WOFF has OS/2, cmap, glyf, head, hhea, hmtx, loca, maxp, name,
  post — no GPOS/GSUB/kern), and neither side's sanitiser touches font
  bytes. Not fixed in app code (overriding the family would break D2's
  tight box layout); shorter labels + inline/overlay zoom are the
  mitigations.
- Undo (slower/examples/diagram, no redo, comments/nested cards survive)
  — met (`actions/undo.ts`, `actions-m4.test.ts`).
- Read state removed as a feature (#136, owner decision): no Mark read
  control and no stored read state on any card (guide or
  conversation); the per-hunk reviewed tick and N/M progress stay.
  (`entities.ts` has no `read`; `CardView.tsx` / `ThreadView.tsx`
  render no read control; `guideUtils.test.ts` read suites deleted.)
- “Underlying principle” block at deepest `+` — met (audit-10):
  `e2e/depth-principle-service.spec.ts` (real service, `UNVIBE_AGENT:
  "replay"`, shared harness, demo review) steps a page card to deep,
  presses + → exactly one principle block; presses + again → still one
  plus `#toast` “deepest/nothing more”; undo removes it; same flow on an
  expansion card (new `depth-expansion-deep.md` fixture + manifest entry;
  normal standard→deep steps strip the fixture principle, only + at
  deepest adds it — `actions/depth.ts` `addPrinciple` flag; ran 2/2 green).

### §4.5 Links and citations — all met

- Dotted links (page preview → open; collapsed expansion preview →
  expand) — met (`e2e/guide.spec.ts` “dotted-link hover preview: timing
  and content”). Issue #302 reserves the dotted underline for glossary
  terms: collapsed thread links in guide prose read as a soft highlight
  plus a small thread glyph (no dotted underline), and their preview
  shows the thread pinned-style (kind badge, inline AI avatar, reply
  count). Glossary previews carry a Glossary label (journeys J302,
  J252; thread-polish tour frames).
- Citations (`<>` + count; hover previews lines; click opens source pane
  at spot w/ unfold + filter clear) — met (`guide-service.spec.ts`
  “citations reveal over the real API”, `validate/*`). Chips flow inline
  with their text and never wrap alone onto a line (issue #165); lists
  carry per-item chips with no repeated block-level count row, and a
  whole-list source no item shows lands inline at the end of the last
  item (issue #305, `guide/BlockView.list.test.tsx` + journey J305).
- Inline code chips behave as citations — met (`reply-format.md` §1,
  `guide/citations.test.ts`).
- Unverified citations get no marker (issue #264) — met: the service
  still flags them (`validate/validate.ts` `unverified` flag, recorded
  in job debug data) and the raw reason stays on the job for the Debug
  page, but card text shows no `<>` chip, no tooltip and no popover —
  the surrounding text stays plain text (`guide/Markers.test.tsx`
  “renders no marker”, journey J81 missing-file case).
- Comment marker (bubble + count, only never-quoted) + footnote chips
  sharing the citations line (issue #72) — met (`guide/Markers.test.tsx`
  quoted-vs-unquoted + footnote chips; `e2e/anchor-footnotes-service.spec.ts`
  chip on the citations row). The marker is a toggle: clicking it opens
  every comment on the block, stacked, unless all of them are already
  open — then one click collapses them all; a mix opens all
  (issue #262, guide and PR description alike). Its tooltip states the
  action ("Show comments" / "Hide comments"). Per-thread Close still
  works and the marker's state follows it. Clicking one item of its
  hover preview opens just that comment (issue #205, guide and PR
  description alike) — met (`guide/Markers.test.tsx` “opens every
  comment”, journey J9 “marker opens all”, journey J262 “marker is a
  toggle”). The `<>` code marker has no such asymmetry — it navigates
  (reveals the source), so a second click idempotently re-reveals;
  unchanged. Highlight passes retry placement with an overall bound
  per change and leave the DOM alone when a pass would change nothing,
  so one unplaceable anchor no longer re-marks the page every 250 ms
  (issue #206); anchors that stay unplaced are listed with the reason
  (host not on the page vs quote not found) on the review's Debug page
  — met (`comments/anchor.test.ts` probe + bounded retry, journey
  J206 MutationObserver stability + Debug record).
- Hover timing (~0.2 s), close on scroll/Escape/blur/resize/pointer-leave,
  hover-ignore-until-move — met (`e2e/guide.spec.ts` popover timing +
  close cases, `floating/Tooltip/Toast.test.tsx`).
- Demo fixture content (issue #432 re-record on pi
  muse-spark-1.3-contributor, 2026-12-02; see the #432 addendum): the
  re-recorded reader carries no card/concept cross-link tokens and
  no ask answer starts with a list, so those mechanisms have no demo
  instance — J263's card-link half and J273's list-first scene were
  removed (the #331 fallback stays covered by the prose/list branch in
  J273's reply-chrome test), and J1's concept test fires the `concept`
  action directly (concept pages are titled with their slug). Glossary
  links, citations, and footnote chips are unaffected.

### §4.6 Selecting text — all met

- Works in guide, description, diff code — met (`comments/selection.test.ts`).
- Snap to words, trim, highlight matches — met
  (`journeys/j2-explain-ask.spec.ts` word-snap).
- Toolbar Explain / Ask… / Comment / GitHub; no examples/diagrams there;
  appears only on selection-finish — met
  (`journeys/j3-comments-submit.spec.ts` comment create,
  `journeys/j245-reviewbar-pr.spec.ts` GitHub action).
  Inside an explanation the same toolbar appears (#116); inside
  second-opinion reasoning and thread replies it does not (neither is an
  anchor host — `SelectionToolbar.test.tsx`).
- Selections inside a conversation answer anchor to the answer's block
  (`<answer>#<block>`, owner from the answer wrapper) for Explain and Ask; a Comment there anchors
  where the card is anchored and quotes the selection as a Markdown
  blockquote prefilled in the composer (issue #135). The nested
  explanation, thread or comment renders under its anchor, nests to any
  depth by the same mechanism, and survives reload with its highlight
  (`actions-expansion-nesting.test.ts`, `ExpansionNesting.test.tsx`,
  `e2e/expansion-nesting-service.spec.ts`).
- GitHub action (issue #134): a plain link out opening the selected diff
  lines in GitHub's file view at the review's commit (head for
  added/unchanged lines, base for removed-only selections; the viewed
  version's commits). No job, no pending thread. Hidden for prose,
  non-GitHub repos and the demo — met (shared `githubFileUrl` +
  `repos.test.ts`, `SelectionToolbar.test.tsx` range cases,
  `journeys/j245-reviewbar-pr.spec.ts` GitHub action).

### §4.7 Threads — all met (#273 flat threads, from #268 spike; replaces #136 slices 1+2, #152, #167)

- One thread component for everything (`comments/ThreadView.tsx`): a
  thread anchored once (guide card, description block, diff line) with
  flat replies, never nested boxes. Explain or Ask on content starts a
  thread; its answer is the first reply. Explain or Ask inside a thread
  hyperlinks the selected text and appends the answer as a reply in the
  same thread (`linkTo` on the source reply; click scrolls to the reply
  and highlights it — no job, no patch). Each reply has a kind (`ask`,
  `explain`, `comment`, `persona` reserved in the type only) badged by
  kind — met (`packages/shared/src/entities.ts` `Thread`/`Reply`,
  `pipeline/actions/conversation.ts` in-thread append, journeys J2
  (reworked), J273, visual-tour guide-nested/diff-nested frames).
- Thread header (quote, reply count, Open as page, Outbox toggle, Delete,
  Close) + one reply view per reply, each with the card controls (depth,
  Use examples, Add diagram, Undo, Second opinion) acting on that reply
  alone. A thread with agent replies ends in ONE box, labelled Reply,
  and it asks the agent (an Ask reply in the same thread); reviewer
  comments are written elsewhere, never from that box. A thread that
  holds only reviewer comments ends in the same one Reply box (it asks
  the agent); a further reviewer comment goes through the selection
  toolbar's Comment path (or a new comment) and lands as its own
  thread on the same host. New threads keep the comment composer box
  — met (`actions/conversation.ts`, `comments/ThreadView.tsx` +
  `ReplyBox.tsx` (drafts in browser localStorage since #444 — no
  server `reply`/`followupDraft` fields any more), `conversation.test.ts`,
  journeys J2/J9/J15/J17/J273/J444). Issue #301 removed “Ask about this”:
  the Reply box is the only way a comment leads to an agent reply, and
  the answer is never submitted. The Outbox toggle shows on any thread
  with comment replies and works there whatever kind of reply started
  the thread (issue #339: the mock rejected `post` on type `thread`;
  service, mock and Submit now share the one-thread model and only
  `kind === "comment"` replies ever post) — met (`ThreadView.tsx`
  `hasCommentReplies`, `routes/comments.ts`, `mock/index.ts`
  `updateComment`, journeys J339 + J223, static-demo t-seed test).
  The header never shows an empty or near-empty quote: no quoted text
  (e.g. a line comment) shows only the location, and below ~440px of
  thread width (diff pane at 960px) the quote hides entirely via a
  container query, keeping the location; collapsed rows drop their
  quote below ~300px — met (visual-tour thread-replylink-960,
  threads-collapsed-960 frames).
  Issue #204 (revising #167): new Explain/Ask threads open pinned inline
  in the guide, the description and the diff; there is no pin/unpin
  control and no floating open state — floating survives only as the
  hover peek on a closed thread's mark, and clicking the mark (or the
  peek) pins the thread in place. Close collapses the thread back to
  its mark; delete removes thread and mark. The pin is stored on the
  thread (`pinned`, set at creation and on reopen through the comment
  PATCH), so it survives a reload. While a reply is being written the
  thread shows only the header and the writing state; the per-reply
  toolbar and the reply boxes appear when the first answer arrives,
  and a failed reply shows Retry (issue #203; an agent job interrupted
  by a restart settles its reply as failed at startup, so Retry is what
  it shows) — met
   (`comments/ThreadView.test.tsx` “#203”, journeys J2/J6/J15/J273, visual
   tour guide-pinned/guide-writing/diff scenes). Issue #270: the banner
   and Retry agree on one source of truth (Retry refills the last
   *failed* reply in place and never starts a new reply — a reply pushed
   while an earlier one still filled can leave the failure behind the
   last reply); a failed reply stores no partial answer (no cut-off
   citation, no raw trailing block — the raw output stays on the job
   for Debug), a retry starts from empty blocks so it can never
   concatenate; refusal and guard toasts carry plain words with no
   internal ids; follow-up answers stand on their own (prompt rule in
   `ask_turn.md` + L0 reply hygiene) — met
   (`conversation-retry-270.test.ts`, journey J270, visual tour
   ask-failed/ask-retried frames). Issue #271: the single Reply box
   stays visible and editable while a *follow-up* answer is pending,
   with Send disabled and the reason as its tooltip ("Wait for the
   answer"); the kept draft (browser localStorage since #444: no
   keystroke ever reaches the server, so no save echo can overwrite
   newer typing and no per-keystroke patch re-renders the review)
   sends once the answer lands (first answers keep the #203 header-only
   writing state, with the box hidden until the first agent reply
   arrives). On a failure the box hides and Retry governs (a draft
   typed while pending is kept in localStorage and is back after
   the retry lands). In-progress labels in Ask/Explain and follow-ups
   carry no stacked ellipsis beside the dots ("Writing answer",
   "Thinking", "Asking", "Retrying"; reply-path fills unified on
   "Writing answer"); exactly one working indicator shows while a reply
   fills — met (`comments/ThreadView.test.tsx` #271 cases, journey
   J271, visual tour ask-pending frames, J6 + tour writing-state
   scene). Issue #272: a fill that fails while its thread is closed
   records the failure anyway (banner plus Retry on reopen); an
   explicitly cancelled fill settles quietly with no working flag, job
   link or partials left; a graceful-shutdown-cancelled fill still
   marked working is settled as interrupted on the next boot — met
   (`conversation-stuck-272.test.ts`, journey J272).
- Close → dotted link (preview/expand) — met (`actions/close.ts`,
  `promote.ts`, journeys J2/J206).
- Anchor lost → footnote chip on the citations line, open cards stay with
  a "from an earlier wording" hint (issue #72, replaces the collapsed-card
  fallback) — met (`interaction/cards.ts` visible-level `markStaleAnchors`
  + `cards-stale.test.ts`; `guide/Markers.test.tsx`,
  `guide/CardView.test.tsx` footnote chips;
  `e2e/anchor-footnotes-service.spec.ts` closed → deep → chip → open →
  back → highlight).
- Open as page moves content (one page card per reply, first titled
  with the quote, later ones with their questions), anchor becomes link
  at once in the guide, the description and the diff — kept working on
  threads in #273 — met (`actions/promote.ts`,
  `actions-m4.test.ts` “promote”, `source/diff/DiffPromotedLink.test.tsx`,
  journeys J2/J266 with the thread “Open as page” control). Opening as
  a page never discards work (issue #152): a still-running fill keeps
  running and lands on the page card (replies stay on the link as the
  fill's state owner with the thread's session, mirrored per partial;
  the job is re-targeted at the page card so the page shows the working
  state; the replies clear off the link and the session closes once
  everything has settled), a failed fill shows the error with Retry on
  the page, and second opinions move to the page with the answers — met
  (`conversation.test.ts` “promote mid-fill” with `promotedReplies`,
  `guide/CardViewPromoted.test.tsx`, `journeys/j206-anchor-blink.spec.ts`
  open-as-page flow; mid-fill writing states in the visual tour).
- One box while working (issue #97) — met: the Explain placeholder gives
  way as soon as its expansion is in the snapshot (guide, description and
  diff alike), the card shows the fixed “Writing explanation…” label from
  the anchor-keyed entry instead of the “Working…” fallback, and
  content-needing controls (depth, examples, diagram, second opinion) stay
  off until the text arrives (`guide/inflight.ts` `anchorEntryForConversation`,
  `comments/ThreadView.tsx`, `comments/doubleIndicator.test.tsx` “Explain”,
  `guide/inflight.test.ts` anchor-entry cases). First and later Explains
  take the same code path; the first only looks different because agent
  session setup stretches the patch-before-response window.
- Follow-up suggestions stay on agent replies; clicking one sends it as
  the next agent reply in the same thread (the item stays, like
  reply-box text) — met (`actions/followup.ts` thread branch, journey
  J273 covers suggestion-free flows; suggestion cases in
  `actions-ask-followups.test.ts`). On guide cards a click still
  consumes the item and opens a new thread.
- The card is never submitted to GitHub and carries no Outbox control —
  met (no `post` on conversations; submit posts threads only).
- Explanations nest (#116, #136): an Explain on text inside an answer
  anchors to the answer's block and renders under it, to any depth;
  Ask/Note there behave the same. Citations to answer blocks validate
  (`card:<answer>#<block>`). Closed nested cards and stale
  anchors use the same footnote chips as card-level ones. Block IDs are
  unique within each stored body (multi-card replies dedupe to `-c2`…,
  inserts take fresh IDs; matching is exact on owner + block), so one
  anchor draws exactly one card.
- Paragraph-by-paragraph answers, experiment (#126): completed
  paragraphs render from the live stream while the turn fills (never
  half sentences; fences, directives and the trailer stay held), marked
  "Still writing…" with citations dimmed-pending beside the fixed
  working label; the stored turn replaces them at done, a repair
  replaces cleanly, errors clear them (retry intact); kill switch
  `unvibe:no-stream-paragraphs` — met (`shared/content/stream.ts` +
  `content-stream.test.ts`, `streamedAnswer.ts` +
  `StreamedAnswer.test.tsx`, `docs/screenshots/126-first-paragraph.png`,
  paced-replay timing in the #126 comment: first paragraph ~8.3 s,
  done ~19 s vs ~18.4 s today).
- Deliberately off-prototype (`prototype.html` is look-and-behaviour
  reference, not code): Explain and Ask share one teal conversation
  card — the prototype's separate sand Ask thread (`.ithread`) is gone;
  comments keep the sand thread look so the two stay easy to tell apart
  (owner decisions on #136). Per-answer controls show on the latest
  answer, on hover/focus for earlier ones. Follow-up chips send the next
  turn and stay (they are not consumed). “Ask the agent about this” on
  comments and keep-filling open-as-page have no prototype counterpart.
  Author markers are icons, not text — a person icon for the reviewer,
  the spark for the agent, with screen-reader names (“You” / “Agent”)
  and tooltips — where the prototype prints “Me”/“You”/“AI” plus a name
  line (owner decision; the second-opinion model label stays, since it
  is information, not an author label).
- Issue #364 (thread polish): every reply deletes on its own with no
  confirm, as a tombstone (an answer goes with its question — one
  stored turn; later turns stay; deleting the last live turn deletes
  the thread; posted content and filling replies refuse; Undelete
  restores the turn exactly under the same ID — stored `deletedAt` +
  shared `isLiveReply`, DATA_FORMAT 6 via #365); every anchored thread
  shows a comment icon
  in the margin (on its highlight's first line, else its paragraph's
  first line; diff lines keep their gutter icons), clicking it opens
  and scrolls to the thread; each answer carries an icon-only reverse
  link (same “Show the quoted passage” tooltip and name, #381) that
  scrolls to the passage and flashes it (margin
  marker's line as fallback); turns read as tinted full-width question
  bands with ~24px + divider between turns only; Ask inside a thread
  uses the thread's own Reply box with a removable quote chip (no
  second composer) — implemented, unit-tested
  (`threads-delete-reply.test.ts`, `ThreadView.test.tsx` #364 cases,
  `revealAnchor.test.ts`); journey J364 + frames pending the gate.
- Issue #365 (agent context): a `get_item(id)` MCP tool returns any
  card, block, page, thread, reply or description paragraph as its
  current content with its parent chain and child IDs; replies carry
  stable model-facing IDs (`ann:<thread>#r<seq>`, in the shared ID
  grammar) stamped at creation and kept across deletes; tombstoned
  replies (#364 soft delete, `deletedAt` + shared `isLiveReply`)
  stay out of the transcript and `get_item` until restored, under the
  same ID. Stored `Reply` gains required `seq` (DATA_FORMAT 5 → 6;
  no other stored shape changes). Ask/Explain turns are minimal — quote, exact item ID,
  offsets, question, plus changed hunk IDs only when the code moved
  since the turn's version; no card, block, thread-transcript or shared
  log text rides along (the chip's quote and `sourceReplyId` feed the
  turn, so no new client fields). Implemented, fake-runner-tested
  (`agent-context-365.test.ts`, `mcp.test.ts` `get_item` cases,
  `prompts.test.ts` minimal-turn contract, `glossary-252.test.ts`
  Ask-minimal update, shared `ids.test.ts` reply IDs); journeys +
  frames pending the gate.

### §4.8 Comments — all met (#273: comments are `kind: "comment"` replies in the thread; #293: Ask questions render as reviewer entries)

- Ask… starts a thread (§4.7) on the selection's anchor, with the
  question as its first reply; Comment starts a thread with a reviewer
  comment reply and no agent reply — met (`actions/conversation.ts`,
  `NewThreadComposer.tsx` with in-thread `threadId`, journeys J2/J273).
  Issue #293: the Ask question renders as a reviewer-styled comment entry
  (author, normal text weight) with the answer as the reply directly under
  it — no muted heading, no dashed rule, no gap (placeholder streams in the
  reply position). Render-only from `reply.question`; stored shape unchanged,
  so the question never enters the Outbox/Submit path (both read only
  `kind === "comment"` replies) — met (`comments/ThreadView.tsx`
  `AskQuestionView` + `ask-answer`, `prototype.css` gap rules, journey J273
  #293 asserts; issue #315 drops the kind chips and the "Reviewer
  comment" label from both Ask entries — just avatar plus text — with
  `aria-label="Your question"` / `"Agent answer"` on the entries for
  screen readers. Explain replies and real reviewer comments keep
  their badge + heading).
  Only Ask sends text to the agent; clicking a diff line opens a
  Comment. Only comment-kind replies are submitted — pure agent threads
  stay out of the Outbox and the submit path skips threads without
  comment replies (issue #135). A Comment from inside a thread quotes
  the selection as a Markdown blockquote. A comment offers “Ask about
  this”: an Ask reply appended inside the same thread, quoting the
  comment — the only way a comment leads to an agent reply, and the
  answer is never submitted.
- Follow-up suggestions live on agent replies: one behaviour for every
  reply — the model may end any reply with suggestions, they render as
  chips on that reply, and clicking one sends it as the next agent reply
  in the same thread (the item stays, like typed reply text)
  (`actions-ask-followups.test.ts`, ThreadView suggestion coverage).
- Thread header (quote/`file:line`, reply count, Open as page, Outbox
  toggle filled when on, Delete, Close) — met
  (`comments/threads.test.ts`, `ThreadView.test.tsx`, journey J273,
  visual-tour thread frames).
- Reply boxes: every thread ends in ONE box, labelled Reply, and it
  asks the agent (Clear/Reply, typed text survives rerender, draft in
  browser localStorage keyed by review + thread + box (#444: no server
  draft fields, no keystroke PATCHes, no echo race); hidden while the
  first answer fills,
  Send disabled with “Wait for the answer” while a follow-up pends —
  #271; hidden on failure where Retry governs — #270). New threads
  keep the comment composer box (Write a comment…/Save, Discard
  deletes the thread). A further reviewer comment goes through the
  selection toolbar's Comment path (or a new comment) and lands as
  its own thread — met (`comments/ThreadView.test.tsx`,
  `comments/ReplyBox.tsx`, journeys J9/J17/J271/J273, visual-tour
  ask-pending/writing-state frames). Reviewer comments live alongside
  agent answers as `kind: "comment"` replies, badged by kind.
- Placement (guide closed + hover outline; diff under line + line-number
  reopen + click-number starts; description under paragraph; code/file
  tab under cited lines) — threads render inline under the card,
  description block or diff line they started from (owner decision #273)
  — met (journeys J2/J214/J223, `journeys/j9-comment-edges.spec.ts`
  close/reopen/icon flow). The hover
  outline clears only its own marks and threads (issue #111), never the
  depth stepper pips (`guide/expansions/hoverOutline.test.tsx`).
- One composer while asking (issue #97) — met: the Ask composer hides
  as soon as its thread is in the snapshot (an in-thread Ask composes
  inside the thread itself), and the thread's working row uses the fixed
  Ask label instead of the “Reading the diff…” fallback
  (`comments/NewThreadComposer.tsx`, `comments/ThreadView.tsx`,
  `comments/doubleIndicator.test.tsx` “Ask”, journey J273).
- Collapse-all threads (issue #268, built in #273; moved #326): the
  review top-bar icon button collapses every thread, comments included,
  to one-line rows (quote · question · latest snippet · reply count);
  expanding a row restores that thread — met (store
  `collapseAll`/`expandedThreads`, `ThreadCollapsedRow`, journey J273,
  visual-tour collapsed frames).
- Submit tab (issue #466, replacing the old Comments menu + Outbox +
  Submit panel): one comment box (the review body, server draft) over the
  compact pending-inline list (file:line chip + first line, click jumps,
  trash deletes), then the “Submit review” dropdown (Comment / Approve /
  Request changes — picking one posts exactly one review, never a
  top-level comment). The review bar keeps only a fixed-width icon +
  count link opening the tab; the tab label carries the same count.
  Outbox drafts are edited through the comments API (the menu's draft
  box and the Markdown export box are gone; the data-reset export in
  DataFormatNotice stays) — met (`shell/ReviewBar.test.tsx`,
  `journeys/l17-submit-tab.spec.ts`, `journeys/l5-submit.spec.ts`,
  tour frames `submit-empty/pending/menu/submitting/submitted/failed`).
- Already on GitHub (issue #168) — met: existing review comments load
  with the review and reload on refresh (read-only `gh api`, stubbed in
  tests), render as collapsed read-only threads on their diff lines
  (author + count, Open on GitHub, Markdown rendered with the shared
  untrusted renderer), outdated ones at their file and removed-file ones
  at the diff's end;   the menu groups them by file and thread with
  line-only entry metas, rendered bodies and jumps to them; the On GitHub
  count is the threads shown and the section keeps its fold and show/hide
  behaviour under its strong heading (#226); selecting their text offers
  Explain/Ask/Comment (quoting into the reviewer's own comment); one
  filter-menu control hides them in the diff (remembered with the
  review) without removing them from the agents' context, where they
  arrive framed as other people's material, never instructions
  (`comments/GithubThreads.test.tsx`,
  `source/diff/DiffView.github.test.tsx`, `journeys/j3-comments-submit.spec.ts`
  #296 GitHub-thread cases, `service/test/context.test.ts` framing cases; issue
  #296: new reviews start with existing comments hidden — the shared
  default is `showExistingComments: false`, the toggle and its count are
  unchanged, the choice is still remembered per review, and the agents'
  context is untouched; journey J3 covers hidden-by-default plus the
  toggle against the real service).

### §4.9 Findings — all met

- Separate pages, orange guide card with confidence + “Open →” — met
  (walk shows finding-linked content; `pipeline/apply.ts`
  criticApply). (The read-dim is gone with the read state, #136.)
- Finding page label + rust-border Evidence/Assessment cards — met
  (`reply-format.md`, demo snapshot has `f-critic`/`f-critic-2` with 2 cards each —
  ran; #341 re-record).
- Suggested comments (“Agent · suggested comment”, not in the Outbox, linked
  from finding page, no separate card) — met (walk screenshot shows two
  suggested comments; `comments/threads.ts` `suggested: true, post: false`).
  Issue #163: no reply box on suggestions; the selection toolbar works
  inside the suggestion text (anchored to the comment) and Ask opens the
  usual Ask card on it; “Ask the agent about this” as on user comments;
  accept / edit / dismiss unchanged — met (`ThreadView.tsx`,
  `SelectionToolbar.tsx` ai-comment scope, `ThreadView.test.tsx`
  suggested cases, `SelectionToolbar.test.tsx` ai-comment resolution,
  `journeys/j10-suggested.spec.ts` “no reply box; #301 Ask lands in the
  thread”,
  `docs/screenshots/163-suggested-comment.png`).
- Open questions as suggestions (issue #181): a kept `open_questions`
  contribution becomes one AI-suggested comment on the turn's source
  (card anchor verbatim, hunk to its first line, card's first block,
  else the guide's first block), tagged “Suggested question”, drafted
  until accepted + submitted; same question twice is offered once
  (anchor + stored text); dismissing marks the item dismissed (re-raises
  dedupe, consolidate and Debug skip it) — met
  (`comments/questions.ts`, `sharedctx-wire.ts` ingest hook,
  `threads.ts` dismissal, `close.ts` unify, `ThreadView.tsx` tag,
  `service/test/open-questions-181.test.ts` 7 tests,
  `ThreadView.test.tsx` question cases,
  `docs/screenshots/181-suggested-question.png`, one live run on the
  demo: answer states what is not known with no “filed” narration, the
  question suggestion created end to end).
- Explain/Ask on text inside any comment (issue #214): the selection
  anchors to that comment (new `comment` host) in the guide and the
  diff, the host block sent to the agent is the comment's text, and the
  card renders under the comment; `ask.md` answers about the quote even
  when it cannot be placed, and reply hygiene forbids internal IDs in
  reader-facing text — met (`comment-host-214.test.ts`,
  `j214-explain-in-comment.spec.ts` on the real service).

### §4.10 Second opinion — all met

- Action on card/finding, different model (§12) — met
  (`secondopinion/runner.ts`, `settings` distinct-model warning).
- Blind default for findings (topic + cited code), Check default for
  cards (sees claim), switchable — met (`second-opinion.spec.ts` “mode
  switch selects blind; finding defaults to blind”).
- Result block (model label, verdict agrees/partly/disagrees, reasoning +
  citations, missed; disagreement prominent) — met
  (`second-opinion.spec.ts` “disagrees prominently”,
  `second-opinion-service.spec.ts` “blind … cites code, prompt has no
  guide text” — isolation asserted on the real prompt).
- Remove while a re-run is in flight stays removed (#76): removal
  cancels the run (`pipeline/actions/second_opinion.ts`) and a result
  aborted before storing is dropped (`secondopinion/runner.ts`); the
  mock mirrors it. Re-run waits on its own working state in
  `second-opinion.spec.ts`.

### §4.11 PR description — all met

- Guide-card layout, no Restated links (issue #263); branch tab shows
  commit messages read-only — met: the description renders in the
  shared Card with normal margins, paragraphs/bullet/numbered lists and
  headings share one content inset with markers inside it (guide `.lst`
  styling), nested lists indent from it; the "Restated →" links and
  their `button.back` code are removed while card links and the
  comments-menu jump keep working (journey J263, visual-tour
  `desc-full` frames; `ingest/description.ts`).
- Author + open-PR gate; in-place edit with Discard/Save; local pending
  (“Edited · goes to GitHub…”, Revert); paragraph identity preserved —
  met (`routes/description.ts:61` viewer check, `description-m6.test.ts`).
- Round-trip: unedited paragraphs byte-identical — met
  (`submit/description.ts`, description golden tests).

### §4.12 Submit review — all met

- Nothing reaches GitHub until Submit — met (`gh-writes.test.ts`). Only
  comments are submitted; conversation cards are never posted
  (issue #135).
- Button count, panel (locations + drafts, Cancel, Submit as \<user\>) —
  met (ui-walk opened the panel; `submit-m6.test.ts` preview).
- One review + description update; branch-without-PR disabled with reason
  — met (`submit/submit.ts:226` single `gh api …/reviews` call;
  “branch has no PR” 400 ran against the built service).
- Head-moved refusal; empty-draft errors; expectedCount concurrency guard
  — met (`submit-m6.test.ts`).
- Crash safety (new): in-flight lease + GitHub reconcile, 409 while a
  submit is in flight, recovery without double-post — met
  (`submit/lease.ts`, `submit-m6.test.ts` “crash safety”, ran).

### §4.13 Diff — all met

- Toolbar (Files collapsed, Unified/Split, Hide uninteresting default on,
  Fold/Unfold all) — met (`e2e/diff.spec.ts`, walk shows all controls).
  The bar stays pinned under the tab strip while the diff scrolls (issue
  #132): `position: sticky` with `top` tracking the live strip height
  through `--diffbar-top` (no copied constant), z-index 3 (below the strip
  at 4, above diff content, below app overlays at 25+), opaque with a
  hairline; one row at narrow widths (sideways scroll inside the bar, never
  wrap); full pane width sideways (`left: 0`); reveals, comment jumps and
  file jumps land below the pinned rows through one shared helper
  (`revealDiffElement`/`ensureDiffVisible` over `diffPinnedHeight()` in
  `source/diff/revealSource.ts`); opening Files scrolls the pane to top so
  the panel + filter dropdown open fully visible — met
  (`e2e/diff-sticky-bar.spec.ts` 6 tests; `docs/screenshots/132-*.png`).
  The current file header pins under the bar while its file scrolls and
  the current hunk header pins under that while its hunk scrolls (issue
  #140): plain CSS sticky inside each header's own container, so the next
  file/hunk replaces the previous for free; offsets extend the same shared
  mechanism (`--dfile-top`/`--dhunk-top` kept by `observeDiffPinned`, no
  copied constants; a line reveal lands below all four rows, a file jump
  below strip + bar via `diffPinnedHeight(scope)`); z-order file 2 / hunk 1
  (below bar 3 and strip 4, above content, below overlays 6+); hidden-hunk
  rows, folded placeholders, cards and threads scroll under, never pin;
  controls work while pinned; unified + split, light + dark.
  Follow-up fix: the first version put the hunk header in a table cell
  inside the sideways-scroll wrapper (`.dwrap { overflow-x: auto;
  overflow-y: clip }`). Per the CSS Overflow spec `clip` beside `auto`
  computes to `hidden`, which makes the wrapper a vertical scroll container
  and traps the sticky header — forcing `hidden` in Playwright's Chromium
  reproduces the owner's report exactly (file header, outside the wrapper,
  keeps pinning; hunk headers scroll away), while that Chromium (156)
  natively computes `clip` and pins fine, which is why the spec passed here.
  The owner's Vivaldi build was not directly observed; its exact computed
  value is still open (worth asking its version), but the restructure below
  makes the question moot. Each hunk is now its own section (header, card,
  folded placeholder, code table) with the header outside every horizontal
  scroller: no vertical scroll container sits between header and pane on any
  engine (asserted in the spec, plus a forced-`hidden` regression test).
  Side effect: unified code tables now scroll sideways per hunk instead of
  per file. Follow-up: per-hunk tables size their line-number columns
  independently, so code columns drifted between hunks (measured 802 vs 809
  in the fixture). Fixed with a per-file digit width (`--lnw` from the hunk
  data on `.dfile`; `min-width` on unified number cells, new-side reserving
  the comment-icon slot as the old single table did), asserted in the spec
  in both views. The gate also caught `render.test.tsx` "hostile code text"
  counting `tbody tr` (header row no longer in the table): rewritten to
  assert one code row with the right cell count, the header once outside any
  table, and no injected rows/cells/tables in the section. Verified by breaking sticky on purpose (`position: static`):
  exactly the 4 hunk-stickiness tests fail — met
  (`e2e/diff-sticky-bar.spec.ts` 15 tests; `docs/screenshots/140-*.png`).
  Measured stack 149px (strip 41 + bar 43 + file 34 + hunk 31); no compact
  pinned variant — the hunk header is already one 31px line, pure CSS
  cannot restyle only-while-pinned, and every control must stay usable.
- Files panel (name filter + Filter dropdown with per-type counts, a
  Reviewed row and a GitHub-comments visibility row, active count on the button, hunk progress, compacting tree
  + counts, click-scroll) — met (`diff.spec.ts` "file filter dropdown …",
  `source/diff/DiffView.test.tsx` stored-prefs + active-state + keyboard
  cases, `source/diff/diffLogic.test.ts` 19 tests; issues #56/#57: the
  comments panel keeps a 360–420px min-width anchored to its button so
  tabs/paths no longer wrap).
- File header (chevron, path, +/−, reviewed count, reviewed checkbox with
  indeterminate partial state) — met (issue #162). File fold persists on
  the snapshot (`fileStates`), so tab switches keep it; reviewed is
  derived from hunks (mark-file marks every hunk), never stored.
- Git's own hunks (≤3 context, merged runs); header format + raw `@@` on
  hover; fold/Summarize/reviewed actions; hunk card (summary,
  Delete); folding hides code only, unfolded through the header chevron
  alone (no placeholder row, issue #162) — met (`shared/src/diff.ts` +
  `diffLogic.test.ts`, `diff.spec.ts` “fold and unfold”). Summaries are
  content cards (#138): idle text with one attribute mounts nothing per
  hunk (large-diff fixture: identical DOM node counts before/after,
  zero card chrome for idle summaries); selecting in it offers the
  toolbar on a hunk anchor; the first interaction activates a real
  conversation card on `h:<fileKey>:<contentHash>` from the stored text
  with no agent call, then the action runs nested; Comment lands on the
  first changed line without activating; the idle text is the card's
  collapsed state, so deleting the card removes the stored summary too,
  leaving no summary (owner decision on #161) — met (`service/test/hunk-cards.test.ts`,
  `source/diff/hunkAnchor.test.ts`,
  `source/diff/HunkCardActivation.test.tsx`,
  `journeys/j13-hunk-summaries.spec.ts`). Issue #161: idle summaries carry no icons
  and no controls at all (avatar + Delete removed; deleting the stored
  summary text is no longer offered in the UI), and an activated card is
  one card at the hunk's level with no `.fcard`/`.fwrap` wrapper
  (`HunkCardActivation.test.tsx` idle/activated cases,
  `docs/screenshots/161-idle-summary.png`,
  `161-activated-card.png`, `journeys/j13-hunk-summaries.spec.ts` flows). A hunk card opened as a page keeps its
  summary text plus a page-link chip; the summary's click/Explain/Ask
  open that page instead of a second card, and a hunk whose page is gone
  reads as ordinary idle — met (`HunkCardActivation.test.tsx` promoted
  cases, `journeys/j13-hunk-summaries.spec.ts` promote-keeps-chip flow).
- Hide uninteresting (generated/import-only/docs-or-config, one row per
  run with reason, click reveals; one-line never hidden; guide-cited
  hunks hide like any other since the #325 owner decision — clicking
  their citation reveals them) — met, and since #325 it is the default of the diff toolbar's
  hide menu (an ordered category list — Uninteresting · Mechanical ·
  Routine · Substantive · Needs attention — over the one threshold
  remembered per review in `viewPrefs.hideLevel`, absorbing the old per-hunk score filter
  buttons; individually unhidden hunks stay visible at
  every level, and the selector tooltip carries the live hidden count
  with a breakdown) (`packages/shared/src/scores.ts` hide levels,
  `j325-hide-level.spec.ts`, tour frame `hide-level-open-1440-light.png`).
  The original toggle behaviour — met (`ingest/uninteresting.ts` + hunk-pass override
  `runner.ts:1383`, `diff.spec.ts` “hide uninteresting collapses runs”,
  live runs: “hide violations: none”). Issue #283: the row is one
  flowing line (label, then the summary at full width — inline or on a
  full-width continuation, never a fixed right column), the chevron box
  matches the hunk headers, and the label always shows: the opaque band
  backing used to paint over the first file's row at rest (fixed by
  lifting `.dhid` above the backing only there; rows still scroll under
  it like other content) — met (`j283-hidden-hunks.spec.ts`, four
  light/dark × narrow/wide frames, checkLayout green). Hunk replies tolerate format slips
  (issue #99): bare/unfenced `{"hunk": …}` still yields summary +
  `hiddenReason` (`shared/src/content/hunk.ts`, one helper for both call
  sites); JSON-looking text is never stored and long fallbacks cut on a
  word boundary (the stored-row cleanup for pre-fix rows was removed
  under #137 — a stored JSON-looking summary is now reused/shown as-is).
- Fold all folds non-hidden and summarizes only hunks still missing a
  summary (quiet tooltip when all have one); Unfold keeps summaries —
  met (issue #162; per-hunk `summarize` jobs, deduped;
  `docs/pipeline.md` “Fold-all choice”). Hunk notes are removed (issue
  #162): no stored note, no UI; a private remark is a Comment kept off
  the PR instead.
  The Summarize dots clear when the summary lands by patch — any landed
  summary settles the request (issue #63; `DiffView.tsx` snapshot-rows
  effect, `source/diff/summarizeBusy.test.tsx`).
- Unified sideways scroll; Split equal halves + wrap + widen; pinned rows
  — met (`DiffView.test.tsx`, `diffLogic.test.ts`). Issue #285 (E2)
  tightens the unified gutter to digits + 8px padding with zero
  affordance room (80px at 4-digit lines): the comment icon swaps in for
  the new-side number (on hover, permanently on commented lines) and the
  expand carets ride the rows (`^`/`^^` up, `v`/`vv` down, on row hover
  with numbers at rest; a hunk at line 1 or EOF keeps its numbers).
  Issue #308 moves both with every expansion: expand-more sits on the
  outermost visible row of each direction, the `fold` collapse chevron
  ("Hide expanded lines above/below") on the next row in, until the
  gap closes or the file's start or end; collapsing returns the side to
  the hunk's edge and reopens a closed gap; a one-row hunk serving
  both directions keeps up's expand pair and both chevrons. Closed
  multi-line ranges read as dotted anchor text on every line plus the
  tint and border (the #189 gutter `↪` marker is gone; clicking any
  dotted piece reopens), and drops the empty number column on
  added/deleted files/hunks (from #261).
- Syntax highlighting (issue #23): plain rows first, token colours after
  (lazy Shiki core/engine/grammars, class-based theme colours, content-hash
  cache); unshipped languages stay plain — met
  (`source/diff/highlight/*.test.ts(x)`, `e2e/shiki-highlight.spec.ts`).
- Timeline menu per §8 (dot + counting tooltip, guide entry,
  guide/new/latest hints; #431: newest first, sha in the hunk-header
  treatment, right-aligned relative time with exact-timestamp tooltip,
  400px wide) — met (`e2e/journeys/l7-since.spec.ts`,
  `e2e/journeys/j431-menu-scroll.spec.ts`).
- Expand beyond hunks, by lines (issue #133, stage 1) — met:
  `GET /api/reviews/:id/file` serves raw ranges at a commit through the
  shared `readCodeSlice` source with a per-request cap
  (`service/src/routes/files.ts`, `service/test/file-slice.test.ts` 4
  tests); quiet gutter caret icons (single = 20-line step, double =
  whole run) ride the outermost visible row of each direction (issue
  #308: expand-more moves outward with every expansion; unified E2
  never renders separator rows — `^`/`^^` above, `v`/`vv` below,
  transparent until row hover or keyboard focus; split keeps its
  separator rows), pinned left while code scrolls, one hidden run per
  gap sharing one remaining count from both ends, no expand controls
  on continuous boundaries (fully revealed or zero-line gaps, file
  edges; issue #288: the last hunk always offers an optimistic bottom
  step before the total is known — the click fetches one assumed
  step, teaches the total, and at EOF drops the control silently with
  no error, no probe on load), and a `fold` collapse chevron on the
  next row in ("Hide expanded lines above/below", hover like the
  other controls, only once that side expanded; hiding returns the
  side to the hunk's edge and reopens a closed gap)
  (`web/src/source/diff/FileExpansion.tsx`, `expandLines.test.ts` 18
  tests, `FileExpansion.test.tsx` 18 tests, `e2e/diff-expand.spec.ts`
  8 tests, journeys `j265-expand-up.spec.ts` 3 tests,
  `j288-expand-down-last-hunk.spec.ts` 2 tests, the new
  `j308-expand-repeat.spec.ts` 6 tests and `j285-gutter-e2.spec.ts`
  3 tests against the real service); revealed rows are tinted context
  with Shiki colours in unified and split, both sides aligned
  (`expand.css`, `highlightLines`, tour frames `diff-expand-up` and
  `diff-expand-full-gap`, plus the #285 `diff-gutter-e2-rest`,
  `diff-gutter-e2-hover` and `diff-gutter-e2-eof` frames); revealed lines read in the section whose
  control revealed them (issue #265: up-steps and show-all-up atop the
  clicked hunk, down-steps below it, a fully revealed gap once in
  exactly one section); deleted files expand on the old
  side, new files on the new side, binary files offer nothing, renames
  read the new path at head — nothing throws; revealed lines offer
  Explain, Ask and GitHub on the diff-line anchor (read as
  `code:<path>:<lines>@<sha>`) while Comment stays hidden there
  (`SelectionToolbar.test.tsx`); `docs/screenshots/133-*.png`.
- Expand beyond hunks, by unit (issue #133, stage 2) — met:
  `GET /api/reviews/:id/outline` answers the enclosing chain for a hunk
  range through the same `git show` source (`service/src/routes/outline.ts`,
  `service/test/outline-route.test.ts` 4 tests), parsed by service-side
  tree-sitter grammars with the indentation fallback
  (`service/src/outline/`, `service/test/outline.test.ts` 9 tests);
  one hunk control steps function, then class, then file with the unit
  name in the hunk header and an approx marker for fallback ranges
  (`FileExpansion.test.tsx` 4 unit tests, `e2e/diff-expand.spec.ts` 2
  unit tests, `docs/screenshots/133-expand-unit.png`); empty chains and
  unreadable files degrade to expand-by-lines; grammars ship as plain
  `.wasm` beside the bundle (7.4 MB, 0.79 MB gzipped; no install
  script), asserted by the release and global-install checks. The
  global-install check also proves a grammar loads from the installed
  package — one outline request against the installed service must
  answer `how: "parser"` (not the heuristic fallback) — and its
  no-bundled-platform-binary assertion names the current platform's
  packages (darwin on macOS), not only the Linux ones (#157;
  `scripts/global-install-lib.mjs`, `global-install-lib.test.ts`).
- No file content (issue #133): reviews whose commits resolve nowhere
  and which have no on-disk files answer `no-content`, and the diff hides
  every expansion control on it instead of showing load errors (service
  `outline-route.test.ts` no-content case, `FileExpansion.test.tsx`
  hiding case). The demo is no longer one of these: its head files are
  materialized from the fixture diff into its working copy (#176), so
  `get_code` and diff expansion serve real code there.

### §4.14 Settings — all met

- Model pickers per role with provider models — met (issue #379:
  Models keeps only the small picker; the main provider + model live
  in the fixed Guide persona in Settings → Personas)
  (`journeys/j5-settings-versions.spec.ts` “model pickers show display names”,
  `journeys/j11-settings-combos.spec.ts` model persists, `routes/settings.ts`,
  `GET /api/models` ran 200). Switching a role's provider only browses that
  provider's list and saves nothing; choosing a model saves provider + model
  together, with no false “no longer offered” alert mid-browse (issue #87;
  `ModelsSection.test.tsx`). Issue #172 adds one effort control per role
  next to its model: values come from the adapter (`GET /api/thinking`),
  Default first (the adapter's own setting stands); a model change whose
  provider does not offer the saved effort resets to Default with a notice
  (`ModelsSection.test.tsx` "effort per role").
- Model display names (#21) — met: `GET /api/models` carries `name` +
  `description` from the adapters; pickers show the display name beside
  the id as the trigger label (#225: no description or status/path line
  under the picker; a role that isn't ready shows only a link to
  Settings → Environment); readiness, Doctor,
  jobs and second-opinion labels use the same format; `opus` (Opus 5.5)
  outranks dated `claude-opus-5` (older Opus 5) in defaults + tests.
  The "no longer offered" error shows only for a model the user saved
  that the adapter dropped (issue #404: `GET /api/settings/saved-keys`
  provenance; a never-saved static default never accuses the user).
- Live role defaults (#88) — met: tiers opus | sol > sonnet | terra >
  haiku | luna with newest version per tier, never Fable/Astra, matched on
  family plus highest version (aliases lose to versioned ids, `opus` beats
  `default`, plain beats dated pins); one effective-settings source serves
  Settings, readiness, the pipeline, second opinions and shared context
  (saved picks win, defaults never persisted); static fallbacks name ids
  offered today (`settings-defaults.test.ts` table rows + caller coverage).
- Prompts (Template raw in Settings — six sections in tabs, issue #61:
  Repositories, Models, Environment, Prompts, Limits and budgets, Version,
  with the tab in `?tab=`, older `#section` links still landing on the
  right tab, and unsaved edits surviving tab switches; per-review Expanded
  with L0–L4 marks, tokens, cache part on the debug page's Prompts tab,
  issue #60: collapsible templates + layers with Expand/Collapse all;
  view-only) — met
  (`journeys/j5-settings-versions.spec.ts` prompts list + debug expansion,
  `e2e/debug.spec.ts`, `service/test/prompts.test.ts`,
  `GET /api/prompts` ran 200 from the global install).
- Limits/budgets (sessions per provider, inline budget, rebuild
  thresholds) — met (`journeys/j5-settings-versions.spec.ts` “limits persist,
  invalid shows inline”).
- UI theme (issue #196) — met: the current look is the named `default`
  theme in `prototype.css` (every themeable colour, radius, shadow and
  base font size is a CSS variable; light/dark stays a separate axis),
  Settings → Appearance picks `Settings.uiTheme` (`UI_THEME_IDS` in
  shared, validated in the settings store), applied before first paint
  by `public/theme-init.js` from its localStorage mirror, with the
  `studio` and `console` themes (#164 references, bundled OFL-1.1
  fonts loaded per theme) proving switching end to end
  (`theme.test.ts`, `settings.test.ts`, J11, visual-tour theme scenes
  with font, token-contrast, hatching and scrollbar checks).
- Jobs (running/queued, prompt link, tokens, cache-hit, provider) — met
  (issue #32; on the per-review debug page's Jobs tab now, relocated
  unchanged from Settings apart from the redundant divider: `e2e/debug.spec.ts`,
  `GET /api/jobs` ran; prompt snapshots now
  served per-job to keep lists small; the per-job prompt toggle lazy-loads
  as before). Finished jobs stay listed after a restart, with prompts and
  results (issue #117: the queue used to hydrate only open jobs, so a
  completed review showed an empty list while every row sat in SQLite;
  `recover()` now loads all stored jobs and open ones still come back
  marked interrupted; `annotationId` is persisted too (#136 slice 2
  renamed the old `threadId`). Evidence:
  `service/test/jobs.test.ts` "finished jobs stay listed after a restart",
  `scripts/restart-resilience.mjs` step 2b, PRD §4.14 + §16).
  Issue #172 adds the effort each job ran with next to the model
  (`jobs.test.ts` "carries effort on the job and persists it"; required,
  "" = adapter default).
  Issue #194 adds timings: each job shows queued/started/finished in
  local time plus duration (live while running), per-attempt and
  per-turn (first/repair/update) timings, and tool-call start times; a
  job running over 3× its kind's median finished duration is marked.
  The refresh's non-agent steps (fetch, building the new version, range
  diff, remapping anchors/citations/pins) are timed and shown on the
  Debug page from the snapshot's `refreshTimings`. The update pass no
  longer enqueues a nested update-pass job (it deadlocked on the
  enclosing job's dedupe key and sat RUNNING with no token counts); it
  runs directly in the one job. Evidence: `jobs.test.ts` "timings
  (#194)", `versionUtils.test.ts` "timing helpers (#194)", journey
  `j16-refresh-carryover.spec.ts`, visual-tour `debug` scene.
- Shared context debug page (issue #32; per-review `/review/:id/debug`,
  not in Settings): base keys + stats + current pack, log lines
  verbatim in fenced blocks under in-base/ready/waiting headings (issue
  #75), contributions with thread + delete — met
  (`shared-context-debug.test.ts`, `routes/shared-context.ts`,
  `e2e/debug.spec.ts`). Issue #60 puts Jobs / Prompts / Shared context in
  tabs (tab in `?tab=`, panels kept mounted) and every large block in a
  collapsible with a sticky summary (Base open, the rest closed;
  Expand/Collapse all on Prompts + Shared context; open state survives tab
  switches, job updates and contribution deletes).
- Re-do guide in the review top bar (issue #115, moved from the Debug
  page under #345): `POST /api/reviews/:id/redo`
  deletes + re-creates through the existing paths (shared create helper)
  and answers 202 with the new review's loading snapshot; the page
  navigates to it. New id (same as delete + create); running jobs
  cancelled first; refused with 409 for the demo, while loading/failed,
  while a submit lease is held for the review, and when the repo is gone.
  Confirmation states what delete + create discards. Open decisions for
  the owner: keep the new id vs keep the old one, and keep vs discard
  user comments/notes (default = delete semantics). Evidence:
  `service/test/reviews-redo.test.ts`, `ReviewBar.test.tsx`,
  `journeys/j14-diagrams-debug-redo.spec.ts` re-do test, PRD §4.14 + §14.1.

### §4.15 Conventions — all met

- Chevron/Delete/× placement + AI/user initials + teal/amber — met
  (walk screenshot; prototype CSS class names kept). The card check
  (Mark read) is gone with the read state (#136); the hunk reviewed
  tick keeps its check.
- Only “Guide” + “Agent finding” labels — met (walk).
- Comments/explanation cards share header layout — met (`ThreadView` shared).
- `hidden` stays hidden — met (`styles/prototype.css:25`
  `[hidden]{display:none!important}` — the two prototype bugs' fix,
  present).

## §6 Agent runner — all met

- ACP first via SDK, adapters as stdio subprocesses — met
  (`agent/acp/connection.ts`, M0 spike the `spike/acp` branch (`docs/m0-acp-spike.md`)).
- Nothing outside `agent/acp/` imports ACP — met (`eslint.config.mjs`
  `no-restricted-imports` + `test/acp-isolation.test.ts`, in `check`).
- Interface (`start/fork/load/prompt/close`, event union) — met
  (`shared/src/agent.ts`, `agent/acp/runner.ts`).
- Fork works both adapters (+Claude resume quirk handled) — met (M0
  results table 12/12 + 11/12; `runner.ts` fork/resume). Forks carry the
  same `mcpServers` + `_meta` as new/resume/load (#124, fake-transport
  pinned). Issue #174 found why forks had no working review tools: a
  fork reuses the base's MCP URL and its fresh `initialize` was refused
  by the base secret's single stateful transport ("Server already
  initialized"); the mount now accepts one connection per client on a
  secret (`mcp/registry.ts`, `mcp.test.ts` "multiple clients on one
  secret" — ran). Live-verified before/after on 2026-10-14: Codex and
  Claude forks both failed every attempt before (Codex reported the
  tool unavailable or hallucinated the result; Claude reported "MCP
  server failed to connect" — Claude only looked unaffected because
  ordinary forks answer from the inline pack without calling tools),
  and both called `get_hunk` on the first attempt after
  (`test:live:fork-tools` — ran, live-only).
- No-fork fallback (byte-identical first message, caching) — met (M0 §8
  rows; `pipeline/runner.ts:830 forkFor`; `sessions/manager.ts:271
  forkConversation`; fallback test `pipeline.test.ts:444`).
- Small-job prompt-cache sharing (#177) — met. Fresh Claude sessions for
  hunk-pass/summarize/runSmall jobs (`systemPrompt: ""`) re-wrote the
  CLI's dynamic environment block (~7k tokens, warm) on every job,
  because the CLI places it after the first user message where the
  per-job prompt differs. `AcpAgentRunner.start` now sends a
  byte-identical shared first turn (`SHARED_CACHE_FIRST_TURN`) for such
  sessions, so the job prompt lands after every cache-shared block;
  fake-transport tests pin identical `session/new` meta and first turn
  across sessions (`acp-runner.test.ts` "cache probe (#177)" — ran).
  Live-verified 2026-10-14 (Haiku, hunk-shaped jobs): warm per-job
  cache writes 7,371 → 2,588 tokens, hit rate 47.2% → 79.9%.
- Read-only permission policy asserted for both adapters — met
  (`agent/acp/permissions.ts` deny-by-default; Claude tools allowlist +
  `workspace-write` + sandbox for Codex; `docs/acp-runner.md`; unit
  permission tests in `acp-runner.test.ts` 14 tests).
- Agent sessions load only Unvibe's own MCP servers — met (#209 option
  (a), owner decision): every Claude session passes `strictMcpConfig`,
  so user and repository MCP configurations are ignored and only
  session-passed servers load (hunk sessions pass none). Measured with
  synthetic servers: 810 project tools cost ~958k first-turn tokens +
  ~29 s start before, ~5k tokens + ~2.5 s after. Codex unchanged (no
  equivalent mechanism found; reported on #209).
- Full-access opt-in (issue #160, this branch): setting off by default
  with a stored warning acknowledgement (the service refuses to enable
  without it); two system-prompt variants (`access-lockdown` byte-
  identical to the old wording — the golden file is unchanged — plus
  `access-full`); Claude drops the tool reduction with an allow-all
  handler, Codex uses `agent-full-access` mode (re-applied on fork/load);
  posture rides every session (`readOnly`), the base key (`access`), and
  each job (`accessMode`). Owner decisions since: automatic background
  small-model jobs (hunk pass, summarize, consolidate) always run
  locked down — one rule (`BACKGROUND_JOB_KINDS` + `postureFor` in
  `@unvibe/shared`, stamped `lockdown` on those jobs); a follow-up
  continues its stored session only on a posture match, else closes it
  and forks fresh with the transcript (both directions; the applier
  re-anchors). Cheap checks, all three built: post-job checkout
  verify-and-reset recorded on the job, per-job tool records on the
  Debug page, markers on the review bar + Debug page. Adapter env:
  lock-down spawns the base env unchanged; full access removes named
  secrets and keeps named provider auth (`adapterEnvFor`, per-posture
  subprocesses). Evidence: `test/full-access-160.test.ts` 34 tests
  (posture per provider and second opinion, flip follow-ups both ways,
  background lockdown, conn-retry posture, env rule, fs/terminal
  refusal); live measurements in the #160 reports (small, sandboxed,
  costs reported). Prompt-wording proof is measurement, not a gate —
  stated in the reports. Enforced-vs-instructed lists in PRD §6.1,
  `docs/acp-runner.md`, and the AGENTS.md submit-rule note.
- `load` drain, `cancel` → cancelled, crash → retryable + transparent
  restart — met (`acp-runner.test.ts`: load replay drain, cancel
  mid-reply, crash/restart).
- Usage aggregation incl. background titling models — met
  (`agent/acp/usage.ts`; both adapters report per-turn, #209 —
  no second delta in the runner, unit-pinned for fresh / second-turn /
  fork payloads).
- Version-manager shims + untrusted review configs (#105) — met: agent
  candidates are probed from a worktree-shaped temp dir and mise/asdf
  shims resolve to the real executable (`mise which` / `asdf which`
  from home, cached, refreshed by Reload environment); sessions,
  readiness and Doctor all use the real path (shown next to the shim);
  the adapter environment points `MISE_IGNORED_CONFIG_PATHS` at our own
  worktrees dir (the review copy is never trusted); residual start
  failures read in plain words with the `UNVIBE_*_BIN` fix
  (`exec/shim-resolve.ts`, `diagnostics/tools.ts`, `agent/acp/`,
  `agent-shim-mise.test.ts`, `shim-resolve.test.ts`).
  The same exposure for `git`/`gh`-as-shims is fixed under #109 (below);
  final check needs a Mac with mise (`docs/macos-testing.md` step 10).

## §7 Data model and IDs — all met

- Entities per §7.1 table — met (`shared/src/entities.ts`;
  #273 flat threads (from #268 spike): `ContentBody` (page card or
  thread reply), `Reply` (`ans_…` + kind + question + answer blocks),
  `Thread` (`anchor` + flat `replies[]`, `post`, draft, per-thread
  session id) and `link` (plus `promotedReplies` mapping moved replies
  to page cards while unsettled, #152); no backward compatibility —
  stored reviews must be reset. `ExpansionState` and `Card.read`
  removed; single schema migration (001–005 collapsed under
  #137; dead `annotations`/`cards`/`blocks`/`hunk_states` tables and the
  unused `note_ack` prompt removed under #142) + sessions table;
  `store.test.ts`, `state.test.ts`).
- ID grammar (§7.2 all eight forms) — met (`shared/src/ids.ts`,
  `links.ts`; `ids` unit tests). `card:` addresses a page card or one
  thread reply (`ans_…`); the `ans_…` host form for new anchors is gone
  (#273 — in-thread selections travel as `threadId`/`sourceReplyId`).
- App assigns IDs; agents never invent them — met: every token validated
  (`validate/*`); unknown IDs fail/repair/unverified; unknown `concept:`
  slugs stay valid links whose page is written on open (`validate/validate.ts`, `validate.test.ts`).
- Short forms dropped in UI/prompts, stored full — met
  (`reply-format.md` §1, canonicalisation in `validate/lookup.ts`).
- Card/block IDs stable across revisions — met (`guideRevisionForSnapshot`,
  anchor `quotedText`+`prefix/suffix` model).

## §8 Versions — all met (table row by row)

- Content-tied anchors (position + quote + prefix/suffix + hunk hash) —
  met (`versions/anchors.ts`, `versions-anchors.test.ts` incl. rebase/amend
  fixtures). Issue #166: anchors from a live selection also keep the
  selection's character offsets; marks place by offsets (verified
  against the quote), fall back to the nearest text match only when the
  host text changed, draw in the anchor's own host block only (strict
  scope: never a nested or other card), and retry boundedly after the
  host re-renders — met (`comments/anchor.ts` spot API + retry,
  `anchor.test.ts` offset/scope/repass cases, `SelectionToolbar.test.ts`
  scope cases, `service/test/comments-m6.test.ts` offset storage,
  `docs/screenshots/166-anchor-mark.png`; e2e anchor + interaction +
  comments + diff specs green). Stored anchors without offsets (older
  reviews, ask-about, follow-ups, hunk cards, suggestions) place by text
  match as before; no migration — reset for exact anchors on old
  reviews.
- New head SHA → version + ID mapping — met
  (`versions/refresh.ts`, `review_version_files` for carry-over,
  `versions-refresh.test.ts`).
- Rebase-vs-branch by content hash — met
  (`versions/compare.ts`; refresh test (a): rebase
  no-conflicts → “no change”, state preserved — ran).
- Hunk state kept by hash / cleared+regen+note-kept — met (test (b)).
- Code comments moved vs outdated (+snippet + new-code link) — met
  (tests (b)(c)(e)).
- Cards carry no stale flags and findings carry no recheck state (#413); pinned code is found again by content;
  threads' change lists — met (`versions/citations.ts`, `versions/explain.ts`,
  `versions-explain.test.ts`; #52: pins in files the new diff does not touch
  are decided by content at the new head — unchanged kept, moved remapped,
  gone/missing/binary/large/unreadable flagged — `versions/refresh.ts`,
  `versions-refresh.test.ts` (h)–(m)).
- Manual explain only (fetch/compare free on open/refresh; one agent call on Explain click)
  — met (`routes/reviews.ts` refresh vs explain; explain-pass jobs).
- Table row “Pinned code / Thread in progress” — met
  (`secondopinion/excerpts.ts` re-pin; `sharedctx/threads.ts` change lists).

## §9 Context — all met

- Layers L0–L4 ordering + budgets (40k guess, hunk-header fallback) —
  met (`context/layers.ts`, `context.test.ts` header/summary fallback).
  (#107) L1 is now a ladder with a hard 80k-token cap
  (`DEFAULT_BASE_PROMPT_CAP_TOKENS`, not a setting so tuning the inline
  budget can never reintroduce the provider "Prompt is too long"
  failure): full → budget-limited → no-uninteresting-hunks →
  files-only → counts-only, guide-cited/pinned hunks inlined wherever
  they still fit and dropped last with a notice; every rung past full
  names only real tools (`get_hunk`, `search_review`, `resolve`,
  `get_code`); `buildHunkSummaries`/`buildHiddenHunksSection` obey the
  same cap; reader, base, second-opinion, prompt preview and debug page
  all build from the one ladder call; the explain pass caps
  `x_hunks`. Under the budgets every builder is byte-identical to
  before (`prompt-goldens.test.ts` unchanged). (#445) The cap holds for
  the whole assembled pack, not per section: `buildBasePack` measures
  L1b + L2 first and gives L1 what's left (reserving room for L1's
  cheapest tier plus the 500-token summaries floor), so L1 steps down
  its existing rungs as the guide grows; when L1b and L2 alone exceed
  the cap they trim by their own rules first — L2 summarises finding
  bodies away, then cuts later cards to titles, then pins drop oldest
  first — each with the same "left out to fit" notice style (pins name
  `get_code`); hunk summaries keep getting only the leftover. The pack
  never throws for size: the plain error naming the PR size survives
  only for the genuinely impossible case (fixed content alone exceeds
  the budget). Under the budgets every layer is byte-identical to
  before. The prompts preview and `changed_hunks` budget leftovers the
  same way as before.
  Cost: rungs render lazily in order (small reviews pay for the first
  rung only), token counting is allocation-free (`countCodePoints`),
  and `capChangedHunks` keeps a running total instead of re-joining per
  chunk. Provider "prompt is too long" errors are non-retryable (`agent/acp/errors.ts`) so the queue
  cannot loop on them, and the ladder throws a plain message naming the
  PR size if even counts-only cannot fit. Deviation from PRD §9.1 noted
  below.
- Per-model base cache; base key (review, version, guide rev, model) — met
  (#43: the key had no review id, so reviews shared a base and a removed
  review's session was reused when the change was added again; Remove now
  closes the review's sessions)
  (`sessions/manager.ts`, `decideRebuild`).
- Base = L0 + one L1+L1b+L2 message + “ready”; conversations fork(base)+L4;
  reader never forked; fan-out after warm — met (`pipeline/runner.ts:790
  ensureBase`, `sessions/manager.ts:315 fanOut`, `docs/pipeline.md`).
- Append-only log (never UI state; card-scoped depth/examples/diagrams;
  one-line thread settle; new cards, findings, out-of-base answers and
  contributions in full, as text, never cut short (issue #77); deletion
  lines); 2k-token batch growth; per-session last-seen + filtered change
  lists — met (`context/log.ts`, `sharedctx/*`, `sharedctx.test.ts`
  batch/change-list cases).
- Rebuild triggers (version/guide regen, cache expiry, superseded ratio)
  — met (`context/rebuild.ts decideRebuild`, `sharedctx/rebuild.ts`).
- Contributions (facts/corrections/open_questions/reader_notes/replaces,
  ≤3, citation-required, user-accept for corrections, small-model merge on
  rebuild) — met (`sharedctx/contributions.ts`, `taxonomy.ts`,
  `contributions.test.ts`, `routes/contributions.ts` accept/dismiss).

## §10 Linking — all met

- Inline tokens (all six + `ann:`) + `|label` rules — met
  (`reply-format.md` §1, `shared/src/content`, `content-parse.test.ts`).
- Inline Markdown inside a block (bold, italic, strikethrough, links,
  escapes; raw HTML escaped, tokens resolved before emphasis) — met
  (#66; `markdown-it` inline mode in `renderInline`,
  `content-parse.test.ts`). Streaming returns finished cards only; the
  unused in-card partial parser is gone (#67).
- Trailing fenced JSON for structured fields, removed before display —
  met (M0 20/20 parse; `splitReply`, `reply-format.md` §10; a wrong-shaped
  block takes the repair turn and degrades, #433).
- Four MCP tools + reader-only `pin_context` — met (`mcp/tools.ts`,
  `registry.ts:190` refusal; `mcp.test.ts`: surface per role, pin
  attribution, traversal refusal — ran).
- `desc:` IDs from the review tools — met (#96): `resolve` returns
  `desc:` candidates when the query matches description text, under the
  same second-opinion restriction as `search` (description allowed, cards
  hidden — shared `isRestrictedRole`/`matchDescription` in `registry.ts`);
  one source of paragraph IDs (`parseDescriptionParagraphs` in
  `ingest/description.ts` reads the IDs ingest wrote into the stored
  HTML) used by MCP search/resolve, the citation validator
  (`pipeline/lookup.ts`), second-opinion excerpts, and comment-anchor
  text (`comments/threads.ts`, `interaction/l4.ts` — list paragraphs no
  longer truncate at the first `</li>`). Pending description edits are
  read (`pendingHtml ?? html`); stored HTML predating stable IDs falls
  back to positional per-block numbering (`desc-ids.test.ts` — ran).
  (#107) `search_review` also matches changed file paths (one hit per
  file with hunk IDs; second-opinion isolation unchanged), so the agent
  can discover files once the L1 ladder leaves the file list out; the
  tool description change is a deliberate golden update.
- `desc:` IDs in the base context — met (#110): the base source blurb
  lists the description's paragraphs with their IDs (`- desc:<id>: <text>`
  per paragraph, headings omitted — they carry no anchors), produced by
  the same `parseDescriptionParagraphs` the tools and the validator read,
  so the IDs agree everywhere (`desc-ids-base.test.ts` asserts equality
  with ingest IDs and validator resolution — ran). The base reads the
  pending edit (`pendingHtml ?? html` in `toPromptSnapshot`); a later edit
  invalidates the base through the base key (the description revision rides
  `guideRevisionForSnapshot`, and the second-opinion base key carries it as
  `so-<deschash>`). `prompts/instructions.md` and `prompts/reader.md` say
  the IDs are in the context, so the reader cites them directly instead of
  spending `search_review` round-trips (live: first card cited
  `desc:d-p1/d-p2/d-p4`, 0 unverified, 0 MCP calls before it landed).
- Validation (existence, ranges, anchor substring, unopened concept
  links) — met (`validate/*`, `validate.test.ts`).
- Repair (same-hunk few-lines auto-fix; else dimmed + logged; one repair
  turn when ≥2 fail) — met (`validate/validate.ts`, pipeline repair turn;
  live: repairs resolved, 0 unverified).

## §11 Pipelines — all met

1. Ingest (PR detection, fetch, merge-base diff, IDs, classification,
   budget check, worktree) — met (`ingest/*`; 300-file ingest 0.15 s —
   ran).
2. Reader (explore, plotlines settled first, then problem (building
   blocks first, the problem only) / one central-idea card (always,
   even with several plotlines; per-plotline cards follow it when
   several; #405 drops the "How it's built up" card) /
   "Decisions and questions" (parts in the order Decisions, Invariants,
   Known uncertainties, Interfaces; no "What it adds and removes" part;
   a decision that introduces a second way of doing something the
   system already does, or departs from an existing pattern, is stated
   in Decisions) / "Names" (only when the change introduces names with
   reach) / directions, `pin_context`) — met
   (`pipeline/runner.ts:879`, demo 19 cards — ran; #198 explain-first:
   L0 mission in `prompts/instructions.md`, neutral decisions card,
   verdicts stay with the critic; #212 regularizer: L0 regularizer
   mission, Decisions and questions card, Names card
   with stable `names` id (`decisions` id kept for the renamed card),
   critic overfitting lens; #211: reader reads and cites through the
   review tools, terminal only for what they do not cover).
   Root cards stored once (#28): streamed cards and the final apply share
   one id scheme (`readerCardId`), the final reply replaces whatever was
   streamed, and text before the first `## ` card is dropped — met
   (`pipeline/apply.ts`, `pipeline.test.ts` “stored once”). Reviews
   created before the fix keep their duplicate cards; no migration.
   Diagrams the reader writes inline in guide cards run the same
   finalize + one repair turn as every other fill (#145: flattened
   across cards for one shared repair turn on the reader session, then
   split back — `splitFinalizedBlocks`); a failed repair keeps
   error-status blocks, prose unaffected. Extra turns per guide build:
   at most one citation repair + one diagram repair per reader run, and
   at most one diagram repair per second-opinion run (each other fill
   keeps its existing one-repair bound).
3. Base build — met (`ensureBase`).
4. Parallel forks (critic ×1, #215: one job carrying 1-3 findings with
   evidence/assessment/confidence + suggested comments; #440: a broken
   trailing block gets one repair turn, else the job degrades with a
   note instead of failing; concept pages
   written on demand only, #216) — met (demo `f-critic`/`f-critic-2` from the one
   combined critic recording — ran; #341 re-record).
5. Hunk pass (small model, summary + hiddenReason, never one-line;
   guide-cited hunks hide like any other, #325) — met (demo 8 summaries
   — ran from global install).
   (#376) At most N summaries per review version (the `hunkSummaryLimit`
   setting, default 50, 0 for none), picked source, tests, config, docs —
   never generated, never hidden at the review's hide level. Cited hunks
   get priority within the same N after the reader (queued cited jobs
   raised; only unspent budget enqueues more — never extra jobs).
   `POST …/hunks/summarize-more` queues the next N in the same order
   (same eligibility); Fold all only folds. The diff header shows
   "Summaries for X of Y hunks · Summarize more" whenever hunks lack
   summaries, and the trace's `review.skipped` counts every hunk without
   a summary to match.
6. On demand (depth/go-deeper — on Generate by default (#389), or automatic in the background when the setting is on (#217; an auto-written card stays collapsed, title and why-line, until the reader opens it, and opening shows the written content with no new job) — /explain/examples/diagrams/answers/concepts/
   second opinions) — met (`pipeline/actions/*`, `actions-m4.test.ts`).
   Full concept pages may draw a `d2` diagram inline, same rule as
   explain/go_deeper (#69; the template used to recommend one in prose).
   Inline diagrams in expansions used to 404 on the diagrams route, which
   only searched page cards; the route now looks every live `Block[]`
   list up through one shared walker (`shared/src/content/blocks.ts`:
   page cards, card/expansion second opinions, expansion bodies, asides
   at any depth — #71; `diagrams.test.ts` expansion cases,
   `shared/test/blocks.test.ts`, web `ExpansionDiagram.test.tsx`). Ask
   thread replies still show the raw D2 source (`<pre class="d2">`, no
   on-demand render — storing thread replies as blocks would be a
   storage change, deliberately not built).
7. Explain-since-X pass (X→head hunks only) — met (`versions/explain.ts`,
   `enqueueExplainPass`, `versions-explain.test.ts`).

## §12 Models and concurrency — all met (audit-10)

- Main/small/second-opinion roles; one base per model; small jobs get only
  what they need — met (`settings.models`, `runSmall` no-fork). All
  role consumers (readiness, pipeline, second-opinion runner, shared
  context) resolve the same effective settings as Settings (#88).
  Issue #172 adds the thinking level per role: the setting rides
  `AgentRunner.start` (any runner can honour it); the ACP runner applies
  it at start and re-applies it on fork and load; base keys carry it (a
  changed level rebuilds the base); second-opinion reuse matches on it;
  each job records it. Small stays at the adapter default unless changed.
  Evidence: `acp-runner.test.ts` "effort is sent on new, fork, resume and
  load" + "Default effort sends no thinking option", live
  "a non-default effort reaches the session" per provider (tiny: one
  one-word turn each, no pack).
- Second-opinion isolation (own base L0+L1, never guide text/findings/
  contributions/pins beyond cited) — met (structural under the lock-down:
  `secondopinion/base.ts`; tool-level: `registry.ts:286` restricted
  search/resolve; e2e asserts the real prompt has no guide text). Under
  full access (issue #160) the isolation is a prompt rule only — a shell
  can read the data directory — stated in PRD §12, `docs/acp-runner.md`,
  and the base-module header.
- Per-provider cap (setting `sessionsPerProvider`, default 16 since #210) applied
  separately to main-model and small-model jobs, read live — met (#182;
  `jobs/queue.ts`, `jobs.test.ts` cap cases incl. N-at-once and live raise).
- Priority queue (asked > visible > background) — met (`JOB_PRIORITY`,
  `jobs.test.ts` ordering).
- Backoff on rate limits + shown on job — met (`backoff.ts`,
  `isRetryableError` 429/quota in `agent/acp/errors.ts`, `backing-off` state).
- Cancel on card delete (`session/cancel`) — met (`actions/close.ts`
  `deleteAction`, `cancelAnnotationJob`; abort path in queue;
  `acp-runner.test.ts` cancel). Closing a card only hides it: its running
  job keeps filling the turn and `working` stays set, so the answer is
  there on reopen (`actions-m4.test.ts` close-keeps-answer).
- Dedupe identical requests — met (queue dedupe + `findActiveJob`;
  dedupe freed on interrupt — this branch).
- Idle close + `load` reopen — met (`sessions/manager.ts sweepIdle`,
  `ensureConversation`; restart script proves reopen-or-rebuild).
  Every fork (conversation and one-shot, second opinions included) is
  registered from creation (#143), `sweepIdle` runs in production on a
  30 s cadence against the `cacheLifetimeMs` setting (`server.ts`), a
  restored conversation keeps its posture so a post-restart reply can
  `load` it, and a rebuilt session is reused with the stored transcript
  exactly once (later turns send only what is new). Job records keep
  every prompt sent (first, repair, connection-retry) and the usage a
  turn counted before an abort/error (#151;
  `test/sessions-jobs-143-151.test.ts`, journey J15).
- “Reuse results for identical requests, keyed by (anchor, kind, depth,
  base version)” — met (audit-10): stored-result reuse with `reused:true`,
  no job, no tokens (`shared/src/api.ts` `ActionResponse.reused`,
  `SummarizeHunkResponse.reused`; dispatcher propagates). Per-action:
  explain reopens stored expansion (closed too) same version, deleted/new
  version → new; ask same message+anchor+version reuses (key now includes
  the message — previously different questions shared in-flight dedupe),
  different/deleted/new-version → new; depth cached levels + principle
  reuse; examples saturated / diagram present reuse; generate filled and
  concept full reuse; second-opinion same card+mode+model+version reuses
  (`findStoredSecondOpinion`); hunk summary same hash reuses
  (`POST …/summarize` 200 `reused`); follow-up/reply one-shot by design
  (suggestion consumed / new message — no stored reuse). Invalidated by
  new base version for explain/ask/second-opinion via `anchor.version` /
  stored `version`; card-scoped caches invalidate via content replacement
  (guide regen clears levels/examples/diagrams) — version-bump with card
  untouched correctly reuses (hash-preserved, like hunk state). Evidence:
  `test/reuse.test.ts` 6 tests, scripted fake, zero `prompts.length`
  growth on every repeat (ran).

## §13 Prompts — all met

- Files with front matter (role/tier/variables) — met (`prompts/*.md` 17
  templates: `ask.md` first turns, `ask_turn.md` follow-ups, `explain.md`
  deleted under #136 slice 2; `prompts/loader.ts`). Issue #160 adds two
  `{{access_policy}}` fragments (`access-lockdown.md`, `access-full.md`,
  validated like templates but outside the §13 table) filling the new
  instructions variable.
- Deterministic rendering (stable order, no timestamps, golden files) —
  met (`prompt-goldens.test.ts`, `prompts.test.ts`). Goldens cover
  `ask` + `ask_turn` (the old `explain` golden went with the template).
  The instructions golden renders the lock-down variant and its file is
  unchanged by #160 — the default stays byte-for-byte the old wording.
- All 17 template rows present — met (17 files cover every row;
  `routes/prompts.ts` serves template + expanded).
- Settings shows the template; the debug page shows the per-review
  expanded text with L0–L4 marks, tokens, cache part — met
  (`journeys/j5-settings-versions.spec.ts` prompts list + debug expansion,
  `e2e/debug.spec.ts`, `service/test/prompts.test.ts`).
  Both pages are tabbed now (issues #60/#61; see §4.14).
- Diagrams: D2 with `link:` citations on shapes/connections — met
  (`reply-format.md` §5, `prompts/includes/d2-convention.md` single source,
  `service/src/diagrams/` stdin-only renders, pre-check denylist, strict
  SVG sanitisation, `GET /api/reviews/:id/diagrams/:hash?theme=` endpoint;
  Mermaid removed entirely per user direction, PRD §19.4 resolved as D2).
   Prompt guidance (#16): short labels (at most two lines), `direction:`
   to suit the flow, cites on each code-mapped shape/connection,
   `myid.class: [ok|bad]` on its own line for states (never inside
   `{ … }`), never name a shape steps/layers/scenarios/boards — mirrored
   into `diagram.md`, `ask.md`,
   `go_deeper.md`, `concept_page.md`, `instructions.md` and the goldens.

## §14 Shell, install, security, storage — all met

- Service on loopback + per-install token on every HTTP and WS route —
  met (enumerated all 30 routes + WS: 401 unauth — ran; `server.ts`
  gate; WS handshake 401 — ran). Opens at `http://unvibe.localhost:4517`
  (issue #108; the `127.0.0.1` URL is the same service).
- Token never in URL after first load — met (`web/src/api/client.ts`
  moves URL token to `localStorage` + persistent `SameSite=Lax` cookie
  (`Max-Age` one year, issue #108); ui-walk).
- Host/Origin checks (DNS-rebinding, cross-site WS) — met (new
  `security/host.ts`, 403 for evil Host/Origin — ran; `host.test.ts`).
  Issue #108 accepts exactly `unvibe.localhost` more (no suffix match;
  look-alikes, trailing dot, userinfo, hex IPv6 all 403 — ran, HTTP and
  WS; the gate stays port-agnostic by decision: pinning 403s the app's
  own loads on ephemeral binds).
- MCP per-session secrets (unguessable 256-bit, scoped per review, expire
  with session/review, pin_context reader-only) — met (`mcp/registry.ts`
  + lifecycle fixes + `mcp.test.ts` “secret lifecycle” — ran). One secret
  serves many simultaneous client connections (issue #174: forks share
  the base's URL); revoking a secret closes every connection on it
  (`mcp.test.ts` "multiple clients on one secret" — ran).
- `get_code` + file routes traversal-proof — met (`checkPathInRepo`,
  `mcp.test.ts` traversal cases — ran).
- Agent permission policy read-only both adapters — met (§6).
- Storage (`~/.local/share/unvibe`, SQLite + per-review folders, worktree
  beside data dir, checkout untouched, delete removes + prunes) — met
  (empirical lifecycle on a real repo — ran; `reviews/delete.ts`).
- Nothing starts at login; idle exit (10 min, no window + no jobs) — met
  (`e2e-linux.mjs` idle-exit; empirical 8 s idle exit + stays up with
  jobs — ran). Superseded by issue #108: the service now starts at login
  (launchd/systemd, `UNVIBE_IDLE_MS=0` there so it never idle-exits);
  manual starts keep the idle exit. See "Starts at login" above.
- Install `npm install -g github:<org>/unvibe#release` (one step since
  issue #42: the release package declares no lifecycle scripts — a
  script made npm dangle the git-installed bin on the owner's Mac —
  and `unvibe setup` is the one manual step after install — token,
  handler, login unit (issue #220: no automatic setup on first start
  or after update/switch; starting without setup prints the hint; a login
  unit pointing at a removed or foreign install prints the one-line
  re-run-setup warning on `start`/`open` stderr and in `doctor` (#438)) +
  same command updates — **met**: the `#release` ref serves a
  self-contained tree (built service + web, no build step, no lifecycle
  scripts, no devDependencies), installed with **no flags** on npm 11 and
  npm 10 — ran both, tarball AND git-ref phases fully green (adapter
  bundles present, demo completes from the installed copy, readiness
  reports the user's executables, 3.3 MB tarball / ~66 MB installed on
  Linux in ~4 s; no agent platform binary downloaded — verified against
   the isolated npm cache). Agents run the user's installed `claude`/`codex`
   (readiness/doctor report path + version). Tarballs attached to GitHub
   releases install identically (verified 2026-10-11 from GitHub itself:
   `gh release download` of the then-current tag + `npm install -g` on npm
   10 and 11, doctor/start/demo/diagrams/stop green; the `-rc` release shape
   that tag used is gone — candidates now ship as `preview/main-rc`; the
   repo has since gone public — at the time it was private, so the git ref
   needed `gh auth setup-git` and the tarball needed `gh release download`).
   Installing from the default branch (source
   tree, needs devDependencies + build) is unsupported and undocumented.
- Stable default port 4517; foreign occupant diagnosed — met
  (`config.ts`, doctor port check distinguishes ours/foreign — this branch).
- Preview builds, step 1 (issues #36, #41) — implemented, not a PRD requirement:
  `mise run preview:publish [-- <branch>] [--push] [--as-is] [--all] [--prune]`
  builds local `main` merged with the branch in a throwaway detached
  worktree (no worktree needed; `--as-is` builds the branch as it stands)
  into a local orphan `preview/<slug>` ref (merge conflicts fail clearly
  with nothing published; dirty-tree refusal for in-place `--as-is`
  builds; preview-only push guard, `unvibe` provenance field in the
  generated package.json now naming both sides
  `main@<sha> + <branch>@<sha>`);
  `unvibe update --list` / `unvibe update <channel>`
  lists channels via `gh` (GITHUB_TOKEN unset) — per-ref version, source
  commit/branch and build time read without cloning
  (`.../contents/package.json?ref=…`), typed as `UpdateChannel`
  (mirrors the step-2 shared type; owned by that branch) — and installs
  `github:indigoviolet/unvibe#<channel>`. Switching keeps your database
  and backs it up first to `<dataDir>/channel-backups/<channel>/`
  (never deleted; service must be stopped; no restart logic — refusal
  points at `unvibe stop`). Same-channel updates
  compare installed vs published commits (no-op with the commit, else
  reinstall in place); `--list` flags a newer build
  on the installed row. Pre-field
  installs map to their real channel from the version (source checkouts
  stay unknown). The install is pinned to this binary's npm prefix and
  verified at its package path — a landing elsewhere fails naming the
  path and `npm prefix -g`, swapping nothing. Plain modules are exactly
  `src/update/{channels,install,data-backup}.ts`, composed for the CLI in
  `src/cli/update-flows.ts`. A newer build may upgrade the database; if an
  older build then cannot open it, copy the backup back. Only database
  files are backed up; the
  rest of the data dir is shared, and leftover review folders are inert
  (DB-driven listing, random review ids, self-healing worktrees — see
  DEVELOPMENT.md).
  Evidence: `test/preview-publish.test.ts` (12), `test/update.test.ts`
  (49), `subprocess-allowlist.test.ts` (`npm` entry), `gh-writes.test.ts`
  still green. Note: the live database file is `unvibe.db`
  (`store/paths.ts`); `DEVELOPMENT.md`'s `unvibe.sqlite` name was stale
  and is corrected there. The legacy `unvibe.sqlite*` backup was removed
  under #137 — only `unvibe.db*` is backed up and restored.
- npx try-out (issue #277) — implemented, not a PRD requirement: running
  from an npx cache (`/_npx/` in the resolved script path) supports
  `doctor`/`start`/`stop`, while `setup` and `update <channel>` (CLI and
  the in-app switcher, which answers 409) refuse with the global-install
  pointer instead of baking ephemeral paths or npm-installing into the
  wrong prefix. `update --list` still works. Doctor reports no new
  check (it has no install-kind check). Evidence:
  `test/npx-guards.test.ts` (7: detection, setup/update refusal + normal
  layout paths, in-app 409 with the fake updater); `update.test.ts`,
  `update-routes.test.ts`, `setup-status.test.ts` still green.

### §14.1 Endpoints — all met (ran)

`GET/POST /api/repos` ✓, `DELETE /api/repos/:id` ✓ (new, #27: forgets the
row; deletes the clone directory for managed repos only, guarded to
`<dataDir>/repos`; #428: removes the repo's reviews first, refused only while one
is being submitted), `GET /api/repos/:id/removal` ✓ (#428), `GET /api/repos/:id/changes` ✓,
`POST /api/reviews` ✓, `GET /api/reviews/:id` (+`?version=n`) ✓,
`POST …/refresh` ✓, `POST …/update` ✓, `POST …/actions` ✓,
`PATCH …/hunks/:hash` ✓, `POST …/hunks/:hash/summarize` ✓,
`PATCH /api/reviews/:id/comments/:id` (+POST/DELETE/replies) ✓,
`PUT /api/reviews/:id/description` ✓, `POST …/submit` (+preview,
pr-comments) ✓, `GET/PUT /api/settings` ✓, `GET /api/models` ✓,
`GET /api/prompts` ✓, `GET /api/jobs` (+:id, :id/output, :id/reply,
cancel, priority) ✓, `WS /api/events` ✓. Extras (all token-gated):
`GET/DELETE /api/reviews`, `POST …/resume`, `GET /api/readiness`,
`GET /api/viewer`, contributions routes. No stubs remain except the
no-queue/no-ctx 501 fallbacks, which never trigger in production wiring.

## §15 GitHub/git — all met (audit-10)

- PR lists (`gh pr list --author @me` / `--search
  "review-requested:@me" + "user-review-requested:@me"`, one call per
  list) — met (`repos/changes.ts`, start page).
- `gh pr view --json …` metadata/description/files — met (`ingest/source.ts`).
- `git diff merge-base...head` locally (not `gh pr diff`) — met
  (`versions/refresh.ts:240`; 300-file ingest ran).
- Existing threads (`gh api …/pulls/…/comments`) — met
  (`submit/existing.ts`, `submit-m6.test.ts` read-only fetch).
- One-review submit (`gh api …/reviews event=COMMENT`) + `gh pr edit
  --body-file` — met (`submit/submit.ts:232`, exact-payload test).
- `git worktree add <managed-path> <head>` — met (`ingest/source.ts:198`).
- Content-hash rebase comparison — met (`versions/compare.ts`).
- Description round-trip (unedited paragraphs byte-identical) — met
  (`submit/description.ts` + goldens).
- `GITHUB_TOKEN` unset for all `gh` — met (`exec/gh.ts:12`,
  `gh-writes.test.ts`, doctor/readiness share the wrapper). Under full
  access (issue #160) agents' own `gh` runs as the user via the keyring:
  adapter subprocesses inherit a scrubbed environment with
  `GITHUB_TOKEN`/`GH_TOKEN` removed (`scrubAdapterEnv`), and Unvibe's own
  `gh` calls above are unchanged. Managed-clone
  refresh (#27) is `git fetch origin` on managed checkouts only, before
  changes listings and review ingest/refresh (best effort, 30 s freshness +
  in-flight sharing; failures degrade to stale data with a `fetchError`
  note). User checkouts are never fetched implicitly.
- Live GitHub submit — met (audit-10, ran 2026-10-11):
  `mise run test:live:submit` green against sandbox draft PR
  `indigoviolet/lvu#2` (fresh temp clone, never `~/dev/lvu`, never merged,
  no other PRs/issues touched). Posted one review (`commentCount: 2`,
  inline + general) + description edit (`descriptionUpdated: true`,
  review URL `…/pull/2#pullrequestreview-5482002501`); PR still OPEN draft
  unmerged afterwards. Repeat-run verification fixed to `>=1` matching
  review (the sandbox PR accumulates reviews by design;
  `scripts/live-submit.mjs`). Guard still green: `gh-writes.test.ts`
  (only `src/submit/**` + `routes/submit.ts` write).

## §16 Non-functional — all met (measured 2026-10-10, Linux)

- Time to first card <~90 s (urllib3#5020 class): **3.8 s (Claude) /
  23.8 s (Codex)** live (`docs/live-pipeline-results.md`); replay demo
  fills 17 cards in ~15 s wall (ran).
- Interactive latency ~5 s warm-base: reader streams immediately
  (`firstCardAt`, WS text events in first 10 s — live doc); replay ask
  answers in <5 s (restart script observed).
- Cache-hit rate measured + shown (target: mostly cache reads):
  per-job + totals on the Debug page as the read share
  `cachedRead/(input+cachedRead+cachedWrite)` with writes listed separately
  (#125; earlier **0.947 (Claude) / 0.834 (Codex)** numbers used the old
  read+write formula and are not comparable).
- Restart loses no user data; sessions reopen/rebuild: restart script
  (SIGKILL mid-reader, mid-ask) all green; jobs interrupted-visible +
  resumable; reply falls back to fresh fork.
  A base rebuilt after a restart keeps the MCP secret it was started
  with (#68: `getBase` reported it as not fresh and the caller revoked
  it, so forks ran without the review tools); a restored base is never
  rebuilt from its persisted MCP URL (`sessions.test.ts`,
  `review-base-sessions.test.ts` restart case).
- Privacy: loopback-only enforced at three layers (browser CSP + suite
  network tripwires + static guards + subprocess allowlist —
  `network-*.test.ts`, `subprocess-allowlist.test.ts`, all in `check`).
  Issue #160 adds the enforced-vs-instructed split: lock-down agents
  cannot run commands, `gh`, or the network (enforced); full-access
  agents can (prompt-instructed only), with the scrubbed adapter env,
  post-job checkout reset, and tool records as the remaining enforcement.
  What an unrestricted agent can still reach (keyring `gh` login, SSH
  keys, the data directory) is stated in PRD §6.1 and
  `docs/acp-runner.md`, not prevented.
  Dev-only exception (issue #29): with a Sentry DSN in the env the service
  and the Vite dev server report errors to Sentry. Releases carry neither
  SDK nor DSN (`sentry.test.ts`, dist scan in `network-guards.test.ts`).
- Snapshot size: 300-file ingest 0.15 s; `GET` 20 ms @ 433 KB;
  +361 B/annotation (200 annotations measured); jobs lists omit prompt
  snapshots (per-job fetch) — `GET` stays reasonable after hundreds of
  annotations and jobs (this branch).
- Debug Output (issue #207): every job keeps per-turn records
  (`Job.turnRecords`: prompt, streamed output, tool calls with truncated
  results, derived + raw usage verbatim) in every state, not only
  failures. Capped per turn (prompt/output 20k chars, tool arguments
  and results 2k, marker names the original length). Job lists and WS
  events omit them; `GET /api/jobs/:id/output` serves them per job and
  the Debug page shows a collapsible turn list (the job's single view:
  the old separate Prompt button/view and `GET /api/jobs/:id/prompt`
  are removed, since each turn already shows its prompt). Tool calls
  are never an unbounded block: the job row shows a `Tools: N` count
  that expands to one line per call, and inside the turn view each
  call is one line (name, truncated argument summary, time) expandable
  to the full arguments and result, in a bounded scrolling list.
  Fake/replay runners
  emit the same tool and raw-usage shapes as ACP
  (`job-turn-records-207.test.ts`, J14 journey, visual tour
  `debug-output` scene). Derived counts are each turn's own (#209:
  the runner's extra Claude delta, which turned per-turn payloads
  into a per-component maximum and charged the shared warm turn's
  cache write to every fresh small job, is gone; raw payloads stay
  verbatim). Streamed tool arguments land on the record too: adapters
  send `{}` first and the real arguments on intermediate updates, so
  the runner keeps the latest per call and the job backfills from the
  end event (found in the #211 investigation).

## §17 Milestones — all met

- M0 ACP spike — met (the `spike/acp` branch (`docs/m0-acp-spike.md`): fork + cache + trailing
  JSON on both adapters, 12/12 and 11/12).
- M1 service/ingest/diff — met (start page, ingest, full §4.13 except
  agent summaries… summaries now exist too; token service, installable
  app, helper, idle exit — `e2e-linux.mjs` green).
- M2 reader/guide — met (reader/base/critic live or replayed; checked
  citations + hover; findings pages; concept pages on open; hunk summaries +
  reasons; live: 0 unverified, no hide violations).
- M3 interaction — met (explain/ask/note everywhere; depth/examples/
  diagrams/undo; expansions→links; open-as-page; read; contents; log +
  change lists + contributions + per-review shared-context debug page,
  issue #32).
- M4 comments/submit — met (threads ×3, Submit tab + server box draft,
  suggested comments, author-gated description edit, one-review submit).
- M5 versions — met (refresh mapping, the #427 timeline menu,
  hash-preserved hunk state, explain-since-X pass, rebase-no-change
  test (a)).
- M6 second opinion + settings — met (blind/check, models/prompt-
  templates/limits settings page; jobs + expanded prompts + usage on the
  per-review debug page, issue #32; isolation e2e on the real prompt).

## §18 Tests — all met

- Unit (diff/hash, IDs/validation, anchor remap incl. rebase/amend
  fixtures, log/change-list filtering, prompt goldens) — met
  (`check`: shared 45, service 379+, web 111).
- Integration with fake replay runner — met (`FakeAgentRunner`,
  `ReplayAgentRunner`, pipeline/actions/versions suites).
- Live evaluation (urllib3#5020 + scratch repos; citation validity,
  finding precision, cache-hit) — met (`docs/live-pipeline-results.md`,
  `test:live:*` scripts; live suites excluded from `check` by design).
- UI behaviour vs §4 + prototype — met (61 Playwright specs incl.
  prototype-referenced cases + network-privacy).

## Intentional deviations from the PRD (confirm)

1. Install is `npm install -g github:<org>/unvibe#release` (PRD §14 says
   `npm install -g github:<org>/unvibe`, no ref). **Deviation, stated
   plainly:** the default branch is the source tree, not an installable
   package — it needs devDependencies + a build, and npm's git-URL handling
   for packages with a `prepare` script is broken upstream on npm 10/11
   (dangling symlinks; ENOTEMPTY preparation races on non-trivial trees).
   The `#release` ref serves a self-contained tree that installs with no
   flags; updating is the same command. Release tarballs (attached per tag)
   install identically.
2. Fold-all is client-fan-out per-hunk `summarize` (no batch endpoint) —
   recorded in `docs/pipeline.md`; same observable behaviour.
3. Suggested-comment links are app-built `comment-link` blocks, not
   agent-written inline text — `docs/reply-format.md` §7b.
4. `UNVIBE_AGENT` (`replay`/`none`/ACP) runner selection — test/demo seam
   with no PRD counterpart; production default is ACP. Since #188 the real
   fall-through (unset or mistyped value, or direct `AcpAgentRunner`
   construction with no fake transport) throws unless
   `UNVIBE_ALLOW_LIVE_AGENT=1`, which only `serve()` and the
   `test:live:*` tasks set; the readiness route never calls the factory.
   Real-service journeys J1–J7 live in `packages/web/e2e/journeys/` under
   `mise run journeys` (with the visual tour, J8).
5. Queued jobs come back *interrupted* after restart, not orphaned
   (this branch): nothing rebinds runs, and orphans blocked resume via
   dedupe. Retry paths are `resumeReview` + action rebuilds.
6. MCP secrets for live reviews persist until review delete / base-unused
   cleanup / process exit (fork sessions stay open for follow-up turns);
   all cross-review access is structurally impossible (review-scoped
   registry).
7. Package names carry the `@agentclientprotocol/` scope (PRD §6 names
   were slightly off) — the `spike/acp` branch (`docs/m0-acp-spike.md`) table.
8. Trailing fenced JSON block for structured output (PRD §19.3 resolved
   for it: 20/20 live parses) — the `spike/acp` branch (`docs/m0-acp-spike.md`).
9. Diagrams are D2 with `link:` citations (PRD §19.4 resolved as D2;
   Mermaid removed entirely at the user's direction — no compat path, no
   stored data to preserve). Honest tension with the PRD's "nothing extra
   to install": D2 needs a user-installed `d2` binary (≥ 0.9.0, the only
   version the reliability run vouches for). This is a user decision
   recorded in `docs/d2-diagrams.md`: reviews work fully without
   it (diagrams show source with a Settings → Environment note), and the
   demo ships pre-rendered SVGs so it needs nothing.
10. Acronym: second-opinion `workspace-write` (not `read-only`) for Codex
    (`read-only` refuses MCP calls) — `docs/acp-runner.md` quirks 6–7.
11. Managed clones (#27): the PRD assumes reviews open on existing local
    checkouts (§4.2 "finds local checkouts", §14 storage). Unvibe now also
    clones repos itself (`gh repo clone -- --filter=blob:none` into
    `<dataDir>/repos/<owner>/<name>`, migration 005 `repos.managed`) and
    keeps those checkouts fresh with `git fetch`; reviews of a managed
    clone work exactly like reviews of a user checkout (a worktree per
    review, no separate ingest path). The user never edits the managed
    checkout, so fetching is safe; removing the repo deletes the clone
    (managed only), and only while it has no reviews.
12. Huge-PR prompt tiers (#107) and the top-N hunk cap (#376): PRD §9.1
    says L1 carries "the full handwritten diff" with only the 40k-token
    header fallback, and §11 step 5 caps the hunk pass at N summaries per
    review version (the `hunkSummaryLimit` setting, default 50), picked
    source first — never generated, never hidden. Past the inline budget
    L1 degrades further (no-uninteresting-hunks → files-only →
    counts-only, hard-capped at 80k tokens), and past N hunks the rest
    summarise on demand (per-hunk Summarize, Summarize more). Under the
    budgets every prompt is byte-identical to the PRD shape; only
    oversized reviews see the degraded tiers.

## Open list

### Full access opt-in (branch `feat/160-full-access-opt-in`, issue #160)

Global setting, off by default, with a stored warning acknowledgement;
two prompt variants; user-facing work unrestricted when on (Claude: full
tool set + allow-all handler; Codex: `agent-full-access` mode), while
automatic background small-model jobs (hunk pass, summarize,
consolidate) always stay locked down; posture on sessions, base keys
and jobs; follow-ups never continue a session from the other mode
(close + fresh fork with transcript, both directions); tool records +
checkout verify-and-reset on the Debug page; markers on the review bar
+ Debug page; enforced-vs-instructed lists in PRD §6.1,
`docs/acp-runner.md`, and the AGENTS.md submit-rule note. REPORT, not
decided: whether the setting stays global only or can also be chosen
per review or per repository (built global only; the natural use is "on
for my team's repositories, off for strangers' PRs"). Open: prompt
wording is measured by live checks, not proven; #124 (Codex forks
without review tools) stays open; sandbox work (#104) lands under this
when it exists; #169's plotline-assign must join `BACKGROUND_JOB_KINDS`
when it lands.

### Preview builds, step 2: version picker (branch `feat/version-picker`, issue #36)

In-app switching between `release` and `preview/*` builds (the `release-rc`
channel is removed; candidates go out as `preview/main-rc`),
merged with step 1: one shared switch core (`update/switch.ts`) serves
the `unvibe update` CLI and the in-app `RealUpdater` (step-1 flow logic
moved, CLI keeps its output; step-1's 49 `update.test.ts` tests pass
unchanged via wrappers). One `UpdateChannel` type (shared); build
identity from the installed package.json (`readInstalledBuild`, no
second stamp); `dist/update-helper.js` shipped in the release tree and
asserted by `global-install-check` + a metafile containment test (node
builtins only). Contract first in `packages/shared/src/api.ts`
(`UpdateChannel`, `UpdateBuildInfo` on health + status,
channels/switch/status shapes, `unchanged`). `GET /api/update/status`
 always works; channels + switch are gated off by default
 (`versionPickerEnabled`) with 404, refused with 409 while a submit is in
 flight / a switch is pending / not running from an installed build —
 and with a structured 409 (`code: "jobs-running"` + count + blocking
 jobs) while jobs run unless forced (`force: true` skips only that
 refusal; the shutdown path stops the jobs and the outcome names the
 interrupted count) — and sit behind the same token + loopback
 Host/Origin gates as every other route. `from` is the locally installed channel
 (never "unknown"); same channel + same commit is 200 `unchanged`, a
moved commit reinstalls with an Update action on the current row (from
=== to; rollback is one reinstall + health, then `failed`
with the recovery command — never loops). Switch = commit + detached
self-contained helper (copied to the data dir so the npm swap cannot
pull it) + restart on the same port; the helper stops its own previous
generation (verified exited, lock released) before the rollback install
and waits for the install target / rollback source versions
respectively; the outcome (`ok` / `rolled-back` / `failed` + reason +
 log path, `failed` carries the `npm install -g ...#release` recovery) is
 surfaced by status. Shutdown is bounded and ordered (issue #30, fixed
 on this branch: abort jobs → dispose agents → close MCP sessions +
 WebSocket clients → force-close leftover sockets + close HTTP → DB last;
 4 s per step, 10 s deadline, then the process exits — the old hook order
 closed the DB first and `app.close()` hung on deaf sockets/MCP streams
 while agents were disposed last, failing real switches with `did not
 exit within 30000ms`; the stuck-service outcome now names `unvibe stop`
 + retry as the recovery). Web: Settings → Version (enable checkbox above the card, current
 version on top, one aligned row per version under a Versions/Refresh
 header sorted newest build first, with in-row confirm switch, restart wait with reload, rollback
 reason, update-available, installed-only notice, unchanged note, last
 switch outcome under a separator) plus a quiet preview pill in the
 review/Settings/Start headers; the mock API covers the whole flow
 incl. simulated switch + rollback.
 Evidence: `test/update-helper.test.ts` (success, install/unhealthy
 rollback, failed rollback, stuck service, generation stop order,
 expected-version waits, stale-sample guard),
 `test/update-updater.test.ts` (fake semantics + injection, real backend
 selection/rejection, state files, build identity, lease check),
  `test/update-routes.test.ts` (gate, structured jobs/lease/pending/
  installed refusals, force path + non-bypass, same-channel
  unchanged/update, auth/host, commit path with entry-path
  identification), `test/update-helper-bundle.test.ts`
 (metafile containment), `versionFormat.test.ts` (+ newer-available),
 `journeys/j5-settings-versions.spec.ts` (failed-switch rollback, 409
 refusal, no-drafts warn line, inline-confirm cancel). Real-install drill (no pushes): two local preview trees via
 `release.mjs` into a bare repo (HEAD set — npm dereferences it), install
  A into a temp prefix, run it, switch to B through the real helper +
  real npm (health flipped, live DB carried over, slot `preview-drill-a` written),
  then a lying channels file forced a real-npm rollback to A
  (rolled-back + reason, pre-switch backup restored, lock held by the final generation). Privacy
 (§16) unchanged: the service itself still contacts nothing but loopback;
 listing shells out through `gh` under the user's login (opt-in gate,
 concurrent per-ref fetch); the new static-guard entries are the
 helper's loopback health probe, the `npm` literal, and the bundle shape.
  Open: helper restart on macOS still needs the human pass in
  `docs/macos-testing.md` (see #6).

### Fixed on this branch: version switch with mise-managed Node (issue #170)

  mise wraps each Node version's `npm` so a global install runs
  `mise reshim` afterwards (a bare `mise` call). The updater ran that npm
  with a PATH missing `mise`, so old wrappers exited 127 after the install
  had finished, and the switch rolled back into the same failure with the
  app left stopped. npm now runs with the login-shell-merged PATH (same
  merge as for agents) on both the CLI (`unvibe update`) and in-app paths;
  the switch route snapshots the service's repaired PATH into the helper
  args and the detached helper restores it before running npm (covers
  login-started instances, whose units deliberately carry no PATH). A
  nonzero npm exit with the target build verifiably in place (channel
  changed, or the published commit now reported) continues with a plain
  note instead of rolling back; a genuine failure names the mise wrapper
  cause plus the terminal recovery (`unvibe update <ref>`, then
  `unvibe start`). No reshim-skipping variable is set, so shims stay
  fresh. Evidence: `test/update-mise-path.test.ts` (fake wrapper-shaped
  npm through the real runner with/without `mise` on PATH, repaired-PATH
  threading, landed/failed/same-channel classification, non-mise failures
  unchanged) plus the `update-routes` helper-args PATH assertion. Open:
  macOS + real mise still needs the human pass (owner's machine).

### Fixed on this branch: managed clones (#27, complete)

- Service + contract + stubbed tests are green (`shared/test/repos.test.ts`,
  `service/test/repos-url.test.ts` + `repos-review-fixes.test.ts`): add-by-URL,
  blobless clone, fetch-before-list/ingest/refresh (15 s bound, prompt-free),
  guarded remove.
- Web wiring is done: Settings → Repositories has the add-by-URL row (shared
  client-side validation, named busy state, toasts), managed marks, and
  per-kind remove confirms; the start page offers to clone on pasted PR URLs
  for unknown repos and shows `fetchError` once. Covered by mock-mode
  Playwright specs (mock `start.spec.ts`) plus real-service coverage in
  `journeys/j11-settings-combos.spec.ts` for invalid input and
  path-checkout remove.

### User-facing copy (#45, branch `fix/45-user-facing-copy`, applied)

The numbered change list (365 entries: web 1–219, CLI/service 220–365)
is applied as written, one commit per area in list order, then the four
flagged renames as four own commits (Settings tab Repositories → Repos;
Version rows are channels with Installed replacing Current version;
environment check names are Main/Small/Second-opinion model; Reload
environment + Limits tab + plain Limits labels), then the copy guard.
Skipped entries (with reasons) and the commit hashes are in the
implementer's report on the issue; glossary item 5 ("Guided review"
default title) was deliberately not done pending the owner's decision —
decided 2026-10-12 and renamed to "Guide" under #102 (no data migration:
stored "Guided review" still counts as the default; removed under #137 —
only "Guide" counts, stored "Guided review" now reads as a real title).
Small companion code changes the list calls for: shared stage→label map
(`web/src/guide/stageLabels.ts`, used by the start page and the guide
empty state, with `stageLabels.test.ts`); one `NO_AGENT_COPY` constant;
`friendlyError` where raw transport strings were printed (D2Diagram,
GuideThreads, SubmitPanel conflict/error states); label-based limit
error matching (`LimitsSection.tsx`); exported `ROLE_LABEL` for the
readiness fallback label; dispatcher 501 match follows the new text;
`UPDATE_USAGE` reuses `DB_RULE`; the Doctor pointer prints once after
the list (`formatDoctor`). Behaviour-neutral: `SubmitPanel.tsx` still
detects the conflict with `/head moved|refresh/`, the web still matches
`/no agent configured/`, the dispatcher still maps unknown-review (404),
shape (400) and 501 texts to statuses. Guard:
`web/src/copy-guard.test.ts` (TypeScript compiler API over literals,
template text and JSX text/attributes; scope, patterns and allowlist
format as proposed) passes with 3 allowlist entries (Icon.tsx SVG path
data; client.ts `/contributions` route paths; store.ts `snapshot` event
discriminator) and includes the second jargon list. PRD.md (§4.3 page
kind, §4.14 tab name, §14 token/link-handler wording) and
`prototype.html` (For-PR empty state) updated where they quoted a
changed string. Evidence: `mise run check` green (service 651, shared
105, web 234 unit tests), `mise run --force build` + `mise run test:e2e`
green; `unvibe --help` output in the issue report.
Open: the four flagged renames await owner confirmation (each reverts
independently); non-copy findings from the list are fixed separately —
see "Non-copy findings (#86)" below.

### Switching reviews in one tab (#70)

The web review store is global. Opening a second review in the same tab
used to keep the first review's guide whenever the second had a lower
`rev` (the stale-fetch guard compared revs across reviews). The guard
now applies within one review only, and `ReviewRoute` clears the store
when its review changes or it unmounts — met (`web/src/state/store.ts`,
`store.test.ts` “switching reviews”). The route clear has no test of its
own. A refetch of the previous review that resolves after the switch can
still land in the store; not seen, not guarded.

### Block anchors are card-scoped (#78)

Block ids restart at `b1` in every card, and a selection used to be
anchored on the bare block id, so an Explain or comment on one card also
rendered under the same-numbered block of other cards, and the service
read the host text from the first card with that id. Selections now send
`<card>#<block>` (expansions use their annotation id as the card), the
service looks a qualified id up in that card only and stores block
anchors qualified (`interaction/l4.ts: findBlock`, `comments/threads.ts:
buildAnchor`), and highlight marks search only the named card — met
(`comments-m6.test.ts`, `anchor.test.ts`, `SelectionToolbar.test.tsx`;
`test:e2e` 150 passed). Anchors stored bare before the fix still match
every card; no migration.

### Expansion diagrams render on demand (#71) + inline repair (#130)

Inline `d2` blocks in Explain expansions (and go-deeper results, which
land as ordinary cards) used to 404 on `GET
/api/reviews/:id/diagrams/:hash`, which only searched page cards — so
they never rendered. The route now looks every live `Block[]` list up
through one shared walker (`shared/src/content/blocks.ts`: page cards,
card/expansion second-opinion reasoning, expansion bodies, asides at any
depth; undo stacks and thread HTML deliberately excluded) — met
(`diagrams.test.ts` fake-Explain cases: top-level, aside-nested,
invalid; `shared/test/blocks.test.ts` one case per container;
`ExpansionDiagram.test.tsx` pins light + dark rendering with no
component change). Since #130, Explain expansions, go-deeper results,
concept pages and aside-nested diagrams additionally run the same
finalize + one repair turn as Add-diagram blocks
   (`diagram-finalize.ts`; go-deeper/concept repair runs on the fill's own
   session, nested repairs splice into the failed slots keeping stored
   ids), so a bad inline diagram is repaired before it reaches the reader;
   an unrepairable one resolves to 409 `error` with the source shown and a
   plain note + retry, never 404/500, and never breaks its card. Since
   #145 the same path covers diagrams written inline in guide (reader)
   cards and diagrams in second-opinion reasoning (repair on the
   second-opinion session/model, shared log untouched — isolation holds;
   `second-opinion.test.ts` reasoning-diagram cases).
   Open: ask thread replies still show the raw D2 source (`<pre
   class="d2">`, no fetch). Serving them through the same endpoint would
   need thread replies stored as blocks (a storage change) or parsing the
   HTML back (fragile); left as static source text with working citations
   (with #136).

### Immediate action feedback (#46, complete)

Every agent-starting control reacts on click, before the request
returns: one client-side in-flight entry per target (zustand store,
`web/src/state/store.ts` + `web/src/guide/inflight.ts`), set
synchronously in the click handler through `performAction`
(`web/src/guide/actions.ts`), handed to the snapshot job once the
response attaches a `jobId`, cleared when the job settles, the request
throws, or the answer needs no job (`accepted: false`, `reused`, no
`jobId`; `deduplicated` follows the existing job). Entries survive
snapshot resyncs, adopt jobs created after the snapshot was fetched
(WS `job` upsert), reconcile at attach time when the fill beat the
response, ignore stale generations (seq guard), and lapse via a 120 s
TTL that applies only with no live job attached — a queued/running/
backing-off job holds its entry indefinitely. The old
revision-polling loop is replaced by a store-driven settle wait plus a
quiescence window keeping the "Nothing more to add" toast without false
positives (the done event can precede the revision-bumping patch).
Covered kinds (verified against `pipeline/actions/`): depth, examples,
diagram, generate, followup, explain, ask, reply, retry, second_opinion,
concept, and the update pass. Local-only kinds (read, collapse,
note, promote, close, delete, undo) need nothing.
UI: the clicked control shows dots with `aria-busy` and conflicting
controls go disabled; rewrites (depth/examples/diagram) get an accent
left border plus a pale wash with the text readable (the wash is what
sets expansions apart from their resting accent border, statically too);
new content gets a placeholder where it lands (pending card, explain
slot, one dashed answer-shaped placeholder per follow-up, verdict spot,
concept stub, thread). All processing states carry short fixed
labels — no streamed agent text, thinking text, or `job.progress`
anywhere in guide/comments (the debug Jobs view still shows progress as
diagnostics). Mock mode reports real running→done snapshot jobs for
every agent action so the same handover runs. Service jobs now carry
`cardId` on the job itself (queue + persisted JSON column + recovery;
#62 closed here), so a reload mid-rewrite matches the live job.
 Evidence: `state/inflight.test.ts` (lifecycle incl. live-job TTL hold),
 `guide/inflight.test.ts` (labels/keys/busy/answer detection),
 `guide/actions.test.ts` (funnel incl. stale-response guard and insert
 ordering), `service/test/jobs.test.ts` (card scope incl. persistence),
 `CardView.test.tsx` (incl. reload-mid-rewrite) + `ThreadView.test.tsx` +
 `GuideThreads.test.tsx` (component immediacy), instant working states
 and never-streamed labels in `journeys/j2-explain-ask.spec.ts`, updated `ask-service.spec.ts` (streams never render), full
 `test:e2e` green incl. the depth-principle + journey service specs
 (which caught and verify the job-upsert handover fix). Screenshots in
 the issue report (before/after for depth, examples, generate,
 follow-up, explain; replay fills run sub-second, captured via CDP
 bursts).
  Fixed under #117: `annotationId` is carried through the jobs-store JSON
  column like `cardId` (#136 slice 2 renamed the old `threadId`). Hunk summarize busy never clears on success (#63,
 adjacent, untracked here).

### Progress signs (#98, branch `feat/98-progress-signs`)

 Still dots vs level dots: the owner's still dots were the working
 indicator's `.dots` — its `blink` (opacity .25↔1 over 1 s) runs in both
 themes but reads as static at 5px. The depth stepper's `.pips` are a
 static level display by design and stay unanimated. One shared
 `dot-pulse` keyframe now bounces each dot up 2.5px and flashes it in
 turn (staggered .15 s), so every working state animates: cards,
 expansions, threads, hunk summaries, placeholders, diagram/composer
 indicators, and the two loading states that had no dots at all (review
 opening step, guide building). Under `prefers-reduced-motion` the dots
 are static but solid accent — still distinct from resting text.
 Running / queued job count: the review bar's right corner (after
 Submit, so appearing never shifts the title or the buttons; no overflow
 at 800px) shows `running · queued` (e.g. `1 · 2`) while any of the
 review's jobs is live — `running` counts `running` jobs, `queued`
 counts `queued` + `backing-off` (both wait: for a slot, for a retry);
 terminal states count for neither — linking to the review's Debug jobs
  list. While anything runs (issue #144) a highlight travels around the
  pill's border with the inside calm — a masked conic gradient on a
  pseudo-element, so the box never moves, resizes or shifts its neighbours;
  queued-only is quiet; nothing renders when idle or while the review is
  still opening/failed (the open is ingest state, never a snapshot job).
  Plain link text, no live region. Under `prefers-reduced-motion` the dots
  take turns fading in place (no rise) and the pill's highlight fades in
  place (no rotation); the rewriting border keeps its colour-only pulse;
  the depth stepper's pips never animate in either mode. CSS only, no new
  dependency, no CSP change.
  Evidence: `shared/test/job-counts.test.ts` (mapping across all six states),
  `shell/ReviewBar.test.tsx` (present with numbers/name/target, quiet
  queued-only, hidden idle, hidden while opening), the count link in
  `journeys/j247-running-agreement.spec.ts` (live pipeline: bar shows
  the count linking to Debug, hidden once drained).
  Issue #463: the start-page row renders the same chip (shared `Jcount`,
  same class/link/aria-label) next to the hunks line while a guide runs —
  both count from the same job queue, the row patching live over the
  global `job-counts` channel with no reload; nothing renders at 0 · 0
  and "Guide didn't finish" is kept. Evidence:
  `web/src/start/StartPage.jobchip.test.tsx` (row chip states),
  `service/test/job-counts-463.test.ts` (counts events on change only),
  `journeys/j463-row-chip.spec.ts` (row chip matches the bar live and
  clears at done, no reload).
  transform via emulation), `copy-guard` green. Screenshots
  `docs/screenshots/98-*` and `docs/screenshots/144-*` (both pill options
  tried; the travelling border picked over the stronger gradient: visible
  without flooding the pill or hurting the numbers' contrast).
  Full gates not yet run.

### Reload blank page, part 1: error boundaries (#101, complete)

 Any render/commit exception used to unmount the whole tree (no boundary
 anywhere in `web/src`), leaving a white page. One reusable `ErrorBoundary`
 (`web/src/components/ErrorBoundary.tsx`, renders no wrapper element so
 prototype.css child selectors keep matching) now sits at five levels:
 shell (around the route tree in `App.tsx`, catches non-review routes too,
 resets on navigation), guide page (around `PageView`, resets on
 review/page change), each card (around `CardView` in `PageView`,
 resets on review/card/revision change), source pane (around the tab body
 in `SourcePane`, resets on review/tab change), and each diff file
 section (around `FileSection` in `DiffView`, resets on review/file
 change). A boundary around each diff file section fits the card pattern
 cheaply, so it is in. `AppShell`, `CardView`, `D2Diagram` and
 `DiagramView` are untouched (zero lines): every boundary wraps from the
 outside. Fallbacks say something went wrong in plain style with no raw
 stack (shell: full-page notice plus Reload; the rest: inline card-,
 pane-, file- or guide-sized notices with Retry that re-renders the part
 without reloading). Caught errors go through the existing dev-only web
 reporting path (`reportWebError` in `web/src/sentry.ts`, same
 DSN-guarded dynamic import as `initSentry`, so the SDK still never
 enters the built bundle) with the catching boundary named, plus
 `console.error` locally. New strings (`Something went wrong`,
 `Couldn't show this page/card/guide/source pane/file: something went
 wrong`, `Reload`, `Retry`) pass the copy guard and follow the #45
 failure pattern and button rule.
 Evidence: `ErrorBoundary.test.tsx` (10: isolation, report-once with
 boundary name, local log, reset on identity change, Retry, shell
 fallback + Reload, route reset, reporter no-op), `PageView.test.tsx` (a
 real `CardView` throw leaves sibling cards rendered),
 `GuidePage.test.tsx` (page throw + reset on review change),
 `SourcePane.test.tsx` (diff throw leaves the tab bar),
 `DiffBoundary.test.tsx` (file throw leaves the other file); `mise run
 check` + `build` + `test:e2e` (158) green with a fresh `dist/`
 carrying no `sentry` reference (network guard re-run green).
 Open: part 2, the `removeChild` crash itself — the boundaries above
 stand on their own until it reproduces.

### Reload blank page, part 2: the crash (#101, complete)

 Reproduced before fixing, twice, with the exact reported string
 (`NotFoundError: Failed to execute 'removeChild' on 'Node': The node to
 be removed is not a child of this node`):
 - `web/src/source/diff/DiffAnchorCrash.test.tsx` (jsdom, real
   `FileSection` + real `useDiffExpansionBindings` pass): mark an
   expansion quote in a diff cell, then land the plain → token-span
   highlight upgrade — throws, with or without a second marking pass in
   between (the pass's own leading `normalize()` already merges the
   cell's React-tracked text nodes away).
 - `web/e2e/reload-anchored-review.spec.ts` (mock mode, real browser):
   hold the Shiki chunk requests (service worker blocked so routing can
   hold them), Explain a diff selection so its quote is marked, release
   the upgrade onto the marked cells — the page errors with the reported
   string. Pre-part-1 this blanked the page; the run visibly shows part
   1 containing it (page stays up, the marked file shows its fallback).
 Cause: anchor marks wrapped text nodes React rendered (diff `td.c`
 cells were React children). Rule adopted, per the issue's options, and
 applied to every site of the pattern (short form in `anchor.ts`):
 mutate only inside a container React treats as opaque
 (`dangerouslySetInnerHTML`, never mixed with React children).
 Changes: diff cells render their content as an HTML string
 (`highlight/codeHtml.ts`: escaped text, same `shk-*` classes, plain
 runs spanless — `FileSection.tsx`); guide code blocks render their
 text as an HTML string too (`BlockView.tsx`, both code paths);
 description expansions mark only the opaque paragraph body, never the
 mixed segment div (`DescriptionExpansions.tsx`); the dead
 `pruneMarkers` (`GuideThreads.tsx`) is deleted — since #72 the bubble
 lists only unquoted threads so it can never match, and removing
 React-rendered marker nodes is exactly the crash pattern.
 Provably safe, unchanged: `D2Diagram` (keyed host states, owns its
 div), description "Restated →" appends (inside opaque bodies), thread
 marks in guide prose/list/table/description bodies (all opaque),
 description markers (filtered at render through React state).
 The diff-file fallback keeps `id="F-<fileKey>"` so deep links still
 land (found by the e2e probe).
 Evidence: both repro suites fail without the `FileSection` change
 (unit pair re-run against the reverted file; e2e run pre-fix) and pass
 with it; `mise run check` + `build` + `test:e2e` (159) green, network
 guard re-run green on the fresh `dist/`. Nothing in this part touches
 `AppShell`, `CardView`, `D2Diagram` or `DiagramView` either.

### Non-copy findings (#86, branch `fix/86-non-copy-findings`)

One commit per finding. Structural first: thrown route exceptions now
answer the app's `{ error }` body with the right status (stack logged
server-side, never sent; `route-errors.test.ts`); then a machine error
`code` (`shared/src/api.ts`: not-found, invalid-request, no-agent,
head-moved, not-implemented) set by the service (central
`service/src/errors.ts` mapping, `NoAgentError`, submit 409
`code: "head-moved"`, the route error handler) and read code-first by
the web with text fallback (`parseApiError`/`apiErrorCode` in
`web/src/api/client.ts`; `error-codes.test.ts`, `apiError.test.ts`).
Statuses and messages are unchanged. Small fixes: 401s throw
status-prefixed so `friendlyError`'s 401 branch runs; Limits errors
show the field label, not the key; correction "cites:" shows resolved
file:line labels; hunk citations are labelled by file/lines, not hash;
the guide error state retries via `POST …/resume` (new `api.resume` +
mock); help documents the no-command foreground start; the unset
second-opinion copy names the enforced rule (a different model from
main — PRD §4.10 agrees, so the copy was wrong, not the rule);
own-avatar reads "You" like the name beside it. Verified already fixed
(no change): raw transport strings, SubmitPanel location duplication,
D2 double fallback, `concept`/`concepts` label, no-agent toast
wording, "Source .py" chip (still stale inside the `ui/31…` branch's
own CATS — needs a rebase), offline "10 minutes", pre-write fold toast,
start-page Update-looking tag, Debug tip survival. Left for the owner:
the Version-tab running-jobs sentence (18), the "PR description" tab on
branch reviews (22).

### Version-manager shims for git/gh (#109, fixed on this branch)

The service's own `git`/`gh` calls had the same exposure class when
those tools are manager shims (the command runner spawns whatever
`cwd` the caller sets, and several callers set a review copy):

- Review-worktree cwd, degrading not fatal: `git show` in
  `mcp/read.ts` (`get_code` + reader pin excerpts) and
  `secondopinion/excerpts.ts` — a shim trust failure there yields a
  missing excerpt (shown dimmed/honestly), never a failed review.
- Checkout/clone cwd, load-bearing: ingest (`git fetch`,
  `worktree add/remove`, `gh pr view` — throws), submit (`gh pr …`
  posts), repos/refresh (`git merge-base`, `rev-list`, `show`,
  `gh api`). Unvibe-managed clones
  (`<dataDir>/repos/<owner>/<name>`) hold the reviewed repo's config,
  untrusted like the worktree; user checkouts hold the user's own
  (trusted) config.

Fixed at the runner, not at the ~20 call sites (whose fake-runner seams
stay keyed on the `git`/`gh` literals): the production command runner
(`ShimResolvingCommandRunner` in `exec/shim-resolve.ts`, wired in
`app.ts` and the CLI update path; the self-contained update helper
keeps its plain runner to stay inside its bundle allowlist) resolves
`git`/`gh` once per PATH —
through `mise which` / `asdf which` from home when the candidate is a
shim, cached until Reload environment — and runs the real executables,
with their directories first on the child PATH so nested lookups (`gh`
as git's credential helper) also bypass the shim. An unresolvable shim
falls back to the candidate as before. Doctor now probes `git`/`gh`
from a worktree-shaped directory too and shows the resolved paths
(`diagnostics/tools.ts`, Doctor page, `unvibe doctor`).
Tests: `git-gh-shim.test.ts` (fake mise shims that fail in a marked
worktree; real spawn end-to-end). Still needs a Mac with mise to verify
against the real manager (labelled `needs-mac`).

### `pi` via a mise shim + `MISE_IGNORED_CONFIG_PATHS` everywhere (#436, fixed on this branch)

The #105/#109 machinery never covered the native `pi` runner: it spawned
first-on-PATH with the review worktree as cwd, so a mise-shim `pi` died
on the reviewed repo's untrusted `.mise.toml` and every review job failed
(the reported `pi exited (code 1) … Config files … are not trusted`).

Fixed at the same two layers, centralised in `exec/shim-resolve.ts`:

- Resolution: `resolvePiRealBin` (`agent/pi/detect.ts`) — explicit
  `UNVIBE_PI_BIN` wins unchanged; a mise/asdf shim resolves through
  `mise which pi` / `asdf which pi` from the data dir (never a
  worktree); past-the-shims-dirs on PATH is the fallback when the
  manager has no answer, else the candidate as-is (also when mise is not
  installed). The runner (`agent/pi/pi-runner.ts`) spawns that absolute
  path for sessions, ephemeral probes and the version probe — data dir
  threaded from the factory, resolved lazily so construction never
  touches home (#313).
- Ignore env: `MISE_IGNORED_CONFIG_PATHS` (entries
  `path.delimiter`-separated — `:` on macOS/Linux, `;` on Windows, the
  convention mise documents; appended, never duplicated, via the pure
  `appendMiseIgnoredPath`) points at our own worktrees root for every pi
  child (sessions and the full-access shell they run inherit it), every
  ACP adapter spawn (already), and every service command run through
  `ShimResolvingCommandRunner` — now always, not just `git`/`gh`, since
  d2 and the managed clone/worktree commands share the runner. The
  runner takes the worktrees dir as an opt (wired in `app.ts`, `doctor`
  and the CLI update path); callers without one keep today's env.
- Doctor: `unvibe doctor` (and the Doctor page) prints one line per
  agent binary naming a shim and what it resolves to
  (`shimResolutionLine` in `diagnostics/tools.ts`).

Tests: `pi-shim-mise.test.ts` (fake mise shim + fake `mise`, real spawn
of the RPC fake through `PiAgentRunner.start` from a worktree-shaped
dir: the resolved absolute path is spawned, the ignore env is set and
appended, plain-`pi` fallback with no mise on PATH; pure units for the
append/skip-dirs/runner-env helpers), `shimResolutionLine` units in
`diagnostics-tools.test.ts`. Still needs a Mac with mise to verify
against the real manager (labelled `needs-mac`; extend
`docs/macos-testing.md` step 10 with the `pi` lines).

### Fixed in this branch (done, in `check`)

Stale-dist guard; Host/Origin gate; MCP secret lifecycle; submit crash
lease; orphan-dedupe resume block; reply-after-restart; resume demo fill;
demo refresh 502; missing-checkout errors; job-list bloat; doctor port
diagnosis; user's CLIs via adapters (bundled `dist/adapters/`, no platform
binaries downloaded, ~66 MB installed); readiness/doctor path+version
gates; MCP server/discover shim for new CLIs; self-contained `#release`
install tree (no prepare/postinstall, literal no-flag installs verified on
npm 10+11, tarball + git ref).

### Web defects for the web agent

None found at audit time (61 e2e green + manual walk, 0 console errors).
Audit-10: §4.4 principle now has an end-to-end drive
(`depth-principle-service.spec.ts` 2/2 green), so the visual-confirm item
is closed. UI sections were NOT re-audited wholesale per #10; suspicious
items noticed while passing through (not verified, listed only):
- Depth + at deepest now toasts via `performAction` `reused` handling
  (`web/src/guide/actions.ts`) — settled by #65: the depth response
  carries the resulting level (`ActionResponse.level`), so a stored-level
  switch stays silent and only already-at-the-limit toasts (“Already at
  the deepest level”, “Already at the simplest level” for Simpler —
  `depthToast.test.ts`, `reuse.test.ts`).
- `depthViaAgent` normal steps now strip the fixture principle
  (service-only change) — the guide still renders pre-existing principle
  blocks from older snapshots; no migration was added.
- Second-opinion repeat is now silent reuse (no job); the Jobs view shows
  only the original job — confirm that reads correctly in Settings.

### Needs the user's decision or a Mac

1. **Install path**: RESOLVED — `#release` ref + tarballs, both installing
   with no flags on npm 10 and 11 (verified in `check-global-install`).
   Stale-pointer fix (audit-10): PRD §14 still says the bare
   `github:<org>/unvibe` command — see #18 (now points at `#release`).
   Licence: MIT (`LICENSE`, issue #4), shipped in the release beside
   `THIRD-PARTY-NOTICES.md`.
2. **Install size**: RESOLVED — ~66 MB installed in ~4 s, nothing
   downloaded beyond 6 small runtime deps (was ~736 MB with bundled agent
   binaries). No decision needed.
3. **Mac**: run `docs/macos-testing.md` (15 min) — untested: osacompile
   applet, lsregister delivery, Gatekeeper xattr, Finder PATH, Chrome
   install flow on macOS.
4. **Live gates**: RESOLVED (submit) — `test:live:submit` ran green
   2026-10-11 on `indigoviolet/lvu#2` (still OPEN draft, unmerged; see
   §15). Remaining: full live pipeline on a real PR — needs logins +
   token spend + a scratch repo.
5. **Result reuse** (§12): RESOLVED (audit-10) — cross-request cache
   implemented + tested (`reuse.test.ts`); per-action decisions in §12.
   Owner review: card-scoped reuse across version bumps when the card is
   untouched (documented as intentional); ask reuse returns the existing
   thread (no new thread on identical repeat).
6. **CI**: RESOLVED — workflow exists (`.github/workflows/ci.yml`) and the
   base merge (`2eec7cb`) notes green on macOS and Ubuntu (check +
   build + `test:slow`, shell e2e per OS, `check-global-install`,
   restart-resilience, strict D2 seed gate). Audit-10 did not re-run CI
   (runs on push); `mise run check` + `build` + `test:slow`
   (incl. the 2 new principle specs) are green locally — see Done-when
   report.
7. **Diagrams**: D2 decision already noted (§13); PRD text itself still
   contradicts (§13/§19.4) — fixed in #18, not here.

### Hunk scores + plotlines experiment (#169, branch `feat/169-hunk-scores-plotlines`, try-and-decide)

Not a PRD requirement: an experiment the owner tries on a preview and
adopts or drops. Hunk-pass scores (mechanical / routine / substantive /
needs attention, deterministic rules on top: one-line never mechanical,
hiding still follows `hiddenReason` alone) shown as colour-blind-safe
dots on hunk headers (each dot's tooltip names its level); reader plotlines (2–8,
hunk IDs validated, first wins, rest reads "other", large-PR assign step
under a 200-hunk cap) as header tags + guide-root box; filtering by
plotline and/or score, remembered with the review, ANDed with all
existing filters. Owner direction after the first preview: the dots and
chips are the selectors — clicking a score dot (hunk header, Files list
or legend) or a plotline chip (hunk header or guide Plotlines entry)
toggles that filter, the guide entry also reveals the first hunk, and
the pinned actions bar shows one active-filter chip ("Plotline: name ·
N hidden ×") per active dimension. The filter menu keeps only its
checkbox rows; the stored `diffFilter` state and persistence are
unchanged. Owner guidance after trying plotlines: a plotline is a
thread of change with its own purpose (the unit of a separate commit
or stacked PR), never a file type — tests, docs and config belong to
the thread they serve. The reader prompt (`prompts/reader.md`, and
`plotline_assign.md` for the fallback) defines this with a good and a
bad example; each stored plotline carries an optional `buildsOn`
and is listed in landing order. The guide Plotlines box (#242)
shows no numbering: each row is a shared ListRow with the title in
full (wrapping, never truncated or underlined), the hunk count as a
Badge chip in the trailing slot, and "Builds on" followed by a chip
naming the earlier plotline that goes to that plotline when clicked. Toolbar and file tree (#184): the
file list's filter is an icon menu of file types only; the reviewed
progress line, score legend and per-file dots left the tree (progress
is now the pinned toolbar's bottom border, counts only in its tooltip
and accessible label); Hide uninteresting, Fold all, Unfold all,
Unified/Split and Refresh are icon buttons; a second toolbar filter
icon holds Reviewed and GitHub comments. Scoring + classification behind
`packages/shared/src/scores.ts` so a later source replaces them without
touching UI or stored shape (`HunkState.score/plotline`,
snapshot `plotlines`/`diffFilter`; pre-feature reviews reset, no second
shape). Plotlines from commits (#193): ingest stores the PR/branch
commits (subjects, bodies, files, PR hunks each touched, by range overlap
or shared changed lines) on snapshot `commits`; L1 renders a compact
Commits section for the reader and the assign fallback gets the same
list. The prompts treat commits as evidence, not the answer (clean
commits may map one-to-one, squashed/wip/fix subjects yield to content,
fixups fold into the thread they fix). Evidence: `test/commits-193.test.ts`,
refreshed prompt goldens, and the #193 live run (clean two-commit PR →
one plotline folding tests+changelog into the fix; single-commit PR →
two content-split plotlines with `buildsOn`). Evidence: `test/hunk-plotlines-169.test.ts` (fake runner: score
valid/invalid, rules on top, plotlines valid/unknown/empty/>8,
fallback fires/capped, stored shape, filter PATCH),
`packages/shared/test/scores.test.ts`, `DiffView.scorePlotline.test.tsx`,
`PageView.plotlines.test.tsx`, `journeys/j353-plotline-names.spec.ts`
(#184 files-list exclusion), `journeys/j242-plotlines-card.spec.ts`,
`journeys/j4-diff-work.spec.ts` (dots), `journeys/j325-hide-level.spec.ts`,
`docs/screenshots/169-*.png`, live findings on #169 (demo + 3 public
PRs, costs per job kind). Open: owner tries the preview and decides;
a small-PR reader degraded failure seen live (code citations outside
hunk coverage) is reported for a separate issue, not fixed here.

## Addendum: #91 / #92 / #93 (branch `fix/91-92-93-open-pr`)

- **#93 (ingest, §15, §11.1):** PR merge-base is computed against
  `origin/<base>` first, bare `<base>` second through the shared helper
  `resolvePrMergeBase` (`ingest/source.ts`, reused by
  `versions/refresh.ts`); PR heads are fetched via
  `refs/pull/<n>/head` with a branch-name fallback. All git/gh access
  assumes the `origin` remote (as do detection and managed clones); a
  checkout whose GitHub remote has another name is not handled.
  Errors name the missing piece (base ref vs head commit) plus git stderr.
  Evidence: `test/ingest/pr-merge-base.test.ts` (stacked base, fork fetch,
  default branch, both refresh paths, both error texts).
- **#91 (start page, §4.2):** PR rows show `#N` when `branch` is unset —
  never `#N · undefined`. The `gh pr list` source (#95) returns the head
  branch, so unset only happens when `gh` omits it. Evidence:
  `StartPage.test.tsx` (`changeHead`), `changes-pr-branch.test.ts`, and one
  branch-less PR row in the web mock.
- **#95 (start page, §4.2):** "Waiting on your review" splits into
  requested of you (direct, `user-review-requested:@me`) and requested of
  your team (`review-requested:@me` minus direct, with team names); both
  asks show once, as direct. Each group is newest-first with a relative
  time; the 1d/3d/1w/2w/All recency filter (by last update, remembered)
  applies to both, with an empty state per section and per filtered-out
  window. One extra `gh` call per repo at most. Evidence:
  `test/changes-pr-lists.test.ts` (direct/team/both, sorting, missing
  fields, call counts), `StartPage.requested.test.tsx`,
  `e2e/start.spec.ts` lists section.
- **#385 (start page, §4.2):** "Waiting on your review" also lists open
  PRs you already reviewed (extra `reviewed-by:@me is:open -author:@me`
  search per load; a reviewed PR still in a requested result keeps that
  group, every other reviewed PR reads as direct) and, with a typed
  author, that author's other open PRs under "Not requested of you"
  (extra `author:<login> is:open` search, scope `"other"`, shown only
  during an author search). Every author choice runs the server search
  (dropdown pick and typed Enter alike); the client-side author filter
  stays only as the reload-restore fallback. Drafts and approval status
  never filter any group; the empty text reads "No open PRs by
  <login>." only when every group is empty; paging, progressive
  landing and kept lists cover the new searches. Evidence:
  `test/changes-reviewed-385.test.ts` (union/dedupe, minus-shown,
  minus-own, author on all searches, own-login lists as other, no
  draft/approval filtering, reviewed paging), updated
  `changes-pr-lists` / `changes-requested-union-307` / `changes-paging-297`
  suites, `StartPage.loadmore297.test.tsx` (third group only during a
  search, new empty text, every choice server-side),
  `journeys/l1-start.spec.ts` "already-reviewed and typed-author lists",
  tour frames `start-385-default-1440-light.png` +
  `start-385-author-1440-light.png` (looked at).
- **#131 (start page, §4.2):** the one recency filter sits below Reviews
  and applies to every list below it — "Your PRs" (newest first with the
  same relative time) and Recent branches (by last commit date, newest
  first with the commit age on each row) as well as both review groups; a
  list the filter empties names its window with a Show-all way back.
  Reviews stays unfiltered, ordered by recent activity. No contract change:
  branch commit dates already rode `updatedAt`. Evidence:
  `StartPage.requested.test.tsx` (authoring sort, one control below
  Reviews, filtered-empty with Show all, branch ages, Reviews ignores the
  window), `e2e/start.spec.ts` lists section.
- **#148 (start page, §4.2):** the PR and branch lists the filter governs
  are one delineated block ("PRs and branches": bordered container with a
  heading row) whose boundary matches exactly what the filter covers;
  Reviews and the PR opener stay outside it. The recency selector sits at
  the block's top right, compact (the window alone with an accessible
  label). The last-fetch time is a refresh icon in the same row — the
  same load the Retry button triggers — spinning while fetching (still
  under reduced motion) with the time in its tooltip, so no text line
  ever shifts the layout. Filtered-empty states with Show all keep
  working inside the block. Evidence: `e2e/start.spec.ts` block section (block
  boundary, compact filter, refresh click → spinning → settled tooltip,
  filtered-empty way back), `StartPage.kept.test.tsx` (tooltip states),
  `docs/screenshots/148-wide-light.png`,
  `docs/screenshots/148-wide-dark.png`,
  `docs/screenshots/148-narrow-light.png`,
  `docs/screenshots/148-narrow-dark.png` (looked at).
- **#149 (start page + reviews, §4.2):** one review per PR and one per
  branch in a repo. `POST /api/reviews` reuses the existing review for
  the same source (repo + PR number, or repo + branch) whether loading,
  failed or ready — answering 200 with `reused: true` (new
  `CreateReviewResponse` contract) instead of creating a second review —
  and opening it counts as opening (front-screen order). A PR review and
  a branch review of the same branch are different sources. Stored
  duplicates resolve to the most recently active review; two concurrent
  creates for one source share a single insert (per-key in-flight slot
  over the #92 pending map). New commits still surface through the
  existing review's refresh ("new commits"), never a fork. PR/branch
  list rows that already have a review carry its id (service
  `repoChanges` + mock alike) and show a small "review" marker ("new
  commits" alongside when stale); clicking the row opens that review
  directly. Evidence: `test/reviews-async.test.ts` (ready-PR reuse,
  branch reuse, PR-vs-branch distinct, concurrent creates → one row),
  `test/changes-pr-branch.test.ts` (row markers, PR review does not
  mark its branch), `journeys/j1-open-and-read.spec.ts` #149 (existing
  review reused, no second review).
- **#100 (start page, §4.2):** PR rows show `+added −deleted · N files`
  in the quiet meta style with the diff add/delete colours, omitted when
  unknown; thousands separators, "1 file" singular. Evidence:
  `StartPage.test.tsx` (`diffSizeParts`), `StartPage.requested.test.tsx`
  (render + omission), `e2e/start.spec.ts` lists section.
- **#94 (start page + review bar, §4.2):** the PR label links to the PR
  page (new tab, `rel="noreferrer"`): the review-bar identity and the
  start-page PR and Reviews rows. The URL is built once in
  `packages/shared` (`githubPrUrl`, preferring the row's `gh` URL via
  `changePrUrl`); row clicks still open the review and the label stays
  keyboard-reachable. Nothing for branch-only reviews or the demo.
  Evidence: `test/repos.test.ts` (URL helper), `StartPage.requested.test.tsx`
  (link isolation + session rows), `e2e/start.spec.ts` lists section,
  `journeys/j245-reviewbar-pr.spec.ts` (GitHub action link).
- **#92 (async open, §4.2, §7, §11, §14.1):** `POST /api/reviews` creates
  the row + a loading snapshot (`ingest: {status, step, error}`; placeholder
  version n: 0, empty files) and answers 202 before any fetch; the ingest
  runs after the response, steps the snapshot (fetching → reading diff),
  then fills it to ready in one mutate (one WS patch) and starts the
  pipeline (demo stays 201 sync). The web navigates at once, shows the step
  until the patch lands (PR title/number/author rode the create request),
  lists loading/failed rows in Previous reviews (reopenable), and shows a
  failed page with the error + Retry (removable; never a normal empty
  review). Restart resumes loading ingests or marks them failed (the loading
  snapshot is the durable marker, like the submit lease — no new table; not
  via the agent job queue, which fits provider/model/prompt work, not
  git/gh + DB writes). Same PR/branch while loading reuses the review
  (repo + PR/branch dedupe in the service). Loading/failed refuse Explain,
  comments, Submit, refresh, update, hunks, description, prompts and debug
  with 409. Old rows (no `ingest`) load as ready. Evidence:
  `test/reviews-async.test.ts` (202-before-ingest, loading→ready patch,
  failed + retry + remove, restart, dedupe, pipeline-after-ingest, old-row
  ready), `GuideLoading.test.tsx`, `journeys/j1-open-and-read.spec.ts`
  (#149: existing review reused).
- **#179 (empty diff):** ingest with no hunks (and no binary change) ends
  in a distinct `ingest: {status: "empty"}` outcome — "No changes to
  review" with the PR-merged / branch-equals-base reason — instead of a
  ready review with 0 hunks. The pipeline never starts for an empty diff;
  Retry (re-ingest) and Remove work as for #92's failed state, and the
  start page shows the message with a "no changes" tag. A refresh that
  empties the diff records `versionStatus.empty`, shows the same message
  in the diff and guide empty states (no Explain offered), and the explain route refuses
  with 409 so no agent time is spent. Evidence:
  `test/reviews-empty-diff.test.ts`, `GuideLoading.test.tsx` (EmptyOpen),
  `e2e/journeys/j18-empty-diff.spec.ts`.

## Addendum: #225 part A + #224 (branch `fix/225a-settings-start-select-224`)

- **#225 settings/start (part A; §4.14, §4.2, §4.1):** Settings →
  Limits fields fit the card (numeric inputs sized for their values,
  go-deeper toggle as the shared Field checkbox); Version channel rows
  are equal-height shared ListRows with the trailing control (small
  secondary Switch/Update/Confirm or badge) in one slot and the enable
  toggle inside the card as a Field; Appearance shows theme names only
  plus one line that light/dark follows the system; Repos list and both
  add rows share one card and one right edge ("Browse…" is a shared
  secondary button); Environment is one card with one ListRow per check
  (problems first, short detail, full text on hover, actions in the
  footer); the start-page PR opener row ends at the lists card's right
  edge, empty sub-groups sit where a row would with consistent
  sub-headings, and Reviews rows show the app's working indicator only
  while work runs (nothing when idle, error mark stays); the shared
  Select is Base UI's everywhere it is used (repo picker, recency,
  Models, Version picker, Appearance). Evidence: journey
  `e2e/journeys/j225a-settings-badges.spec.ts` (real service: one-card
  screens, row heights/right edges, no page scroll, Base UI selects in
  `e2e/start*.spec.ts`, `journeys/j11-settings-combos.spec.ts`, journeys J5/J11/J12/J18).
- **#224 (PR state + review decision; §4.2, §4.1):** open/draft/merged/
  closed and approved/changes-requested/review-required ride the shared
  Badge with theme colours on the review bar (next to the PR title), the
  start-page PR rows and the reviews list (merged/closed reviews also
  faded). Data is the stored `gh` state (`state`/`isDraft`/
  `reviewDecision` from the same `pr view`/`pr list` calls, refreshed on
  list load/refresh — no new polling); branch reviews show nothing.
  Evidence: journey `e2e/journeys/j225a-settings-badges.spec.ts`
  (OPEN + APPROVED fake `gh`: badges in the session row and review bar,
  none on branch rows, summary API carries the stored state).

## Addendum: #178 / #112 (branch `fix/178-112-code-citations`)

- **#178 (§10):** `code:` citations are validated against the real file
  at the cited commit, not hunk coverage. The pipeline (reader, forks,
  small turns, second opinions) resolves each distinct cited file's
  length through `git show` (the `get_code` source) before validating,
  so a valid citation to a file outside the diff — including one a
  `get_code` call issued in this review — validates instead of burning
  the one repair turn or landing dimmed. Unreadable, binary or missing
  files still come back unverified. Decision: accept real files/lines
  at the review's commit per PRD §10 ("inside the file at that
  commit"); no separate issued-ID allowlist. Evidence:
  `test/code-citations-178-112.test.ts` (fake-runner reader on a small
  PR citing outside the hunks: no repair turn, citations verified).
- **#112 (§8):** on refresh, a `code:` citation whose file is outside
  the new diff is re-anchored by content like pins (#52): unchanged
  text keeps the lines, moved text remaps, both as a new ID at the new
  head; gone or unreadable text keeps the old ID (still pointing at
  the earlier commit) and is flagged unverified with the card marked
  stale. Evidence: `test/versions-refresh.test.ts` (n/o/p),
  `test/code-citations-178-112.test.ts`, journey
  `e2e/journeys/j12-refresh.spec.ts` (outside-diff citation points at
  the shifted line after refresh, chip verified).

## Addendum: #227 (branch `fix/227-file-tree`)

- **File tree (§4.13):** the tree panel never scrolls sideways. Rows are
  border-box and the list is `overflow-x: hidden`; file names truncate
  with an ellipsis, directory chains shorten from the middle (the head
  ellipsises, the last segments stay readable, full path on hover via
  `title`), and the `+N −M` / reviewed-count indicators sit in fixed
  right-hand tracks outside the name button (shared subgrid columns, so
  they align across rows and depths). The diff's file headers get the
  same treatment: middle-shortened directory, truncating file name, and
  the counts/reviewed/checkbox fixed at the right edge inside the pane.
  Root cause of the original scrollbar: rows were `width: 100%` in
  content-box sizing, so padding pushed every row past the panel and
  the indicators with it. Evidence: `tailPathParts` cases in
  `diffLogic.test.ts`, journey `e2e/journeys/j227-file-tree.spec.ts`
  (scratch repo with a long path against the real service: no horizontal
  scroll, indicators inside and aligned, hover titles, header fits the
  pane), and the `file-tree` frames in `e2e/visual-tour.spec.ts`.
  The owner declined the optional indicator treatments (dropping zero
  sides, a proportional add/remove bar, a "done" look); `+N −M` stays.

## Addendum: #222 phase 1 (branch `feat/222-document-review`)

- **Document review kind (#222):** `POST /api/reviews` with
  `kind: "document"` creates a review from pasted Markdown plus 1–2
  context repos, each read from a particular worktree, `origin/main`,
  or the local copy (`GET /api/repos/:id/worktrees` feeds the picker;
  picks resolve at creation). The document renders in the left pane
  with paragraph block IDs (`p1`, `p2`, …; cited as `doc:pN`, anchored
  as `document#pN`), and Explain / Ask / Comment work on it with the
  context repos as context: one base session per document (the document
  plus a tree/README map of each repo), forked per Explain/Ask, no
  captive session. Nothing is generated up front; the review has a
  single version (refresh is a no-op; redo/resume refuse). Comments use
  the shared comment model (`post: true`), so they land in the Outbox;
  Submit stays disabled for them
  (no PR). With #223 merged, document comments show in the Outbox and
  its export: their heading names the document and paragraph
  (`<title> › pN`, from what the comment already knows), document
  blocks sit in the export's guide slot in document order (the
  document is the left-pane reading text), and file-tab (`code:`)
  comments follow under `path:line` headings. The review kind is
  derived from the snapshot's shape (a
  discriminated union in shared types), never stored — no fallback read,
  no reset needed. With #81 merged, `code:` citations in document
  answers open through `openFileForCitation` into source-pane file
  tabs, and the Guide/Source toggle is meaningful on documents. With
  two context repos, the repo is resolved from the cited sha — the
  first context repo (in pick order) whose object store contains that
  commit — for citation validation (existence keyed by the exact
  `path@sha`, #81's existence-only rule), for `get_code`, and for the
  file route; a sha in neither repo leaves the citation unverified and
  reads fail rather than reading the same path in the wrong repo. No
  grammar change and no new `get_code` input, so the golden tool
  surface stays frozen. There is no code browser (phase 2, #82) and no
  "code" review kind.
  Evidence: `packages/shared/test/document.test.ts`,
  `packages/service/test/document-222.test.ts` (two-repo sha
  resolution, validation, and the file route),
  `packages/service/test/validate.test.ts` (doc: targets),
  `packages/web/e2e/journeys/j222-document.spec.ts` (create with two
  repos → read → Explain → Ask → Comment → cited file tab against the
  real service, replay agent), and the visual tour's document frames.

## Addendum: #81 (branch `fix/81-code-citations`)

- **Validation (§10, supersedes the #178 range check):** no length
  check. A `code:` citation is valid when the file exists at the cited
  commit and unverified only when it does not (missing or binary);
  `validateCode` checks existence only, and the pipeline resolves
  existence through the same `git show` source. A range past the end
  validates and highlights whatever part of it exists.
- **Opening (§7/§9):** hovering a `code:` chip previews the cited lines
  at the cited commit (fetched through the file route when no hunk
  rows cover them); clicking opens the file in its own source-pane
  tab at that commit — one tab per opened file, each with a close
  button — scrolled to the cited lines. The reusable entry point is
  `openFileAtCommit` in `packages/web/src/source/file/openFile.ts`
  (path + commit + optional range; no PR-diff assumption), which #222
  calls for context-repo citations. Scope stays files reached from a
  citation or pin; there is no file tree.
- **File tab (§7/§8):** text selects like diff lines — Explain, Ask
  and Comment anchor to the new `code:` host and render under the
  cited lines. On a new version, `code:` citations (in the diff or
  outside it) and file-tab anchors are re-anchored by content like
  pins: found again means moved to the new lines and commit, not
  found means outdated with the original snippet kept.
- **Submitting (§7, owner decision A):** GitHub takes inline comments
  only on diff lines, so a marked file-tab comment goes in the review
  body on Submit as a permalink to the cited lines at the cited
  commit, plus the quoted text, plus the comment; the Submit preview
  shows the same text. This rides the existing single-review submit
  path and its in-flight lease — only the located text changes.
  Evidence: `test/validate.test.ts`, `test/location-m6.test.ts`,
  `test/submit-m6.test.ts` (stubbed `gh` only),
  `test/versions-anchors.test.ts`, web `citations.test.ts` /
  `openFile.test.ts`, journey `e2e/journeys/j81-code-citations.spec.ts`
  (hover, tab, past-the-end clamp, selection comment), visual tour
  `file-hover` / `file-tab` / `file-tabs` / `file-submit` frames in
  light and dark at 1440 and 960 (the tour's demo commits resolve in
  no checkout, so those frames use a scratch repo on an agent-less
  service, seeded the way J81 seeds).

## Addendum: #225 part B (branch `fix/225b-review-polish-layout-check`)

- **Review-page tooltips (#225):** toolbar and card-toolbar tooltips are
  the action only — no agent, cost, summary or state commentary and no
  parentheticals (e.g. "Fold the code", "Check the branch for new
  commits", "Summarize", "Ask about this"). The diff toolbar's review
  filter uses the funnel `filter` icon with an active dot + accent
  (`aria-pressed`) when a filter is on; Fold/Unfold are the mirrored
  `fold`/`unfold` pair; Hide uninteresting uses `eyeOff`.
- **Shared-context line (#225):** the "agent kept N notes" line is gone
  from the review page; shared context stays on Debug → Shared context.
- **Generic layout check (#225):** `e2e/layout-check.ts`
  (`checkLayout`/`collectLayoutViolations`, reusable by journeys) runs
  on every visual-tour scene: no card/panel horizontal overflow, no
  page horizontal scroll, equal ListRow heights, shared right edges
  for sibling form rows and add rows vs. the list below, plus rule
  4c — a single-line add row (text input + button) fills its own row,
  trailing control at the row's right edge. 4c is needed because the
  reported Repos/start-page gaps hide behind full-width row boxes:
  `.ui-input` caps at 420px so the input never flexes. No screenshot
  baselines. Evidence: `e2e/journeys/j225-review-polish.spec.ts`,
  `mise run visual-tour`.
- **Tour coverage (#225, second pass):** the main tour loop now visits
  every Settings tab (Limits, Repos, Models, Environment, Version,
  Appearance) and the start page (Open-a-PR row, Reviews list) in all
  four variants, with `checkLayout` on each. The PR list with its
  empty sub-groups is covered by `e2e/journeys/j225-start-pr-list.spec.ts`:
  its own service with the J3/J81 fake-`gh` pattern (canned `pr list`
  for `--author`, empty direct requests, team requests; mixed open,
  draft, merged, approved, changes-requested states for #224's future
  badges) plus a scratch repo with a fake `acme/widgets` remote, in
  all four variants. No real `gh`, no network.
- **Combined tree (main-rc + part A merged here):** every scene
  passes with the check active — full visual tour 14/14, 218 tour
  12/12, J225, the start-PR-list journey (all 4 variants), J225a and
  J11. Part A fixed every flagged screen (Limits fields fit, Repos
  rows share the edge, Open-PR row fills, PR list clean); Models,
  Environment, Version, Appearance and every review-page scene stay
  clean. Tour-merge notes: the #222 document scenes now run
  `checkLayout` instead of the old page-overflow-only check; the tour's
  Outbox toggle expectation follows the action-only rename ("Remove
  from the Outbox"); same rename applied to the affected e2e/unit
  expectations. Left for the gate: the full `mise run gate` on this
  tree.
- **#225 follow-up (owner review): hermetic tour + path-free rows.**
  `shortDetail` now strips "at <path>" tails and path-like tokens
  from every environment row (d2 reads "d2 0.9.0"; full detail stays
  on hover and the Doctor page); J225a asserts the d2 row and that no
  row contains a path. The tour's main service (and the #222 restart,
  J225a, the start-PR-list journey) runs with a fake `gh` on PATH
  (`auth status` ok, `api user` → fake login, empty `pr list`) and a
  `writeFakeGitOffline` git wrapper that fails only the fetch probe's
  `ls-remote` instantly — no real `gh`, no real network; the
  GitHub-fetch row shows a deterministic offline warning instead.
  (Two fake-`gh` bugs found on the way: match `ls-remote` anywhere in
  argv, since the service passes `-c` flags first; and answer
  `api user` with the bare login, as `--jq .login` would.) A DOM-text
  grep over every Settings tab and the start page finds no real login
  and no home-directory paths.

## Addendum: #228 (branch `feat/228-author-filter`)

- **#228 (start-page author filter; §4.2, narrowed per owner decision):**
  the filter applies only to the requested-review PR groups ("Waiting
  on your review": requested of you / of your team) — not "Your PRs",
  branch rows, or the Reviews list. The shared Base UI Select sits
  with that section, listing All plus the authors in those two groups
  with counts; one pick filters both groups. The choice persists in
  `localStorage` like the recency window; a filtered-empty group names
  the author with a Show-all way back (clearing both filters). Data is
  only what the app already fetches (authors from the same `gh pr
  list` calls; no new agent/gh calls, no polling, no new contract
  fields). Evidence: unit `src/start/StartPage.test.tsx`
  (matchesAuthor/authorCounts), journey
  `e2e/journeys/j228-author-filter.spec.ts` (real service + fake `gh`:
  option counts, both-group filtering, persistence, `checkLayout` on
  the filter row), tour frames
  `packages/web/visual-tour/start-author-filter-*` (git-ignored).

## Addendum: #230 (branch `fix/230-pr-state-fresh`)

- **Refresh keeps PR state fresh (§4.2, §4.1):** the steady-head
  `prChanged` path in `versions/refresh.ts` already mutated the stored
  description when only state/decision moved — the bar stayed stale
  because it read the once-fetched summary. The bar now reads the live
  snapshot first (WS patch) with the summary as fallback, and manual
  refresh refetches the snapshot even when no new version is created
  (silent when only PR state moved; "Already up to date" only when
  truly unchanged). Opening a review still runs the same check-only
  refresh in the background (no auto-apply, no jobs, no polling) with a
  one-per-open guard against StrictMode/remount double-fires.
  Evidence: service `test/refresh-pr-state-230.test.ts` (OPEN +
  REVIEW_REQUIRED → MERGED + APPROVED, same head: snapshot + summary
  flip, `newVersion: false`), journey
  `e2e/journeys/j230-pr-state-fresh.spec.ts` (fake `gh` flips with no
  new commits: refresh button flips the bar and the Reviews list).
- **Displayed decision (§4.2, §4.1):** `review_required` is dropped
  entirely (never stored, never rendered for fresh data;
  `PrReviewDecision` is now only `approved | changes_requested`). No
  backward compatibility: an old stored `review_required` is not mapped
  to "no decision" — the next refresh or start-page PR-list sync
  overwrites it with the displayed shape (or the owner resets); until
  then `PrBadges` drops the missing icon key and renders the remaining
  badges (a lookup miss filters out like `null`, covered by
  `src/ui/PrBadges.test.tsx`). A `CHANGES_REQUESTED` whose
  requester was re-requested shows no decision at all (GitHub keeps
  `reviewDecision: CHANGES_REQUESTED` after a re-request; the
  re-request only shows in `reviewRequests`). The rule is the pure
  `displayedReviewDecision` in `packages/shared` (`reviewRequests` user
  logins + `latestReviews` author/state, case-insensitive). Data rides
  the existing calls as extra JSON fields — `gh pr view` at ingest
  and refresh (`reviewRequests,latestReviews`) and `gh pr list` for the
  start page (same) — no new gh calls. The Reviews list reuses the
  start page's PR-list result: `GET /api/repos/:id/changes` syncs any
  review whose PR appears there (state + displayed decision) into the
  stored review; PRs not in the result keep stored state. The start
  page reloads its Reviews list after the PR lists land so the fresh
  states show. Evidence: shared `test/pr-decision-230.test.ts`, service
  re-requested case in `test/refresh-pr-state-230.test.ts`, journeys
  J225a + start-PR-list (no "Review required" icon; re-requested row
  shows Open with no decision), visual tour (start/review frames:
  no regressions).


## Addendum: #231 (branch `feat/231-update-icon`)

- **#231 (top-bar update icon + previews toggle; §4.1, §4.14):** when a
  newer release than the running build exists, a small icon (`upUp`
  from the app set, tooltip "Update available: vX.Y.Z") sits next to
  the Settings icon in the top bar and links to Settings → Version.
  Release builds compare by version, preview builds by date (release
  published after the preview was built); up to date or a check that
  cannot run shows nothing with no error UI. The check runs on app load
  and when Settings → Version refreshes, session-cached, no polling,
  reusing the Version panel's listing (no new `gh` calls: the existing
  per-ref package metadata already carries version + published date).
  Settings → Version's toggle is now "Show previews" ("Releases always
  listed."): releases are always listed and switchable, preview channels
  only with the toggle on; the update check runs either way. #229's
  layout (one-line toggle, short help, one-line rows, aligned padding)
  is unchanged. Test-only fake-backend additions: `fake-installed.json`
  (stage an installed build older than published on the same ref) and
  `UNVIBE_UPDATE_FAKE_FAIL=list` (stage a failing check). Evidence:
  `versionFormat.test.ts` (version/date comparison), journey
  `e2e/journeys/j5-settings-versions.spec.ts` (real service + fake
  updater: release-newer shows, up to date hides, preview-date shows,
  failing check hides with the panel naming the failure, toggle hides
  previews while releases stay), `journeys/j5-settings-versions.spec.ts`
  (toggle hides previews, releases stay), tour frames
  `packages/web/visual-tour/start-update-icon-*` and
  `settings-version-*` (git-ignored).

## Addendum: #222 follow-ups (branch `feat/222-documents-screen`)

- **Documents start screen (#222):** the PR start page no longer shows
  the Document section and lists no document reviews; a new `/documents`
  route holds the paste-Markdown form and the document-reviews list. The
  top bar gains a note-icon link (tooltip "Documents") next to the
  Settings gear; the home link still returns to the PR start page. The
  form's behaviour is unchanged apart from the repo count below.
- **Any number of context repos (#222):** "Add another context repo"
  keeps adding removable rows with no cap (creation requires at least
  one). Agent context, `code:` citation resolution by commit (validation
  keyed by the exact `path@sha`, `get_code`, the file route, and now the
  second-opinion reply check too) and the source pane handle N repos:
  the repo always comes from the first context repo whose object store
  contains the cited commit. Evidence:
  `packages/service/test/document-222.test.ts` (three-repo create),
  `packages/web/e2e/journeys/j222-document.spec.ts` (documents screen,
  three repos, remove-a-row, third-repo citation, start-page exclusion),
  tour frames `start-topbar-documents-*` and `documents-screen-*`.
- **Header-only context map (#222):** the document base pack carries no
  file list and no README — one header line per context repo (name,
  read-from source, commit, path) plus a single citation/`get_code`
  instruction for the whole document. Measured base pack (the
  ~4-chars-per-token estimator, unvibe's own checkout as context, sample
  document): 1 repo 923 chars / ~231 tokens, 2 repos 1119 chars / ~280
  tokens, 4 repos 1471 chars / ~368 tokens — far under any cap, so no
  trimming rule was added. File finding stays with the existing tools:
  `get_code` by path + sha across all context repos, the lockdown
  allowlist's read-only Glob/Grep (session cwd is the first context
  repo's reading location), and full-access direct reads; `search_review`
  does not index context trees and no file-listing MCP tool exists, so
  none was added.


## Addendum: #229 (branch `fix/229-version-tab`)

- **#229 (Settings → Version layout; §4.14):** the enable toggle is a
  one-line checkbox + label (no shared Field two-column layout) with
  short help ("Optional."); each channel row is a single line (name ·
  sha · built · action, no ListRow secondary line); the Channels
  heading, its divider and the rows share the card's one inner padding
  on both sides with the label vertically centred on Refresh.
  Evidence: journey `e2e/journeys/j5-settings-versions.spec.ts` (real
  service + fake updater: one-line toggle, short help, no `.ui-row-meta`
  in channel rows, shared left/right edges, centred label), tour
  frames `packages/web/visual-tour/settings-version-*` (git-ignored).

## Addendum: #233 (branch `fix/233-version-spacing`)

- **#233 (Settings → Version spacing; §4.14):** the Channels label and
  the Refresh button are bottom-aligned, so the label's bottom and the
  button's bottom sit the same distance above the divider (within 2px,
  replacing #229's centre alignment); channel rows keep #229's shared
  side padding (row content starts where the heading starts, actions
  end at Refresh's right edge) but are compact — the Switch button's
  height plus ~7px above and below, at most button height + 16px — and
  every row stays the same height whether it shows Switch or Installed.
  Evidence: journey `e2e/journeys/j5-settings-versions.spec.ts` (real
  service + fake updater: bottom alignment above the divider, shared
  right edge, equal row heights) and the tour's Version scene with
  `checkLayout` at 1440 and 960 in light and dark, frames
  `packages/web/visual-tour/settings-version-*` (git-ignored).

## Addendum: #232 (branch `fix/232-loading-states`)

- **#232 (review-page loading states):** while a review is being
  prepared both panes share one modest loading state — the app's
  processing indicator (`PaneLoading` in `ui/index.tsx`, next to
  `ProcessingDots`) plus a short label at body size ("Building the
  guide" / "Loading the diff"), inside the pane's normal content
  padding (the diff pane's placeholder carries its own 16px 20px
  padding, matching the description pane, instead of sitting
  unpadded against the pane edge). Dropped: the serif title-size
  "Building the guide…" heading, the stage label ("Reading the
  change…"), and the commentary sentences ("The diff is ready to
  read while you wait.", "The diff appears here once the review
  opens."). The indicator is the only working signal (no trailing
  ellipses, no stacked dots). Both panes use the one shared
  `.pane-loading-pad` padding (16px 20px); `#page`'s own top padding
  is neutralised exactly while the guide shows only loading
  (`#page:has(> .pane-loading-pad)`), so the two labels sit at the
  same height in every theme (their vertical centres match within
  2px, asserted in the tour). The ingest "Opening PR…" heading and
  its step label go the same way (the review bar already names the
  review); the start page's Reviews-row step text is untouched, as
  are the failed/empty terminal states. Evidence:
  `journeys/j1-open-and-read.spec.ts` #149 (reused review) +
  `journeys/j14-diagrams-debug-redo.spec.ts` re-do (loading now
  asserts "Building the guide", no step), new tour scenes
  `review-preparing-*` (ingest loading: both panes) and
  `guide-building-*` (seeded about-to-queue pipeline stages — one done,
  the rest pending — under agent=none: guide loading, diff ready; a bare
  `running` stage with no live job now reads as idle, see #247) in every
  theme
  (Default, Studio, Console) × scheme × width with `checkLayout`,
  frames `packages/web/visual-tour/review-preparing-*` and
  `guide-building-*` (git-ignored).

## Addendum: #284 (branch `fix/284-loading-ball`)

- **#284 (guide loading ball; diff glints-only):** the
  guide-building state shows the #275/#281 disco ball (whole
  `/disco-ball.svg`, the scene pendulums from the chain mount,
  ±4° over 2.5s ease-in-out, infinite) on its own — the ball's painted
  highlights are its reflections; the separate pink sparkles were
  dropped from the guide side by owner direction. The diff-loading
  state keeps the same glints (art's own sparkle paths,
  `#FF38E9`/`#FF48F1`) in a loose staggered cluster on their own,
  as if the ball were just out of frame — never a straight row.
  `PaneLoading` takes `variant="guide" | "diff"`; every other dots
  indicator is unchanged. Reduced motion: scene and glints static but
  visible. Dark mode remaps the ball to line-art-on-dark
  (lightness-inverted, hue kept) and softens the glint cluster
  (opacity .7).
- **#284 follow-up (hero-sized loading art):** both indicators are
  large. The guide ball derives from the start page's ball —
  `--start-ball: 640px` (the watermark width in `prototype.css`) with
  `--guide-ball-size: calc(var(--start-ball) * 0.45)` (~288px: the ball
  fills ~55% of the watermark, so 0.8 of the ball leaves swing room),
  `max-width: 100%` shrinking it to fit narrow panes. The diff glints
  scale by the same ratio (~33–50px, sizes/offsets/drift as fractions
  of the ball size). Art stacks above the label with the group centred
  in the pane (column `PaneLoading[data-variant]`, pad centres in a
  floor filling the visible pane); animation timing, sync, reduced
  motion and themes are unchanged. The tour asserts the hero art stays inside its pane at
  both swing extremes and the label is uncovered. Evidence: tour
  `guide-building-*` + `guide-swing-extreme-*`/`guide-swing-mid-*` +
  `diff-glint-extreme-*`/`diff-glint-mid-*` +
  `review-preparing-*` frames and the #284 reduced-motion test
  (all git-ignored).

## Addendum: #234 + #235 (branch `fix/234-235-status-icons-topbar`)

- **#234 (PR status icon tooltips; no icon for open; §4.2, §4.1):**
  every `PrBadges` icon carries the status-only tooltip via the shared
  `data-tip` (`Draft`, `Merged`, `Closed`, `Approved`, `Changes
  requested`) and `open` renders no state icon (decisions still show;
  open with no decision renders nothing). Root cause of the missing
  tooltips: `Tooltip` was mounted only in `ReviewRoute`, so the start
  page (Reviews list + PR lists) had no tooltip layer — `StartPage`
  now renders `<Tooltip/>`; the review bar already had it. Evidence:
  `src/ui/PrBadges.test.tsx` (open cases + tooltip text), journey
  `e2e/journeys/j225a-settings-badges.spec.ts` (Playwright hover on the
  Changes-requested icon sees `#tip` "Changes requested"),
  `e2e/journeys/j225-start-pr-list.spec.ts` (open rows show no badges),
  `e2e/journeys/j230-pr-state-fresh.spec.ts` (open shows nothing, then
  merged+approved after refresh), tour frames `start-remove-confirm-*`.
- **#235 (review top bar slim-down; §4.1, §4.3):** the review bar keeps
  home, the GitHub link (`owner/repo#N`, title "Open PR on GitHub"),
  the PR status icon when there is one (none when open), the version
  picker, Debug, Guide|Source, Comments + Submit; removed: the PR
  title `<b>`, the open-externally icon button (the GitHub link already
  opens the PR, per the owner's follow-up comment), and the compact
  PREVIEW / FULL ACCESS badges (front page only). The PR title moved
  to the left pane root heading (`PageView`: a default-stored root
  "Guide" renders the review identity title — PR title, else branch —
  in the same `h1.title` style; non-default roots unchanged; document
  reviews keep their document title). Evidence: `src/shell/ReviewBar.test.tsx`
  (no title/button/badges in the bar), `src/guide/PageView.test.tsx`
  (default root shows the branch fallback), journeys J225a/J230 (bar
  asserts), tour frames `theme-*-guide-*` (guide heading carries the
  PR title, slim bar), `document-review-*` (document title kept) and
  `start-*` (badges stay on the front page).

## Addendum: #239 and #241 (branch `fix/239-241-topbar-refresh`)

- **#239 (review top bar bottom alignment):** the review bar identity row
  (`.rid`) aligns on the bottom (`align-items: flex-end`; buttons and the
  version selector `align-self: flex-end`), so home, GitHub link, status
  icon and Debug share one bottom edge. Evidence: J230 (merged icon:
  bottoms within 2px + `checkLayout`).
- **#241 (Refresh moves to the review top bar):** Refresh moved from the
  diff toolbar to the review bar next to the status icon, bottom-aligned
  (`ib bd`), tooltip exactly "Refresh". Same handler/check via shared
  `useRefresh.ts`; removed from the toolbar;
  hidden for document reviews. Evidence: `ReviewBar.test.tsx`,
  `journeys/j245-reviewbar-pr.spec.ts`, `diff.spec.ts`, J12/J16/J18/J230/settings-versions
  (Refresh in `#reviewbar`), J225 (tooltip "Refresh").

## Addendum: #244 (branch `fix/244-github-link-box`)

- **#244 (GitHub link in a button-style box; §4.1):** the review bar PR
  link (`owner/repo#N`, title "Open PR on GitHub") uses the shared Button
  styling (an anchor with the `ui-btn` secondary/sm classes, like the
  Comments button) instead of the small monospace `.num` look — same
  height, border, radius and padding as the other buttons, button text
  size. Same href/target (PR on GitHub, new tab); the status icon stays
  after it; branch reviews (no PR) and document reviews keep the plain
  `.num` span. Bottom alignment from #239 kept (`.rid` stays
  `flex-end`; the link aligns like the icon buttons). Evidence:
  `src/shell/ReviewBar.test.tsx` (boxed classes),
  `journeys/j245-reviewbar-pr.spec.ts`
  (boxed link: same height as Comments, bottoms within 2px),
  `e2e/journeys/j230-pr-state-fresh.spec.ts` (title selector + Comments
  height check), tour review-page frames (light + dark, 1440 + 960).

## Addendum: #245 (review-bar heights + status icon inside the link)

- **#245 (every review-bar control one height, centred; §4.1):** home,
  GitHub link, Refresh, version picker, Debug, Guide | Source, Comments,
  Submit and the jobs count all render at the theme's small control
  height (`--control-sm`) with the same vertical centre (within 1px) in
  Default, Studio and Console, light and dark. `.rid` is centred
  (`align-items: center`, old `align-self: flex-end` overrides removed).
  Evidence: `journeys/j245-reviewbar-pr.spec.ts` (theme combos), J230 (bottoms
  + icon centre), tour review-page frames in all three themes.
- **#245 (status icon inside the link box; §4.1):** `PrBadges` renders
  inside the GitHub link after `owner/repo#N`, vertically centred by the
  shared `ui-btn` flex layout. Hovering the icon still shows its shared
  `data-tip` tooltip (e.g. "Changes requested", "Merged"); the link keeps
  its own "Open PR on GitHub" title. No sibling badges in the row.
  Evidence: `src/shell/ReviewBar.test.tsx` (inside + tooltip attrs),
  J225a + J230 (inside + hover `#tip` + no sibling),
  `journeys/j245-reviewbar-pr.spec.ts` (no sibling + centre).

## Addendum: #246 (Version tab: hint text + Installed line removed)

- **#246 (Settings → Version help text removed; §4.14):** the "Releases
  always listed." hint under "Show previews" is gone, with its
  `.ver-toggle-hint` CSS. Tour/J5 assert the hint is absent.
- **#246 (Settings → Version Installed line removed; §4.14):** the
  `CurrentVersion` line (`Installed: … · sha · built … · from …`,
  `data-testid="update-current-version"`), its `.ver-current` CSS and its
  now-unused import are gone — no dead code (`mergedProvenance` stays,
  still used by the preview badge title). The installed channel is marked
  by the Installed badge in the channel list. Evidence:
  `journeys/j5-settings-versions.spec.ts`, `VersionSection.disabled.test.tsx`
  (Installed badge / absent line), tour Version frames.


## Addendum: #249 (Version tab: release row shows the version)

- **#249 (Settings → Version release row shows `v<version>`; §4.14):**
  the release channel row reads `release · v<version> · built …`,
  using the version the channel listing already carries
  (`UpdateChannel.version`, no new fetching). Preview rows keep their
  short sha; a release row with no version falls back to today's output
  (sha, then "—"). The row tooltip names the full version on release
  rows, the full commit elsewhere. Evidence: new
  `channelRowMiddle` in `web/src/settings/versionFormat.ts` (+ unit
  test), `journeys/j5-settings-versions.spec.ts` (release `v0.0.1`, no sha;
  preview sha unchanged), J5 (seed + staged fake channels), tour
  Version frames.
- **#250 (update-available icon is a gift; §4.14):** the top-bar
  update icon (`UpdateIcon`, next to Settings) renders the new `gift`
  path in `Icon.tsx` (same 16×16 stroke style) instead of the `upUp`
  chevrons. Behaviour, tooltip ("Update available: vX.Y.Z") and link
  (Settings → Version) are unchanged. Evidence: J5 (gift rect in the
  icon link), tour `start-update-icon-*` frames.


## Addendum: #247 (branch `fix/247-running-indicator`)

- **#247 (start dots and review pill agree; §4.2, §4.1):** the start
  page's Reviews-row processing dots (`guideStatus === "running"`) and
  the review bar's `running · queued` pill counted different things —
  the list derived running from the stored pipeline *stages*, the bar
  from live snapshot *jobs*. A stage can stay `running` with no live
  job behind it (a queued job cancelled before it ran never marks its
  stage), so the list showed dots while the review showed nothing
  running and no pill. Both now count live jobs only
  (`queued`/`running`/`backing-off`): `guideStatusFor`
  (`service/src/reviews/list.ts`) no longer reports running from
  stages, and the guide empty state (`web/src/guide/guideUtils.ts`)
  no longer reports building from a bare `running` stage (the
  some-done/rest-pending hedge for the about-to-queue gap is kept;
  the stage-error paths are untouched). No polling was added. The
  visual tour's `guide-building` seed moved to the done+pending shape,
  since a `running` stage with no live job is now the idle stuck
  state. Evidence: `service/test/reviews-running-247.test.ts`
  (cancel-everything leaves stages running with no live job: list
  reported running pre-fix, agrees post-fix),
  `e2e/journeys/j247-running-agreement.spec.ts` (API agreement sampled
  through a live pipeline and after it drains; a seeded
  running-stages/no-live-job snapshot reads non-running on the list
  and shows no dots and no pill on fresh page loads — the seeded test
  fails pre-fix at the list assertion),
  `src/guide/guideUtils.test.ts` (lone running stage is idle),
  `src/shell/ReviewBar.test.tsx` + `src/shell/jobCounts.test.ts` +
  service `test/reviews-list.test.ts` (unchanged behaviour).
  Full gates not yet run.


## Addendum: #252 (glossary: naming discipline across turns)

- **#252 (glossary; §13 prompts, §7 data model, §4.5 links):**
  L0 `prompts/instructions.md` gains the owner’s Names bullet (codebase’s
  own nomenclature, one term per thing across the guide). `prompts/reader.md`
  builds plotline names and card titles from the code’s own names, keeps the
  Names card as commentary on newly introduced names, and writes the shared
  term list in its existing trailing-data turn (`glossary`: exact name,
  one-line definition, `code:`/`diff:`/`h:` citation, validated like other
  citations with the existing #213 repair turn on a malformed block; no
  extra agent call). The shared type lands in `packages/shared` first
  (`GlossaryEntry`, `normalizeGlossary`, `formatGlossaryForPrompt`,
  `linkGlossaryInHtml`) and the glossary is stored on the review snapshot
  (no backward compatibility: existing reviews simply have no glossary
  until regenerated; no shim). Later turns receive a compact context block
  (names + one-line definitions + use-exact-terms instruction) in per-hunk
  jobs, Ask, Go deeper and concept pages (no new calls/jobs). Card text
  links exact matches in code (web `linkCardBlocks`, first mention per
  card; skips existing links; fenced code blocks and headings untouched;
  inline code spans link); hover shows the definition + citation via
  `HoverPopover`, styled like the citation hover, click reveals the source.
  No check agent. Evidence: `shared/test/glossary.test.ts`,
  `service/test/glossary-252.test.ts` (stored + prompts via fake runner),
  `web/src/guide/glossary.test.ts`, `e2e/journeys/j252-glossary.spec.ts`
  (hover shows definition + citation), `e2e/glossary-tour.spec.ts`
  (links + hover open, 1440/960 light/dark, `checkLayout`).
  Full gates not yet run.

## Addendum: #301/#302/#303/#304/#305 (branch `feat/301-thread-polish`)

- **#301 (thread polish):** the “Ask about this” header button is gone
  (the Reply box asks the agent); reply avatars sit inline in the first
  line with the kind badge and the body uses normal padding (no avatar
  column); threads use the neutral card surface with a thin `--line`
  border while the `.on` focus state keeps an accent border + soft ring
  in every theme and mode; the sparkle stays only as the AI avatar and
  Second opinion / Summarize get their own `second` / `summary` icons
  (same 16x16 stroke style). Evidence: `ThreadView.test.tsx` (removal +
  inline-avatar layout), `journeys/j10-suggested.spec.ts` (#301 in-thread
  Ask flow),
  thread-polish tour frames (rest, focused, Ask + follow-up, comment
  thread, both new icons).
- **#302 (thread links vs glossary):** collapsed-thread marks
  (`mark.anc.exl[data-jump]`) in guide prose get the highlight + glyph
  via `ensureThreadGlyphs`; the thread preview shows kind badge, avatar
  and reply count; glossary previews get the Glossary label (chip change
  is #304). Evidence: journey J302, tour frames.
- **#303 (cross-node quotes):** the anchor matcher normalizes whitespace
  on both sides and maps back to raw per-node segments, so quotes
  spanning code/emphasis/links resolve instead of raising the duplicate
  fallback chip (recorded-offset verification already normalized; the
  text-match path did not). The fallback chip itself is neutral, not
  amber. Quoted agent (explain/ask) threads also render no `.th` chip:
  those chips belong to GuideThreads, which only tracks threads with a
  reviewer comment — an agent thread showed its inline mark *and* a
  `.th` quote chip (the thread twice). Evidence: `anchor.test.ts`
  whitespace suite (3 fail pre-fix), `Markers.test.tsx` (comment thread
  keeps its chip; explain/ask render none), journey J303 (no
  `[data-fallback]` and no `[data-tfallback]`), tour frame.
- **#304 (glossary chip):** the glossary popover shows the shared compact
  prose chip (`citationRange`, line range, click goes to source) instead
  of the label + snippet button; the Glossary label and hint stay.
  Evidence: J252 extension (label, chip, no snippet, click lands on the
  source line), tour frame.
- **#305 (list citations):** `uncoveredListCitations` (pure) finds
  block-level sources no item shows; `BlockView` renders them inline at
  the end of the last `li` — per-item chips stay, no row below the list
  (both list kinds; nested markup and trailing code/links flow inline).
  Note: the replay demo's lists are all fully covered per-item, so no
  demo frame shows the new chip — placement is proven by the render
  unit test. Evidence: `BlockView.list.test.tsx`, journey J305, tour
  frame of a cited list.

## Addendum: #255 (branch `feat/255-code-highlight`)

- **#255 (syntax highlighting for code blocks in documents and guide
  cards):** `BlockView`'s `<pre class="code">` rendered
  `escapeHtml(code)` and ignored `CodeBlock.language`. Code blocks now
  highlight with the same Shiki setup, themes and language loader as
  the diff (`source/diff/highlight/shiki.ts`): first paint is the plain
  escaped text, then token spans swap in (same `shk-*` classes, plain
  runs spanless, lines joined with `\n` — colours alone change, so no
  layout shift). Fence tags map through `normalizeCodeLanguage`
  (`language.ts`); missing or unshipped languages stay plain text.
  The highlighted DOM keeps the same text content, so selection
  offsets for anchoring are unchanged; guide anchor passes
  (`GuideThreads`, `ExpansionHighlights`) re-run on highlight
  completions like the diff pass, and the code swap waits for an
  active code selection to clear (bounded). Code blocks stay excluded
  from glossary-term links (untouched path for #252); the review top
  bar is untouched (#254).
  Evidence: `source/diff/highlight/codeBlock.test.ts` (alias mapping +
  unknown/missing fallback, real Shiki),
  `e2e/journeys/j255-code-highlight.spec.ts` (python block upgrades
  with identical text, unknown block stays plain, selecting inside the
  highlighted block and commenting places `mark.anc[data-thr]` in the
  `pre`), `e2e/visual-tour-255.spec.ts` (guide card with code +
  document with python/unknown blocks, 1440/960 light/dark, with
  `checkLayout`; screenshots in `packages/web/visual-tour/255/`).
  Full gates not yet run.


## Addendum: #254 (document name in the review bar; branch `fix/254-document-name`)

- **#254 (document reviews named by the document; §4.1):** the review
  bar shows a document icon plus the document's short name
  (`DocumentContent.title`, the H1/first heading — no filename is
  stored, so the title is the name) instead of the first context repo,
  with an ellipsis and the full name on hover (`.docid`/`.docname` at
  the theme's small control height, centred like #245). PR and branch
  reviews are unchanged. The same name appears in the Documents screen
  list (document icon + title in `SessionRow`) and the browser tab
   (`document.title` set to the document name on document reviews).
   Evidence: `src/shell/ReviewBar.test.tsx` (icon + name, no PR link,
   no Refresh, tab title), `e2e/journeys/j222-document.spec.ts` (bar
   icon + name, list entry, `toHaveTitle`, plus `reviewbar-doc-*`
   theme frames with `checkLayout` in Default/Studio/Console).
   Full gates not yet run.

## Addendum: #267 (cite hunks, never "commit N"; branch `fix/267-commit-refs`)

- **#267 (commit refs; §13 prompts, §9 context):** option 1, prompt
  only. L0 `prompts/instructions.md` gains the shared rule (cite the
  hunks themselves with their `h:`/`diff:` links, never a commit by
  position; name a commit by its subject only when the commit itself is
  the point). `prompts/reader.md` repeats a short line where the commit
  list is presented. The model's commit list itself is no longer
  numbered: `buildCommitsSection` (`service/src/context/layers.ts`)
  renders plain bullets (`- <sha> <subject>`) in the same landing
  order. No data-shape change, no new mechanism, no new ID kind, no UI.
  Evidence: `service/test/prompts.test.ts` ("cards cite hunks, never
  commit positions"), `service/test/commits-193.test.ts` (bullets, never
  numbered), prompt goldens (`reader.md`, `base_pack.md`,
  `instructions.md`). No journey or tour (no UI change). Full gates not
  yet run.

## Addendum: #279 (native pi runner, RPC mode; branch `feat/279-pi-runner`)

- **#279 (pi provider; §6 agent runner, §4.14 settings, §12 models):** a
  second `AgentRunner` (`packages/service/src/agent/pi/`, no ACP import)
  driving the user's own `pi` binary as `pi --mode rpc` (one child process
  per Unvibe session). Nothing in the product depends on pi: it appears in
  the model pickers (`GET /api/providers`) and as a readiness/Doctor check
  only when its binary is detected; claude/codex behaviour is unchanged.
  Evidence: `service/test/pi-runner.test.ts` (19 tests — fake pi RPC
  process speaking pi's JSONL protocol: streaming, tool calls through the
  real MCP mount (registry + streamable-HTTP route, no stub), fork
  cache-key passing, resume after restart, cancel, usage split, read-only
  vs full-access tool lists, dead-secret load failure, unknown-model
  rejection, static fallback, effort levels, login probes) plus
  `web/e2e/journeys/j279-pi.spec.ts` (real service with the fake pi on
  PATH: providers list, Settings pickers, a demo review run, Doctor rows;
  and the no-pi case). Live runs only through the new
  `mise run test:live:pi` task (`service/test/pi-live.test.ts`, gated on
  `UNVIBE_PI_LIVE=1`, not run here). Mechanism verified against real pi
  1.4.0 offline (scratch HOME, no model calls): the pre-fix extension
  fails to load against the real mount with the live-run error
  (`Unexpected token 'e', "event: mes"... is not valid JSON` — the mount
  answers POST with SSE, the extension parsed plain JSON); the fixed
  extension (`agent/pi/extension.ts`, shipped as a string, loaded with
  `-e`) parses SSE `data:` lines (plain JSON still accepted), sends
  `notifications/initialized` without an id (the mount answers 404
  otherwise), and loads cleanly. The bundled extension bridges the
  per-session MCP servers as bare tools, replaces `read`/`ls` with
  worktree-bound versions in the read-only posture, and stamps the fork's
  `prompt_cache_key` to the base's id (`before_provider_request`); forks
  use CLI `--fork`, resumes CLI `--session` (full path). Full gates not
  yet run.

  Follow-up (empty-text live failure, branch `fix/279-pi-text-events`):
  the post-SSE-fix live run returned empty text on the first prompt
  (`expected '' to match /ready/i`). Reproduced offline against real pi
  1.4.0 with a loopback fake model backend (scratch HOME, fake auth, no
  spend): the happy-path event stream parses fine, so the runner now
  treats every other pi shape defensively — provider errors from
  `message_start`, `message_update` (`assistantMessageEvent` type
  `error`), `message_end` and `turn_end` all surface as `error` events
  (never silent empty text), and an assistant message whose text never
  streamed as deltas is still yielded from its content (the authoritative
  copy in `message_end`/`turn_end`). The fake pi emits the captured real
  1.4.0 shapes (system/user framing, text_start/end, content-bearing
  ends, toolcall_start/end, arg-less `tool_execution_end`, toolResult
  messages, `turn_end`, full `agent_end`; scripted `{error}` and
  `{text, noDeltas}` steps guard the new paths — 21 unit tests), and the
  live test taps raw RPC events (`onRpcEvent`) and dumps them redacted
  to a scratch file plus the test output on any failure. Offline
  evidence: real `PiAgentRunner` + real pi 1.4.0 + fake backend + real MCP
  mount returns "ready" (`text,usage,done`; input 90 net, 10 cached
  read, 5 output). The live re-run still needs the owner's go.

## Addendum: #348 (pi runner: reader turns go silent after tool calls; branch `fix/348-pi-tool-stall`)

- **#348:** a live reader-like turn (12 concurrent review-tool calls)
  completed in ~10s for ~$0.0008 and did not reproduce the silence, so
  the fix is defensive at every layer of the hang chain (any stuck MCP
  call, unclosed SSE stream, or silent provider previously waited out
  the 10-minute `waitForCount` before failing).
- Extension (`pi/extension.ts`): every MCP bridge call shares one
  deadline (`UNVIBE_PI_TOOL_TIMEOUT_MS`, default 60s — loopback calls
  measure ~15-30ms), covering both the fetch and the SSE body read; a
  bridge `execute` never rejects anymore but returns an `isError` tool
  result, like the read-only `read`/`ls` replacements. Env-gated
  per-call log (`UNVIBE_PI_TOOL_LOG`: tool, start, end, size, error).
- Runner (`pi/pi-runner.ts`): the per-turn wait is now a silence
  watchdog (`noEventTimeoutMs`, default 120s — worst observed
  inter-event gap ~2.3s, any event resets it) that fails the turn with
  `pi stopped sending events for Ns [after tool "name"] (last event:
  type)` instead of the silent 10-minute wait.
- Tests: `pi-extension.test.ts` (real generated source against a stub
  MCP mount: normal, JSON-RPC error, hanging call, log line);
  `pi-runner.test.ts` gains the silence shapes (`startHang` fake-pi
  step) plus the unaffected normal path. Full gates not yet run.

## Addendum: #297 (branch `feat/297-pr-list-more`)

- **#297 (start-page PR paging + author search; §4.2):** the start
  screen's PR lists were capped at 30 with no way past it, and the
  author filter (#228) only knew the authors in the loaded rows.
  Both halves are built (roughly equal effort — shared paging/search
  plumbing plus one UI control each — so neither was a third or less
  of the other): Load more re-fetches with a doubled page
  (30 → 60 → 120 → 200; `gh pr list` has no offset, so a larger
  `--limit` is the paging mechanism), and typing a login in the new
  search box fetches that author's PRs from GitHub on Enter
  (`gh pr list --author`) instead of filtering the loaded rows.
- Contract (`packages/shared/src/api.ts`, changed first): `GET
  /api/repos/:id/changes` takes `limit` (clamped to `[1, 200]` by the
  pure `normalizeChangesLimit`, default 30) and `author` (trimmed by
  `normalizeChangesAuthor`, blank means absent); every PR-list call
  carries `--limit`, and the review-requested searches carry
  `--author <login>` when set ("Your PRs" stays `--author @me`).
  `RepoChangesResponse` gains required `hasMore` (true when a PR list
  filled its page). No stored data changes shape.
- Web (`StartPage.tsx`): one "Load more PRs" button right after the
  last PR section (owner decision: after the requested-review groups,
  before "Recent branches") while `hasMore` holds (the author options
  grow with the new rows); one author combobox in the select's place,
  at its size and style — at rest it shows the choice, typing filters
  the known authors and picking one is the #228 client-side filter,
  Enter on an unlisted login commits the server search (Show-all or
  picking from the list clears it; the search never crosses repos and
  is never written to the kept lists in `keptChanges.ts`; the draft
  text is never saved, only the committed choice persists as before).
  A search matching nothing names the login with a Show-all way back.
  #228's counts/persistence and #281's layout are untouched. Evidence: shared
  `test/changes-query-297.test.ts`, service
  `test/changes-paging-297.test.ts` (limit forwarded, `hasMore` on a
  full page, clamp, author scoping of the requested searches only),
  web `src/start/StartPage.loadmore297.test.tsx` (Load more doubles
  the limit and grows the authors; typing filters the known authors
  and Escape drops the draft; picking a listed login filters
  client-side; Enter on an unlisted login fetches it; unknown login
  names itself with a way back), journey
  `e2e/journeys/j297-pr-list-more.spec.ts` (real service + fake `gh`
  honouring `--limit`/`--author` over 35 made-up PRs: Load more
  brings in rows past 30 with their new authors; typing filters the
  dropdown; typing an absent login fetches that author's PRs; the
  single control fits its card; `checkLayout` on every frame), tour
  frames `packages/web/visual-tour/start-pr-list-more-*` and
  `start-author-combo-*` (git-ignored). Full gates not yet run.

## Addendum: #311 (branch `feat/311-data-reset-warning`)

- **#311 (warn before and after an update that needs a data reset):**
  `DATA_FORMAT = 1` (flat-threads shape, v0.0.12) lives in
  `packages/shared/src/data-format.ts`, with the bump rule recorded in
  `AGENTS.md` next to the no-backward-compatibility rule. The service
  stamps it as SQLite `user_version` when it creates data
  (`src/data-format.ts`: `checkDataFormat` / `stampDataFormat` /
  `moveDataAside`, read-only checks — the stored DB is never opened
  for writing on a mismatch).
- **After an update:** on start a mismatch (different stamp, or data
  with no stamp — every pre-#311 data dir) starts a blocked
  generation: the app shows the full-page notice
  (`packages/web/src/data-format/DataFormatNotice.tsx`) instead of
  the normal UI, with **Export Outbox first** (combined #223 export
  over all reviews, read read-only from the stored DB,
  `GET /api/data-format/outbox`) and **Reset** (`POST
  /api/data-format/reset`: the data dir is moved to a dated sibling
  `*.bak-<timestamp>`, never deleted, the token is carried into the
  fresh dir, and the service restarts in-process on the same port and
  starts fresh). `unvibe doctor` reports match / mismatch / none;
  `unvibe reset-data [--yes]` does the same move from the CLI,
  refuses while the service runs with stop-first guidance, and asks
  for confirmation without `--yes`.
- **Before an update:** the target build's format rides its package
  record (`unvibe.dataFormat`, written by `scripts/release.mjs` from
  the shared constant) through `UpdateChannel.dataFormat` /
  `UpdateBuildInfo.dataFormat`. The shared switch core refuses a
  format-changing install until the user confirms; the CLI spells it
  as `unvibe update <channel> --yes`, and Settings → Version shows
  the reset warning as a warn icon in the target's row (the full
  "Needs a data reset (format X → Y)" text in its title and
  aria-label, #472 — the old warn line and its Export drafts action
  are gone), sends `acceptDataReset`, and the switch route re-checks
  server-side (409 without it). An unreadable target format cannot
  warn — the switch proceeds and the new build's own gate catches a
  mismatch on start.
- **Release notes:** `scripts/release-notes.mjs` adds a "Data reset
  needed" section (exact update + reset commands) whenever
  `DATA_FORMAT` at the new tag differs from the previous tag
  (unstamped counts as 0), via the pure helpers in
  `scripts/release-notes-lib.mjs`.
- **Release notes in every build (#330):** `release-notes.json` ships
  inside previews and releases (generator
  `scripts/generate-release-notes.mjs`, helpers
  `scripts/release-notes-gen-lib.mjs`; previous build = always the
  newest `v*` tag reachable from HEAD, on every channel). Publisher entries (`--notes-file` on `preview:publish` /
  `release:tag`) merge over generated one-liners. Release notes live
  only in Settings → Version, per channel (fetched on Notes open only,
  plain text; no current-build block); `release-notes.mjs` renders the
  GitHub body from the same file.
  Evidence: `test/release-notes-gen.test.ts`, journey
  `e2e/journeys/j330-release-notes.spec.ts`, visual-tour frame
  `version-notes-1440-light`.
- Evidence: shared `test/data-format.test.ts`; service
  `test/data-format.test.ts` (check states, stamp, move-aside never
  deletes + collision, combined export, doctor line),
  `test/reset-data.test.ts` (CLI flow incl. running-service refusal
  and a real `runDoctor` on a scratch dir, notes section),
  `test/update.test.ts` (format-changing target refused until
  accepted; no npm run before that); journey
  `e2e/journeys/j311-data-reset.spec.ts` (seeded unstamped data dir:
  notice, Export download contains the draft, Reset moves the data
  aside and the fresh start page loads, format then matches); tour
  frames `packages/web/visual-tour/data-reset-notice-1440-{light,dark}.png`
  (git-ignored), both inspected. No conversion or migration anywhere:
  unreadable data is moved aside, never read into the new shape.
  Full gates not yet run.
- **Owner follow-ups (branch `fix/311-notice-in-app`):** the notice
  now replaces the start page's content inside the normal app frame
  (top bar visible but `aria-disabled`/unfocusable/unclickable and
  muted, disco-ball art, 760px start column, existing Card/Button/
  heading components); deep links land on the same notice; after a
  Reset the browser lands on `/`. The Export card only shows when
  the read-only count (`outboxCount` on `GET /api/data-format`) is
  above 0, with the count in the button ("Export 1 unposted draft");
  at 0 only Go back / Reset show — the pre-update confirm follows
  the same rule. The switch outcome now records `fromVersion` /
  `toVersion`, and the notice offers **Go back to <version>** from
  that record through the existing update path (`POST
  /api/data-format/go-back`: pending switch + helper + shutdown,
  data untouched, `acceptDataReset`); when the previous build is
  unknown it shows the copyable terminal command instead (era tag
  for unstamped/format-1 data), and `unvibe doctor` prints the same
  command on a mismatch. Evidence: service
  `test/data-format-routes.test.ts` (count read-only — DB bytes
  unchanged — previous picking known/unknown, go-back commits the
  switch with nothing moved aside), journey
  `e2e/journeys/j311-data-reset.spec.ts` (three cases: with drafts,
  without drafts incl. deep link, and the go-back helper drill on a
  scratch HOME/data dir/prefix with byte-identical data), tour
  frames `data-reset-notice-1440-{light,dark}.png` re-inspected.
  Full gates not yet run.
- **Owner follow-up (#473, branch `fix/473-reset-notice`):** the
  notice is shortened per the approved mockup
  (`docs/mockups/473/mock.html` + `mock.png`): an h1 "Reset needed",
  a muted "Your data is format X; this version reads format Y." line
  (unstamped data keeps the "before data formats were stamped"
  shape), the primary "Reset and start fresh" inline-confirm button
  with small muted "Old data is moved aside, not deleted." directly
  under it, a thin rule, then "Or go back:" with the copyable install
  command and Copy button (previous channel unknown) or "Or go back to
  <channel>" with the existing in-app go-back button in the same spot
  and footprint (previous channel known). The "no conversion" sentence,
  the traces sentence and the "Prefer a terminal?" footnote are gone;
  Export, the reset move-aside and the go-back behaviour are unchanged,
  in the app's real styles (no new CSS). Evidence: journey
  `e2e/journeys/l10-recovery.spec.ts` (heading, format line, button
  text, caption geometry under the button, copy command shape,
  known-variant row, same-footprint rows, removed sentences absent),
  side-by-side frames `test-results/473-build/side-{unknown,known}.png`
  (inspected before any test suite ran), tour `data-reset-notice`
  expected text updated to the new heading. Full gates not yet run.
- **Owner follow-up (branch `fix/311-notice-card-width`):** the
  notice column is sized to the text's measure (720px, the heading's
  single-line width) instead of the 760px start column, so the
  Export / Go back / Reset cards' outer edges line up with the
  heading and paragraphs instead of extending past the wrapped
  text. One shared width rule (the `.doc` max-width in
  `DataFormatNotice`); contents, buttons and behaviour unchanged.
  The j311 journey asserts every card's left/right edges match the
  heading's within 1px at 1440px and 800px, and the tour scene adds
  `data-reset-notice-800-{light,dark}.png` frames. Full gates not
  yet run.
- **#314 (guide blocks from markdown-it tokens; §4.4):** the block layer
  (`parseBlocks` in `packages/shared/src/content/parse.ts`) is rebuilt on
  markdown-it's block tokens instead of the hand line scanner, so a blank
  line no longer ends a list: a loose numbered list ("1. a", blank line,
  "2. b", …) is one `list` block rendering as one `<ol>` numbered 1–4,
  not several one-item lists each rendering "1.". Ordered lists keep
  their start number (`ListBlock.start`, absent means 1, rendered as
  `<ol start>`), continuation paragraphs / nested lists / fences / tables
  inside items stay inside the item, and every other convention is
  unchanged (per-paragraph/item citations with the block union, `[[…]]`
  tokens, d2 fences with `link:` cites and caption, mermaid as code,
  asides, callouts, follow-ups, title fallback and echo strip, card
  splitting). Block IDs stay stable on append (a growing loose list
  keeps its ID). No stored-shape break: `start` is absent on older
  snapshots, which render exactly as before, so `DATA_FORMAT` stays 1.
  Evidence: shared `test/content-parse.test.ts` "parseBlocks lists"
  (loose/tight ordered/unordered, continuation, nested, list+paragraph,
  start 3 with round trip, fence in item, per-item citations, ID
  stability, `:::` adjacency, citation round trip) and web
  `BlockView.list.test.tsx` `<ol start>` rendering; journey
  `e2e/journeys/j314-loose-lists.spec.ts` (real service over a seeded
  review: one `<ol>` with four `<li>`, no `start`, texts 1–4 in order)
  with tour frame `packages/web/visual-tour/314/loose-list.png`
  (git-ignored), inspected. No existing parse test encoded the bug, so
  none changed for it. Full gates not yet run.

## Addendum: #317 (branch `fix/317-code-citation-file-tab`)

- **File-tab scroll (§7/§9):** a `code:` citation into a file outside
  the diff now scrolls the cited range into view (centred). The old
  code marked the range scrolled before checking the row existed, so
  on any file whose cited lines arrive in a later 200-line slice the
  scroll fired against a missing row and never retried. The scroll
  now waits for the cited row, retries as slices land, and re-scrolls
  when a later citation names a different range in the already-open
  tab.
- **File-tab syntax highlighting (§7):** file-tab lines carry the
  diff's Shiki highlighting (same grammar choice from the file name,
  same CSS-variable theme, so light/dark and UI themes match the
  diff). Tokenising happens in 200-line windows — the cited range's
  window first, the rest by distance — each awaited, so a large file
  paints plain immediately and colours land progressively without
  blocking the UI; unknown languages stay plain.
  Evidence: web `src/source/file/highlightWindow.test.ts` (clamping,
  window coverage/order) and journey
  `e2e/journeys/j317-file-tab-scroll-highlight.spec.ts` (real service:
  citation to line 2500 of a 3000-line non-diff file asserts the row
  is inside the pane, the pane scrolled, and `shk-*` tokens render;
  a second citation to line 120 re-scrolls). Full gates not yet run.

## Addendum: #321 (branch `feat/321-stacked-prs`)

- **Stacked PRs:** badge `position/size` in a colour hashed from the
  stack root (fixed 8-colour palette, light/dark pairs) on the start-page
  PR lists, the Reviews list and the review header; clicking opens a
  popover listing the stack in review order (base branch at the bottom,
  current PR marked, siblings named) where each entry opens that PR's
  review, starting one if needed. Inferred stacks carry a `~` marker.
  Follow-up: in the review header the badge sits inside the repo#PR
  button, right after the PR number; clicking it still opens the
  popover instead of the PR link.
- **Native stacks finding:** GitHub GraphQL exposes
  `PullRequest.stack { number, size, baseRefName, entries { position,
  pullRequest } }` and `PullRequest.stackEntry { position }` (verified by
  introspection with `gh api graphql`, GITHUB_TOKEN unset, 2026-10-31).
  The service prefers native data and falls back to implicit inference
  from one paged `repository.pullRequests` query per repo, fetched only
  on page load/Refresh (`GET /api/repos/:id/stacks`). No stored shape
  changes, so `DATA_FORMAT` stays 1.
- Evidence: shared `test/stacks.test.ts`, service
  `test/stacks-321.test.ts`, journey `e2e/journeys/j321-stacked-prs.spec.ts`
  with frames `packages/web/visual-tour/stack-list-1440-light.png` and
  `stack-popover-1440-light.png` (git-ignored), inspected. Full gates not yet run.


## Addendum: #322 part 1 (branch `feat/322-chrome-extension`)

- **Chrome extension (PR button):** an MV3 extension in `extension/`,
  loaded unpacked, adds "Review in Unvibe" / "Open review" to GitHub PR
  pages. Only the background worker talks to the local service, reading
  the `__unvibe_token` cookie via `chrome.cookies` and sending it as
  Bearer to loopback; the content script holds no token. The service
  allowlists the exact pinned extension origin for
  `GET /api/extension/pr-status` only (CORS + origin gate;
  `UNVIBE_EXTENSION_ID` overrides, never a wildcard), and `/open?pr=…`
  opens or creates the review (cloning an unknown repo) and redirects
  to it. Part 2 (side panel) is not built.
  Evidence: unit tests `packages/shared/test/extension.test.ts`,
  `packages/service/test/extension-322.test.ts` and the extension cases
  in `packages/service/test/host.test.ts`; Playwright
  `packages/web/e2e/extension-322.spec.ts` (unpacked extension on a
  local github.com fixture against the real service with stub `gh`)
  with frame `packages/web/test-results/extension-button.png`,
  inspected. Full gates not yet run.
- **#322 security fix (same branch):** `GET /open` no longer mutates —
  it redirects to an existing review or renders an in-app confirm
  page; only a `POST /open` from the app origin (loopback Host/Origin
  gate plus token) clones/creates. The extension opens `/open` and the
  user confirms in the app (no worker POST endpoint). Evidence:
  `extension-322.test.ts` (cross-site GET shows confirm, records no
  repo/review; foreign POST 403; app POST creates; existing review
  redirects) and the extension Playwright journey (cross-site link
  from the fixture page, confirm click, straight redirect once the
  review exists).

## Addendum: #327 (branch `fix/327-guide-subheadings`)

- **Guide sub-headings (§4.4):** `###` headings (and deeper, rendered the
  same) inside a card are now a real `heading` block in the shared content
  model instead of plain paragraphs; `##` card splitting and
  `### Follow-ups` are unchanged. `BlockView` renders them as
  `h3.subhead` (15px, semibold, sans, `--ink`, 18px above / 6px below),
  and `renderMarkdown` round-trips them as `###`. Additive block kind
  only: stored guides keep their existing blocks, so `DATA_FORMAT` stays 1.
  Evidence: shared `test/content-parse.test.ts` "parseBlocks sub-headings"
  (levels, inline/citations, round-trip, Follow-ups and `##`/`#`
  unchanged), web `BlockView.heading.test.tsx`, targeted service tests
  (`pipeline` snapshot equivalence, `validate`, `snapshot`,
  `second-opinion`), and the visual-tour 1440-light pass asserting the
  Decisions card's `Invariants` / `Known uncertainties` / `Interfaces`
  sub-headings, frame `packages/web/visual-tour/guide-decisions-1440-light.png`
  (git-ignored), inspected. Full gates not yet run.

## Addendum: #322 part 2 (branch `feat/322-side-panel`)

- **Side panel + web reviews:** MV3 side panel (one thread per page on a
  `web` review kind, hash-based capture staleness), Settings → Extension
  (active-repo checkboxes defaulting to the 3 most recent, panel model
  picker defaulting to muse-spark, install help with the shipped folder,
  Show folder/Copy path, three steps, connected status from the last
  worker call in memory, reload note), web threads never in Reviews (they list under Documents in a
  Web pages group), and quote clicks that say
  "not on the page any more" when the quote is gone. Panel reads stay
  inside active-repo worktrees (realpath lockdown, read-only always,
  repo-qualified citations); one agent turn per ask, no background
  passes. `extension/` ships in the npm tarball and the global-install
  check asserts it. Live check (separate $0.25 cap): muse-spark passed
  5/5 fixture questions for $0.0052; the owner's rerun model is pending.
  Additive Settings fields + a new snapshot shape only, so
  `DATA_FORMAT` stays 1. Evidence: `webdoc.test.ts`,
  `panel-322.test.ts`, `extension-322.test.ts`, journeys
  `j322-extension.spec.ts` + `extension-panel-322.spec.ts` (frame
  inspected), `check-global-install` green. Full gates not yet run.

## Addendum: #335 (branch `fix/335-extension-start-review`)

- **Extension starts the review via the worker:** the button no longer
  opens `/open`. The background worker POSTs the PR URL to the new
  `POST /api/extension/open` (Bearer [REDACTED] exact allowlisted extension
  origin, same gate as pr-status/panel) and opens the answered
  `/review/<id>` directly — no confirmation step. The endpoint clones
  an unknown repo first and reuses an existing review, sharing the
  `POST /open` open path. Failures (service down, clone error) answer
  `{ ok: false }` and show an honest state on the button, never a blank
  tab. `/open` keeps the confirm step for plain links only: `GET /open`
  still never mutates (existing review redirects; anything else redirects
  to the `/open/confirm` web-app route), and the confirm now renders
  inside the app frame (top bar, app styling) with a Start button that
  POSTs to `/open` and navigates to the review. No stored-shape change,
  so `DATA_FORMAT` stays 1. Evidence: `extension-322.test.ts` (new
  endpoint creates/reuses with Bearer [REDACTED] extension origin, foreign
  origin/tokenless 403/401, GET still read-only) and Playwright
  `e2e/extension-322.spec.ts` (button lands on `/review/<id>` with no
  confirm; plain link shows the styled confirm and creates on Start;
  unknown origin refused on both worker endpoints) with frame
  `packages/web/test-results/open-confirm.png` (git-ignored), inspected.
  Full gates not yet run.

## Addendum: #346 (branch `feat/346-inline-confirm`)

- **One shared inline confirm:** `InlineConfirm` in
  `packages/web/src/ui/index.tsx` (styles in `ui.css`) owns the
  idle → confirming → running → confirmed / error machine. The
  action button expands in place into a dark pill ("Confirm
  <action>" + ✓ + ✕, right-anchored overlay so neighbours never
  shift), focus moves to ✓, then a green-✓ "Confirmed" flash before
  the result takes over. Escape, ✕, outside click or ~4.5 s without
  interaction cancels (focus returns when it was inside); a rejected
  action stays inline with `role="alert"` until the user retries or
  cancels. The group carries "Confirm <action>: confirm or cancel"
  on a polite live region; `danger` keeps a warn-coloured edge;
  idle is overridable (`idleRender`) for the toolbar icon button.
  Converted: Reviews/Documents remove (was the `confirm-pop`
  popover, now removed with its CSS), Settings → Data reset, the
  data-format Reset, repo remove (sticky refusal now the pill
  error), and the top-bar Re-do guide (#345's interim Re-do/Cancel
  swap, via `idleRender`; what-is-lost copy in the accessible
  name). Not converted, with reasons: Version switch/update
  confirm + blocked-jobs panel and full-access enable (more than a
  yes/no — format warning/export/refusal list, long warning
  acknowledgement); thread/comment delete, Reset demo and draft
  discard (no popout today; adding confirms is out of scope). No
  `window.confirm` anywhere.
- Evidence: `src/ui/InlineConfirm.test.tsx` (10 tests incl.
  StrictMode double-mount, timeout reset, sticky error), updated
  `ReviewBar.test.tsx` + `GuideLoading.test.tsx`, new real-service
  journey `e2e/journeys/j346-inline-confirm.spec.ts` (review +
  document remove through the pill, Escape/outside cancel, API
  cross-checks), reworked J14 (re-do through the pill) and J225a
  (pill-in-row geometry), mock `start.spec.ts`,
  `journeys/j11-settings-combos.spec.ts` and
  `journeys/j14-diagrams-debug-redo.spec.ts`, tour frames `start-remove-idle`,
  `start-remove-confirm`, `start-remove-confirmed` and
  `redo-topbar`, `redo-confirm`, `redo-result` at 1440 light/dark
  (inspected). Full gates not yet run.

## Addendum: #346 follow-up — Version Switch and Full access use the inline confirm (branch `fix/346-switch-fullaccess-confirm`)

- **Version Switch/Update** is the shared `InlineConfirm`
  (`placement="stack"`): idle "Switch"/"Update" expands to "Confirm
  switch"/"Confirm update" ✓ ✕, then "Switching…"/"Updating…"
  while a sticky toast owns the restart wait (#472: it stays up until
  the page reloads; an error replaces it with an error toast) — no
  inline status line. The restart/backups note moved to the button
  tooltip and the pill's accessible name. A format-changing target
  gets a small warn icon in its row ("Needs a data reset
  (format X → Y)", real from/to formats, in its title and aria-label;
  the row stays one line) — the old warn line under the row and its
  "Export N drafts" action are gone. The `debug` pill on the
  release-debug row is gone too (the name already says debug).
  Blocked-jobs handling is unchanged (the refusal panel with
  "Switch anyway" + Cancel replaces the pill), as are the rollback
  and the Last-switch outcome line (a rollback also toasts its
  reason).
- **Full access enable** is the shared `InlineConfirm`
  (`placement="stack"`, `danger`): "Confirm full access" ✓ ✕ with
  one short visible line ("The review helper can run shell
  commands, git and gh as you, and reach the web."); the full
  `FULL_ACCESS_WARNING` lives in the tooltip and the pill's
  accessible description. Turning off stays a direct button (the
  safe direction, error below).
- Not converted, with reasons: thread/comment delete, Reset demo,
  draft discard (still no popout — adding confirms stays out of
  scope); job Cancel (time-sensitive); Submit review (own preview
  dialog, posts through the Submit path); OpenConfirmPage Start
  review (the page itself is the confirm); Personas edit-cancel,
  PR clone-offer dismiss, BlockedPanel Switch anyway/Cancel (a
  refusal panel, not a generic confirm); DataFormatNotice Go back,
  Access turn-off (safe directions, data untouched / access
  reduced). No `window.confirm` anywhere.
- Evidence: `journeys/j5-settings-versions.spec.ts` (inline confirm
  incl. Escape cancel, no-drafts warn line, failed-switch rollback), new J5 "version data-format warn line"
  journey (real service, one short line + no Export without
  drafts), reworked J11 full-access + repo/data-reset steps through
  the pills, updated disabled `VersionSection`/`AccessSection`
  unit tests, tour frames `version-row-idle`,
  `version-row-reset-warn`, `version-row-confirm`,
  `full-access-confirm` at 1440 light/dark (inspected). Full gates
  not yet run.

## Addendum: #349 step 1 — Personas model, Settings UI, prompt composition (branch `feat/349-personas-step1`)

- **Persona model:** `Persona` in `packages/shared/src/personas.ts`
  (id, name, provider + model, required lens, optional card
  instruction, enabled, auto colour). Colour comes from the fixed
  `PERSONA_COLORS` sequence in creation order (`nextPersonaColor`
  hands out the first unused one); never user-picked, no icons —
  the AI avatar is recoloured wherever the persona speaks (step 2).
  Definitions live in `Settings.personas`, seeded with the built-in
  Second opinion (codex/gpt-6.1-sol; lens + card instruction carry
  today's "check" behaviour verbatim in the new vocabulary). After
  seeding it is ordinary data: editable and deletable like any
  other persona.
  (Issue #379 seeds the fixed Guide first; see its addendum.)
- **Settings → Personas:** new section + tab (`PersonasSection.tsx`,
  after Models) following the #328 `Field` row layout (label left,
  control right, help + status under the label): name, provider +
  model (per-provider list, adapter errors inline), lens, optional
  card instruction, enabled. Add/edit PUT the whole list; delete
  goes through the shared #346 `InlineConfirm` (`placement="stack"`,
  in the row like the repo remove). At the time the model pickers
  stayed main/small only; issue #379 later moved the main picker
  into the fixed Guide entry (see its addendum). Persona models are
  validated like roles on save (never persist a model no adapter
  offers).
- **Prompt composition (owner decision 2026-11-03):** L0 base
  instructions (shared, unchanged) + persona lens (system prompt,
  every task) + shared task template. New `prompts/persona_card.md`
  (tier `persona`): "here is the guide's version of this card;
  write your version"; the persona's card instruction overrides the
  default, empty means the default. `buildPersonaCardPrompt` in
  `packages/service/src/prompts/personas.ts` composes system + turn.
- **Second-opinion special-casing removed:** the `secondOpinion`
  model role (store/defaults/effective/routes/readiness), the
  blind/check prompts + `SecondOpinionMode`, `SecondOpinionResult`
  + verdict, the `secondopinion/` base session, the card/finding
  controls and result blocks, the MCP `second-opinion` role (all
  sessions share one tool surface now), the `agents-distinct`
  readiness check, the `second_opinion` action + `second-opinion`
  job kind, `test:live:second-opinion` + script, and the 3
  fixture recordings + manifest entries.
- **Data format 1 → 2:** `Settings` gains `personas`, loses the
  `secondOpinion` role; stored guide content loses
  `secondOpinions`. Stamped on fresh data; e2e seeds stamp via the
  shared constant.
- Evidence: `packages/shared/test/personas.test.ts` (validation +
  colours), `packages/service/test/personas-349.test.ts`
  (composition for built-in + custom, settings CRUD routes), new
  real-service journey `e2e/journeys/j349-personas.spec.ts`
  (built-in present, add/edit/delete with the Escape path, API
  cross-checks; no persona run — step 2), reworked J2 (finding +
  card flows gone), tour frames `personas-1440-light`,
  `personas-1440-dark`, `personas-delete-confirm` (inspected).
  Full gates not yet run.

## Addendum: #349 step 2 — Personas run on cards (branch `feat/349-personas-step2`)

- **Persona run:** the card toolbar gains a persona picker (the old
  second-opinion bubbles icon; portal menu with colour dot + name).
  Choosing one sends `persona` (cardId + personaId) through
  `runInFork` with the persona: base L0 + lens in the system prompt
  below it (never the instructions), `persona_card` task + the
  persona's card instruction, on the persona's provider/model —
  forking that provider's base session (or the shared fresh-session
  fallback), never the main one. Button shows dots while running.
- **Variants:** output is a normal card stored as `Card.variants`
  keyed by persona (own blocks/level/revision/undo stack, its own
  `sessionId`, run state): same citation validation as cards with
  the one repair turn inside `runInFork`, plus inline-diagram
  finalize + one repair. Usable content with unverified citations
  stores with the normal red-text marks; a result with nothing
  usable (or a thrown run) is a visible error on the variant
  (banner + Retry re-runs the persona action), never a silent store.
  Tabs appear only when a variant exists (Guide + one per persona,
  orphan variants kept with fallback name/colour); the active tab is
  UI state, the active persona colour borders the card (inset ring)
  and recolours the agent avatar on its threads (name in the label).
- **Conversations on a variant** (depth simpler/deeper, Explain, Ask,
  replies incl. retry, follow-up, examples, diagram, undo) carry
  `personaId`: they run under that persona (its model + lens, its
  own session for the card — variant session continued for
  rewrites, thread sessions for replies, persona-base forks for
  first Ask/Explain turns), with the prompt carrying the variant's
  text. Threads store `personaId` + `personaCardId`; each version
  tab shows only its own threads/composers (block ids are shared).
- **Data format stays 2:** `variants` (cards) and `personaId` /
  `personaCardId` (threads) are new optional maps/fields; older
  stored data reads as Guide-only with no conversion. Step 1's
  removal-driven bump is unaffected.
- Evidence: `packages/shared/test/persona-variants-349.test.ts`
  (variant storage/selection/tab visibility), new
  `packages/service/test/persona-variants-349.test.ts` (fake
  runner: variant stored on persona provider/model with the lens in
  the system prompt, single repair turn then store, lone
  unverified citation stored with marks, Ask on the variant
  answered by the same persona, depth on the variant rewrites the
  variant not the guide), new real-service replay journey
  `e2e/journeys/j349b-personas-variants.spec.ts` (dropdown, tabs,
  persona-tab depth-stepper dots, persona-tab Ask with thread +
  avatar assertions), `CardView.test.tsx` persona-tabs + mock
  persona-action tests, new `persona-central-second-opinion.md`
  fixture recording + manifest entry, tour frames
  `persona-dropdown-1440-light`, `persona-version-1440-light` /
  `-dark` (inspected). Full gates not yet run.

## Addendum: #351 step 1 — Since-B baseline, explain-and-append update, Since-B filter (branch `feat/351-since-b-step1`)

Step 2 (commit baselines, no-review-yet path, arbitrary-commit picker)
is not built; the data shapes leave room for it (`SinceBaseline` is a
one-variant union today).

- **Baseline B:** stored per review (`ReviewSnapshot.sinceBaseline`,
  `{ kind: "version"; version }`), defaulting to the version last
  opened (the refresh's `fromVersion`) and recomputed on every refresh
  from the stored version diffs by hunk-content comparison — never git
  ancestry, so a rebased B works. `POST
  /api/reviews/:id/since-baseline` picks any earlier version (400
  outside `1..currentVersion-1`, 404 when its files are missing); the
  `sinceHunks` set (`added` + `changed` new-side `h:` ids) is
  recomputed there too. A version select lives in the stale banner
  (pre-update) and in the Since-B section header (post-update).
- **Update pass, explain and append:** `prompts/update_pass.md` now
  takes `{{since_context}}` (B identity, the commits touching since
  hunks with their messages, the existing review comments matched by
  file + line + between-B-and-head time, local threads on overlapping
  anchors, PR conversation remarks in the window). The agent writes
  Since-B cards (what/why/feedback, cited into the new hunks),
  `addenda` (appended with `add-v<to>-<i>` ids, version/baseline/at
  stamped; old blocks untouched, card leaves the stale set),
  `plotlineAssignments` (unknown plotlines stay "other") and
  `newPlotlines` (stored with `newSinceBaseline: true`), plus
  `baseline`/`sinceHunks` echoes. Revised cards, rechecked findings,
  new findings, hunk summaries and stale clearing work as before; no
  extra agent calls. The PR conversation is fetched read-only beside
  the existing-comments ingest (best effort, capped, kept on failure).
- **Guide UI:** the dated collapsible Since-B section tops the root
  page (`SinceSection.tsx`), cards render through `CardView`, addenda
  render as `Updated since v1 · date` blocks at the card's end (the
  agent is told never to repeat that header inside the body, and the
  renderer strips a leading `Updated since vN:` defensively), each
  since card and addendum ends with a visible `Answers: <comment
  excerpt> ↗` link (`SinceAnswers.tsx`, resolved service-side to
  `SinceFeedbackLink`: review URL, `#thread-…` anchor, or commit
  text), plotline rows show a `+N since v1` pill (counted from
  `sinceHunks`) or, on new rows only, a matching `new since v1` pill,
  and the diff toolbar gains a single Since-B toggle that shows its
  on-state and hidden count (`Since v1 · N hidden`, hunk-granular)
  composing with every other filter (`sinceIds` through
  `filterFiles`/`hunkPlotVisible`/`FileSection`). Every user-facing
  string names the actual baseline (`Since v1`, never `B`). The
  toolbar wraps cleanly at 960 (one row at 1440), matching the
  prototype's `flex-wrap: wrap`.
- **Data format 2 → 3:** cards gain dated `addenda` with resolved
  `answers` (`AnswerRef` `{ kind, id }` pointers, resolved at read
  time, unknown ids dropped); the snapshot gains `sinceBaseline` /
  `sinceHunks` / `sinceSection` (and `prConversation`). Stamped as
  `user_version` on fresh data; e2e seeds stamp via the shared
  constant; old data takes the reset notice.
- Evidence: `packages/service/test/versions-since-b.test.ts` (fake
  runner + stub-free branch repos: refresh defaults B, update writes
  section + addendum with old prose byte-for-byte, feedback matching
  by file/line/time with unrelated and out-of-window remarks excluded,
  answers resolution incl. dropped unknowns, plotline `+N`/`new`
  markers, filter route, pure rebase case),
  `packages/shared/test/replay-match.test.ts` (update-pass kind hint),
  `diffLogic.test.ts` Since-B filter cases, `SinceAnswers.test.tsx`
  (prefix strip, link rendering), new real-service replay journey
  `e2e/journeys/j351-since-b.spec.ts` (refresh → Update → section
  collapse/expand, addendum, plotline markers, filter on/off,
  reviewed carryover), `update-pass.md` replay fixture + manifest
  entry, tour scenes
  `since-{expanded,collapsed,addendum,plotlines,filter,feedback}-{1440,960}-{light,dark}`
  in `/tmp/351-frames/` (all 24 inspected zoomed: no
  overlaps/clipping, styling matches the prototype variables).
  Full gates not yet run.

## Addendum: #351 step 2 — commit baselines, no-review-yet offer (branch `feat/351-since-b-step2`)

- **Baseline B is a union:** `SinceBaseline` is now
  `{ kind: "version"; version } | { kind: "commit"; sha }`
  (`packages/shared/src/versions.ts`: `isCommitSha`,
  `shortBaselineSha`, `sinceBaselineLabel`). Snapshot `sinceBaseline`
  and card `addenda[].baseline` are the union; every user-facing
  string names the real baseline (`Since v2`, `Since a1b2c3d`, never
  `B`).
- **Commit B:** computed by hunk-content comparison between the diff
  at B (`base...B` via `diffFilesAtCommit`/`ensureCommitFetchable`,
  parsed by `buildFilesFromDiffText`) and the head diff — never git
  ancestry, so rebased/force-pushed B works. An unfetchable B fails
  loudly: the picker route returns 502 naming the short sha, refresh
  keeps the previous hunks and records `sinceError`, and the UI shows
  an unfetchable notice with a clear-baseline action.
- **No-review-yet offer:** `GET
  /api/reviews/:id/prior-github-review` returns the authenticated
  user's latest review (`commit_id` + date) via read-only `gh api`,
  ignoring other users' reviews and commit-less entries; every
  failure degrades to null. A one-line offer with a checkbox
  (`PriorReviewOffer`, on guide loading/building/idle states, hidden
  once cards exist) sets/clears the commit baseline without starting
  a run. Accepting changes the existing guide run's prompt context
  (`reviewed_context` in `prompts/reader.md`) and output — the
  reader writes the normal guide plus the Since section with
  feedback links in the same single run (no extra agent call or
  job); plotline `+N since` markers and the Since filter work as in
  step 1.
- **Picker:** `SinceBaselinePicker` groups Versions, Commits (PR
  commits from the existing ingest), and — when not already a
  commit — "Your last GitHub review (`abc1234`, date)".
- **Data format 3 → 4:** the baseline union is a stored-shape
  change; no compat. Stamped as `user_version` on fresh data;
  `j311-data-reset` expectations updated to 4.
- Evidence: `packages/service/test/versions-since-commit.test.ts`
  (commit baseline, rebased-B case, no-review path with stubbed
  reviews incl. ignored other-user entries, exactly one guide run
  writing guide + Since section, unfetchable-B error with persisted
  `sinceError` cleared on the next baseline change),
  `e2e/journeys/j352-since-commit.spec.ts` (stubbed prior review →
  accept offer → Since section + markers), `j351-since-b.spec.ts`
  gains a commit-picker test, `versions-since-b` /
  `snapshot` / `data-format` / `prompts` specs pass, tour scenes
  `since-commit-*`, `since-offer-*` and `since-unfetchable-picker-*`
  in `/tmp/351s2-frames/` (40 frames: offer, offer-checked,
  picker-groups, commit-picker, commit-section, commit-plotlines,
  commit-addendum, commit-filter, unfetchable under the offer,
  unfetchable next to the picker × 1440/960 × light/dark; step-1
  `since-B` scenes still pass). Targeted suites + typecheck + lint
  verified in session. `PageView.plotlines.test.tsx` needs
  `VITE_MOCK=1` (13/13 with it; the 7 failures without it reproduce
  on clean main-rc, unrelated). Full gates not yet run.
- Review fixes (supervisor frame review): the offer is a normal
  labelled checkbox (box first, vertically centred, text click
  toggles via `<label>`); a failed pick stores `sinceError`
  (`unfetchableCommitMessage`: "Couldn't find commit … here or on
  the remote (it may have been force-pushed away). Pick another
  baseline."), rendered verbatim as a full-width warning-tone block
  *below* the controls row (banner and section header) and under
  the offer line, until the baseline changes — no toast for this
  case; seed text fixed ("Rework beta and add gamma", "The
  follow-up rework" — no `B`, no tour-seed jargon); the stale banner
  always stacks (summary + nowrap range-diff on its own full-width
  line, picker + Update left-aligned below) via `.dbar-group` /
  `.dbar-group-summary`. Tour asserts range-diff is one line high
  with no clipped overflow, and both pickers keep their trigger
  width ±2px with and without the error.

## Addendum: #359 — Built-in persona Clarity (branch `feat/359-clarity-persona`)

- **Persona:** Clarity, built from the owner's code-explanation-rewriter
  skill (owner-approved for the public repo). Lens =
  `prompts/personas/clarity/lens.md` (skill + three references with
  three Unvibe adaptations edited in: `[[…]]` citation tokens,
  `:::` containers and code/d2 fences preserved exactly; ambiguity
  preserved in the rewrite instead of asking a question; card task
  defines the output, so output-only/ask-for-prose rules dropped).
  `prompts/personas/clarity/evals.jsonl` keeps the skill's eval cases
  as a human reference (no prompt test-runner exists). Card
  instruction: "Rewrite this card's prose following your lens: the
  same facts, scope, hedges and citations, clearer to an engineer.
  If the card is already effective, return it unchanged."
- **Seed:** second built-in in `defaultPersonas` (Second opinion,
  Clarity), enabled by default. Clarity follows the main model at run
  time (`followMain: true`, required boolean on `Persona`): the stored
  `provider`/`model` is the static main fallback — display seed and
  starting point for pinning — not what runs. Settings → Personas
  shows "Main model (current)" with a checkbox to pin a specific
  model (unchecked = explicit pick, validated like a role; a
  main-following stored pick is exempt from the offered check). The
  runtime seed copy is inline in `packages/shared/src/personas.ts`
  (like Second opinion); a service test asserts it matches the
  prompt file.
- **Same-model lens (owner decision, option B):** Clarity's resolved
  model equals main's, so persona turns fork main's shared L0 base.
  The lens travels at the start of every persona turn's prompt
  (`runInFork`: card, explain, ask, depth, examples, diagram —
  uniformly, whatever the persona's model), not in a separate base.
  Cost: no extra base build (never at open, never on first run);
  the lens tokens ride each persona turn instead — cheaper than a
  base build for the odd run, and the only correct shape under the
  system-prompt-lens decision, which a per-persona base would have
  kept but at one extra base build per same-model persona.
- **Data format 4 → 5:** `Persona` gains required `followMain`; older
  stored persona rows (no flag) need a reset.
- Live check (owner-approved, $0.10 cap): `mise run
  test:live:persona-359` runs one persona card turn on pi +
  muse-spark-1.3-contributor through the real pipeline (main's
  shared base, lens at the start of the turn). 2026-11-06: spend
  $0.0056 of $0.10 (32k in / 160k cached-read / 34k cached-write /
  10.5k out at catalogue rates), variant revision 1 with no error,
  and the single stored paragraph ends with the lens's CLARITY-OK
  marker — the model followed the turn lens. First attempt hit a
  transient fork hiccup (no model spend, $0.0018 reader-only); the
  fresh-session fallback's static MCP URL 404s by design, so any
  fork failure on the probing pi runner is hard — pre-existing gap,
  flagged separately.
- Evidence: `packages/shared/test/personas.test.ts` (Clarity seed:
  enabled, follows main, card instruction, colour, lens rules),
  `packages/service/test/personas-349.test.ts` (seed counts),
  j349 (built-ins seeded incl. followMain, pin/unpin UI) and j349b
  (Clarity run stores its tab with citations intact),
  new `packages/service/test/clarity-359.test.ts` (fake runner:
  seed over HTTP, lens-file sync, offered-check exemption for a
  main-following stored pick, composed prompt carries lens +
  preservation rules + card instruction, Clarity run stores the
  variant with citations intact on the main model, follows main when
  the main model changes, and every turn kind (card, explain, ask,
  depth, examples) carries the lens for both a same-model and a
  different-model persona with no extra base).
  Journeys: j349 (Clarity listed, follow-main UI) and j349b (Clarity
  run stores its tab with citations intact) pass; frames in
  /tmp/359-frames/ (Settings + menu + tab strip, 1440/960 x
  light/dark) inspected.

## Addendum: #379 — Built-in Guide persona owns the main model + writing-style lens (branch `feat/379-guide-persona`)

- **Persona:** the fixed built-in Guide (id `guide`) IS the main agent.
  There is exactly one: not deletable, not disableable, `followMain`
  always false. It owns the main provider + model (replacing
  `Settings.main`); Settings → Models keeps only the small model.
  Its writing-style lens is empty by default (no behaviour change
  until written) and it takes no card instruction (its card task is
  the guide's own). Its colour is data-only (first unused sequence
  slot, so Second opinion and Clarity keep theirs) and never
  rendered — the Guide tab stays untinted exactly as before.
- **Prompt placement (owner decision, option A):** the lens is
  prefixed to the start of every main writing turn (guide/reader,
  cards/go-deeper, depth, Explain, Ask, plus their connection-retry
  re-renders) through the single helper `withGuideStyleForTurn`
  (template allowlist in `packages/service/src/prompts/personas.ts`),
  as a labelled "Writing style" section that subordinates itself to
  the task's own rules (tone and wording only). Empty lens returns
  the prompt byte-identical. Persona turns never carry it; the base
  and system prompts never depend on the lens (a unit test pins
  base-identity with and without a lens). `followMain` keeps its
  name and now resolves to the Guide's provider/model — never its
  effort (followers stay on the adapter default, as before). The Guide
  keeps the main-model effort picker (owner decision A):
  provider-offered values, "" = Default, validated on save like a role;
  the effort rides the base key, job stamps and agent sessions exactly
  as `settings.main.effort` did.
- **Validation:** the list must hold exactly one Guide (enabled,
  own model, no card instruction); an empty lens is allowed only
  for the Guide. The Guide is not offered in card run pickers and
  `personaFor` refuses it.
- **Data format 6 → 7:** `Settings` loses `main`; stored rows
  without the Guide entry need a reset.
- Evidence: `packages/shared/test/personas.test.ts` (Guide seed:
  fixed, own model, no card instruction, empty lens, seeds first,
  colours stable, lens rule), `packages/service/test/settings.test.ts`
  (Guide validation), `packages/service/test/settings-defaults.test.ts`
  (unsaved Guide takes the live main default; saved Guide sticks),
  `packages/service/test/personas-349.test.ts` + `clarity-359.test.ts`
  (3 seeds, Guide first) and new
  `packages/service/test/guide-379.test.ts` (helper: five templates
  covered, others pass through, empty is identical; fake runner:
  set lens is prefixed to a card turn with task rules intact on the
  Guide model while no system prompt carries it, empty lens leaves
  turns unchanged), journey `l8-personas` (Guide lens edit in
  Settings → Personas, Guide model re-point, deeper on the Guide
  version runs on the Guide model with the lens up front — jobs API
  assertions; Models halves moved to the small picker; pi picker
  flow runs through the Guide form), tour frame
  `personas-1440-light` (Guide entry). Full gates not yet run.

## Addendum: #377 (branch `feat/377-copy-markdown`)

- **Copy as Markdown (§4.4):** each card's hover toolbar (and each agent
  answer's reply toolbar) carries a copy icon with the tooltip "Copy as
  Markdown"; clicking copies the card/answer as shown and toasts "Copied
  as Markdown" (the shared toast idiom, same shape as the Outbox copy).
  The Markdown is built from the card's data model (never the DOM) by a
  pure converter (`packages/shared/src/content/copy-markdown.ts`): the
  title as a `##` heading (shared fallback when the reply carried none),
  blocks at the shown depth level, the active persona variant's blocks,
  lists (per-item citations, ordered starts), tables as pipe Markdown,
  asides as quoted sections with their label, diagrams as fenced `d2`
  with caption, sub-headings as `###`, finding links as titled text,
  follow-ups as a labelled list. Citations become portable permalinks
  `[path:lines](https://github.com/o/r/blob/<headSha>/path#Lx-Ly)` on PR
  reviews (`diff:` tokens address new-side lines, so the permalink is the
  new-side blob at the head commit — the same rule as the selection
  toolbar) and plain `path:lines` on local/branch reviews; concept, card
  and page links render as their visible label; description/document and
  hunk citations degrade to plain text labels. The output never contains
  `[[…]]` tokens. No new settings, jobs or agent calls; thread answers
  are covered (same converter on the reply). Additive only: a new shared
  module plus toolbar buttons, so `DATA_FORMAT` stays 6.
  Evidence: `packages/shared/test/copy-markdown-377.test.ts` (18 tests:
  depth level, persona-variant blocks, list, table, aside, d2, heading,
  PR permalink, local path:lines, desc/doc labels, concept/card/page
  labels, no `[[` in output), journey steps in `l3-reading` (card copy,
  tooltip + clipboard + permalink), `l8-personas` (variant copy) and
  `l4-threads` (answer copy), tour frame
  `packages/web/visual-tour/copy-markdown-1440-light.png` (git-ignored,
  toolbar icon + tooltip at 1440 light). Unit tests, typecheck and lint
  green; journey/tour runs pending the v0.0.18 gate. Full gates not yet
  run.

## Addendum: #384 (branch `feat/384-copy-guide`)

- **Copy guide as Markdown (§4.4):** one copy icon in the review top
  bar with the other review-level icon buttons (Refresh / Debug; same
  icon, tooltip shape and "Copied as Markdown" toast as the card
  control), hidden wherever there is no guide (document reviews,
  loading / failed / empty opens). It copies the whole root guide:
  then each main root card in guide order with its heading as `##` and
  its Guide-version prose at that card's shown depth. A pure converter
  (`guideToMarkdown`, next to #377's in
  `packages/shared/src/content/copy-markdown.ts`) reuses the card block
  rendering with a guide flag: citations stay exactly as #377 renders
  them (head-commit permalinks on PR reviews, `path:lines` otherwise);
  diagrams become `_[Diagram: <caption>]_` / `_[Diagram]_`;
  code blocks (including fences embedded in list items), finding and
  comment links, follow-ups, the plotlines list, answers and "Updated
  since…" addenda are left out; collapsed cards copy at their level,
  pending (Generate) cards are skipped, and cards left with no prose
  render no heading. The output never contains `[[…]]` tokens or code
  fences. No new settings, jobs or agent calls. Additive only, so
  `DATA_FORMAT` stays 7.
  Evidence: `packages/shared/test/copy-markdown-384.test.ts` (12 tests;
  `copy-markdown-377.test.ts` passes unchanged), journey steps in
  `l3-reading` (header icon, tooltip, title/headings/citation,
  no-fence/no-token asserts), tour frame
  `packages/web/visual-tour/guide-copy-1440-light.png` (git-ignored,
  header icon + tooltip, full page at 1440 light).

## Addendum: #383 — progressive start-page loading (branch `feat/383-progressive-start`)

- **Progressive lists (§4.2):** the three PR/branch list calls land
  independently — each section renders as soon as its own response lands
  instead of behind one all-settled wait (a slow filter never holds back
  the others; a section whose response hasn't landed renders nothing
  until it does). Each call races its own 30 s timeout, so a stalled
  filter fails alone. The Reviews list is kept in `localStorage` like the
  PR lists (one global entry, same versioned-key + viewer pattern) and
  shows on first paint while its background refresh runs underneath; a
  failed refresh keeps the rows with the error note.
- **One background clone fetch (§4.2):** the list endpoints never fetch —
  they answer straight from `gh`/local git. The page fires one
  `POST /api/repos/:id/refresh` per load, off the critical path
  (`{ fetched, fetchError? }`; non-managed repos and the demo answer
  `{ fetched: false }` without running anything). Concurrent refreshes
  join the one in-flight fetch; a refresh after completion starts a new
  one (in-flight-only dedup, no freshness window). When the fetch
  finishes, the page re-reads the branches list and updates the
  stale-clone note; a failed fetch shows the existing note with the
  lists unchanged. Review creation keeps its own fetch (untouched).
  Evidence: service `test/repos-url.test.ts` (in-flight dedup unit,
  refresh route incl. no-ops and failure note, listings never fetch),
  web `src/start/keptChanges.test.ts` (kept Reviews round-trip,
  viewer scoping, malformed entries), journey
  `e2e/journeys/l1-start.spec.ts` "L1 progressive start page (#383)"
  (own service + managed clone: slow stub `git fetch` with call log,
  stub `gh` holding the review-requested call; fast lists and kept
  Reviews render first, exactly one fetch per load). No tour frame: the
  visible page barely changes. Full gates not yet run.

## Addendum: #388 — ? mode rewrites the guide for picked terms (branch `feat/388-question-mode`; SUPERSEDED by #418)

- **? toggle + tray (§4.4):** one icon button (tooltip "Pick terms you don't understand") in the review top bar with the other review-only buttons (hidden where they hide, plus the static demo). While on, guide-card selections become picked terms — highlighted where picked, listed in a small tray (× each) with Rewrite cards / Cancel; the selection toolbar is suspended; mode off / Cancel clears terms and highlights. Rewrite posts one `question-rewrite` action fanning out one ordinary #387 press per written guide card (same dedupe shape, same undo push, same slower-rewrite log scope), one agent call per card through the job queue's existing limits, each turn carrying the terms plus the whole guide; Guide version only, persona variants and thread replies untouched. Nothing new stored beyond #387's shape. `prompts/slower.md` gains `{{terms}}` / `{{guide}}` splice points that render empty for an ordinary press (byte-identical prompt, pinned by a unit test); the terms/whole-guide blocks are composed in `slower.ts`. Per-card Undo works; cards show the usual writing state mid-rewrite.
  Evidence: service `test/question-388.test.ts` (prompt carries terms + whole-guide context, every card targeted with one job each, one press each, undo restores one card only, variants untouched; ordinary press renders the golden bytes), `test/snapshot.test.ts` (12 hand-authored `slower-*-terms1` replay recordings validate with zero unverified citations), journey `e2e/journeys/l3-reading.spec.ts` "? mode picks terms across cards and rewrites every card", tour frame `packages/web/visual-tour/question-mode-1440-light.png` (git-ignored, ? mode on with two terms and the tray, full page at 1440 light). Full gates not yet run.

  SUPERSEDED by #418 (branch `feat/card-explain-terms`): the ? toggle, guide-wide picking, global tray, `questionMode` and `question-rewrite` are removed — no flag, nothing left over. Explain terms is a per-card action (see the #418 addendum).

## Addendum: #418 — Explain terms becomes a per-card action (branch `feat/card-explain-terms`)

- **Help-me-understand menu (§4.4):** the card's icon-only "Help me understand" button (no caret) opens a menu exactly the way the persona button does (same `.fmenu` portal menu). Two items: Simplify runs today's press unchanged (one agent call on that card, undoable, persona-aware); Explain terms… puts that card alone into term picking. One picking card at a time; opening another card's picker cancels the first.
- **Per-card picking (§4.4):** selecting text inside the picking card adds a term, highlighted where picked; selections in any other card keep the normal selection toolbar. A small in-card tray lists the terms as the app's existing remove chips (`.fchip` with ×), with Rewrite (primary ui Button) and Cancel (quiet ui Button) — no labels restating the controls. Rewrite posts one `slower` press on that card with the terms attached (the existing terms prompt path: terms block + whole guide, Guide version only); Escape, Cancel and Rewrite clear the highlights before any text changes, and any other agent action on the card ends its picking first. Nothing new stored beyond #387's shape.
  Evidence: service `test/slower-398.test.ts` (per-card `slower` with terms: terms + whole-guide context in the prompt, only that card changes, one press, undo restores; non-array terms rejected; ordinary press renders the golden bytes), journey `e2e/journeys/l3-reading.spec.ts` "Help me understand menu" (menu items, no top-bar toggle; Simplify rewrites one card; pick two, × removes one, Rewrite carries the remaining term in the job's prompt snapshot; Cancel/Escape clear; Undo restores; other cards keep the toolbar; ui-component assertions), tour frames `packages/web/visual-tour/understand-menu-1440-light.png` and `explain-picking-1440-light.png` (git-ignored, full page at 1440 light). Full gates not yet run.
  With #422 the menu is experimental-gated (see the #422 addendum): the #418 journey and tour setups turn the gate on.

## Addendum: #422 — Experimental settings gating Explain terms and Markdown docs (branch `feat/experimental-settings`)

- **Gates (§4.14):** `Settings.experimental` (`{ explainTerms, markdownDocs }`, both off by default) through the shared type, service defaults, validator (non-boolean leaves and unknown leaves rejected; partial updates merge leaf-wise) and mock parity. Settings → Experimental flips them with ui checkboxes; no restart, no `DATA_FORMAT` bump (a defaulted key keeps stored data readable).
- **Explain terms:** gate off, the card's Help-me-understand button is the plain pre-#418 Simplify press (same icon, same tooltip, one click runs Simplify, no menu) and term picking is unreachable — the #418 menu item is the only `setExplainPickCard` setter. Gate on, today's #418 menu.
- **Markdown docs:** gate off hides the top-bar Documents link, shows the "Markdown docs is an experimental feature; turn it on in Settings → Experimental" notice on `/documents` (replacing the document form and list) and on direct document-review URLs, and `POST /api/reviews` `kind: "document"` refuses with 403; the side-panel Web pages group and the panel ask API stay (they are not experimental). Existing doc reviews stay in storage (the API still reads them), just unreachable. The start page holds no doc entry to gate.
  Evidence: `packages/service/test/settings.test.ts` (defaults, validation, leaf-merge), `packages/service/test/document-222.test.ts` (403 while off, storage kept), web `CardView.test.tsx` (menu/plain by gate) and `ScreenTopBar.test.tsx` (link by gate), journey `e2e/journeys/l16-experimental.spec.ts` (off/on for both gates, UI toggles with no reload, storage kept), gate-on setups in the #418 and document journeys and tour scenes, and the Experimental tour frame (Settings → every tab, 1440 light). Full gates not yet run.

## Addendum: #387 — Help me understand replaces the depth stepper (branch `feat/387-help-me-understand`)

- **One icon button, no levels (§4.4):** the − ●● + stepper, the
  simple/standard/deep levels and the Underlying-principle block are gone.
  Each press of "Help me understand" rewrites the card more slowly than
  its current text (skipped steps filled in, terms defined at first use,
  one concrete walk-through, smaller leaps, the "why" stated), never
  shorter by dropping content, citations kept on their paragraph,
  structure/examples/diagrams kept. The new `prompts/slower.md` replaces
  `prompts/depth.md`; the turn carries the Guide writing-style lens like
  the other main turns. Undo steps back through the presses. Ask stays
  the way to say what is confusing.
- **Wherever depth applied:** page cards, thread replies and persona
  variants (rewritten as that persona); card/guide copy copies the shown
  text (no level to select). `autoGoDeeper` is untouched — it drives the
  separate go-deeper placeholder cards, not the removed levels.
- **Stored shape:** `level` fields and per-level paragraph text are gone;
  `DATA_FORMAT` 7 → 8 with no fallback, so existing data needs a reset.
  The Settings → Prompts list and the Debug → Prompts expansion serve
  `slower` (with its `{{card}}` variable) instead of `depth`.
  Evidence: service `test/actions-m4.test.ts` (slower presses stack,
  prompt carries the current text, undo restores), `test/guide-379.test.ts`
  (Guide lens on the slower turn; persona variant rewritten as that
  persona), `test/reuse.test.ts` (every press is a fresh turn; dedupe key
  carries the revision), `test/persona-variants-349.test.ts` (variant
  rewrite), journey `e2e/journeys/l3-reading.spec.ts` "Help me understand
  rewrites twice, then undo steps back", tour frame
  `packages/web/visual-tour/help-me-understand-1440-light.png`
  (git-ignored, toolbar icon + tooltip, full page at 1440 light). Full
  gates not yet run.

## Addendum: #393 — Guide personas own their prompts, Re-do with (branch `feat/393-guide-prompt-forks`)

- **Whole-file forks:** a persona id owns `prompts/personas/<id>/`
  (Clarity already had the folder); any same-named template there
  replaces the shared file whole for every task that persona's guide
  runs, with fallback to `prompts/` and no section merging. Files
  matching no shared template are never templates. A forked template
  must declare exactly its base's variables (slower.md's
  `{{terms}}`/`{{guide}}` included) — anything else fails loudly at
  load, naming the persona and file. `loadPersonaLibrarySync` in
  `packages/service/src/prompts/personas.ts`.
- **Guide-capable:** a folder with `reader.md` can write a whole guide
  (own provider/model, or following main) with its lens as the writing
  style. The review records `guidePersonaId` (required; `DATA_FORMAT`
  8 → 9, no fallback). Every main-agent task (reader, go-deeper,
  slower, examples, diagrams, concept pages, update pass, critic,
  hunk pass) resolves templates, model and lens through it; card
  personas keep their model but follow the review's main role when
  they follow main (adapter-default effort always), and their base
  instructions come from the fork. The built-in Guide resolves
  exactly as before (byte-identical prompts, same models, same base
  sharing); a fork Guide additionally styles its listed main turns.
- **Re-do with:** `POST /api/reviews/:id/redo` takes an optional
  `personaId` (same confirm/delete/create semantics and refusals;
  unknown → 404, disabled or not guide-capable → 409); the new review
  records it. The review bar offers one `Re-do with <name>` choice per
  enabled guide-capable persona next to Re-do guide
  (`RedoGuideButton.tsx` + `GET /api/prompt-forks`); no picker when
  opening.
- **Manifest + drift:** each fork carries `fork.json` (per-file base
  hashes). `mise run persona:fork -- <id> [template ...]` copies
  missing base files (never overwrites) and rewrites the manifest, so
  re-running it after a manual merge clears the warning. Drifted
  files surface in Settings on the persona row
  (`PersonasSection.tsx`) and through `GET /api/prompt-forks`.
- Evidence: `packages/service/test/guide-forks-393.test.ts` (overlay,
  capability, manifest/drift, loud variable failures, reader/slower/
  hunk on the fork with its model and lens, Clarity on fork
  instructions under its lens, redo validation + stamping, endpoint,
  helper round-trip), real-service journey
  `e2e/journeys/j393-guide-forks.spec.ts` (redo with a Tutor fork,
  fork prompts on the re-done review, drift warning), tour frames
  `redo-with-menu`, `redo-with-confirm`, `fork-drift` (inspected).
  Full gates not yet run.

## Addendum: #401 — Default guide persona (branch `feat/401-default-guide`)

- **Setting:** `defaultGuidePersonaId` (default `"guide"`) on
  `Settings`, a per-key settings row (no `DATA_FORMAT` change).
  Settings → Personas gets one `Default guide` picker listing the
  enabled guide-capable personas (Guide and any fork with
  `reader.md`); new reviews and plain Re-do guide runs record it
  (`POST /api/reviews`, extension open, `POST /api/reviews/:id/redo`
  with no `personaId`), while `Re-do with <persona>` still picks
  explicitly. Document and demo reviews keep `guide`.
- **Validation + fallback:** saving a default that is unknown,
  disabled, or not guide-capable is a 400 naming the persona (checked
  against the personas list the update leaves behind). Read sites
  resolve the effective default at read time and never write it back:
  a deleted, disabled, or de-forked default resolves to Guide, with a
  one-line notice in Settings — a guide never fails to start because
  of it.
- Evidence: `packages/service/test/default-guide-401.test.ts`
  (shape, capability 400s, read-time fallback, create/redo default
  resolution), real-service journey `e2e/journeys/j393-guide-forks.spec.ts`
  (default Tutor: new review runs the fork `reader.md` on the Tutor
  model, plain Re-do re-runs it, Re-do with Guide stays explicit),
  tour frame `personas-default-guide-1440-light` (inspected).
  Full gates not yet run.

## Addendum: #398 — Help me understand replaces the body wholesale (branch `fix/398-slower-replace-body`)

- **Wholesale replacement (§4.4):** a "Help me understand" press replaces
  the card body with the reply's parsed blocks wholesale — paragraphs AND
  lists, asides/examples, headings, tables — each with its OWN citations.
  The old positional paragraph-slot merge (`mergeSlowerText`, deleted) is
  gone: it dropped reply blocks beyond the old paragraph count and kept
  the old paragraphs' citations on the wrong text. Same path for page
  cards, thread replies, persona variants (rewritten as that persona) and
  the per-card Explain-terms rewrite (one ordinary press with terms, #418).
- **Undo / anchors / citations / diagrams / follow-ups:** the pre-press
  blocks ride the undo stack as before, so Undo restores the exact
  previous body; `markStaleAnchors` runs after every replacement
  (threads whose quoted text vanished get the footnote chip); citation
  validation with its single repair turn is unchanged (it already runs
  inside `runInFork` for every template, slower included). A diagram the
  reply drops is kept, re-inserted at its old index among blocks; an
  unconsumed follow-up block the reply drops is kept the same way (the
  prompt never asks the agent to echo it). A reply carrying its own
  follow-ups takes over. Reply blocks whose fresh parser IDs collide
  with a kept block's ID are restamped (`-cN`, kept IDs win), so stored
  bodies stay duplicate-free (#116). Blocks the reply drops and does not
  echo (e.g. an accepted-correction paragraph the reply does not carry)
  are gone from the body — Undo is the way back.
- **Prompt:** `prompts/slower.md` now says the reply is the WHOLE new
  card body (paragraphs, lists, numbered steps, one example, each with
  its own citations), keeps the title, need not repeat diagrams and
  follow-ups (re-attached anyway), keeps every citation on its claim,
  and never gets shorter. Terms/guide blocks and the trailing JSON
  contract are unchanged. `test/goldens/slower.md` re-rendered; the
  byte-identical ordinary-press test passes against the new golden.
- **Stored shape:** unchanged (blocks + revision + undoStack), so no
  `DATA_FORMAT` change.
- Evidence: service `test/slower-398.test.ts` (rich reply replaces the
  body exactly with per-paragraph citations, undo restores byte-identical
  blocks, dropped diagram kept at position through rewrite and undo,
  invalid citations take the repair turn, persona variant + thread reply
  + bulk rewrite share the replacement), `test/actions-m4.test.ts`
  (stack/undo/concurrency updated to wholesale semantics),
  `test/expansion-block-ids.test.ts` (IDs unique, no longer stable
  across a slower rewrite; undo restores), `test/snapshot.test.ts`
  (new `slower-central-press3` replay recording validates clean),
  journey `e2e/journeys/l3-reading.spec.ts` "Help me understand replaces
  the body wholesale" (third press replays a list + example, every reply
  block renders with its chip on the right paragraph, two undos restore
  text and chips), tour frame
  `packages/web/visual-tour/slower-rewrite-1440-light.png`
  (git-ignored, rewritten card at 1440 light with list, example and
  chips), `test/expansion-block-ids.test.ts` (unconsumed follow-up
  survives with a restamped colliding reply ID; undo restores). Full
  gates not yet run.

## Addendum: #411 — Since cards show no body after an update pass (branch `fix/since-card-bodies`)

- **Cause (prompt, not render or apply):** `prompts/update_pass.md`
  told the model to "Write the Since-B cards" as prose `##` cards with
  an `answers` list, but never named the trailing-JSON shape —
  contrast `prompts/reader.md`, which shows `"sinceSection": {"cards":
  [{"id", "title", "blocks", "answers"}]}`. `JsonBlockReplyParser`
  reads Since cards only from the trailing JSON, and
  `buildSinceSectionCards` stores `blocks: []` when `blocks` is
  missing; `CardView` then renders the title plus `<SinceAnswers>`
  with zero body blocks — exactly the reported title + "Answers:
  …" line under an expanded chevron. Evidence: the symptom matches
  `blocks: []` + resolved answers; prose `##` cards in an update
  reply are discarded (the parser reads only the fenced block).
- **Prompt fix (root):** task 1 now returns the cards only in the
  trailing block's `sinceSection.cards` (`id`, `title`, `blocks`,
  `answers`), task 2 returns addenda in `addenda` (`cardId`,
  `blocks`, `answers`), and the Rules line states both travel only in
  that block, never as prose cards. `test/goldens/update_pass.md`
  re-rendered (only that golden changed).
- **Failed-card rule:** a model Since card with no body blocks is
  dropped in `buildSinceSectionCards` — shared by the update pass and
  the reader no-review path, like a blockless finding in
  `criticApplyAll` — and both callers store the section only when
  built cards remain. No new mechanism, no new surface.
- **Excerpt trimming:** `excerpt` (`since.ts`, service-side,
  cap 160/200 as before) cuts at the last sentence boundary (`.`,
  `!`, `?` + space/end) within the limit, else the last word
  boundary, with `…` and no trailing space; short text passes
  through. Recordings need no fix: the `update-pass.md` fixture card
  carries one body block and the addendum one block.
- **Stored shape:** unchanged (cards still carry `blocks`/`answers`),
  so no `DATA_FORMAT` change. Existing reviews with stored title-only
  cards need a re-run of the update pass to gain bodies (a reset also
  works but is not required); new passes store bodies.
- Evidence: service `test/versions-since-411.test.ts` (bodyless cards
  dropped incl. the all-bodyless empty build, sentence/word/space
  trimming, boundary-cut commit excerpt through `resolveSinceAnswers`),
  updated `test/versions-since-commit.test.ts` (kept card now carries
  a body), journey `e2e/journeys/l7-since.spec.ts` (every expanded
  Since card shows non-empty `p.prose` body text), tour scene `sinceB`
  at 1440 light. Full gates not yet run.

## Addendum: #413 — Explain changes since X replaces Update/addenda (branch `feat/413-explain-changes-since`)

Owner-approved redesign around one goal: explaining a commit range
("what changed since X, and why"). The deferred baseline picker, the
Update button, addenda, and every stale marker are gone.

- **One action, any time:** "Explain changes since [X]" where X is an
  earlier version, any PR commit, or the reviewer's last GitHub review
  (end always the head). The banner ("New commits · vN → vM") offers
  it after new commits; the guide side (`ExplainControlSlot` when no
  section exists, the section header once it does) offers it otherwise.
  Choosing X never stores or runs — one agent call, only on click
  (`POST /api/reviews/:id/explain {version}|{sha}|{}`, 202 +
  `explain-pass` job; 400 on a bad X, 502 on an unfetchable commit,
  409 only while loading/failed or on an empty diff).
- **The result** is a self-contained, collapsible Changes-since-X
  section at the guide root (`SinceSection.tsx`): cards grouped by
  change (one card may span commits; a commit may split across
  cards), every card with a body and claims cited into the X→head
  hunks, feedback-only Answers (commit-only lines hidden in
  `SinceAnswers.tsx`). The header always names X; a re-run with a
  different X replaces the section whole (`applyExplainResult`).
- **The old guide is untouched:** no addenda (`Card.addenda` and
  `stripAddendumPrefix` removed), no revised cards, no finding
  rechecks, no new findings, no hunk summaries, no plotline placement,
  no re-pinning, no stale clearing. The requested X wins over the
  agent's echo (`enqueueExplainPass`); commit answers still resolve
  and store (the UI hides them).
- **No stale markers anywhere** (owner answer 1): no banner stale
  state, no card "N cited hunks changed" badges or card Update
  button, no findings `needsRecheck`/`recheckStatus`, and refresh
  sets none of them (`staleChangedHunks`/`staleHunks` gone from
  `Card`, `stale` gone from `VersionStatus`). Hunk-level
  `reviewed`/`needsSummary`/diff "changed since reviewed" mechanics
  are unchanged. Citations are still remapped on refresh.
- **Since filter kept, now section-backed** (owner answer 3; later removed entirely, see the Since-filter-removed addendum below): the
  diff chip reads the section's cited X→head hunks
  (`sinceSectionHunkIds`, shared by chip label/count and the
  reveal), shows only when a section exists, and names the section's
  X. A section citation turns the filter on and reveals the hunk
  (`revealCitationFrom`, DOM-scoped via `data-since-section`,
  through the persisted `diffFilter` — the toolbar chip can go away
  later without touching the reveal). Plotline `+N`/`new since`
  markers are dropped (`Plotline.newSinceBaseline` and
  `markNewSincePlotlines` removed).
- **Pre-guide offer kept** (`PriorReviewOffer.tsx`): the checkbox
  records X before the guide run; the reader writes guide + section
  in the one run (`formatReaderReviewedContext`,
  `buildSinceSectionCards`); no extra call.
- **Data format 9 → 10:** stored reviews with addenda/stale data
  need a reset (export Outbox drafts first).
- Evidence: service `versions-explain.test.ts` (route + job +
  section replacement + parser), rewritten `versions-since-b` /
  `versions-since-commit` / `versions-refresh` / `huge-pr-107` /
  `guide-forks-393` / copy-markdown / replay-match specs, journey
  `e2e/journeys/l7-since.spec.ts` (version/commit/last-review X →
  Explain → section with bodies, grouped cards, header naming X;
  re-run replacement; citation → range diff; old guide unchanged;
  banner offering "Explain changes since v1"), tour banner +
  section frames at 1440 light, regenerated prompt goldens
  (`explain_pass.md`). Fake runner only. Full gates not yet run.

## Addendum: #413 follow-up — diff Since filter removed (branch `fix/413-since-chip`)

Owner decision (2026-11-18): remove the diff "Since" filter chip entirely; the diff always shows the whole PR.

- **Removed:** the chip in `DiffView`, `sinceBaseline` in the diff filter (`DiffFilter` / `UpdateDiffFilterRequest` in shared, the `PATCH …/diff-filter` route, the mock), the `sinceSectionHunkIds` / `sinceIds` / `sinceHidden` plumbing in `DiffView`, `FileSection` and `diffLogic`, and `revealCitationFrom` (the citation path that turned the filter on). Its unit tests, journey asserts and the `since-filter` / `since-commit-filter` tour frames are gone.
- **Now:** section citations reveal and highlight their hunk through `revealSource`, like every other citation, with all hunks visible. The route accepts only `plotline`; a `sinceBaseline` patch is a 400.
- **Kept:** `snapshot.sinceBaseline` (the stored X for Explain defaults and the pre-guide offer) and `sinceHunks` (the explain pass's X→head context). Neither is the diff filter.
- **Data:** no `DATA_FORMAT` bump. Old stored filters with `sinceBaseline: true` stay readable; the key is ignored and dropped on the next filter write.
- **Tests:** `l7-since` asserts a section citation reveals its hunk with every hunk still shown, no `[data-filterchip="since"]` exists, and no diff filter is stored. `versions-since-b` asserts the route refuses `sinceBaseline`.

## Addendum: #421 — Explain changes from a toolbar menu; the Changes section becomes one panel (branch `feat/421-explain-toolbar-menu`)

Owner-approved redesign (2026-11-18): the in-guide Explain picker is
gone; one toolbar menu is the only entry, and the Changes section is
one grouped panel with a commit-range header.

- **Toolbar menu** (`shell/ExplainMenu.tsx`): a review-bar icon-only
  borderless `button.ib` (Tabler `history`) right after Pull, tooltip
  and aria-label "Explain changes since…". It opens the same `.fmenu`
  portal menu PersonaButton uses: a "Commits" group with every PR
  commit newest first, each row showing the sha (the hunk-header
  `.revc`: mono, muted, slightly smaller), the subject (full subject
  as a tooltip only while truncated, like #406's PlotName), the hints
  that apply, and a right-aligned muted relative time (`shortAge`,
  exact timestamp on hover). The head commit is the first row, shown
  disabled with a quiet "latest" hint (the shared menu code gains the
  disabled-row rule in `prototype.css`; the group label reuses the
  existing `.fgroup`), plus a "Your last GitHub review" row (sha +
  date hint) when one exists and isn't the head. No versions
  anywhere. Picking runs Explain at once through the existing
  explain route (one agent call); the button shows the busy state
  while it runs. Failures and the empty result toast — the toolbar
  sits above both panes, so a toast reaches the reader wherever they
  are (the section/banner inline slots may be on the other pane or
  off-screen). Hidden wherever Pull hides (document reviews, static
  demo) plus old versions and when nothing is pickable.
- **In-guide picker removed:** `ExplainControlSlot`, the section
  header re-run control, `ExplainXSelect` / `useExplainEntries` and
  their tests are deleted. The pre-guide "focus on changes since your
  last review?" checkbox, versions and the version switcher stay.
- **One panel** (`SinceSection.tsx`): the section is a single grouped
  inset panel matching the Contents box (same `UiCard` inset, header
  row and 14px card rhythm), header at the top and cards inside;
  collapsing folds the whole panel to its header. The old "never a
  box holding cards" rule is gone.
- **Range header:** "Changes `<fromSha8>` → `<toSha8>` · `<date>`",
  where `to` is the head the section was written at (stored on the
  section as `SinceSection.headSha`) and a version baseline resolves
  through its stored head. A re-run replaces the panel whole. When
  the PR has newer commits than `to`, a quiet note reads "N newer
  commits since this was written" (hidden when the old head is gone
  after a rewrite). No "vN" anywhere.
- **Banner** (`VersionBanner.tsx`): "N new commits since the guide
  was written" plus one primary "Explain changes" button, explaining
  from the commit the current guide was written at
  (`snapshot.guideHead`, stamped when the reader lands so it follows
  a Re-do) up to the head. No picker in the banner.
- **Data format 10 → 11:** `SinceSection` gains required `headSha`
  and the snapshot gains required `guideHead`; stored data without
  them needs a reset.
- **Tests:** rewritten journey `l7-since.spec.ts` (menu lists all
  commits newest first with the head disabled and not clickable;
  picking runs Explain and the panel appears with a range header;
  collapse folds the panel; a re-run replaces it; after a Pull the
  header notes newer commits and the banner recounts from the
  guide's commit; banner text and button; no in-guide picker rows;
  menu hidden on the old version; static demo hides the menu),
  `ExplainMenu.test.tsx` (button, menu rows, head disabled, pick
  runs + busy + empty toast, hidden when nothing pickable), tour
  frames `since-expanded` / `since-collapsed` / `since-feedback`
  (panel), `since-commit-section` + `since-commit-menu`,
  `since-menu-groups` + `since-unfetchable-menu`, `367` banner +
  `explain-menu` (all at 1440 light). Fake runner only. Full gates
  not yet run.

## Addendum: #431 — History menu newest first, with sha, relative time and a wider menu (branch `fix/431-menu-scroll-guide`)

Owner decisions: the commit list reads newest first (latest at the
top, so latest / new / guide sit at the top naturally — no scroll
logic, the menu keeps its single scroll); each row shows the sha
differently from the subject, a short relative time, and the menu is
wider so typical subjects fit.

- **Order** (`shell/ExplainMenu.tsx`): the guide entry
  ("Explain changes since the guide", only with new commits) stays
  the first item, then the "Commits" group newest first. Hints are
  unchanged (guide / new / your last review / latest); the head row
  is now the first commit row and stays disabled.
- **Sha styling:** the sha renders in the hunk-header treatment —
  the existing `.revc` (mono, muted, slightly smaller). No
  dedicated sha class exists anywhere else in the app (shas are
  plain text in the Changes header and elsewhere), so nothing new
  was invented.
- **Relative time:** each row ends with a right-aligned muted
  `shortAge` (`now`, `5m`, `2h`, `3d`, `1w`, `2mo`, `1y`;
  `packages/shared/src/time.ts`, unit-tested in
  `packages/shared/test/time.test.ts`); hovering it shows the exact
  timestamp in the user's locale via the existing `data-tip`
  mechanism. The commit date is a required `ReviewCommit.committedAt`
  (ms epoch, committer date from `git log %ct`), filled at ingest
  and refresh; the description's `CommitMessage` carries it through.
- **Width:** the menu is 400px (clamped to the viewport), so typical
  subjects fit. The subject shows as its row tooltip only while
  still truncated (measured with ResizeObserver, like #406's
  PlotName); the hints and the time stay on the row.
- **Data format 11 → 12:** stored reviews without `committedAt`
  need a reset (export Outbox drafts first). Makes v0.0.22 a reset
  release.
- **Tests:** new journey `e2e/journeys/j431-menu-scroll.spec.ts`
  (guide a few back on a 25-row list: guide entry and guide row
  visible on open with no scrolling, newest first with the head
  disabled, rows show sha/subject/time with the exact-timestamp
  tooltip; a two-commit list fits whole with every row in view),
  `ExplainMenu.test.tsx` (newest-first order, sha/time per row),
  `time.test.ts` (every band), tour frame
  `367/timeline-menu-long-1440-light.png` (1440 light, 25 rows with
  the guide a few back). Fake runner only. Full gates not yet run.

## Addendum: #423 — Remove the Clarity persona (branch `fix/remove-clarity-persona`)

Owner decision (2026-11-18): delete the built-in **Clarity** persona.
The built-ins are Guide and Second opinion.

- **Deleted:** `prompts/personas/clarity/` (`lens.md`, `fork.json`,
  `evals.jsonl`), `CLARITY_PERSONA` / `CLARITY_PERSONA_ID` and its
  place in `defaultPersonas()`, `packages/service/test/clarity-359.test.ts`,
  and the `central:clarity` fixture recording + manifest entry. Every
  other reference (settings defaults comment, persona colour comment,
  server prompt-fork comment, web mock + `PersonasSection` copy, journeys,
  tour, docs) now names only Guide and Second opinion. Persona colours
  are unchanged (the freed slot stays free).
- **Stored data:** no `DATA_FORMAT` bump. Settings load merges stored
  keys over defaults with no shape re-validation, and a stored Clarity
  entry is still a valid persona shape — so an existing install keeps
  its Clarity entry as an ordinary user persona. Owner note:
  existing installs keep a 'Clarity' persona until you delete it in
  Settings → Personas.
- **Tests:** `personas.test.ts` seeds exactly `[guide, second-opinion]`;
  `personas-349.test.ts` asserts the two-seed list; `guide-379.test.ts`
  runs its followMain case on a custom follower persona (no built-in
  follows main any more); `guide-forks-393.test.ts`, `j393` and the
  personas tour/journey scenes run their lens checks on Second opinion;
  the Clarity follow-main, Clarity-run and Clarity-frame scenes are
  deleted; Settings → Personas asserts exactly Guide and Second opinion
  on a fresh install (API ids plus the absent `persona-clarity` row).
  `snapshot.test.ts` counts 64 recordings (was 65). Fake runner only.
  Full gates not yet run.

### #428: removing a repo removes its reviews — met (ran)

- Settings → Repos → Remove no longer refuses a repo with reviews. The
  confirm (shared `InlineConfirm`) names what goes, counted by
  `GET /api/repos/:id/removal` when Remove is clicked: "Remove <repo> and
  its N review(s) from Unvibe? <path> is not touched." (review clause
  dropped at 0; a managed clone says its clone is deleted), plus "N unsent
  draft(s) will be lost" when those reviews hold Outbox drafts.
- `DELETE /api/repos/:id` does the cascade service-side: each review goes
  through the start page's Remove path (`routes/review-remover.ts`: rows,
  managed worktree, jobs, sessions, MCP secrets; never the user's folder),
  then the repo. Refused (409, nothing removed) while one of its reviews
  is being submitted. Each review delete is its own transaction; a
  failure partway keeps the repo and names how many reviews were removed
  and how many remain, so a retry finishes.
- Tests: `repos-url.test.ts`, `repos-review-fixes.test.ts` (cascade for
  managed and path repos, folder untouched, submit-lease refusal),
  `removeDetail.test.ts` (confirm text), journey `l9-settings` (a repo
  with one review → confirm names it → repo and review gone from
  Settings, the API and the start page; folder intact).


## Addendum: #435 — Card titles strip link syntax; concept fills renumber duplicate block ids (branch `fix/435-title-links-block-ids`)

Two defects from the #432 spark re-record, both fixed at parse time in
`packages/shared` pure logic:

- **Titles never show link syntax.** New shared `cleanCardTitle`
  (`content/titles.ts`): strips every `[[…]]` token from a title — a
  token with a label keeps the label as plain text, one without is
  dropped — then collapses whitespace (null when nothing readable
  remains, so the #49 fallback applies). Applied to every title path:
  the `## Title` line in `splitCardSections` (reader, critic/findings,
  go-deeper, concept and examples `##` cards), the agent-written JSON
  titles (concept and go-deeper fills, finding page titles and reader
  `pendingCards` labels that become go-deeper card titles). E.g.
  `Assessment [[card:f1-assessment]]` stores as `Assessment`.
- **Block ids are unique within one card.** Root cause: `parseCards`
  numbers blocks `b1, b2, …` *per card*, and the concept fill (like the
  go-deeper fill and slower rewrites) flattens a multi-`##` reply into
  one card body — `cards.flatMap((c) => c.blocks)` — so ids repeat
  (`b1,b2,b1,b2,b1`). New shared `flattenCardBlocks` (`content/blocks.ts`):
  flatten + `dedupeBlockIds` in one step; the first occurrence keeps its
  id, later ones take `-c2`, `-c3`, … deterministically. Wired into the
  concept fill, the go-deeper fill and the slower rewrite. Examples and
  diagram inserts were already safe (they re-stamp ids via
  `freshBlockId`); conversation answers and persona variants already
  dedupe (#116).
- **Stored shape:** unchanged (titles were never meant to hold tokens;
  ids only gain `-cN` suffixes on replies that previously stored
  duplicates), so no `DATA_FORMAT` change.
- **Tests:** shared `content-titles.test.ts` (`cleanCardTitle` +
  `parseCards` integration) and `content-block-ids.test.ts`
  (`flattenCardBlocks`); service `test/fix-435.test.ts` (fake runner
  through the pipeline: a findings reply with token titles stores clean
  card titles; a 3-section concept reply stores `b1,b2,b1-c2,b2-c2,b1-c3`
  plus a stripped JSON page title). Each new test was verified to fail
  on the pre-fix tree. Full gates not yet run.


## Addendum: #432 — Bundled demo re-recorded on pi muse-spark (branch `feat/432-demo-rerecord`)

The `fixtures/urllib3-5020` demo is re-recorded from current prompts on
pi `muse-spark-1.3-contributor` under a $1 cap (spent $0.1368 on the
adopted run, 2026-12-02; two earlier runs: $0.105 aborted on a malformed
examples trailer, $0.01 aborted when the critic errored twice and the
auto gate required findings). `recordedWith` stamps pi /
muse-spark-1.3-contributor plus the prompt hash of the shipped prompts.

- **Guide:** problem / central / decisions plus four go-deeper
  directions (pattern, sync, checks, scope); one plotline
  (`unfold-obs-fold`); the reader carries a Background aside naming
  `http.client`, `HTTPMessage`, `HTTPHeaderDict` with citations.
- **Findings:** one page per finding (`f-critic` bare-LF,
  `f-critic-2` message-resync); concept pages for obs-fold,
  HTTPMessage, HTTPHeaderDict and unfolding (written on open).
- **Coverage:** 5 auto hunk summaries (the 3 unfanned hunks
  `tconn:0`, `tconn:1`, `log:0` are carried over, not re-recorded);
  Help-me-understand presses (3 central + 1 go-deeper + 2 expansion +
  1 persona-tab), Explain-terms presses (3 root + 4 go-deeper + 2
  finding cards; live-only finding cards have no fixture id and are
  not curated), examples, diagram, explain ×8, ask ×10, persona.
  Repaired turns share the first turn's replay marker, so 8 actions
  captured twice — the curator takes the last (repair) reply.
  Journey-only recordings (scratch-app reader, #417 hunk summaries,
  #430 shape-repair replies, #413 explain-pass) are kept byte-identical.
- **Builder** (`replay/snapshot.ts`, `buildSnapshot` only): the live
  pipeline's narration guard (`stripLeadingNarration`) runs before
  parsing; a fused first heading starts its own section (pre-heading
  narration is dropped the way the live tool-wipe drops it, with
  positional card ids preserved); untitled critic narration cards are
  dropped before grouping; card titles are cleaned of `{#…}` anchors.
  `mise run fixture-snapshot` builds with 0 unverified citations
  (3 pages, 60 recordings, 315 citations).
- **Seeds:** `x-seed` re-anchored to the new problem card
  (`HTTPMessage` in `problem#b1`, recording `explain-obs-fold.md`);
  `t-seed` re-anchored to the new central card; `t-resync` replaces
  `t-sgperf` (no adjacent-folds finding anymore); each finding page
  links its own finding's suggested thread.
- **Tooling:** `scripts/live-record-demo.mjs` fires the current action
  set (Guide-persona model selection, no `depth`/second-opinion
  action, Help-me-understand/persona/Explain-terms presses resolved
  against the live guide, 0-findings runs continue with finding
  presses skipped, failure reports carry the real tracked spend);
  `scripts/rerecord-432-questions.json` + `scripts/curate-rerecord-432.mjs`
  (last-wins on repair duplicates, keeps unrecorded entries, refuses
  on count mismatches) with pure helpers under `node --test`.
- **Tests:** `service/test/snapshot.test.ts` follows the new fixture
  (60 recordings, new card ids, new finding confidence/pages, new
  seeded thread set); the L-series journeys, tour scenes and the
  static-demo spec assert the new guide text; the visual tour was
  reviewed frame by frame.

## Addendum: #443 — Related PRs card (branch `feat/related-prs-card`)

- **Which PRs:** this PR's stack chain plus PRs explicitly referenced in
  its description or diff (`#123`, `owner/repo#123`,
  `https://github.com/owner/repo/pull/123`). No overlap/related-by-files
  PRs. Stack detection reuses the #321 logic through ONE shared source:
  `fetchOpenPrs` (the one paged GraphQL query) + `resolveStacksForRepo`
  (native wins, inferred fills the rest via the new shared
  `mergeStackSources`) serve both the start page's stack markers and the
  card; start-page markers keep working unchanged.
- **Data:** fetched at open (ingest, before the pipeline starts so the
  reader sees it) and on Pull (refresh), no background polling. Stored
  as optional `relatedPrs` on the snapshot (number, repo, title, state,
  base/head, URL, description trimmed to 600 chars, relation
  earlier/later/referenced with stack position/size) — optional, so
  `DATA_FORMAT` stays 12. The guide card is never rewritten on Pull
  (#413); Re-do picks the new data up.
- **Reader (no extra agent call):** a `related_prs` prompt variable
  carries the context section (up to 10 PRs, ~600 chars of description
  each, ~6k chars total) plus the card instruction; it renders `""`
  without related PRs, so the no-related render is byte-identical to
  today's (prompt goldens unchanged, no `UPDATE_GOLDENS` diff). The
  Related PRs card lands second, right after "The problem", with its
  own stable `related` card id (known title in `readerCardId`, so the
  central card keeps `central` by title). Each PR is a plain external Markdown link (existing
  render: `target="_blank"`, never in-app), so no new link-token kind.
  The #430 required-shape check is unchanged: the card is optional, never
  required.
- Evidence: shared `test/related-prs.test.ts` (extraction incl.
  cross-repo/dedupe/self-reference, trim, section, shells) and
  `test/stacks.test.ts` (merge: native wins, inferred fills); service
  `test/reader-related-prs-443.test.ts` (fake runner: section present
  only with related PRs; card link external); journey
  `e2e/journeys/j443-related-prs.spec.ts` (real service, replay +
  stub `gh` stack: stored order 11-earlier/13-later/20/21-referenced,
  prompt section, card third with links in order); frame
  `packages/web/visual-tour/related-prs-1440-light.png` (1440 light
  Default, inspected). Full gates not yet run.


## Addendum: #453 batch A (branch `perf/453-batch-a`)

- **#453 (storage/performance batch A, no DATA_FORMAT change):** the
  #452 bench showed a ~1.7 s event-loop max from ~2 s bursts of
  back-to-back synchronous snapshot work (2,293 full SELECT+parses,
  764 MB, per guide build; GC only 1.5% of busy CPU — not the cause),
  plus 118 full rewrites (38.8 MB), 677 job-row rewrites and 3,139 WS
  messages (5.3 MB, 4.3 MB prompt snapshots) per guide. Batch A:
  ReviewStore caches the parsed snapshot (put/mutate write the DB on
  each commit; drop/clear on delete/reset; snapshots are read-only —
  edit through `mutate`); `isReviewGone` is a cache/SELECT-1 check;
  jobs keep an in-memory per-review index (open + last 10 finished +
  newest finished per kind as full jobs, compact rollup for all
  finished; DB rows never deleted; full history via
  `GET /api/jobs?review=`); WS job events drop `promptSnapshot` /
  `replySnapshot` (full job on demand); WS text coalesces at ~50 ms
  per job with job-end flush; usage totals flush at most every 1 s, at
  job end and stage end; hunk summaries batch on a 500 ms window (lone
  summaries flush at once); conversation partials persist only when
  the block count grows; `guideStatusFor` counts only the newest job
  of each core-stage kind (superseded errors and non-core errors no
  longer fail the guide); logTail capped at 200; WAL with NORMAL
  synchronous; the OTel sqlite span wrapper is skipped while tracing
  is off; `GET /api/debug/perf` (always on) feeds the Debug
  Performance tab (event-loop delay + slow ops over 50 ms).
  Measured on the bench (median of 3): guide 21 snapshot writes
  (6.8 MB, down from 118/38.8 MB), 0 snapshot DB reads, list
  p50/p95/max 13/39/103 ms (was 150/1602/2445), review max 56 ms
  (was 2,407), event-loop max/p99 148/47 ms (was 1,725/363), WS
  897 msgs/0.82 MB (was 3,139/5.31 MB), idle list 12 ms (was 11),
  idle guide statuses all non-error (was 42 error). The 50 ms
  event-loop max target is not yet met (remaining bursts are
  per-event job persistence + WS fan-out — batch B territory); no
  stored-shape or reset change. Evidence: `test/guide-status-453`,
  `test/jobs-history-453`, `test/golden-453` (+ base snapshot),
  `test/patch-replay-453`, `test/traces.test.ts` (#453 seam test),
  L14 performance-tab assertions, 1440-light visual tour, `mise run
  restart-resilience` (SIGKILL mid-stream green). Full gates not yet
  run.

## Addendum: #454 batch B (branch `perf/454-batch-b`)

- **#454 (storage/performance batch B, one DATA_FORMAT bump to 13;
  existing data needs a reset):** files leave the snapshot (persisted
  stripped, joined from `review_version_files` at load/serve; WS
  patches carry files only on a version change); summary columns on
  `reviews` (kind, title, last_opened, ingest status/step/error, stale,
  hunk counts, pending comments, guide readiness + stored pipeline
  error, PR state/decision, web page key/host/questions) refresh in the
  same write, and the list, change marks, web lookup and startup resume
  read only the columns (no snapshot parse); job prompts and turn
  records move to `job_blobs`, written at turn end/settle (+enqueue
  and prompt-once-per-turn) while per-tick saves and WS events stay
  small (plus a light copy that skips the discarded turn-record deep
  copy); `idMapping` lives only in the `versions` table and joins at
  load; `sharedctx_cursors` gains `review_id` with delete cleanup;
  the `files`/`hunks`/`pages`/`contributions`/`log_entries` tables are
  gone; ingest completion keeps a passed title and Refresh retitles
  (same rule); `last_opened` stamps only on explicit open (review-page
  GET once per page load, create/retry/resume — never background
  reads, job writes, WS or mutates), so background work no longer
  reorders the front-screen list.
  Measured on the bench (median of 3, final tree): guide snapshot
  writes 21 (0.61 MB, down from 6.8 MB — same count, 11x smaller),
  snapshot DB reads 0, job writes 936 (2.46 MB, down from 7.1 MB;
  count up from 677 on the blob split, every per-tick row small),
  event-loop max/p99 140/34 ms while streaming (was 148/47; the 50 ms
  max target is still missed — see below), ask max 18 ms, list
  p50/max 4/81 ms while streaming (was 13/103), review max 41 ms
  (was 56), idle list 5 ms (was 11–12), WS unchanged (890 msgs/
  0.82 MB), RSS 144 → 219 MB. Cold list over 101 reviews (one with a
  450-hunk guide): 9 ms first call, 4 ms warm; cold review GET with a
  150-file join: 15 ms (the #450 projection of ~146 ms per 100
  guided-size snapshots is gone). No instrumented op over 50 ms in any
  guide phase and the CPU profile shows no single hotspot (response
  serialization, column list and GC are diffuse) — the remaining max
  is composite tick clustering, so per the brief no worker threads
  are built; this is reported, not fixed.
  Owner-visible: a data reset is required (`unvibe reset-data` or the
  in-app Reset; the data dir is moved aside, never deleted; Outbox
  drafts export first); the start-page order is now stable (explicit
  opens only); passed titles survive ingest and PR retitles land on
  Refresh; Debug jobs content is unchanged. e2e seeders reuse the
  service's own migrate + summary code from the built `dist/seed.cjs`
  instead of copying DDL. Evidence: `test/batch-b-*-454` (order,
  title, title-refresh, sharedctx + delete, job blobs, patch files,
  data format), updated `test/golden-453` (only intended diffs:
  fixture-corrected versionCount and the versions-table join),
  `test/patch-replay-453`, extended `scripts/restart-resilience.mjs`
  (kill mid-stream + restart: turn records intact for finished turns),
  `mise run restart-resilience` green, cold-list script, `mise run
  check` green, `mise run test:affected`: unit suites green; the
  affected Playwright set is green except l3 #377/#384 (copy-as-
  Markdown permalinks expect `urllib3/urllib3` but the seeded/live
  demo repos row yields `demo/urllib3-5020`) — proven pre-existing
  by running the pair on a pristine main-rc tree with the identical
  failure, so out of scope for this batch (needs a tracking issue).
  The l6 hide-levels failure the batch did cause (a seed that reads
  stored `files`) is fixed by reading `review_version_files`, and the
  l5 500s (stale seeder DDL) by the `dist/seed.cjs` reuse. Tour
  skipped — no UI changed. Full gates not yet run.

## Addendum: #468 — Guide personas: duplicate, Focus, emoji, separate reviews (branch `feat/468-guide-personas`)

- **Stored shape (`DATA_FORMAT` 13 → 14):** `Persona` gains required
  `guideCapable` (Guide, its duplicates), `focus` (guide-only, empty
  by default; empty leaves every prompt byte-identical) and `emoji`
  (every persona, auto-assigned from a fixed list, editable); seeds are
  🧭 Guide and 🔍 Second opinion. `Settings` loses
  `defaultGuidePersonaId` (the #401 picker is gone); the default review
  is always the Guide. Reviews grow a `guide_persona_id` summary
  column. Stored data needs a reset (moved aside, never deleted).
- **Duplicate** (every guide persona): copies provider, model, thinking
  level, writing style and Focus under a new name with the next colour
  and a fresh emoji; own fields, deletable; the new row's editor opens
  at once.
- **Reviews:** several per PR, each with its own guide persona (at
  most one per persona per source). Every default path (open PR, PR
  lists, stacks, links, extension, refresh) resolves to the Guide's
  review. Plain Re-do guide replaces this review with its own persona.
  "Re-do with X" creates (or replaces) X's review of the same source,
  pinned to the original's commit (`atSha` ingest), leaving the
  original untouched. No "Re-do with Guide" off an alternate review.
  Either review can submit; no warnings. No comparison view.
- **Focus:** `# Focus — what this review prioritises` sits in the
  guide session system prompt below the hard rules (no tone
  disclaimer) for every guide stage (reader, critic/findings, hunk
  pass, go deeper, slower, ask, explain); the hunk turn carries it in
  the turn prompt (its session has no system prompt). The shared base
  is keyed by persona.
- **UI exactly as the approved mockup:** emoji before every name in
  Settings with quiet "Writes guides" text and Duplicate on guide
  rows; guide editors show the verbatim Writing style block, Focus
  ("What this guide looks for and prioritises.") and a small Emoji
  field; the Re-do menu lists the other guide-capable personas with
  the replacement caption and self-exclusion; start-page rows and the
  review bar show only the emoji on alternates (full name in hover
  title + aria-label), nothing on the default.
- Evidence: unit `guide-focus-468` (empty Focus byte-identical per
  stage; section placement), `guide-persona-468` (fake runner: base
  system prompts + persona-keyed base keys; deleted persona falls back
  to the Guide — Guide model, no Focus, Guide base key — and only a
  persona list with no Guide at all throws), journey
  `j468-guide-personas` (Duplicate + Focus via UI; redo-with creates a
  pinned second review; two rows with emoji-only alternate + 960
  geometry asserts; PR open routes to default; redo-with replacement;
  bars; hunk prompts carry Focus on the alternate only; deleting the
  duplicate keeps its review as a ghost row + ghost bar, and an Ask on
  it records the Guide's model with a Focus-free prompt), tour frames
  `personas-duplicate-editor`, `personas-redo-menu`,
  `personas-start-two-rows`, `personas-alternate-bar`,
  `personas-ghost-delete-confirm`, `personas-ghost-start-1440-light`,
  `personas-ghost-bar-1440-light` at 1440 light,
  side-by-sides in `test-results/468-build/` (incl. `sbs-ghost-*` next
  to the closest mockup frames), large-demo hands-on in
  `test-results/468-mockup/` log `468-hands-on.log`. Full gates not yet
  run.
- **Deleted guide persona (owner answer: keep separate, fall back to
  the Guide):** no stored-shape change, no `DATA_FORMAT` bump. The
  review keeps its `guidePersonaId` and its row; it never becomes a
  default/Guide review and the default-path lookups are unaffected.
  `guidePersonaForReview` resolves a missing persona to the Guide, so
  every guide action (Re-do guide, go deeper, slower, Ask, Explain)
  runs on the Guide's model with no Focus; base-session keys use the
  resolved persona, so the orphan shares the Guide's base. The row and
  the bar show 👻 with title/aria-label "by a deleted persona". The
  delete confirm for a persona with N alternate reviews says "Its N
  reviews stay; they'll use the Guide from now on." (singular for
  one); with no reviews the confirm is unchanged. The Re-do with menu
  on a ghost lists the remaining non-default guide personas (the
  deleted one can't appear).

## Addendum: #470 — PR base fetched with an explicit destination; diff checked against GitHub's counts (branch `fix/470-pr-base-diff`)

Opening a PR could show a diff far bigger than the PR: ingest fetched
`refs/pull/<n>/head <base>` with no destination, which only updates
`origin/<base>` through git's opportunistic remote-tracking update —
a single-branch or narrowed clone (or a stacked PR whose base isn't
the default branch) left `origin/<base>` missing or stale, and the
fallback to a stale local `<base>` produced the huge diff. The base
fetch failure itself was silent.

- **Fix:** bases fetch as `+refs/heads/<base>:refs/remotes/origin/<base>`
  (ingest `fetchPrHeadAndBase` and the #459 refresh fetch in
  `resolveHead`), so `origin/<base>` is fresh whatever the clone's
  fetch refspec covers. All entry paths (start page, extension open,
  `/open` confirm) share this ingest path, first open included.
- **Accurate by construction:** `fetchPrInfo` also reads
  `changedFiles/additions/deletions`; after building the diff the
  counts are compared, on a big mismatch the base is re-fetched
  explicitly and retried once, and a persistent disagreement is kept
  as `Version.diffMismatch` (snapshot JSON; pre-#470 snapshots lack
  it, so no note) for the visible note. Big = file count differs AND
  line churn differs by more than `max(20 lines, 10% of gh total)` —
  either signal alone is recount noise (binary/rename miscounts).
  The check is skipped when `gh` omits the counts. Refresh runs the
  same check with one explicit re-fetch + rebuild.
- **Note UI** (mockup `docs/mockups/470/`, approved): warning icon on
  the note-soft wash at the top of the Diff tab, directly above the
  files toolbar — "This diff doesn't match GitHub's: 3 files here,
  1 on GitHub. It may include changes that aren't part of this PR."
  (fewer-here variant: "…1 file here, 3 on GitHub. It may be missing
  changes from this PR."). No pill, no implementation words; full
  pane width, wraps at 960.
- **Tests:** failing-first `pr-stale-base-470` (single-branch clone,
  stale local base → PR-sized diff after fix); `pr-diff-check-470`
  (threshold unit tests incl. binary/rename noise, ingest retry +
  persistent note, refresh note on rebased head); journey
  `j470-diff-check` ((a) clean open with no note, (b) forced stale
  base shows the note with full-width/no-overlap/960-wrap geometry);
  tour frame `j470-mismatch-1440-light`; side-by-side
  `test-results/470-build/` (main-rc huge diff without note vs this
  branch identical diff with note — only the note differs in the
  Diff tab). Full gates not yet run.

## Addendum: #471 — branch reviews fetch the default branch with an explicit destination (branch `fix/471-branch-base-fetch`)

A branch review (no PR) could show the same bloated diff: branch
ingest fetched only the branch name, and the refresh path fetched
only the branch too, so in a narrowed clone (or a checkout that
never pulls the default) `origin/<default>` stayed missing or stale
and the merge-base fell back to a stale local default branch. Same
mechanism as #470, no GitHub counts to check against, so fetch fix
only — no mismatch check, no note, no UI change.

- **Fix:** new `fetchDefaultBranch` helper in
  `packages/service/src/ingest/source.ts` fetches the default into
  `+refs/heads/<default>:refs/remotes/origin/<default>` (reusing
  `baseFetchRefspec`, not duplicated) before the merge-base, on both
  paths: `resolveBranchBase` (first open) and the branch half of
  `resolveHead` (refresh; the refresh merge-base in
  `versions/refresh.ts` then reads the fresh tip). `origin/HEAD` is
  absent in narrowed clones of a non-default branch, so an unknown
  default falls back to fetching `origin/main` / `origin/master`
  (the same names the base candidates try). Best-effort throughout,
  so remote-less fixtures keep working.
- **Tests:** failing-first `branch-stale-base-471` (single-branch
  clone, no upstream, no `origin/main`, stale local `main` →
  branch-sized diff with the merge-base at the remote's default tip
  after the fix; `resolveHead` updates `origin/main` on the refresh
  path). Full gates not yet run.

## Addendum: #474 — start-page "Build guide" action (branch `feat/474-build-guide-action`)

- **Stored shape (no bump):** `ExperimentalSettings` gains required
  `designBrief` (default off everywhere: service `DEFAULT_SETTINGS`,
  mock defaults, and the Experimental section fallback). Stored rows
  without the leaf merge over the default on read, so no reset. The
  Settings → Experimental toggle itself ships with #475; until then
  the flag stays off outside tests.
- **UI exactly as the approved mockup (`docs/mockups/474/`, states
  a–g):** PR rows without a review grow a hover/focus-revealed "Build
  guide" action (quiet small, always visible on touch) in a fixed
  [badge][main][caret slot] right-aligned action cell; the slot is a
  fixed 40px reserved on every row when the Design brief flag is on
  (off: the cell matches the real app exactly). Clicking builds the
  review exactly as opening the PR would (same ingest path, default
  Guide persona, automatic pipeline start) and stays on the start
  page: the row reads "Building…" while the review is opening (also
  while a retry is in flight), then shows its review tag. Several can
  start in a row; each is independent; the job queue's per-provider
  concurrency applies; no batching, no new setting. Reviews appear at
  once with the "Opening ·" progress line; the #463 chip appears only
  once jobs exist; a failure shows Retry on its row with the tag on
  the PR row. With the flag on, no-review rows get the split button
  and reviewed rows the same compact caret menu ("Build design
  brief", app `.fmenu` like the Submit/Re-do menus); the menu renders
  only with a handler (`onBuildDesignBrief` prop, else the
  `window.__unvibeBuildBrief` test seam #475 phase 2 removes). Branch
  rows never get the action. The visible label edge lines up with the
  tag pill's edge (quiet button keeps no right padding in the cell).
  The author combobox no longer paints a nested bordered box (its
  field rule beat the generic input rule on specificity).
- **Evidence:** unit `StartPage.*` (6 files, 77 tests);
  `e2e/journeys/j474-build-guide.spec.ts` (real service + fake
  AgentRunner/gh/git: hover reveal + caret absence with the flag
  off; two builds staying on the page with Opening lines and no
  chips, then tags; failure with Retry + tag, retry rebuilding;
  flag on: split + caret menu calling through, caret on every
  reviewed row, visible-edge alignment ≤1px at 1440 and 960 plus the
  fixed-column geometry, no branch action, no nested select box);
  visual-tour frame `start-build-guide-1440-light` (action revealed
  on a stacked row, badge beside it). Full gates not yet run.

## Addendum: #475 phase 1 — experimental Design brief (branch `feat/475-design-brief`)

Owner-approved mockup in `docs/mockups/475/` (frames start/startmenu,
settings, confirm, brief, reviews, reviews-hover at 1440 + 960 light).
Phase 1 only: gate, storage, confirm screen, brief pipeline + prompts,
brief page, Reviews row, routing. The start-entry wiring (phase 2)
waits for #474's split button to land.

- **Gate:** `designBrief: boolean` in `ExperimentalSettings`
  (`packages/shared`), off by default (service default + validation
  allowlist from #474's `1c7ff20`; toggle UI in `ExperimentalSection`).
  Gate off hides the confirm flow; existing briefs stay visible.
  Evidence: `j475-brief.spec.ts` "gate off hides the confirm flow".
- **Storage:** a new `brief` review kind covering several PRs, each
  pinned at its current head (`BriefContent`/`BriefPr` in
  `packages/shared`; `isBriefReview` + `reviewKindOf`). The confirm
  screen expands via the existing stack detection
  (`POST /api/briefs/expand`); no stack found yields a one-PR set.
  Companion paste expands the same way; unregistered repos clone
  through `POST /api/repos` before expanding. Limits 3 repos / 15 PRs
  with a live count and Build disabled past them
  (`BRIEF_MAX_REPOS`/`BRIEF_MAX_PRS`, 400s covered in j475).
- **Pipeline:** one guide across all PRs via the guide pipeline
  (`runSmall`, kind `brief`, new `prompts/brief.md`): PR descriptions,
  commits and diffs as source, five fixed sections, no diffs, PR refs
  as Markdown links plus file code spans. Markdown links render as
  plain anchors (no `data-link`), so the citation validator never sees
  them: out-of-set PR refs are kept verbatim, never flagged (verified
  by unit probe of `renderInline` + the passing j475 build).
- **Prompt craft (#476):** briefs share the guide's writing guidance
  via `prompts/includes/writing.md` (loader `{{include:<name>}}`
  expansion, missing/nested includes fail loudly), carry the access
  policy in the user prompt (job path + prompts preview, both modes
  unit-tested), cite PRs by copying the exact `Cite as:` link stamped
  per PR in the source material, and may use `::: background` /
  `::: example` containers, tables and `d2` diagrams without `diff:`
  links (the brief page renders all three through the guide's own
  CardView and on-demand diagram endpoint). The wording trial is
  logged in `docs/prompt-tweaks.md` with its revert path.
- **Brief page:** guide column, cards, contents, Ask/Explain/personas
  as-is; header shows title, `brief` pill and N PRs · M repos; the
  right pane has PRs|Files tabs with the pinned list; no Submit tab or
  button, no Re-do, no new-commits handling (refresh is a no-op for
  briefs; submit/redo already refuse PR-less reviews).
- **Reviews list:** brief rows show the `brief` pill and the title
  only (hover reveals Remove). A brief never becomes a PR's default
  review (pr_number stays NULL, so change marks and reuse lookups
  ignore it). Evidence: j475 "a brief never becomes a PR's default
  review".
- **Routing:** briefs are reached only from their Reviews row or the
  start action (`/brief/confirm?repo=&pr=`, `/review/:id`).
- **Stored shapes:** no migration. The `brief` snapshot field and the
  `brief` stage/summary kinds are additive; existing rows and snapshots
  read as before. DATA_FORMAT unchanged.
- **Tests:** `j475-brief.spec.ts` (5 tests, real service + replay
  agent + fake gh/git), `visual-tour-brief.spec.ts` (confirm + brief
  page, 1440 light). Geometry asserts from the mockup in both.
- **Side-by-sides:** `test-results/475-build/` (build-*.png next to
  mock-*.png copies), reviewed before suites.
- **Quality pilot:** `test-results/475-pilot/` (real pi,
  muse-spark-1.3-contributor, `--cap 5`, 1-PR check then the stack,
  spend report + verdict).
- **Deviations from the mockup:** none. The start frames reuse
  #474's split-button/caret markup verbatim (phase-2 wiring pending).
  Verified: j475 green, tour green, pilot PASS ($0.0033 of $5).
  Final test:affected runs after this commit (see report).

## Addendum: #475 phase 2 follow-up — frame review fixes (branch `feat/475-design-brief`)

- **Author mismatch:** the confirm screen showed `teammate` where
  the start page showed `you` (#23). The service reads
  `author.login` from `gh pr view` correctly; the j474 fake's `pr
  view` hardcoded `teammate` while its list fixture authors #21/#23
  to `you`. Fixed at the source: the fake's `pr view` now returns
  per-PR authors (21/23 `you`, rest `teammate`). j475's fakes gain
  per-PR authors (`BriefFakePr.author`, mixed `you`/`teammate`) used
  in `prViewPayload`.
- **Lone-PR copy:** a one-PR set no longer claims a stack expansion
  and shows no badge: the sub-line reads `From #N.` (the row keeps
  its own `started here` marker, as in the mockup). Real
  stacks keep `Stack expanded … · in stack order, base first.` plus
  badges. No stored-shape change; DATA_FORMAT still 14.
- **Tests:** j475 asserts per-row authors from `pr view`, the stack
  copy + two badges on expansion, and after removing #11 the lone
  `From #12` copy with no `Stack expanded from #12` and only the
  companion stack's two badges. j474's caret test asserts the lone
  #25 confirm shows `From #25`, the list's `teammate` author, and no
  badges.
- **Side-by-sides (re-shot):** `build-start-{1440,960}.png` and
  `build-startmenu-{1440,960}.png` are full page from the top (tall
  viewport, no scroll, so the sticky header renders once) with the
  reveal transition settled; `build-confirm-from-caret-1440.png` now
  comes from stacked row #21 (#21 + #22, `Stack expanded from #21`,
  badges 1/2 + 2/2, authors `you`/`teammate` matching the start page),
  and `build-confirm-lone-1440.png` from lone row #23 (`From #23`,
  author `you`, no badge). Tags, Build guide label, badges and
  carets share one right-edge column (j474 geometry holds ≤1px). No
  mockup deviations.

## Addendum: #475 phase 2 — start caret entry + confirm popover fix (branch `feat/475-design-brief`)

- **Wiring:** `StartPage` takes `onBuildDesignBrief(repoId, c)`; the
  new `StartWithBrief` route host navigates to
  `/brief/confirm?repo=&pr=` for PR rows (branch rows never get
  carets). The `window.__unvibeBuildBrief` test seam and its journey
  setup are deleted; the caret renders only when the flag is on AND
  the real handler is present. The tour start-frame seam is deleted
  the same way.
- **Journey conversion:** `j474-build-guide.spec.ts` "split button
  plus caret menu" now clicks through to the confirm screen and
  asserts `/brief/confirm?repo=&pr=25` plus the expanded `#25` set.
  The start-page geometry loop moved before the navigation (the
  confirm page has no `pr-block` rows); an early version of this
  conversion failed exactly there (`rows` 0) and was fixed by
  reordering, no timeout change.
- **Confirm popover fix:** the confirm screen's `StackBadge` passed
  `onOpenPr={() => {}}`, so popover members were clickable buttons
  that did nothing. `StackBadge.onOpenPr` is now optional; without
  it members render as static text (same testids, no pointer
  cursor). The confirm screen passes no handler — its rows already
  link out. j475 asserts the popover has no buttons. Start page and
  review bar keep the review-opening handler.
- **Stored shapes:** additive only (optional prop, removed no-op).
  DATA_FORMAT unchanged (still 14).
- **Tests:** j474 4/4 green (real service, agent:none + fake
  gh/git). j475 extended with the popover assert — runs in the final
  test:affected below.
- **Side-by-sides:** `test-results/475-build/build-start-{1440,960}.png`
  (hovered unreviewed row: Build guide + caret, opaque after the
  reveal transition settles), `build-startmenu-{1440,960}.png`
  (caret menu open on the reviewed row), `build-confirm-from-caret-1440.png`
  (menu pick lands on the confirm screen with the stack expanded;
  #23 has no stack in the fakes so it correctly shows a one-PR set).
  Tags, Build guide label, stack badges and carets line up (right
  edges share one column; the j474 geometry asserts hold spreads
  ≤1px). Viewport frames: fullPage stitching smears the sticky
  start header, so the start frames are viewport shots (the tour
  pattern); the confirm shot is fullPage and clean. No deviations
  from the mockup: caret/menu markup is #474's verbatim, and the
  hover-only caret follows #474's design (only Build guide + caret
  hide until hover/focus).

## Addendum: #474 follow-up — action-cell overlap (stack badge over PR badges)

- **Bug:** on a stacked, unreviewed PR row that also carried a PR
  state/decision badge, the PR icons rendered inside the fixed-width
  main slot overflowed it to the left, on top of the stack badge.
- **Fix:** the action cell is now
  [stack badge][PR badges][main][caret]. `PrBadges` moved out of
  `.slot-main` into its own `.slot-prbadges` slot left of the main
  slot; both badge slots collapse when empty (`:empty`), so rows
  without badges gain no stray gap. `.slot-main` holds only the main
  action at its measured 76px, so the tag pill and the Build guide
  label keep sharing one right edge. Covers every combination: stack
  + decision, stack + state + decision, badges without a stack,
  neither, reviewed rows and Building… rows.
- **Mockup:** `docs/mockups/474/` state `h` (1440 + 960) shows all
  combinations, the hovered row carrying stack + Draft + Approved
  beside Build guide.
- **Evidence:** the j474 fakes now serve Approved on #21/#23 and
  Draft + Approved on stacked #22 (search nodes, `pr view` and the
  status query agree); the journey asserts the stack badge, PR badges
  and main slot pairwise do not intersect on those rows (hovered Build
  guide, Building… and the reviewed row) plus the existing ≤1px
  right-edge geometry. The visual-tour start frame hovers the same
  stacked + Approved row at 1440 light. Side-by-sides:
  `test-results/474-overlap-build/` (`build-{1440,960}.png` next to
  `mock-{1440,960}.png`), reviewed before suites: no overlap, no
  clipping, consistent data. DATA_FORMAT unchanged; no stored-shape
  change.

## Addendum: #474 follow-up — tight split button + Reviews badge alignment

- **Split button (owner-approved redesign, mockup states a–i):** with
  the Design brief flag on, an unreviewed PR row's hover/focus action
  is ONE tight bordered split button `[ Build guide | ▾ ]` — surface
  fill, rounded outer corners only, a 1px hairline divider, zero
  whitespace between the halves, sm-control height (border-box, so
  it matches the plain button's height exactly). Both halves are
  real buttons; the chevron half keeps `aria-haspopup="menu"` /
  `aria-expanded` and its label, Escape closes the menu. Flag off:
  the same bordered secondary sm button alone. Reviewed (and
  Building…) rows: the always-visible `review` pill plus, on
  hover/focus, a compact bordered `[ ▾ ]` in a 24px slot reserved
  whenever the flag is on (~6px from the tag), flush with the split
  button's right edge — every row's rightmost control shares one
  right edge. One compact font size across `Build guide`, the
  chevron segment and the `Build design brief` menu item (scoped
  `.caret-menu`); the menu anchors tightly under the button, its
  right edge flush with the caret's (the portal width is border-box,
  so `.fmenu` padding/border no longer overshoot it by 10px). The
  76px fixed main slot and 42px caret slot and the quiet-button
  no-right-padding rule are gone (remeasured: 24px chevron segment
  for the 16px `down` icon). Stack/PR badges still sit cleanly left
  of the action with zero overlap, re-verified with the wider
  bordered button at 960 and 1440.
- **Reviews list alignment:** a session row's PR badges moved after
  Retry/Remove in the row's right cluster, so they sit at the row's
  right edge (card padding only) instead of floating mid-row left
  of the hover-hidden Remove slot. The remove confirm pill is
  right-anchored to Remove and expands left, never covering them.
- **Evidence:** j474 asserts the split button's presence, 1px
  divider, flush halves, 23–27px chevron segment/slot, 4–8px
  review→caret gap, shared right edge across row kinds (≤1px) at
  1440 and 960, menu anchoring (container right edge == caret right
  edge, ≤6px below) with uniform computed font sizes, Escape-close,
  keyboard focus on both halves, the brief-off plain bordered button
  (1px border, sm height), and pairwise badge no-overlap; l1-start
  asserts a session row's badges sit within card padding of the
  row's right edge. The `start-build-guide` tour frame (1440 light)
  shows the split button on the stacked + Approved row.
  Side-by-sides: `test-results/474-split-build/`
  (`build-{off,split,menu,reviewed,building}-{1440,960}.png` next to
  `mock-{a,d,e,f,i}-{1440,960}.png`), reviewed before suites: no
  overlap, no clipping, no mid-transition frames (opacity-1 waits),
  no leftover focus state, consistent data. No stored-shape change;
  DATA_FORMAT unchanged.

## Addendum: #477 — writing guidance leads with motivation (branch `feat/477-motivation-first`)

- **Prompt craft (#477):** guide cards, design briefs and
  go-deeper/concept pages lead with motivation — the problem,
  constraint or user-facing change — never a code inventory, and
  cover whichever of the five reviewer angles genuinely apply
  (product/user-facing impact; implementation choices and
  trade-offs; correctness, performance and failure modes; why a
  refactor was needed or why more complex than expected; blast
  radius and tricky assumptions), with identifiers only as evidence
  and no call-graph narration (a sequence that matters goes in a
  short numbered list or a `d2` diagram). The reader prompt
  reinforces this per plotline and tightens the one-line plotline
  description to the capability, behaviour change or constraint
  introduced, not the code touched. Instructions/reader goldens
  regenerated and diff read. The trial is logged in
  `docs/prompt-tweaks.md` with its revert path (`git revert` of the
  single content commit). No stored-shape change; DATA_FORMAT
  unchanged.


## Addendum: #475 follow-up — brief header/pane polish, inline badges

Owner-directed polish on the merged #475 work, all in
`feat/475-design-brief` (mockups `docs/mockups/475/` reworked,
`docs/mockups/474/` states kept truthful):

- **Brief header:** the redundant `Design brief · …` tagline under
  the guide `<h1>` is gone (`PageView`), and the review bar keeps
  just the title + `brief` pill — the `N PRs · M repos` count and
  its `briefRepoCount` variable are deleted (`ReviewBar`).
- **Shared ChangeRow:** `ChangeRow` (with its caret menu, `changeKey`
  and `timeAgo`) moved verbatim from `StartPage.tsx` into
  `start/ChangeRow.tsx`; the Start page renders the same component.
  The brief's source pane renders it per pinned PR (grouped under an
  `owner/name` heading per repo, always shown), with the Design
  brief caret hidden (`designBriefOn={false}`), Build guide building
  that PR's own guide in the background through the same
  create/settle path, and row clicks opening (or creating) that PR's
  review. Review pills come from the existing Reviews list
  (`api.reviews()` + the kept-reviews cache, refreshed on settle —
  no new fetch path or polling).
- **No Files tab:** the pane is a plain `PRs` header
  (`var(--space-4)` under it) over the rows; the Files tab, its CSS
  and the now-dead `BriefPr.files` plumbing (shared type, ingest
  pinning in `routes/briefs.ts`) are deleted. Stored brief snapshots
  carrying the old optional `files` field still load (the field is
  ignored); DATA_FORMAT unchanged.
- **Badges inline (supersedes #474 right-edge):** PrBadges +
  StackBadge sit inline on the top metadata line in both SessionRow
  and the shared ChangeRow (`.rowbadges`, after the `#N` segment);
  `.slot-badge`/`.slot-prbadges` and their CSS are gone, so the
  action cell holds only the action and the right side of a Reviews
  row only Retry/Remove. Scoped `visibleSessions` rows drop the
  `owner/name ·` prefix (`showRepoPrefix` prop, default on); orphan
  rows keep it.
- **Evidence:** j475 asserts no tagline/count/Files tab, the shared
  row (testid/classes, `#N` ref href/target, headings, padding,
  dividers, no overflow), a background Build-guide click
  (Building… → review pill, page stays on the brief) and a row
  click opening that PR's review; j474 asserts badges on the meta
  line (same line box, no overlap with title/action) at 1440 and
  960 alongside the kept shared-right-edge/split asserts; l1-start
  asserts scoped rows start at `#N` with badges inline and orphan
  rows keep `gone/gone ·`. Mockup render gates (fonts, link colour,
  geometry, brief-pane checks) green at 1440 + 960 for both mockups.
  Side-by-sides: `test-results/475-polish-build/`
  (`build-{brief,brief-building,brief-built,start}-{1440,960}.png`
  next to mock copies), every frame reviewed: no overlap, clipping
  or mid-transition frames; data consistent within each set.
  Final `test:affected` runs after this commit (see the report).

## Addendum: #480 — briefs share the guide's d2 diagram repair

Design briefs could carry a fenced `d2` block (the brief prompt invites
one), but brief jobs ride `runSmall`, which skipped the diagram
finalize step the guide fills use — a broken diagram landed unchecked
in the stored card and showed the error state.

- **Shared path:** `runSmall` gains an opt-in `finalizeDiagrams`
  (`RunSmallOptions` in `packages/service/src/pipeline/types.ts`); when
  set, after the citation repair it calls the guide's
  `finalizeInlineBlocks` (`pipeline/runner.ts` — the same function the
  reader, concept-page and go-deeper fills call) on the job's own
  session, flattened across cards and split back with
  `splitFinalizedBlocks`. That is validate + render plus exactly one
  repair turn on the same session (same `diagram` template, same caps,
  no new job or setting); a failed repair keeps the error-status
  blocks and the prose, as in guides. Repair-turn usage is reported to
  the job by the callback and recorded inside the shared inline repair
  (review totals), so it lands exactly once; the returned usage
  includes it.
- **Briefs only:** `enqueueBriefJob` passes `finalizeDiagrams: true`
  with a `Design brief: <title>` repair label. Every other `runSmall`
  caller is unchanged, and the guide's finalize/repair code is
  untouched, so guide behaviour is byte-for-byte the same. Brief
  diagrams carry no `diff:` links (the brief prompt forbids them); the
  shared finalize validates whatever links a diagram has, and a
  link-free diagram compiles/renders with empty citations, so nothing
  new is required of briefs.
- **Tests:** `packages/service/test/brief-diagram-480.test.ts` (fake
  runner + stub `d2` via `UNVIBE_D2_BIN`, no spend, no real binary
  needed): a broken brief diagram gets exactly one repair turn and the
  stored brief card holds the repaired, rendering diagram with its
  prose; a clean diagram renders with no repair turn; a repair reply
  with no diagram keeps the error block and prose and the brief stage
  still completes. Existing guide diagram suites
  (`diagrams.test.ts`, `pipeline-122`, `trailing-433`) stay green
  unchanged.
- **Stored shapes:** no change. Stored brief diagrams now carry a real
  `render` status (finalize stamps `ok`/`error`/`unavailable` exactly
  as guide cards do). DATA_FORMAT unchanged. Final `test:affected`
  runs after this commit (see the report).

## Addendum: #478 (branch `fix/478-l10-remove-flake`)

- **Remove-while-building keeps its "Confirmed" flash:** cancelling a
  building review's jobs (the first step of its DELETE) emits the
  terminal job-counts event that reloads the start page's sessions
  list; a refresh landing after the server-side delete unmounted the
  row and its inline confirm before the flash, so removing a building
  review silently skipped the confirmation every other remove shows
  (and the l10 journey timed out waiting for it under load —
  0/10 throttled before, 10/10 after). `loadSessions` now holds the
  row whose removal is in flight (`withDeletingRowHeld`) until
  `sessionRemoved` applies the result after the flash; the kept
  (stored) list stays the fresh server list. No stored-shape change;
  DATA_FORMAT unchanged.

## Addendum: #482 — brief PR references always link to the PR

Generated briefs sometimes mentioned a pinned PR as a bare `#42`
(typically a bold numbered-list lead-in in *The arc of the PRs*).
Following the prompt-only pattern that already works on the Related
PRs card: `enqueueBriefJob` now puts the ready-to-use
`[owner/name#N](url)` link in each PR's `## The set` heading in the
source material (one link form, superseding the separate #476
`Cite as:` line), and the brief prompt's Citations section requires
every PR mention — bold lead-ins included — to use that Markdown
link, never a bare `#42`. Logged in `docs/prompt-tweaks.md`; the
whole change is the single revertable commit
`#482: prompt tweak — every PR mention is a link`. No stored-shape
change; DATA_FORMAT unchanged.

## Addendum: #481 — brief confirm limits counter (branch `feat/481-brief-limits-red`)

Owner request: the “N of 15 PRs · M of 3 repos” counter next to Build
brief / Cancel on the brief confirm screen is noise while the set is
small.

- **Counter only at/over a limit, in danger red:** `BriefConfirmPage`
  renders the counter (`data-testid="brief-confirm-count"`, keeping
  `aria-live="polite"` and the `.hint` size) only once a limit is
  reached (`totalPrs >= 15 || totalRepos >= 3`), coloured with the
  existing danger text token `var(--warn)` — the token behind
  `.ui-btn[data-variant="danger"]`, `.ui-badge[data-tone="error"]` and
  `.uic-error` (`ui.css` / `prototype.css`), no new colours. The
  over-limit alert (“Too many for one brief…”) uses the same token.
  Exactly at a limit the counter is red with Build still enabled and
  no alert; over a limit Build stays disabled as before. This
  supersedes the #475 phase-1 “live count” wording above.
- **Mockup first (#461):** `docs/mockups/475/` gains `confirm`
  (under-limit clean footer), `confirm-atlimit` and
  `confirm-overlimit` frames (generic `example-org/example-extra` /
  `example-more` companions to reach 3–4 repos), and `render.mjs`
  gains a limits gate: counter absent under; at/over, counter (and
  alert, over) computed colour equals a `--warn` probe element,
  `aria-live` kept, Build enabled at / disabled over. Rendered and
  eyeballed at 1440 + 960, gates green, committed (`c9097c3`) before
  the production change.
- **Tests:** `j475-brief.spec.ts` gains “limits counter appears in
  danger red only at or over a limit”: the fakes gain two stacked
  repos (`acme/extra`, `acme/more`, registered by path; the fake
  `gh` GraphQL stack cases now generate from `BRIEF_FAKE_PRS`) so the
  real UI reaches 3 repos at-limit and 4 over. Asserts: counter
  absent under (1 and 2 repos), present with the exact count and a
  probe-compared `--warn` colour at 3 repos (Build enabled, no
  alert), counter + alert both `--warn` with Build disabled at 4,
  and the return to at-limit on removing the fourth repo. The four
  pre-existing always-visible counter asserts now assert absence.
  Evidence: `j475-brief.spec.ts` (real service). The catalogue
  (`test:affected --list`) names no other journey for the brief
  confirm screen (the tour brief spec is on-demand only).
- **Side-by-sides:** `/home/venky/dev/unvibe/test-results/481-build/`
  (`build-{under,atlimit,overlimit}-{1440,960}.png` next to
  `mock-*.png` copies, captured from the real service through the
  confirm UI with a temporary capture spec, deleted before commit;
  tall-viewport captures so the tall at/over cards fit whole).
  Every frame eyeballed: footer states and colours match the mockup
  at both widths, no overlap.
- **Stored shapes:** none. DATA_FORMAT unchanged. Full gates not yet
  run; the one final `test:affected` runs after this commit (see
  the report).

## Addendum: #483 — brief confirm rows follow the start-page row rules (branch `feat/483-confirm-rows`)

Owner request: the design-brief confirm screen's PR rows repeat
`owner/name · ` under their own repo heading and keep the stack badge
on the right, unlike the start-page rows (#475 rules).

- **Rows:** `BriefConfirmPage` drops the repeated `owner/name · `
  prefix (each group heading already names the repo; the meta reads
  `#11 · author · open`) and renders the `StackBadge` inline on that
  top metadata line inside `.rowbadges` after the `#N` link —
  vertically centred with the small gap the start page uses
  (`ChangeRow`/`SessionRow`, `prototype.css` `.rowbadges`), reusing
  that class rather than a third style. The right side of a confirm
  row holds only Remove. The confirm row shows no PR state/decision
  badge icons (the expand payload carries state as text, which stays
  in the meta line), so the stack badge is the badge that moved. The
  `.rowbadges` wrapper collapses for a lone PR. Everything else on
  the confirm screen is unchanged (the #481 limits counter, headings,
  companion paste).
- **Mockup first (#461):** `docs/mockups/475/` confirm frames
  (rest, at-limit, over-limit) updated to the new row treatment at
  1440 + 960, with a render gate in `render.mjs`: every confirm row's
  meta starts at `#N`, its stack badge sits inside `.rowbadges` in
  `.cw` on the same line box as the `#N` link (centre within 6px),
  overlapping neither the link nor Remove, and the right side is
  exactly the Remove button. Rendered and eyeballed at both widths,
  gates green, committed (`03ec1d1`) before the production change.
- **Tests:** `j475-brief.spec.ts` gains confirm-row asserts (initial
  stack, after the companion paste, and for the lone PR left after a
  removal): meta starts with `#` and names no repo, any stack badge
  is inside `.rowbadges` on the meta line with no overlap against the
  link text or Remove, and the right side holds only Remove.
  Evidence: `j475-brief.spec.ts` (real service), 7/7 passing on the
  targeted run; the `test:affected --list` catalogue names no other
  journey for the confirm screen (the tour brief spec is on-demand
  only).
- **Side-by-sides:** `/home/venky/dev/unvibe/test-results/483-build/`
  (`build-{1440,960}.png` real-service captures through the confirm
  UI, tall viewports so the whole card fits, next to
  `side-by-side-{1440,960}.png` composites with the mockup frames;
  capture spec deleted before commit). Every frame eyeballed: badge
  inline after `#N`, no prefix, only Remove on the right, no overlap
  or clipping at either width.
- **Stored shapes:** none. DATA_FORMAT unchanged. Full gates not yet
  run; the one final `test:affected` runs after this commit (see
  the report).

> #486 empty Approve (branch `feat/486-empty-approve`, unmerged): the
> Submit dropdown is enabled with an empty box and zero pending
> comments; **Approve** is always enabled and posts one empty-body
> APPROVE review, while **Comment** and **Request changes** stay
> disabled until there is box text or a pending comment, with the
> "Write a note or add an inline comment first" hint as their tooltip
> and a hint line in the menu. Service: `wantReview` now also fires
> for `event === "APPROVE"`; COMMENT/REQUEST_CHANGES with no content
> still return the nothing-to-post response with no `gh` call. The
> payload sends `body: ""` for an empty Approve — the same shape an
> inline-only Approve already posted. The in-flight lease reconciles
> a crashed empty Approve (same commit + blank body + APPROVED state,
> no inline comments to match) instead of double-posting. Route
> validation and the shared `SubmitReviewRequest` type already accept
> an empty body, so neither changed.
>
> - **Tests:** service units in `submit-m6.test.ts` (empty APPROVE
>   posts with `body: ""`, `commentCount: 0`, lease cleared; empty
>   COMMENT/REQUEST_CHANGES refused with zero `gh` calls; crashed
>   empty APPROVE recovered from its lease), 11/11 on the targeted
>   run. Journeys: `l17-submit-tab.spec.ts` extended (empty state,
>   second-submit step, new empty-Approve describe) 6/6 and
>   `l5-submit.spec.ts` second-submit step updated, 13/13, both
>   targeted runs against the real service with the fake `gh`.
> - **Frame:** `/home/venky/dev/unvibe/test-results/486-build/empty-approve-menu-1440.png`
>   (1440px, open menu in the empty state taken by the new L17 test
>   under `UNVIBE_486_FRAMES`): Submit review enabled, Approve solid,
>   Comment/Request changes greyed, hint line under them, no overlap.
>   No mockup — a small state change in an existing menu.
> - **Stored shapes:** none. DATA_FORMAT unchanged. Full gates not yet
>   run; the one final `test:affected` runs after this commit (see
>   the report).

## Addendum: #484 — removing one review must not block other removals or opening reviews (branch `feat/484-async-remove`)

Owner request: after Remove → ✓ on one start-page row, nothing else
could be removed or opened until that DELETE and its "✓ Confirmed"
flash finished.

- **Concurrent removals:** `deleting`/`deletingRef` are now a
  `Set<string>` of in-flight review ids (new Set per change);
  `removeSession` adds only its id (its failure path releases only
  that id and re-claims the open-confirm slot for the inline error),
  and `sessionRemoved` removes only its id. Rows disable
  Remove/Retry/opening only for their own id (`deleting.has(s.id)`
  passed down as a per-row boolean). `withDeletingRowHeld` now takes
  the id set and holds every deleting row the fresh list dropped at
  its shown index, in shown order (#478 reasoning kept); the
  Documents page, which shares `SessionRow`, got the same set shape.
- **Confirm slot:** `confirmDelete` still names the one idle confirm
  awaiting ✓/✕, but a row whose DELETE/flash is in flight stays open
  through its deleting membership, and every clear is conditional
  (`prev === id ? null : prev`, via `onConfirmDeleteChange`): one
  row finishing cannot close another row's confirm, and opening a
  second confirm mid-delete cannot cut the first row's pill short.
  `InlineConfirm` itself now treats running/confirmed/error as past
  the gate: the parent closing the gate mid-run no longer unmounts
  the flash or discards an error (the confirmed timer resets the
  stage for the next open).
- **Faded rows:** the merged/closed 0.55 fade now sits on the
  content column (`.cj`) only — never on the right-side actions —
  so Remove/Retry and the confirm pill keep full opacity on faded
  rows. (`ChangeRow`, the PR row, carries no fade and no Remove;
  checked, nothing to fix there.)
- **Tests:** unit — `StartPage.remove-refresh.test.ts` extended for
  several held rows (indices/order, one releasing while the other
  stays held, fresh-list rows not duplicated) and
  `InlineConfirm.test.tsx` gains gate-closes-mid-run and
  error-survives-gate-close tests. Journey —
  `j484-async-remove.spec.ts` (real service): A's DELETE held with
  `page.route`, B's confirm opens and runs beside it, A flashes
  without closing B, both rows gone with their own flashes, C opens
  while D's delete is held, A's own Remove/open disabled while
  others stay enabled; the faded row asserts by ancestor-multiplied
  computed opacity (pill/✓/Retry/Remove 1, content column 0.55).
  Targeted evidence before this audit: the four unit files pass
  (35 tests) and `j484-async-remove.spec.ts` passes (1 test, 10.5 s).
- **Frames:** `/home/venky/dev/unvibe/test-results/484-build/`
  (`484-a-removing-b-confirm-open.png`,
  `484-a-flashing-b-confirm-open.png` — A flashing "✓ Confirmed"
  beside B's open confirm — and `484-faded-confirm-open.png`), all
  real-service 1440 captures, eyeballed.
- **Large-demo hands-on:** attempted (`mise run demo:large:open`
  browse, port 4539); the cached demo DB is data format 13 while
  this build reads 14, so the start page shows the reset notice
  and the pass could not exercise removals. Cache rebuild needed
  (separate spend/decision); the journey above covers the same
  flows on seeded reviews.
- **Stored shapes:** none. DATA_FORMAT unchanged. Full gates not
  yet run; the one final `test:affected` runs after this commit
  (see the report).
- **Fix round (supervisor frame review):** on failed rows the open
  pill showed the Retry button through its middle. Diagnosis:
  stacking was already correct (pill z-30, opaque;
  `elementFromPoint` at the pill centre/label resolved inside the
  pill) — Retry showed through the pill's .16s fade-in animation
  (`uic-in` opacity 0→1). Fix, matching how the pill already covers
  the idle Remove button: `SessionRow` now hides the Retry slot
  (`visibility: hidden`, layout kept) in both row branches while
  this row's pill is open. The journey gains a failed non-faded row
  (G) and geometry asserts (`elementFromPoint` at pill centre and
  label midpoint inside the pill, never Retry) on both failed
  rows, plus recaptured frames
  (`484-faded-confirm-open.png`, `484-failed-confirm-open.png`)
  zoom-checked clean. Fix-round runs: j484 + l10-recovery +
  l11-documents (8 tests) and the SessionRow unit files (19 tests)
  pass; InlineConfirm untouched this round.

## Addendum: #487 — writing guidance in natural engineering English (branch `feat/487-natural-prose`)

- **Prompt craft (#487):** the shared writing guidance
  (`prompts/includes/writing.md`, included into the guide, brief and
  reader prompts) is rewritten in plain, direct engineering English.
  The actor-and-verb sentence rule, the no-contractions rule and the
  "parts by their role" rules are dropped (owner-approved) and
  replaced by one voice rule: write like a senior engineer's design
  doc, skip throat-clearing and counted lead-ins, no stilted textbook
  voice. Every substantive rule keeps its thresholds and formats —
  lead with motivation, the five reviewer angles including blast
  radius and tricky assumptions, no call-graph narration, the
  three-or-more-item list trigger with `**Short label:**` bullets,
  numbered lists for sequences, the two-paragraph prose cap,
  `::: background` / `::: example` blocks and tables, precise
  technical terms, introduce-before-use, grounding, reply hygiene.
  The matching "parts by their role" / "textbook chapter" lines in
  `prompts/instructions.md` (*How to teach*) and `prompts/reader.md`
  are trimmed the same way; `prompts/brief.md` needed no change (it
  only includes the shared guidance). Instructions/reader goldens
  regenerated and diff read. The trial is logged in
  `docs/prompt-tweaks.md` with its revert path (`git revert` of the
  single content commit). No stored-shape change; DATA_FORMAT
  unchanged.

## Addendum: #485 — Reviews heading: remove all merged + closed reviews (branch `feat/485-remove-merged`)

- **Verdict:** the Reviews heading carries a quiet bulk-remove
  action, flush right in the "PRs and branches" heading-row pattern
  (`prblock-head`/`prblock-title`/`prblock-tools`), shown only when
  the selected repo's visible reviews include a merged or closed
  PR. Label by kind: `Remove merged (N)`, `Remove closed (N)`,
  `Remove merged & closed (N)`; never at 0, and other repos' reviews,
  orphans and demo/document reviews never count or are touched.
- **Shared condition:** `isSettledPr` in `start/bulkRemove.ts` is the
  one merged/closed definition — it drives both the faded-row style
  and the bulk matching/counting (pure `bulkRemovePlan` +
  `settledPrReviews`, unit-tested in `bulkRemove.test.ts`).
- **Execution:** ✓ runs every match concurrently through the per-row
  async removal path (`removeSession`/`sessionRemoved`, #484's id
  set): each row is removed as its own delete settles, other rows
  and opening stay usable mid-run, and the heading button disables
  while any single removal is in flight. One inline heading error
  (`bulk-remove-error`) reports a failed delete while the others
  still go; failed rows keep their row and their count, and a retry
  run removes them. No new endpoint, bulk API or settings.
  `SessionRow`'s pill gate is now the row's confirm slot only
  (`pillGateOpen`): a bulk-started delete never pressed the row
  pill's ✓, so including `deleting` in the gate popped a stray
  "Confirm remove review" pill on every bulk row mid-run (seen in
  the first mid-run frame); stages past confirming still render
  regardless of the gate (#484), so own-pill deletes are unchanged
  (j484 re-run green).
- **Journey:** `j485-bulk-remove.spec.ts` (real service, seeded
  demo-fixture reviews across three repos + demo + a merged
  document review): hidden at zero, per-repo merged-only label,
  main-repo count excludes demo/document/other-repo, mockup
  geometry at 1440 and 960 (flush right, centred on the heading
  text rect, no overlap/overflow), confirm-cancel, one held +
  one failing DELETE mid-run (progressive removal, open row usable,
  no stray row pill, one heading error, survivor relabelled), and
  a clean second run; the server list agrees at the end.
- **Frames:** mockup `docs/mockups/485/` (rest, confirm,
  merged-only, closed-only, hidden, long at 1440/960) and build
  captures in `test-results/485-build/` (`485-rest-1440.png`,
  `485-confirm-1440.png`, `485-rest-960.png`,
  `485-confirm-960.png`, `485-mid-run-1440.png`,
  `485-error-1440.png`) plus mockup-vs-build side-by-sides there;
  all eyeballed against the mockup in the same states.
- **Large-demo hands-on:** skipped deliberately (supervisor
  instruction): the cached large demo is data format 13 while the
  build reads 14, so it shows only the reset notice and a hands-on
  pass would need a paid cache rebuild. The journey covers the
  same flows (bulk + single opens) on seeded reviews.
- **Stored shapes:** none. DATA_FORMAT unchanged. Full gates not
  yet run; the one final guarded `test:affected -- --base main-rc`
  (with j485, j484, l10-recovery, l1-start, l11-documents and the
  other start-page Reviews journeys as `--also`) runs after this
  commit (see the report).
- **Fix round:** the first final run stopped at lint — an unused
  `getComputedStyle` global in `docs/mockups/485/render.mjs`.
  Removed; lint re-run green (3 pre-existing warnings in unrelated
  specs). No product code changed in this round.
