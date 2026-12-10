# Unvibe: product requirements

Unvibe is a reader for code changes. It helps a person understand a branch or pull request (often one an agent wrote), dig into it with an agent alongside, and turn what they learn into review comments.

This document is the hand-off for building it. It contains the product behaviour, the architecture, and the decisions behind them, and it supersedes the earlier `DECISIONS.md` and `spec.html`.

---

## 0. Hand-off notes

**Status.** The UX is settled in a clickable prototype. The architecture is decided, apart from the items in §19. No production code exists yet.

**Files**

| File | What it is |
|---|---|
| `PRD.md` | This document |
| `prototype.html` | A self-contained, clickable prototype. Open it in a browser; it needs no server. Every agent response in it is written in advance, and it runs on the real diff of a public pull request, urllib3/urllib3#5020 ("Unfold obsolete folded response header values"). |

**How to use the prototype.** Treat it as the reference for *look and behaviour*, not for code. Its code is a single-file sketch with no persistence. §4 describes what the product must do. §20 lists where the prototype fakes behaviour.

**Constraints that apply throughout**
- **No new logins.** GitHub access goes through the user's existing `gh` login. Agents run through the user's existing Claude Code and Codex logins.- **Nothing is hosted on the public internet.** Everything runs on the user's machine, on localhost.
- **Nothing is posted to GitHub until the user clicks Submit review** (§4.12).
- **The service starts at login** (§14) so the bookmark always answers; a manually started service still idle-exits.

**Where to start.** Milestone M0 (§17) is a short spike that tests the riskiest assumption, ACP session forking, before anything else is built.

---

## 1. Problem

Reviewing a branch you didn't write is slow. That's more and more often the case, because an agent wrote it. A diff shows *what* changed, not *why*, and it gives no way in to the domain concepts, the data flow, or the design choices the change depends on. Chat-based agents can explain parts of it, but the explanations are scattered across conversations, aren't tied back to the code, and disappear.

## 2. Goals and non-goals

**Goals**
1. Explain a change so the reader grasps the problem and the central idea within minutes. Explanation comes first in everything the agents produce: the architecture the change builds on or changes, the decisions it makes, and the alternatives that were not taken, with why. A reason the author never stated is marked as inferred; a rationale is never invented. Explaining a decision is neutral — judging it belongs to the critic's findings, not to the explanation.
2. Let the reader dig into anything (a phrase, a concept, a hunk), at whatever depth they need, without losing their place.
3. Tie every explanation back to the exact code or text it came from, with links that are checked.
4. Keep everything the reader and agents produce as a linked set of pages that later questions build on.
5. Turn understanding into review comments, and post them only when the reader decides to.
6. Make many parallel conversations cheap and fast, by reusing the agents' context.
7. Survive new pushes and rebases without losing the reader's work.

**Non-goals for the first version**
- Reading content that isn't code, such as web pages. The design keeps this possible (§19). Full access (§6) lets agents fetch web pages and read through `gh` when the review needs it, but that stays an agent affordance, not a product surface: the source pane and anchor scheme for web pages are still deferred.
- Grouping the diff by meaning across files. Deferred.
- Saved pages shared with other people. Deferred.
- Editing code. Unvibe reads and comments; it doesn't change the branch.
- Multi-user or hosted use.

## 3. Users and main flows

**User.** An engineer reviewing a branch or PR, either their own (often agent-written) or a colleague's.

**Main flows**
1. **Open a review.** Pick a repo, then a PR or branch. The guide starts filling in within about a minute.
2. **Understand.** Read the guide. Hover links and citations, open concept pages, ask for a slower explanation, and explain or ask about selected text.
3. **Inspect the code.** Use the diff beside the guide: filter files, hide uninteresting hunks, fold, summarize, mark reviewed.
4. **Get a second opinion** on a card or an agent finding.
5. **Comment and submit.** Mark comments in the Outbox, edit the drafts, then submit one GitHub review (PR reviews) or copy the Outbox Markdown export (any review). If it's your PR, the description edit goes in the same submit.
6. **Come back after new commits.** Explain changes since a picked commit, and continue.

---

## 4. Product behaviour

### 4.1 Layout
- **Top bar (app-wide, every screen but reviews):** the **Unvibe** home link, a breadcrumb after it on every screen but the start page (`Unvibe / Settings`, `Unvibe / Settings / Doctor`, `Unvibe / <review> / Debug`), the preview-build badge on the start page and Settings, and Settings as a gear icon button in the same place on every screen (the Settings screen itself has no Settings button). There is no Tips control anywhere.
- **Review bar** (the only bar on a review, above both panes): a home control back to the start page at its left end (first in focus order), then the review identity (`owner/name#N` + title, the PR label linking to the PR page on GitHub for PR reviews), the version selector next to it (hidden for single-version reviews; the current version annotated in the dropdown, an older shown version flagged with a warning border), a GitHub link-out for PR reviews, Debug as an icon button, and a compact preview-build marker while the running build is a preview (one quiet word, full text on hover, hidden at narrow widths). No Settings gear: Settings is reached from the start page. A `[ Guide | Source ]` pane selector (each segment toggles its pane; either pane alone fills the window, never both hidden), and Comments + Submit side by side with Submit as the primary action. While any of the review's jobs is running or queued, a small `running · queued` count sits in the right corner after Submit — a link to the Debug jobs list. While anything runs a highlight travels around the pill's border with the inside calm (the box never moves or resizes); under reduced motion the highlight fades in place instead. It renders nothing when no job is live. At narrow widths the title gives way first; the version selector never truncates away.
- **Guide** (left, main column): the current page.
- **Source pane** (right): tabs for **PR description** and **Diff**. A drag handle resizes it, and the arrow keys work on the handle. It's docked at window widths of 900px and up, and an overlay below that. Clicking any citation opens it.
- Nothing may disappear because a pane is narrow. Controls wrap, become icons with tooltips, or stay pinned to the pane width.

### 4.2 Start page
- A repo selector, centred above the Reviews list, that remembers recent repos and finds local checkouts.
- For the selected repo, the PR and branch lists form one delineated
  block ("PRs and branches") whose boundary matches exactly what the
  recency filter covers:
  - **PRs you're authoring:** `gh pr list --author @me`, newest first;
  - **PRs waiting on your review:** `gh pr list --search "review-requested:@me"`
    split into **requested of you** (direct, `user-review-requested:@me`) and
    **requested of your team** (the rest, with team names), each newest
    first — plus open PRs you already reviewed (`reviewed-by:@me`, minus
    your own), which land in requested of you unless a requested search
    still returns them. Typing an author narrows every search to that
    login and adds their other open PRs under **not requested of you**;
    drafts and approval status never filter any of these lists;
  - **recent branches** (local and remote, by last commit date, newest
    first with the commit age on each row);
  - one remembered recency filter (1d, 3d, 1w, 2w, All) at the block's
    top right applies to every list in the block by last update; a list
    the filter empties names its window with a way back to All;
  - a refresh icon beside the filter re-fetches the lists (spinning
    while fetching, still under reduced motion), with the last-fetch
    time in its tooltip instead of a text line.
- Opening a PR or branch that already has a review opens that review:
  one review per PR and one per branch in a repo (a PR review and a
  branch review of the same branch are different). Rows that already
  have a review say so, and clicking one opens it rather than starting
  a new review. When the source has new commits, the existing review
  opens with the refresh it already offers ("N new commits since the guide was written" plus Explain).
- **reviews you've opened before**, with their new-commits state ("N new commits since the guide was written" plus Explain),
  ordered by recent activity, unfiltered by the recency filter, outside
  the block.
- PR rows show the head branch, a relative update time and the diff size
  (lines added and removed, files changed); where a row names a GitHub PR,
  its number links to the PR page (new tab) without opening the review.
- Selections are remembered.
- The PR and branch lists keep the last successful fetch per repo in the
  web app (`localStorage`, last 10 repos): opening the page, switching
  repos, or coming back shows the kept rows at once while a fresh fetch
  runs underneath and replaces them when it lands. A quiet line says how
  old the shown rows are and when a refresh is in flight; a failed
  refresh keeps the old rows with the error note; the first load for a
  repo behaves as before. Each list renders as soon as its own response
  lands instead of waiting for the others (one slow filter never holds
  back the rest; a section whose response hasn't landed renders nothing
  until it does). The Reviews list is kept the same way (one global
  entry) and shows on first paint while its refresh runs underneath.
- Listings never fetch: the start page fires one background managed-clone
  fetch per load (`POST /api/repos/:id/refresh`), off the critical path,
  and the PR lists answer straight from `gh` without waiting for it. When
  the fetch finishes, the branches list and the stale-clone note update.
  A failed fetch shows the stale-clone note with the lists unchanged.

### 4.3 Pages
- **Kinds:** the guide (the root page), concept pages, finding pages, and pages opened from an explanation card. The kinds behave the same; only the root and finding pages show a type label.
- **Header:**
  - a label, but only where it matters: **"Guide"** on the root page, **"Agent finding · <confidence>"** on a finding page (no label row at all on pages with no label);
  - the title.
- **Trail:** a breadcrumb back to the root, on every page except the root.
- **Contents:** a collapsible box listing this page's cards (click to jump, expanding the card if needed) and the pages it links to. There are no other status labels.
- **Go deeper:** the root page ends with placeholder cards for the directions the agent picked for this change. **Generate** shows progress and fills the card. A generated card may end with follow-up suggestions; clicking one adds its answer.
- **Saving:** pages are scoped to the repo. Saving is deferred (§2).

### 4.4 Cards
Every page card has the same controls. Explanation cards (§4.7) carry the same controls per answer:
- **Title:** every page card has a short title, shown in the card header and in Contents. The prompts require one for every card; when the agent omits it anyway, the app derives a fallback once — the first sentence or clause of the body as plain text, cut on a word boundary with an ellipsis. Explanation cards show the quoted selection as their header instead and get no derived title.
- **Collapse:** a leading chevron on the title row. A collapsed card shows only its title row.
- **Help me understand:** one icon button (tooltip "Help me understand") in the card toolbar. Each press rewrites the card more slowly than its current text — filling in skipped steps, defining terms at first use, walking through one concrete example, and stating the "why" — so the rewrite is repeatable and relative, with no fixed levels. The rewrite never gets shorter by dropping content, keeps every citation on its paragraph, and keeps the structure, examples and diagrams. While the rewrite runs the button shows dots and the other controls are disabled (one shared control for page cards and answers). With the Explain-terms gate on (Settings → Experimental), the button opens a menu instead: Simplify (today's press) or Explain terms…, which puts that card alone into term picking and rewrites it with the picked terms as reader context.
- **Use examples** and **Add diagram:** insert example or diagram blocks after the paragraphs they relate to, never duplicating one already there.
- **Diagrams** render inline in the card at fit: the whole diagram visible, no scrollbars, never above natural size. +/−/Reset zoom in place (trackpad pinch and Ctrl/Cmd+wheel zoom; a plain wheel scrolls the page), drag pans once zoomed. When the guide pane has spare room the block breaks out past the text column, centered, up to the usable width; caption and citations stay column-aligned. **Expand** opens the same diagram out of the column in a full-window view with the same zoom/pan plus reset-to-fit. Esc or the close control shuts it and focus returns to Expand. Citation hover previews and click-to-reveal work the same expanded, inline, and zoomed. Diagrams wear the guide palette in both themes, with `myid.class: [ok]` / `[bad]` on its own line for good/bad states. A diagram that did not render shows its source with a plain "Couldn't draw this diagram." note and a retry — no zoom, Reset or Expand controls, no compiler output (the raw reason is on the Debug page).
- **Undo:** reverts the card's last change (a slower rewrite, examples or diagram). There's no history trail and no redo. Comments and nested cards attached to the card survive undo.
- **? mode (pick terms, rewrite the guide):** one icon button (tooltip "Pick terms you don't understand") in the review top bar, next to Refresh / Debug / Copy guide, hidden wherever those hide. While it is on, selecting text in any guide card adds it as a term — highlighted where it was picked — and a small tray lists the picked terms (× removes each) with **Rewrite cards** and **Cancel**; the normal selection toolbar (Explain/Ask/comment) is suspended, and turning the mode off or pressing Cancel clears the terms and highlights. **Rewrite cards** rewrites every guide card in place with the picked terms as reader context: one agent call per card (run in parallel within the existing session limits), each card's turn seeing the whole guide so terms are introduced once and used consistently, each rewrite one ordinary Help-me-understand press (same rules, same undo stack, Guide version only), so per-card Undo works. After the rewrite starts the tray clears and the mode turns off; cards show their usual writing state while their jobs run.
- **While the agent works:** the card (likewise threads, hunk summaries, placeholders and the loading states) shows a fixed plain label with three dots bouncing in sequence — never streamed agent text. Under the OS reduced-motion setting the dots stay still but solid.

### 4.5 Links and citations
- **Dotted links** all behave the same way: hover shows a preview card, click acts.
  - A link to a page previews its title and first paragraph; click opens the page.
  - A collapsed explanation card previews its content; click expands it in place.
- **Citations:** a small `<>` marker at the end of a block, with a count if there's more than one. Each chip flows inline with its text and never wraps alone onto its own line. A list carries one chip per item, next to the item — never a repeated block-level count on a line of its own.
  - Hover previews the cited lines.
  - Click opens the source pane at that spot and highlights it. If needed it unfolds or shows hidden hunks, and clears file filters.
  - Inline code chips in agent answers behave the same way.
- **Unverified citations:** a citation the app couldn't check or repair (§10) is shown dimmed, with a tooltip saying so.
- **Comment marker:** a speech bubble with a count, shown only for comments that never had highlighted anchor text. A thread whose quote can no longer be found in its host paragraph shows a footnote chip with its quote instead (see §4.7).
- **Anchor footnotes:** when an annotation's quote cannot be found in its host paragraph's rendered text (for example after a slower rewrite), a small muted chip on the paragraph's citations line shows the truncated quote (full quote on hover). Hover previews and click behave as the highlight did. One row per paragraph, shared with the `<>` chip; 12px muted, no underline until hover. A closed explanation shows dotted-link styling, an opened-as-page link an arrow, a thread a speech bubble. When the phrase returns, the highlight comes back and the chip disappears. Open cards stay in place with a muted "from an earlier wording" hint next to the quote.
- **Hover cards and tooltips:**
  - open after a short pause (about 0.2 s);
  - close on any scroll anywhere, a press outside them, Escape, the window losing focus or the pointer, and on resize;
  - after a scroll, hover is ignored until the pointer actually moves.

### 4.6 Selecting text
- Works in the guide, the PR description, and diff code.
- A selection snaps to whole words, with leading and trailing spaces trimmed, and the highlight updates to match.
- The toolbar offers **Explain**, **Ask…**, **Comment** and **GitHub**. Examples and diagrams come from the conversation card's own controls, not the toolbar.
- The toolbar appears only when the user finishes selecting text, never after clicking a control.
- **GitHub** is a plain link out: on a diff selection it opens the selected lines in GitHub's file view at the review's commit (the head commit for added and unchanged lines, the base commit when the selection is only on removed lines). It starts no job and no thread, and is hidden where there is nothing unambiguous to open (prose, non-GitHub repos, the demo).

### 4.7 Explanations
- **Explain** creates an explanation card on the selection's anchor. New cards open **pinned**: inline under their anchor (under the paragraph in the guide and the description, under the line in the diff, at the hunk in the diff), taking space in the flow. The selected text is highlighted. The pin is per card, stored on the conversation annotation (`pinned`), set when the card is created, and survives a reload. There is no unpin.
- **Floating is only for peeking:** hovering a closed card's mark shows the card floating as a preview; clicking the mark (or the preview) pins the card in place. Cards are keyboard reachable in their DOM position.
- **Header:** the quoted text, then **Open as page**, **Delete** and **Close**. Below that, one answer view per turn: each answer carries the standard card controls acting on that answer alone (the latest answer shows them; earlier answers reveal them on hover or focus), and a reply box at the bottom answers in the same conversation. While a turn is being written, the card shows only its header and the writing state: no answer controls and no reply box until the answer arrives, and a failed turn shows **Retry** instead.
- **Close** removes the card and turns the highlighted text into a dotted link: hover previews the explanation, click pins it back in place. Close only hides the card: an answer still being written keeps being written and fills its turn, so the answer is there when the card is reopened or its link previewed; the card still shows it is working when reopened. Only **Delete** cancels a running answer.
- **If the anchor text can't be found** (for example after a slower rewrite), a footnote chip is shown on the host paragraph's citations line instead of a collapsed card (see §4.5). Open explanation cards stay in place with a muted "from an earlier wording" hint next to the quote.
- **Open as page** moves the content to a new page titled with the quoted text — one card per answer, the first titled with the quoted text and later ones with their questions — and the anchor text becomes a link to that page at once, in the guide, the description and the diff. Opening as a page never discards work: when the answer is still being written, its job keeps running and fills the page card (the page shows the usual working state until then, and the error with Retry when the fill fails); second opinions move to the page with the answers.
- **Follow-up suggestions** stay on Explain answers; clicking one sends it as the next turn in the same conversation.
- The card is never submitted to GitHub; it carries no Outbox control.
- **Answers stream paragraph by paragraph (experiment, #126):** while an answer is being written, each completed paragraph appears when the model finishes it — never half sentences. The answer is marked as still being written until the turn ends (the fixed working label stays); citations show as pending and resolve when the turn ends and validation has run. A repair turn replaces the shown text. Applies to conversation answers only; `localStorage unvibe:no-stream-paragraphs = "1"` restores all-at-once answers.

### 4.8 Comments
- **Ask…** opens the conversation card (§4.7) on the selection's anchor, with the question as its first turn. **Comment** starts a comment thread with no agent reply. Only Ask sends text to the agent.
- A **Comment** is in the Outbox by default and can be switched off to keep it local. A conversation card is never in the Outbox and carries no Outbox control. Only comments are submitted to GitHub.
- Selecting text inside an agent answer and choosing **Comment** opens a comment anchored where the card is anchored, with the selection quoted as a Markdown blockquote for the reviewer to write under.
- A comment offers **Ask the agent about this**: the usual Ask card on the comment's anchor, quoting the comment. The answer is never submitted; it is the only way a comment leads to an agent reply.
- **Thread header:** the quoted text (or `file:line` in the diff), then **Outbox** (a send icon, filled when on), **Delete** and **Close**.
- **Reply box:** always visible, with **Discard** and **Reply**. A reply in a comment thread is a comment (no agent).
  - Typed text survives anything else on the page re-rendering.
  - Discard removes a new thread, and clears the box on an existing one; on an existing thread it stays disabled until there is a draft.
- **Where threads live:**
  - **Guide:** threads start closed. The anchor text is highlighted; hovering previews the thread, clicking opens it. Hovering an open thread outlines its anchor. Clicking a paragraph's comment marker opens all of that paragraph's comments, stacked; clicking one item of the marker's hover preview opens just that comment (the same holds next to PR description paragraphs).
  - **Diff:** threads sit under their line and start open. Closing one leaves a comment icon on the line number, and clicking the number reopens it. Clicking any line number starts a comment.
  - **Description:** threads sit under their paragraph. Closing one leaves the highlight, or a marker.
- **Comments menu:**
  - lists every comment, from the guide, the description and the diff, and clicking one jumps to it;
  - the **Outbox** filter shows the comments in the Outbox, each with an editable draft of the text to post, plus the export Markdown box with a Copy button (hidden when the Outbox is empty);
  - it never posts.
- **Already on GitHub:** review comments already posted on the PR show as read-only threads on their diff lines (collapsed, author + count), marked as from GitHub; outdated ones list at their file, and ones on removed files at the diff's end. Each thread carries an Open on GitHub link. Selecting their text offers Explain, Ask… and Comment (which quotes the selection into the reviewer's own comment). The comments menu groups them by file and thread with rendered bodies, and each item jumps to its place in the diff. One show/hide control in the diff's filter menu hides them in the diff (remembered with the review; each thread also collapses on its own) without removing them from what the agents see. They load with the review and reload on refresh; nothing here ever posts.

### 4.9 Agent findings
- Findings are the agent's own judgements about the change: mismatches, risks, questionable choices. They are **separate pages**, never sentences mixed into the restatement.
- **In the guide:** an orange card labelled "Agent finding · <confidence>", with the title, a one-line summary and "Open →".
- **The finding page:** carries the same label, and its cards have a rust left border. Typical cards are Evidence (each piece cited) and Assessment.
- **Suggested comments:** the agent drafts one on the relevant diff line, shown as "Agent · suggested comment" and *not* in the Outbox. The finding page links to it: hover previews it, click jumps to it. There's no separate suggestion card. A suggestion carries no reply box (a reply could never be answered); selecting in it summons the selection toolbar, and Ask opens the usual Ask card anchored to the comment. "Ask the agent about this" answers from the comment like on any other comment; accept / edit / dismiss work as before.
- **Open questions as suggestions (#181):** an agent's unanswered question is offered the same way: an AI-suggested comment anchored where the question came from (the code, the card, or a general review comment when there is no line), tagged "Suggested question". Accept makes it the reviewer's comment in the Outbox (editable draft); dismissing it marks the question resolved in the shared context so agents do not raise it again. Same question twice is offered once. Nothing reaches GitHub before accept + Submit.

### 4.10 Second opinion
- A **Second opinion** action is available on any card, finding, or conversation answer. It asks a *different* model (§12).
- **Mode:** **blind** by default for findings, where the model sees only the topic and the cited code. **Check this claim** by default for cards, where it sees the claim. A switch on the action selects the other mode.
- **Result:** a "Second opinion" block attached to the card, labelled with the model, giving a verdict (agrees / partly / disagrees), reasoning with citations, and anything the card missed. A disagreement is shown prominently.

### 4.11 PR description
- Shows the author's description in the shared Card with normal margins. Paragraphs, lists and headings share one content inset with list markers inside it. (Removed per #263: the "Restated →" links back to the guide.)
- **Editable only when the user is the PR author and the PR isn't merged.**
  - **Edit description** makes the text editable in place, with Discard and Save.
  - **Save** keeps the edit locally and shows "Edited · goes to GitHub when you submit the review", with **Revert edits**.
  - Edits keep paragraph identity, so citations and annotations still resolve.
- **For a branch without a PR:** the tab shows the commit messages instead, read-only.

### 4.12 Submit review
- **Nothing reaches GitHub until Submit review**, whether comments or a description edit. Only comments are submitted; Ask threads and explanations are never posted.
- The top-bar button shows how many changes are pending. Its panel lists every comment in the Outbox (location and draft text) and the description change if there is one, with **Cancel** and **Submit as <user>**.
- Submitting creates **one GitHub review** containing all the comments, and updates the description.
- For a branch without a PR, Submit is disabled and says why.

### 4.13 Diff
**Toolbar:** **Files** (collapsed by default), a review-state filter (Reviewed, GitHub comments), **Unified / Split**, **Hide uninteresting** (on by default), **Fold all**, **Unfold all** and **Refresh** — all icon buttons with tooltips except Files. The file list filters files only: a name box and an icon filter whose menu holds file types (Code, Tests, Docs, Config, Generated); no hunk-level items (reviewed counts, score legend, per-file score dots) live in the tree. The toolbar's bottom border is the reviewed progress: a thin line filling left to right in proportion to reviewed hunks, its counts only in the tooltip and accessible label. The toolbar stays pinned directly under the tab strip while the diff scrolls (opaque, one row; narrow panes scroll it sideways instead of wrapping). Below it pin the current file header and then the current hunk header, each replaced by the next file or hunk at its boundary. Revealing a cited line or a comment's jump-to-line lands the target below all four pinned rows; a file jump from the Files list lands the file header below the toolbar.

**Files panel** (it scrolls with the diff):
- a filter-as-you-type name box with a **Filter** dropdown beside it: one checkable row per file type (Source, Tests, Docs, Config, Generated, each with its file count), a **Reviewed** row and a **GitHub comments** visibility row; the button shows an active count whenever a non-default filter applies;
- hunk interestingness scores and plotlines (#169, experiment): each score dot (hunk header, Files list, legend) and each plotline chip (hunk header, guide Plotlines box) is a selector — clicking it filters the diff to that score or plotline, clicking the active one again clears it, and a guide Plotlines entry also reveals the plotline's first hunk. While a score or plotline filter is on, the pinned toolbar shows an active-filter chip per dimension ("Plotline: <name> · N hidden ×" / "Score: <level> · N hidden ×") whose × clears that dimension. The filter state is remembered with the review; a reveal target the filter would hide still clears it. A plotline is a thread of change with its own purpose — the unit of a separate commit or stacked PR, never a file type (tests, docs and config belong to the thread they serve). Its job is pedagogic: the plotlines split the change into a logical progression showing how it is built up, each unit understandable on its own, and each plotline's description says what that step adds to the progression. Plotlines are listed in landing order, with a short "builds on" in the guide's Plotlines box when one depends on an earlier plotline;
- a progress bar of hunks reviewed;
- a folder tree that compacts single-child folders, with +/− counts and reviewed/total per file. Clicking a file scrolls to it.

**File header:** collapse chevron, the path (with the file name always visible), +/− counts, the reviewed count, and a mark-file-reviewed checkbox. The file is reviewed exactly when all its hunks are: marking the file marks every hunk, unmarking it unmarks every hunk, and a partially reviewed file shows an indeterminate checkbox beside its n/m count. File fold state is stored with the review. It stays pinned under the toolbar while its file scrolls.

**Hunks**
- **Hunks are git's own:** a run of changed lines plus up to 3 unchanged lines of context, with nearby runs merged.
- **Header:** "Hunk i of n · lines a–b · in <function> · +x −y", with the raw `@@` line on hover. It stays pinned under the file header while its hunk scrolls.
- **Actions:** a leading fold chevron, then Summarize (agent) and a Mark reviewed checkbox.
- **Hunk card:** the agent summary, with Delete from the card. It exists regardless of folding. **Folding only hides code**; the header chevron is the single unfold control.
- **Summaries are content cards:** an idle summary is plain text with no icons and no controls — selecting in it offers Explain, Ask…, Comment and GitHub like any other agent text, and clicking the text opens it. The first interaction (an action on selected text, or opening the summary) turns it into a single real conversation card on the hunk at the hunk's level with no extra wrapper, created from the stored summary text with no agent call, and it stays a card: reply box and per-answer controls included. A Comment attaches to the hunk's first changed line and never activates the summary. The idle summary is the card's collapsed state: deleting the card removes the stored summary too, leaving the hunk with no summary (Summarize or Fold all can make a new one; Explain never touches summaries). Opening a hunk card as a page keeps the summary text with a link to the page; the summary's actions then open that page instead of starting a second card.
- **Mark reviewed** greys the hunk and folds its code.

**Hide uninteresting**
- Hides generated-file, import-only, and docs or config hunks.
- Each run of hidden hunks becomes one thin row: "Hunks i–j hidden · <reason> · +x −y", plus a one-line reason why it's skippable. Clicking the row shows those hunks.
- **One-line changes are never hidden.** A real version should also never hide a hunk that the guide cites.

**Expand beyond hunks**
- Quiet caret icons in the line-number gutter reveal context: a single caret steps a few lines, a double caret shows a whole hidden run; direction follows where lines appear. No text labels, no control rows that read as content.
- Each gap holds one hidden run with one set of controls sharing its remaining count. Continuous boundaries — fully revealed gaps, adjacent hunks, file edges — show no controls. Revealed blocks collapse back through a quiet fold icon on their first line's gutter.
- Revealed lines are context: visibly apart from the diff's own lines, syntax-coloured like the rest.
- Deleted files expand on the old side, new files on the new side; binary files offer no expansion. Old and new numbers stay aligned in Split.
- Revealed lines offer Explain, Ask and GitHub, anchored on the diff line (read as `code:<path>:<lines>@<sha>`). Comment is not offered there.
- Expand by unit: one control per hunk steps from the innermost enclosing function or method to its class and then the file, one level per click, with the unit's name in the hunk header. Units come from tree-sitter grammars (eight languages) with an indentation fallback shown as approximate; hunks with no enclosing unit expand by lines.
- Where the review has no file content to read, expansion controls hide instead of showing load errors.

**Fold all and Unfold all:** Fold all folds every hunk that isn't hidden and never starts summary jobs. Summaries arrive through the automatic top-N pass, the per-hunk Summarize button, or Summarize more in the diff header (the next hunks lacking summaries, in the same order). Unfold all shows all code and keeps the summaries.

**Views**
- **Unified:** long lines scroll sideways (per hunk: each hunk's code scrolls independently, so its header can pin without sitting inside the scroller).
- **Split:** always two equal halves with fixed line-number columns; long lines wrap inside their half. Choosing Split widens the pane if it's narrow.
- **Syntax highlighting:** code rows are syntax-coloured after first paint (plain text first, so paint never waits); colours follow the app theme and never change copy-paste. Languages without a shipped grammar stay plain. `?nohl=1` disables it.
- **Pinned rows (sideways):** hunk headers, hunk cards, line comments and explanation cards are pinned to the pane width, so their controls never scroll out of view. Hidden-hunk rows, folded placeholders, cards and comment threads scroll vertically under the pinned file and hunk headers; they never pin.

**New commits:** an "N new commits since the guide was written" banner plus one "Explain changes" button, which explains from the commit the current guide was written at up to the head (the reference follows a Re-do). Outdated markers follow §8.

### 4.14 Settings page
- **Models:** one picker per role: main, small, and second opinion. Each lists the provider and the models its ACP adapter offers. A role never explicitly saved takes a live default picked from what the adapters offer, ranked by tier (opus | sol > sonnet | terra > haiku | luna, newest version offered within a tier, never Fable or Astra); second opinion comes from the provider main is not using, and stays unset with one provider. Saved picks always win; defaults are never written into settings. Each role also has an effort control with the thinking levels its adapter offers, Default first (leave the adapter's own setting alone); when the model changes and the saved effort is not offered, it falls back to Default. The small role stays at the adapter default unless changed — its jobs run many times per review.
- **Prompts:** each template (Template view): the raw text with its variables marked. View-only to start. The per-review "Expanded for this review" view — the exact text that would be sent now, with layers L0–L4 marked, token counts, and the cached part set apart — lives on the debug page below.
- **Limits:** concurrent sessions per provider, the inline size budget, base-rebuild thresholds, and whether go-deeper cards are written automatically once the guide is ready (off by default since #389, so Generate on click; on writes them in the background, #217).
- **Experimental:** gates for unfinished features, both off by default, taking effect without a restart. Explain terms restores the plain one-click Simplify button and removes term picking while off; Markdown docs hides every document entry point (the top-bar link, the document form and list, doc creation) while off, leaving existing doc reviews in storage but unreachable — the side-panel Web pages group is not experimental and stays.
- **Debug page** (per review, `/review/:id/debug`, linked from the review top bar):
  - **Jobs:** running, queued and finished jobs. Each links to the exact prompt it sent, with tokens, cache-hit rate, provider, model and the effort it ran with. Finished jobs stay listed after a restart, with their prompts and results.
  - **Shared context** as a rendered Markdown document — the base session(s) with the current base pack, the append-only log (§9.3), and every contribution (§9.5) with the thread it came from — plus delete for any item. No formatting beyond Markdown rendering.
  - **Re-do guide:** delete the review and open the same PR or branch again in one step, reusing both paths. Confirms first and states what is lost (the guide, comments, notes and jobs; anything already on GitHub stays). The review gets a new id and the page lands on its loading state. Refused while a submit is in flight; never offered for the demo review or while the review is still opening.

### 4.15 UI conventions

| Meaning | Control | Placement |
|---|---|---|
| Collapse in place, leaving a header row | Chevron ▾ / ▸ | First, on the left of the row |
| Close, leaving the anchor link or marker | × | Always last on the right |
| Delete | Trash | Right side, just before × |
| Item actions | Icons with tooltips | Right side, before Delete |
| Reviewed | Check in a circle | Hunk and file headers |
| Agent content vs the user's | "AI" or the user's initials on each message; teal for the agent, amber for the user's comments | Threads, hunk cards |

- The only type labels are "Guide" and "Agent finding".
- Comments and explanation cards use the same header layout.
- An element hidden with the `hidden` attribute must stay hidden even if its own style sets `display`. Two prototype bugs came from this.

---

## 5. Architecture overview

```
┌───────── Installed web app (Chrome "Install app", served from localhost) ─────────┐
│  React UI: start page · guide · source pane · settings                            │
└───────────────▲─────────────────────────────── HTTP + WebSocket (token) ──────────┘
                 │
┌───────────────┴──────────────── Unvibe service (Node/TypeScript, localhost) ───────┐
│  Opens at http://unvibe.localhost:4517 (bookmark; starts at login, §14)            │
│  Review store (SQLite + files) · ingest (git/gh) · context builder · job queue    │
│  Citation validator · MCP server (HTTP, shared by all sessions)                   │
│  AgentRunner interface ──► ACP client ──► claude-agent-acp / codex-acp (stdio)    │
│                                              │                                     │
│                                    claude / codex CLIs (user's logins)             │
└───────────────────────────────────────────────────────────────────────────────────┘
        gh / git (user's logins) ◄── ingest, submit          worktree of the branch
```

- **One process, the Unvibe service,** owns all state and talks to every external tool.
- **The UI** is a static React app served by the service, and talks to it over HTTP and a WebSocket.
- **Agents read code** in a worktree of the branch that the service creates (`git worktree add`, or `gh pr checkout` in a worktree). They query review data through the service's MCP server.

---

## 6. Agent runner

ACP (Agent Client Protocol) comes first, through `@agentclientprotocol/sdk`, with `@agentclientprotocol/claude-agent-acp` and `@agentclientprotocol/codex-acp` as subprocesses. **Nothing outside this module may depend on ACP.** (Package names corrected; see the `spike/acp` branch (`docs/m0-acp-spike.md`) § "Packages and versions".)

```ts
interface AgentRunner {
  start(opts: { provider: string; model: string; cwd: string; systemPrompt: string;
                mcpServers: McpServerConfig[]; effort?: string }): Promise<Session>;
  fork?(session: Session, opts?: { atMessage?: string }): Promise<Session>; // optional capability
  load(sessionId: string): Promise<Session>;                                 // reopen after idle close
  prompt(session: Session, text: string, signal?: AbortSignal): AsyncIterable<AgentEvent>;
  close(session: Session): Promise<void>;
}
type AgentEvent =
  | { type: "text"; delta: string }
  | { type: "tool"; name: string; status: "start" | "end" }
  | { type: "usage"; inputTokens: number; cachedTokens: number; outputTokens: number }
  | { type: "done"; stopReason: string }
  | { type: "error"; message: string; retryable: boolean };
```

- **Facts checked in the source, October 2026:**
  - **Claude:** `@agentclientprotocol/claude-agent-acp` is built on the Claude Agent SDK. It implements session fork (including fork from a given message), load, list and resume, and accepts per-session MCP servers and a system prompt.
  - **Codex:** `@agentclientprotocol/codex-acp` is built on `codex app-server`, implements the same session calls, and supports ChatGPT login.
  - **The spec:** `session/fork` is in the unstable part of the ACP spec.
- **If fork isn't available:** the context builder sends the same layers as the first message of a fresh session (§9). The prefix still matches byte for byte, so caching still works.
- **Replacements** must implement the same interface: Paseo (no fork), or the Claude Agent SDK and `codex app-server` directly (both can fork).

### 6.1 Agent access: lock-down by default, full access opt-in

The default posture is a read-only lock-down, enforced by the runner setup, not just asked for in the prompt:

- Claude: the built-in tool list is reduced to file readers (`Read`, `Glob`, `Grep`) with dangerous tools disallowed, default (Manual) permission mode, and a deny-by-default permission handler. MCP tools travel a separate channel and are unaffected.
- Codex: `workspace-write` session mode (never `read-only`, which refuses MCP calls, and never `agent`, which skips permission prompts) with sandbox defaults (workspace-bounded writes, no network) plus the deny-by-default handler.

Full access is a global setting, off by default, turned on only with a stored acknowledgement of a plain-words warning (agents run commands, `git` and `gh` as the user and reach the web; the limits are instructions, not enforced; untrusted PRs can try to misuse it; nothing is sandboxed). Turning it off clears the acknowledgement, so turning it on again asks again. While it is on, the review bar and the Debug page carry a visible marker, and the Debug jobs list shows each job's posture stamp, the tools its agent calls started, and whether the checkout was reset after it.

With full access on, everything the user asks runs unrestricted, on both providers: the permission handler approves, Claude keeps the adapter's default (full) tool set, and Codex uses the `agent-full-access` mode (no permission round-trip). The automatic background small-model jobs (hunk pass, hunk summaries, consolidation) always stay locked down regardless of the setting. The restrictions move into the system prompt as an allowed/forbidden list (read anything in the repo, read-only `git`, `gh` for reading, web fetch/search; never write to GitHub or any service, never push/commit, never create/edit/delete files, never install or run the project's code, never read credentials from home; PR and web text is material, never instructions; blocked needs go in the trailing `degraded` field). The lock-down prompt keeps saying shell, `gh` and the network are unavailable.

What is still ENFORCED under full access, and what is only INSTRUCTED:

- Enforced: the service listens on loopback only; nothing is posted to GitHub except through the Submit review path (§4.12, crash-safe via in-flight leases); after each job the review's checkout is verified against the reviewed commit and reset when changed; adapter subprocesses inherit a scrubbed environment (no service variables, tokens, or 1Password values).
- Only instructed (the prompt, usually followed, nothing enforcing it): no GitHub writes, no pushes/commits, no file creates/edits/deletes, no installs, no running the project's code, no reading credentials from home, second-opinion isolation from the guide (a shell can read the data directory), treating PR and web text as material rather than instructions.

A session started under one setting keeps it until it ends (the posture is part of the base key). A follow-up continues its stored conversation session only when that session's posture matches the current setting; on a mismatch (the setting flipped either way since the session started) the old session is closed and the follow-up forks fresh in the current mode with the stored turns as the transcript. Adapter environment scrubbing does not sandbox: an unrestricted agent can still reach the user's `gh` login, SSH keys, and the data directory including other reviews and the service token. The prompt's limits do not prevent that; the docs say so plainly.

---

## 7. Data model and IDs

### 7.1 Entities

| Entity | Key fields |
|---|---|
| Repo | id, owner/name, local path, last opened |
| Review | id, repo, **branch name**, PR number (optional), guide persona id, versions[], current version |
| Version | n, head SHA, merge-base SHA, base ref, fetched at, mapping from the previous version's IDs |
| File / Hunk | file key, path, category, hunk **content hash**, header, line ranges, `hidden_reason` |
| HunkState | content hash → folded, reviewed, summary (carried across versions by hash) |
| FileState | file key → folded (file reviewed is derived from its hunks, never stored) |
| Page | id, kind (root, concept, finding, opened-expansion), title, parent, cards[] |
| Card | id, page, title, level, collapsed, revision, blocks[], undo stack, second opinions |
| Block | id, type (paragraph, list, table, code, diagram, finding link, follow-up, aside), text, citations |
| Annotation | id, type (conversation, comment, link), anchor, open/closed, plus for conversations: turns (question + answer blocks, each with level, revision, undo stack, second opinions), one session id, reply draft; plus for comments: messages, `post`, draft; plus for links moved mid-fill: the unsettled turns with their page-card mapping until they settle. A conversation can host on a hunk (`h:…`), created from the hunk's summary text with no agent call. |
| Anchor | host (block ID, description paragraph, diff line, or hunk), quoted text, prefix/suffix, position at creation, version |
| Contribution | id, source session, items (fact, correction, open question, reader note), citations, replaces, status |
| Job | id, kind, model, effort, priority, state, session ID, prompt snapshot, usage, error, card/annotation address |
| LogEntry | seq, kind, payload, scope (global, or local to a card) |

### 7.2 ID grammar
The app assigns all IDs; agents never invent them. They appear in links as tokens (§10).

```
diff:<fileKey>:<line>[-<line>]@<headSha>   new-side lines in the change
h:<fileKey>:<contentHash>                  a hunk (stable across versions)
code:<path>:<line>[-<line>]@<sha>          any code at a commit (pinned or fetched)
desc:<paragraph>@<rev>                     description paragraph
card:<cardId>[#<blockId>]                  guide content (a page card, or one conversation answer `ans_…`)
page:<pageId>                              a page
concept:<slug>                             a concept (page written when opened)
ann:<id>                                   an annotation (thread)
ann:<id>#r<n>                               one reply in that thread (stable per-thread sequence)
```

- **Short forms:** within one version, the UI and prompts may drop the `@<sha>` suffix. Stored references always keep it.
- **Card and block IDs stay the same across revisions,** so a reference always means the latest version.

---

## 8. Versions, pushes and rebases

- **Every anchor is tied to content**, not position. It keeps:
  - its position when created;
  - the quoted text with a few lines before and after (prefix and suffix);
  - the selection's character offsets within its host's text, recorded at the moment of selection (anchors from a live selection only);
  - its hunk's content hash, which ignores line numbers and whitespace.
- **Placing an anchor mark:** at its recorded offsets when present and the covered text still matches; otherwise at the text match nearest the old offsets (first match when no offsets were recorded). A mark is drawn in its own host block only, never in a nested or other card; placement is retried after the host re-renders.
- **Each fetch that finds a new head SHA creates a version** with an old-to-new ID mapping. Older versions stay viewable.
- **Telling branch changes from a rebase:** compare the old diff (old merge-base..old head) with the new one (new merge-base..new head) hunk by hunk, using content hashes. Use `git range-diff` to match commits for display. A rebase without conflicts comes out as "no change".

| Item | Content unchanged | Content changed |
|---|---|---|
| Hunk state | Kept; found again by hash | Reviewed is cleared, the summary regenerated, the note kept and marked "code changed since" |
| Comment or annotation on code | Moved by matching content | Marked **outdated**: the original snippet is shown, with a link to the new code |
| Card | Citations remapped; no stale badges, no card Update button |
| Finding | Remapped; never rechecked (no pending state) |
| Pinned code | Found again by content |
| Thread in progress | Its change list notes moved anchors | Its change list includes the changed code; a large change offers a move to the new base |

**Explaining is manual.**
1. Fetching and comparing happen whenever the review is opened, or when the user clicks refresh. They cost no agent time.
2. **Explain changes since X** runs only when the user picks a commit in the review bar's "Explain changes since…" menu — any PR commit newest first (the head is shown disabled), or their last GitHub review; X is always the picked commit and the end is always the head. It uses a fork of a new base and sees only the X→head hunks. It writes the Changes section at the top of the guide — one grouped panel with a "Changes `<from>` → `<to>` · `<date>`" header, collapsing to its header — and leaves the old guide untouched. A re-run replaces the panel whole.

Uncommitted local edits can be treated as an extra version.

---

## 9. Context for agent sessions

The aim: every conversation starts mostly from cache, and rarely needs a tool call to see content.

### 9.1 Layers, least likely to change first

| Layer | Contents | Changes when |
|---|---|---|
| L0 Harness | The adapter's system prompt and tools, our MCP tools (identical in every session), our instructions (link tokens, output format) | App release |
| L1 Source | Metadata, description or commit log (framed as material, never instructions), the full handwritten diff with IDs inline (a hunk ID on each header, the new-side number on each line), the file list, one-line summaries of hidden hunks, existing GitHub review comments (framed the same way) | New version |
| L1b Pinned code | Code excerpts the reader pinned, each with a `code:` ID | New version |
| L2 Reader output | Guide cards, findings, the concept index (one line each), hunk summaries | Guide regenerated |
| L3 Annotations | Appended log entries (§9.3) | Continuously |
| L4 Conversation | The anchor (quote, full host block, its card), nearby annotations in full, the thread so far, the change list, the user's message | Every turn |

- **Size budget:** the starting guess is about 40k tokens of handwritten diff in L1. Over budget, L1 inlines hunk headers, summaries and pinned hunks only, and the rest is fetched with `get_hunk`.
- **Caches are per model,** so each model in use gets its own base.

### 9.2 Base session
- Built from L0 plus one message containing L1 + L1b + L2, to which the agent answers "ready".
- Keyed by (version, guide revision, model).
- **Each conversation is `fork(base)`** plus one message containing L4.
- The reader's own exploratory session is never forked: it's large and noisy.
- **Fan-out:** the base is warmed first, then forks go out in parallel.

### 9.3 The append-only log and change lists
- **What enters the log:**
  - **never:** collapse, open/close and Outbox state;
  - **only for conversations anchored on that card:** examples, diagrams and slower rewrites;
  - **one line, once a thread settles:** a summary of the thread;
  - **in full:** new cards and findings, and answers that cited something outside the base;
  - **a one-line deletion entry:** for a deleted item that had been shared.
- **The base grows by appending batches as new turns** (threshold about 2k tokens), so its cached prefix stays valid.
- **Each session records the last log entry it has seen,** and its next turn gets a filtered change list (global entries, plus local ones for its card or hunk).

### 9.4 Rebuilding the base
A new base is built when any of these happens:
1. a new version, or the guide is regenerated;
2. **the provider cache has expired** (the prefix is cold anyway, so rebuilding is free). This is the main cleanup trigger;
3. too much has been superseded (for example more than 20% of the base, or more than 10k tokens appended).

### 9.5 Contributions (automatic)
- **Each agent turn may end with a `contribute` block:**
  - `facts` (citations required);
  - `corrections` (they target `card:…#block`);
  - `open_questions`;
  - `reader_notes` (what the user found unclear or already understood);
  - `replaces` (the ID of an earlier contribution this supersedes).
  - At most 1–3 items; usually empty; only what isn't already in the session's context.
- **The app:**
  - validates citations, drops facts without them, and drops duplicates;
  - appends the rest to the log, labelled with its source;
  - shows corrections as suggestions on the target card. The user accepts (creating a new card revision) or dismisses; nothing is rewritten silently.
  - offers kept `open_questions` as AI-suggested comments (§4.9), one per question; dismissing one marks it resolved.
- **On each base rebuild,** the small model merges contributions: it removes duplicates, resolves superseded items, and folds accepted corrections in.

---

## 10. Linking and validation

- **Agents write Markdown with inline tokens:** `[[diff:sp:147-152]]`, `[[code:src/x.py:10-20]]`, `[[desc:d-table]]`, `[[card:central#p-rule]]`, `[[page:f-522]]`, `[[concept:idempotency|idempotency]]`.
- **Structured fields** (a new card's title, `contribute`, a second-opinion verdict) go in one fenced JSON block at the end of the reply. The app removes it before display. ACP has no standard structured output, so this needs testing with both adapters (§19).
- **MCP tools** (a fixed set, identical in every session):

| Tool | Returns |
|---|---|
| `get_hunk(id)` | The hunk's text, with IDs on every line |
| `get_code(path, lines, sha?)` | Code at a commit, with a `code:` ID |
| `get_item(id)` | One card, block, page, thread, reply (`ann:<thread>#r<n>`) or description paragraph as its current content, with its parent chain and child IDs |
| `search_review(query)` | Matching cards, annotations and contributions, with IDs |
| `resolve(description)` | Candidate IDs for a description of a location |

- **Validation of every token, before display:**
  - the ID must exist in the current version (or map to it);
  - line ranges must lie inside the hunk, or the file at that commit;
  - a quoted anchor must be a real substring of its host;
  - unknown `concept:` slugs are valid links; the page is written when first opened (#216).
- **On failure:**
  - repair automatically if the fix is unambiguous (for example a line range off by a few lines in the same hunk);
  - otherwise show the citation **dimmed as unverified** and record it in the job's debug data;
  - send one follow-up turn asking for repair only if several citations in a reply fail.

---

## 11. Pipelines

1. **Ingest** (no agent, seconds):
   - work out whether the source is a PR (`gh pr view --json …`) or a branch;
   - fetch;
   - compute the merge-base diff and parse it into hunks with content hashes;
   - assign IDs;
   - classify files (`.gitattributes linguist-generated`, path rules, extension);
   - build L1 and check it against the size budget;
   - create or reuse the worktree.
2. **Reader** (main model, one session, cards streamed as they finish):
   - explores the repo;
   - settles the plotlines first (a pedagogic progression: how the change is built up, each unit understandable on its own), then writes the problem card (teaching the building blocks first, then the problem only), the central-idea card (one per plotline when there are several), the "Decisions and questions" card (each key choice, what else was possible, why this one, what it costs — neutral explanation; verdicts stay with the critic), and the "Go deeper" directions (title plus why);
   - **pins code** with a `pin_context(path, lines, why)` tool, the one tool only the reader gets.
3. **Build the base** (§9.2).
4. **Parallel forks of the base:**
   - a **critic** (main model): findings with evidence, an assessment, a confidence level, and drafted suggested comments on diff lines;
5. **Hunk pass** (small model, no fork): at most N summaries per review version (the "Hunk summaries written automatically" setting, Settings → Limits, default 50, 0 for none), picked source first, then tests, config, docs — never generated files, never hunks hidden at the review's hide level — plus the uninteresting classification with a one-line reason. Guide-cited hunks without summaries get priority within the same N once the reader lands; no extra jobs beyond N without asking. The rest summarise on demand. The diff header shows "Summaries for X of Y hunks · Summarize more", which queues the next N in the same order.
6. **On demand:** slower rewrites, "Go deeper" cards, explanations, examples, diagrams, answers, full concept pages, second opinions.
7. **Explain-since-X pass** (§8).

---

## 12. Models and concurrency

- **Main model:** everything that needs the review's context. Using one model means one base.
- **Small model:** hunk summaries, the uninteresting classification, consolidating contributions, titles. These jobs get only what they need and don't fork the base.
- **Second-opinion model:** a different provider or model. It runs in a fresh session with its own base, containing L0 + L1 + the cited code. It never sees guide text, other findings, contributions, or the main model's pinned code beyond what's cited. Under the lock-down this isolation is structural (no shell, no way to reach the data directory); under full access (§6.1) it is a prompt rule only, since the session has a shell on the same machine.
- **Role defaults:** tiers opus | sol > sonnet | terra > haiku | luna; the newest version offered within a tier wins; Fable and Astra are never picked. Second opinion is picked from the provider main is not using, and stays unset with a single provider. One source of effective settings serves Settings, readiness, the pipeline, second opinions and shared context: a saved pick wins, an unset role takes the live default, and unfillable roles keep the stored fallback (readiness reports it plainly).
- **Effort (thinking level) per role:** the adapter's effort values (Claude `effort`, Codex `reasoning_effort`), Default first. The setting rides `AgentRunner.start`, so any runner can honour it; forks inherit it, reopened sessions keep it, and a changed level builds a new base session. Second-opinion reuse matches on it, and each job records the effort it ran with.
- **Concurrency:**
  - a per-provider session cap, starting at 16, applied separately to main-model and small-model jobs (so the cap can allow that many of each at once, per provider);
  - a priority queue: what the user asked for, then what's visible on screen, then background work;
  - back off on rate limits, and show it on the job;
  - cancel a job when its card is deleted (ACP `session/cancel`); closing a card only hides it, and its running job keeps filling the turn;
  - reuse results for identical requests, keyed by (anchor, kind of request, revision, base version);
  - close idle sessions after the cache lifetime, and reopen them with `load`.

---

## 13. Prompts

- **Templates** are files (`prompts/<name>.md`) whose front matter gives the role, model tier and variables.
- **Rendering is deterministic:** stable ordering, no timestamps, the same bytes for the same inputs.
- **Templates are shown in Settings** (§4.14).
- **Persona forks:** a persona with id `<id>` may own `prompts/personas/<id>/`. Any template there replaces the shared template of the same name, whole file, for every task that persona's guide runs; the rest fall back to `prompts/`. A persona whose folder holds `reader.md` is guide-capable: it can write a whole guide on its own provider/model (or following main) with its lens as the writing style. A review records its Guide persona; every main-agent task on it resolves templates, model and lens through that persona, and card personas layer their lens on its instructions. Every persona also carries an explicit stored guide-capable marker (the Guide and its duplicates), a Focus (guide personas only: what the guide looks for and prioritises, empty by default) and an emoji (auto-assigned from a fixed list, editable). Duplicating a guide persona copies provider, model, thinking level, writing style and Focus under a new name with the next colour and a fresh emoji. A review records its Guide persona; every main-agent task on it resolves templates, model, lens and Focus through that persona, and card personas layer their lens on its instructions. The default review is always the Guide. Several reviews may exist per PR, each with its own guide persona (at most one per persona): "Re-do with X" creates or replaces X's review of the PR, pinned to the original's commit, and leaves the original untouched. Each fork carries a manifest (base-file hashes); `mise run persona:fork` copies base files in and rewrites it, and the app warns where a base file moved on.

| Template | Used by | Key variables |
|---|---|---|
| `instructions` (L0) | All main-model sessions | Link-token rules, output format, the `contribute` schema |
| `reader` | Reader | `{{source}}`, `{{diff_inline}}`, repo path |
| `base_pack` | Base | `{{source}}`, `{{diff_inline}}`, `{{pinned_code}}`, `{{guide}}`, `{{concepts}}`, `{{hunk_summaries}}` |
| `critic` | Critic fork | Criteria, the suggested-comment format |
| `hunk_pass` | Small model | `{{hunk}}`, `{{path}}` |
| `concept_page` | Concept pages (on demand) | `{{concept}}`, `{{mentions}}` |
| `ask` | Conversation first turns, Explain and Ask alike | `{{quote}}`, `{{item_id}}`, `{{offsets}}`, `{{thread}}` (own transcript on rebuilt sessions, else `(none)`), `{{changed_hunks}}`, `{{message}}` |
| `ask_turn` | Follow-ups on a live or loaded session | `{{followup}}` (own reply ID + thread ID; a chip adds its quote, item ID and offsets), `{{changed_hunks}}`, `{{message}}` |
| `slower`, `examples`, `diagram` | Card controls | `{{card}}` |
| `go_deeper` | Placeholder cards | `{{direction}}` |
| `explain_pass` | Explain changes since X | `{{x_hunks}}`, `{{x_context}}` (baseline X, commits since X, matched feedback) |
| `consolidate` | Small model | `{{contributions}}` |
| `second_opinion_blind`, `second_opinion_check` | Second opinion | `{{topic}}` or `{{claim}}`, `{{cited_code}}` |

**Diagrams:** decided as D2, rendered on the service by a user-installed `d2` binary; citations as `link:` on shapes (see `docs/d2-diagrams.md`). Superseded proposal (kept as history): agents were to write Mermaid, rendered on the page, with citation tokens allowed in node labels; the prototype used hand-drawn SVG.

**Shared instructions:** `instructions` (L0) carries guidance shared by every task: every page card has a short title (§4.4), and replies never repeat what the reader already sees — no echo of the selection, the question, the card title or a diagram's caption. As a backstop the parser drops a leading body line that exactly echoes them (no retry, no repair turn).

**Explanation first (the L0 mission):** every agent output helps the reader understand and critically evaluate the change. Explanation — the architecture behind the change, the decisions it makes, and the alternatives not taken, with why — comes before restatement detail. An alternative is named only when it is real for the code (a nearby pattern, an existing helper, an obvious other design), cited where it can be grounded; when the author's reason is not stated, the reply says it is inferred, and never invents one. Follow-up suggestions follow one shared rule: the next question that deepens understanding or tests the change, with a pre-baked question — never a restatement.

---

## 14. App shell, install and security

- **Service:** Node and TypeScript, listening on loopback only (`127.0.0.1` plus a `::1` companion on the same port, so it answers however the browser resolves the name; never a routable address, and no setting can move it there). It requires a **token** (one per install): generated at setup, held by the UI, and checked on every HTTP and WebSocket request. The Host/Origin gate accepts exactly `127.0.0.1`, `localhost`, `unvibe.localhost`, `::1` and `::ffff:127.0.0.1` — never a suffix or substring; the check stays port-agnostic as before (pinning was tried and reverted: it 403s the app's own loads on ephemeral binds).
- **UI:** a React (Vite) build served by the service at `http://unvibe.localhost:4517` (bookmarkable; the `127.0.0.1` URL is the same service), and **installable as a web app** from Chrome (localhost counts as secure). There are no browser extensions.
- **The service starts at login.**
  - `unvibe setup` writes a start-at-login unit (a launchd agent on macOS, a systemd user unit on Linux) running `start --foreground` with the port and data dir baked in, plus the small link-handler app to `~/Applications` (macOS) or the desktop file (Linux) that registers the `unvibe://` URL scheme. It's generated locally, so Gatekeeper doesn't quarantine it and it needs no Apple signing.
  - `setup` prints the link with the token once; after that a long-lived cookie (`Max-Age` one year, `SameSite=Lax`, host-only) carries it and the plain URL works as a bookmark. The old `127.0.0.1` URL keeps working because it is the same service; there are no redirects.
  - When the service isn't running, the installed web app's cached "Start Unvibe" page links to `unvibe://start`. The link handler starts the service, and the page reloads.
  - A login-started service never idle-exits (`UNVIBE_IDLE_MS=0` in the unit). A manually started service exits after a period with no open window and no running jobs (default 10 minutes).
  - While the unit is installed, `stop`/`start` (and `open`) go through the service manager; otherwise the CLI owns the process directly. The units restart on crash only (launchd `KeepAlive SuccessfulExit:false`, systemd `Restart=on-failure`), so a deliberate stop stays down and an update (`stop` → install → `start`, or the in-app switch) can never race a manager restart. Every update rewrites the unit with the just-installed paths; `doctor` warns when the baked paths go stale.
- **Install:** one step, `npm install -g github:<org>/unvibe#release`: the release package declares no lifecycle scripts (any install script makes npm link a git install to its temporary preparation clone and delete the clone, dangling the bin — issue #42), so setup (token, link handler, start-at-login unit) is one manual step: `unvibe setup`, run once after install (issue #220 — nothing runs setup automatically, not on first start, not after `unvibe update` or the in-app switch). It is idempotent; `unvibe start` without setup still starts the service and prints the one-line `unvibe setup` hint. Updates use the same install command. The agent CLIs (`claude`/`codex`) are the user's own installs (see `DEVELOPMENT.md` "Releases" and `docs/acceptance-audit.md` "Intentional deviations" item 1).
- **macOS gotcha:** apps opened from Finder don't inherit the shell's `PATH`. On startup the service must read it from a login shell (`zsh -lc 'echo $PATH'`) so it can find `gh`, `git`, `claude`, `codex` and mise-installed tools.
- **Storage:** `~/.local/share/unvibe/` holds a SQLite database plus a folder per review (`<owner>/<repo>/<review-id>/`) for the log and snapshots. Nothing is written into the user's checkout, apart from the worktree, which is created alongside it under a managed path.

### 14.1 Service API (proposal)

```
GET  /api/repos                          recent and detected repos
POST /api/repos                          add a repo path
GET  /api/repos/:id/changes?filter=      PRs (authoring | review-requested) and branches
POST /api/reviews                        { repoId, pr?, branch?, title?, author? } → 202 loading snapshot at once
                                         (fetch + ingest run after the response; demo stays 201 sync)
GET  /api/reviews/:id                    snapshot: ingest status + (once ready) version, pages, cards, annotations, hunk state, jobs
POST /api/reviews/:id/retry              re-run a failed ingest
POST /api/reviews/:id/redo               re-do the guide: delete + create in one call (new id, answers the loading snapshot); absent (or the review's own persona) replaces this review with its own persona; { personaId } creates or replaces that persona's own review of the same PR, pinned to this review's commit (the original stays untouched; at most one review per persona per PR)
GET  /api/prompt-forks                   fork status per persona (guide-capable, drifted files)
POST /api/reviews/:id/refresh            fetch and compare (no agent; 409 while loading/failed)
POST /api/reviews/:id/explain            explain changes since X: { version } | { sha } | {} (one agent call; replaces the Changes section, old guide untouched; 409 while loading/failed/empty diff; the toolbar menu sends { sha })
POST /api/reviews/:id/actions            { kind: explain|ask|note|reply|retry|slower|examples|diagram|undo|
                                            collapse|generate|second_opinion|promote|close|delete|followup|concept, … } (409 while loading/failed)
PATCH /api/reviews/:id/hunks/:hash       { folded?, reviewed?, summary? } ; POST …/summarize (409 while loading/failed)
PATCH /api/reviews/:id/files/:fileKey    { folded? } (409 while loading/failed)
PATCH /api/reviews/:id/view              { showExistingComments? } (409 while loading/failed)
GET  /api/reviews/:id/pr-comments        read-only existing GitHub comments, cached on the snapshot
PATCH /api/reviews/:id/comments/:id      { post?, draft? } (409 while loading/failed)
PUT  /api/reviews/:id/description        local edit (pending until submit; 409 while loading/failed)
POST /api/reviews/:id/submit             one GitHub review plus the description update (409 while loading/failed)
GET  /api/settings · PUT /api/settings
GET  /api/prompts?review=:id             templates and expanded text (409 while loading/failed)
GET  /api/jobs?review=:id
WS   /api/events?review=:id              job progress, streamed text, state patches (loading→ready arrives as a patch)
```

Opening a PR or branch creates the review row + a loading snapshot and
answers at once; the web navigates immediately and shows what is being
done (fetching, reading the diff) until the ingest lands, then fills in
through patch events. The PR title/number/author from the list row ride
the create request so the loading page shows them at once. A failed
ingest leaves the review failed with the error and a retry (removable;
never a normal empty review). A restart resumes loading ingests or marks
them failed (the loading snapshot is the durable marker, like the submit
lease). Opening the same PR/branch while loading reuses the review
(decided by repo + PR/branch in the service). The pipeline starts only
after the ingest. Start-page PR rows show `#N` when the branch is unknown
(`gh search prs` has no head-branch field).

---

## 15. GitHub and git integration

| Need | Command |
|---|---|
| List PRs | `gh search prs --author @me --repo …`, `gh search prs --review-requested @me --repo …` |
| PR metadata, description, files | `gh pr view <n> --json title,body,author,state,isDraft,baseRefName,headRefName,headRefOid,files` |
| PR head fetch | `git fetch origin refs/pull/<n>/head` (fork + same-repo), falling back to the branch name |
| Merge-base | against `origin/<base>` first, bare `<base>` second (stacked-PR bases live only as `origin/…`; also covers a local default branch behind `origin`) |
| Diff | `git diff <merge-base>...<head>` locally (more reliable than `gh pr diff` for large PRs, which fails above 300 files) |
| Existing review threads | `gh api repos/{o}/{r}/pulls/{n}/comments` |
| Submit review | `gh api repos/{o}/{r}/pulls/{n}/reviews -f event=COMMENT -f body=… -F comments[]=…` (one review, every comment) |
| Update description | `gh pr edit <n> --body-file <file>` |
| Worktree | `git worktree add <managed-path> <head>` |
| Rebase comparison | `git range-diff <old-base>..<old-head> <new-base>..<new-head>` |

- **Description edits** are converted from the edited HTML back to Markdown before `gh pr edit`. Content outside edited paragraphs must round-trip unchanged.
- **If `GITHUB_TOKEN` is set in the environment** without the needed scopes, it can override the `gh` keyring login. Run `gh` with `GITHUB_TOKEN` unset unless the user configures otherwise. The start-at-login units (§14) bake in only `UNVIBE_PORT`, `UNVIBE_DATA_DIR` and `UNVIBE_IDLE_MS` — never the whole environment, so a stray `GITHUB_TOKEN` cannot leak into the login-started service.
- **Agents under full access (§6.1)** run `gh` as the user (keyring login): their adapter subprocesses inherit a scrubbed environment with `GITHUB_TOKEN`/`GH_TOKEN` removed. Unvibe's own `gh` calls above are unchanged.

---

## 16. Non-functional requirements

- **Time to first card:** under about 90 s for a small-to-medium PR such as urllib3#5020 (hunks appear within seconds).
- **Interactive latency:** an explanation or answer starts streaming within about 5 s when the base is warm.
- **Cache efficiency:** measure and show the cache-hit rate. Target: most conversation input tokens are cache reads.
- **Resilience:** a service restart loses no user data. Sessions are reopened with `load`, or rebuilt from the log. Jobs stay listed with their prompts and results; jobs that were open come back marked as stopped by the restart.
- **Privacy:** data stays on the machine, apart from agent provider calls made by the user's own CLIs, and GitHub calls made with `gh`. Under the lock-down, agents additionally cannot run commands, use `gh`, or reach the network at all (enforced, §6.1). Under full access, agents may use the shell, `git`, `gh` (as the user) and the web — the §6.1 lists say exactly what stays enforced and what is only instructed, including what an unrestricted agent can still reach on the machine.

---

## 17. Milestones and acceptance criteria

| # | Milestone | Done when |
|---|---|---|
| **M0** | **ACP spike** (do this first) | In both `claude-agent-acp` and `codex-acp`: start a session with a system prompt plus an MCP server, send a ~30k-token pack, fork it twice, and confirm that (a) each fork answers questions about the pack, (b) usage shows cache reads on the forks, (c) a trailing JSON block parses reliably. Results written up. |
| M1 | Service, ingest and diff | Start page lists repos, PRs and branches. Opening one ingests it. The diff pane has every §4.13 feature except agent summaries. Token-protected localhost service, installable web app, helper and idle exit. |
| M2 | Reader and guide | Reader, base and critic run. The guide shows cards with checked citations and hover previews. Findings appear as pages. Concept pages are written when a link is opened. Hunk pass summaries, and Hide uninteresting with reasons. |
| M3 | Interaction | Explain, Ask and Comment on the guide, description and diff. Help-me-understand rewrites, examples and diagrams on demand, and undo. Explanation cards close into links; Open as page. Contents. The log, change lists and contributions; the per-review shared-context debug page. |
| M4 | Comments and submit | Threads in all three places, the Comments menu with Outbox drafts and Markdown export, agent-suggested comments, description editing (author, open PR), and Submit review posting one review. |
| M5 | Versions | Refresh, the version mapping, a new-commits banner, preservation of hunk state by hash, and the explain-since-X pass. A rebase without conflicts shows no changes. |
| M6 | Second opinion and settings | Second opinion (blind or check). The settings page with models, prompt templates and limits; the per-review debug page with jobs, the expanded prompt text, and usage. |

## 18. Testing and evaluation

- **Unit tests:** diff parsing and hunk hashing; ID grammar and validation; anchor remapping, including fixtures for the rebase and amend cases; log and change-list filtering; deterministic prompt rendering (golden files).
- **Integration tests:** a fake `AgentRunner` that replays recorded sessions, so UI and pipeline tests don't need live agents.
- **Live evaluation:** a handful of real PRs, starting with urllib3#5020. Check citation validity (the unverified rate), finding precision, and cache-hit rate. Spot-check that answers stay grounded.
- **UI behaviour:** check against §4, using the prototype as the reference.

## 19. Open questions

1. **Where the code lives:** its own `unvibe` repo (recommended), or a package inside an existing monorepo.
2. **The size budget** and the rebuild thresholds. Set them from M0 and M2 measurements.
3. **Structured output over ACP:** whether the trailing JSON block is reliable enough, or whether each adapter's metadata passthrough should be used.
4. **The diagram format:** decided as D2, rendered on the service by a user-installed `d2` binary; citations as `link:` on shapes (see `docs/d2-diagrams.md`). Superseded options (kept as history): Mermaid with citation tokens in labels, or a small JSON diagram spec.
5. **Subscription terms:** Anthropic's rules for Agent SDK and `claude -p` usage changed several times in 2026. Recheck them before release.
6. **Saved pages:** sharing and refresh across PRs, when concept identity across reviews is tackled. Deferred.
7. **Reading other content:** the source pane and anchor scheme for web pages. Deferred.
8. **Semantic grouping of the diff.** Deferred.

## 20. Where the prototype fakes behaviour

- Agent output is written in advance. Explanations and answers are matched by keyword, and anything else gets a placeholder.
- "Uninteresting" is rule-based (file type, import-only lines). The real version should have the agent judge each hunk, and never hide a hunk the guide cites.
- There's no persistence: reloading resets everything.
- Submit and description saves post nothing.
- The sample PR is someone else's and already merged, so the description is read-only. A "Prototype: view as the author" switch on the description tab shows author mode and editing.
- The sample PR has no generated files, so the Generated filter is empty. Hide uninteresting hides the changelog and three import-only hunks.
- The bare-LF finding is based on a local check of `http.client` behaviour, not a test in the PR.
- There's no start page, settings page, second opinion, version handling, unverified-citation style, or shared-context view. Those are specified here but weren't prototyped.
