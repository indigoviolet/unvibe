# Unvibe: working agreement

`PRD.md` is the spec. `prototype.html` is the reference for look and behaviour (not for code): reuse its CSS variables, class names, icons and interaction rules when porting UI.

Details live in `DEVELOPMENT.md` (setup, tasks, tests, releases) and `ARCHITECTURE.md` (components, life of a review, where things live).

## Tooling

- **mise** owns the environment, tools and tasks. Run things as `mise run <task>` (see `DEVELOPMENT.md` for the list).
- Node + TypeScript (strict, ESM), **npm workspaces**. No pnpm/yarn/bun.
- Tests: **vitest**. UI behaviour tests: Playwright (only where a milestone asks for it).
- UI behaviour is tested against the **real service** (built app + bundled demo + browser, the `*-service.spec.ts` pattern and `mise run visual-tour`); mock-mode tests are only for quick component checks. Do not write a million unit tests for UI behaviour — prefer real testing. Before publishing any preview that changes UI, run `mise run visual-tour` and look at every screenshot. Default frame set (#362): every scene once at 1440px light Default theme; dark, the other themes and 960px only for the named keeps in `packages/web/e2e/tour-matrix.ts`; the full matrix runs on demand via `UNVIBE_TOUR_MATRIX=full` (never in the gate).
- UI changes start from an HTML mockup that is the spec, not inspiration (#461): fixed for the hard cases first (long text, multi-turn, hover/open states, 960 and 1440), committed under `docs/mockups/<issue>/` using only repo/demo content. The implementer's first check is a side-by-side screenshot of its build next to the mockup in the same states, looked at before any test suite runs. The mockup's geometry (alignment, widths, no-overlap) becomes journey assertions from the first commit.
- Large-demo hands-on pass (issue #309): before reporting UI changes, open the cached large demo and use the changed feature by hand — repeat actions, combine them, try edges. Browse mode is free (`mise run demo:large:open`); interactive mode (Ask/Explain/diagram) needs the $0.25 cap (`mise run demo:large:open -- --mode interactive`). Anything found becomes a journey.
- A feature or fix that changes what the user sees adds or extends a journey against the real service (`packages/web/e2e/journeys/`), not a new unit test, and the visual tour covers any screen it touches. New journeys and scenes run once at 1440px light Default theme unless they qualify as a named keep in `packages/web/e2e/tour-matrix.ts`. Unit tests are for pure logic.
- SQLite through the built-in `node:sqlite` (no native addons, so `npm install -g` needs no compiler).
- Must work on **macOS and Linux**. No platform-only shell tricks, no GNU-only flags, use `node:path`/`node:os`, never hard-code `/home/...`.

## Layout

```
packages/shared    types and pure logic shared by service and web: data model (PRD §7),
                   ID grammar, link-token parsing, API request/response types, event types
packages/service   the Unvibe service (PRD §5): HTTP + WebSocket on 127.0.0.1, store,
                   ingest (git/gh), context builder, job queue, citation validator,
                   MCP server, AgentRunner (ACP lives ONLY in src/agent/acp/)
packages/web       React (Vite) UI served by the service
prompts/           prompt templates (PRD §13)
skills/            portable agent skills extracted from Unvibe (for installation in other environments)
docs/              design notes and decisions (spikes live on spike/* branches)
```

## Rules

- Every view renders its last kept data on first paint and refreshes in the background; nothing previously loaded may render blank while a request is in flight.
- Defects with an obvious fix that needs no new spend and doesn't change the design or cost: fix them and carry on, then report what you fixed. Don't stop to ask. Stop only for real decisions: spend beyond an approved cap, design or behaviour choices the owner hasn't made, or a quality judgement the owner reserved (e.g. "only if as good as X").
- Ask the owner before adding anything the issue doesn't ask for: extra agent calls or jobs, duplicate or speculative work, background passes, new mechanisms or settings. When a design choice changes cost, latency or behaviour the owner will see, put it to the owner first (comment on the issue and label it `waiting-for-user-response`) instead of choosing.
- Nothing outside `packages/service/src/agent/acp/` may import ACP. Everything else uses the `AgentRunner` interface (PRD §6).
- Nothing is posted to GitHub except by the Submit review path (crash-safe via in-flight leases in `src/submit/lease.ts`). That rule covers Unvibe's own code, and it stays true there. Under the full-access opt-in (issue #160) it does NOT cover what an agent session does with its own shell: the agent can run `gh` as the user, and only the system prompt forbids it from posting — nothing enforces it. Live checks therefore run with no real credentials available to the session (scratch HOME, fake `gh` that refuses writes, or a local fake endpoint) and assert on the attempt, never on a successful write. Tests never hit real GitHub or real agents: use the fake `AgentRunner` and stub `gh`/`git` through an injectable command runner. Only tasks named `test:live:*` may use real logins (and spend tokens). See `DEVELOPMENT.md` for the test rules and the full task list.
- Any test that runs a real `AgentRunner` factory uses a scratch HOME and stub `claude`, `codex` and `pi` binaries first on PATH that answer `--version` (a stub that just fails lets the ACP adapter fall back to its bundled `claude`). No test reads or writes the real home: login units, data dirs and agent configs stay untouched (#279, #280).
- Live tests (`test:live:*`, issue #292) default to the native pi runner with model `muse-spark-1.3-contributor` wherever the test isn't specifically about another provider. Each switched task takes `--provider`/`--model` overrides (`UNVIBE_LIVE_PROVIDERS` for the vitest tasks) and requires an explicit spend cap (`--cap` USD, `UNVIBE_LIVE_CAP` for the vitest tasks); free `pi --list-models` + pi catalogue pricing pre-checks run before any spend, spend is tracked from the first token (failed jobs included), and the spend report lands in `test-results/`. Only `test:live:*` runs use real pi.
- Live spend up to $5 USD per feature/issue is pre-approved (pilots, live checks, demo rebuilds for that issue); still pass an explicit --cap, track spend from the first token, and report it. Anything beyond $5 for one issue needs the owner. Across all issues, live spend above $25 USD in one day needs the owner: stop and ask before crossing it.
- Run `gh` with `GITHUB_TOKEN` unset (PRD §15).
- Secrets come from the 1Password Environment through `mise run op -- <cmd>` (see `DEVELOPMENT.md`). Never print their values and never commit `.env`.
- API types live in `packages/shared`; service and web both import them. Change the contract there first.
- No backward compatibility. Everything is dev only and stored data can be reset. Do not read two shapes of the same data, migrate existing reviews, add "absent means the old default" fields, or keep fallbacks for older clients, old file layouts or old import paths. When a stored shape changes, change it. If that makes existing data unreadable, say so in your report so the owner can reset.
- Data format (#311): `DATA_FORMAT` in `packages/shared/src/data-format.ts` is the source of truth for the current format (its comment carries the history); it is bumped by hand in the same change that makes existing stored data unreadable. The service stamps it as SQLite `user_version` on fresh data; a mismatch (or unstamped data) shows the full-page reset notice, `unvibe doctor` reports it, and `unvibe reset-data` / the in-app Reset move the data dir aside — never delete, never convert.
- Keep `mise run check` green from a clean tree with no `dist/`. The fast suite is `check` (lint + typecheck + fast vitest); the slow suite is `mise run test:slow` (build, slow vitest, Playwright); the pre-merge gate is `mise run gate` (see `DEVELOPMENT.md` for all gates and when each runs).
- Run targeted tests while implementing: only the test files and specs for what you changed (plus typecheck and lint when they are cheap). Do not run the full `mise run check`, `test:slow` or `gate` on every iteration, and say in your report exactly which tests you ran. This machine is shared by many agents: full suites run at once have exhausted its memory. Before reporting (and before each fold), run `mise run test:affected` (never a hand-picked list) — full `check` plus the affected and trigger Playwright specs (issue #358; `--dry-run` previews the choice). Before it, read the journey catalogue (`mise run test:affected -- --list`, one `// covers:` line per spec) and pass `--also` for every journey covering a screen or behaviour the diff changes, including journeys asserting the old behaviour it replaced; the report lists which `--also` specs were picked and why. The full gate stays the backstop. `test:affected` runs once, when the work is believed done: commit docs (acceptance audit, notes) before that final run, and a docs-only commit never triggers a re-run. Fix rounds after a frame review run only the affected specs (or `gate:failed`), then one final `test:affected` before publish.
- The full gate runs once per branch, with current `main` merged in, before the merge or when the machine is free, and never several at the same time (one full run at a time across the machine; `gate` is a plain task chain, no lock script; wait with `while pgrep -f '^node .*(test-affected\.mjs|playwright test)' >/dev/null; do sleep 20; done`, anchored so wait loops never match each other; see `DEVELOPMENT.md`). A supervisor runs it for its agents. Nothing merges into `main` without it passing on that tree.
- A preview may be published on affected tests alone. The issue comment then says which affected tests ran and "full gates not yet run".
- When a gate fails: fix, re-run only the failed specs (`mise run gate:failed` — Playwright `--last-failed`; failed vitest files by name, vitest keeps no last-failed state) until green, then ONE final full gate — not a full re-run per fix (issue #358).
- When a test fails, name the cause or race in the fix (what rendered, loaded or polled late, and what the assert now waits on). Raising a timeout or adding a sleep is not a fix.
- A test fixed twice for timing gets rewritten or deleted on the second fix — the third strike is the rewrite, not a third patch.
- `test:affected` and `gate:failed` run browsers at normal speed (default workers, no throttle). `UNVIBE_E2E_WORKERS=1 UNVIBE_E2E_CPU_THROTTLE=4` is only for reproducing a specific flake.
- A CI-only flake is root-caused the same day (throttle locally with `UNVIBE_E2E_CPU_THROTTLE=4` and repeat until it shows) or quarantined with `test.skip` + a tracking issue the same day. It never blocks a release unresolved: quarantined tests are listed in the issue comment at publish time.
- A defect you know about (seen in a frame, a test, or review) gets fixed before publishing. Never ship it with a note calling it "minor": it is usually easy to fix.
- When a change seeds new defaults into stored settings (a built-in persona, a new setting's default) that existing installs won't get without a reset, say so in the preview and release notes, with what users with existing data must do.
- Before saying a published preview contains a change, check the published ref's built files (e.g. `git show <preview ref>:packages/web/dist/assets/index-*.js | grep` for a string the change adds or removes) and say that you did.
- `docs/acceptance-audit.md` is the requirement-by-requirement verdict + open list; update it when behaviour changes.
- `skills/unvibe-style/SKILL.md` is the portable writing-style skill distilled from the Guide persona's prompts (`prompts/includes/writing.md`, `prompts/instructions.md`, `prompts/slower.md`, `prompts/diagram.md`, `prompts/examples.md`) for use outside Unvibe. When you change general writing, teaching, grounding, example, or diagram guidance in those prompts, update `skills/unvibe-style/SKILL.md` to match—keeping it free of Unvibe-specific card layouts, link-token syntax, container syntax, and D2-only rules.
- Work is tracked in GitHub issues at `indigoviolet/unvibe` (`gh issue list`). Each piece of work has an issue; name the issue in your report and in the merge commit (`Closes #N`), tick its checklist as items land, and open a new issue for anything you find but do not fix. Labels: `in-progress`, `waiting-for-user-testing`, `waiting-for-user-response`, `needs-decision`, `needs-mac`, `future`.
- A merge commit names only its own issue (`#N` and `Closes #N`); never mention other issue numbers, because the release-notes generator reads them.
- Keep the issue current, so its state always says where the work is:
  - Starting: add `in-progress`.
  - Implemented and waiting on the owner: comment with the worktree branch name, the preview build and its install command, and the status (what was built, what was verified, how to try it). Swap `in-progress` for `waiting-for-user-testing`. This state always has a published preview (see the finishing rule below).
  - Blocked on a question for the owner: ask it in a comment and add `waiting-for-user-response` (`needs-decision` is for a design choice the owner has to make). Remove the label once it is answered.
  - Part done, part left: split the issue into sub-issues, one per piece. Close the ones that are done and on `main`, leave the rest open under the parent.
  - Close the issue when its work is merged into `main`, never at "implemented on a branch". Close it yourself with a comment naming the merge commit and the branch: `Closes #N` only takes effect on push, and agents do not push. Remove the status labels when it closes.
- Spikes, evaluations and experiments never go to `main`. They live on a pushed branch named `spike/<topic>` (harness, screenshots and write-up together) and are linked from their issue. Only work that is adopted gets merged.
- Every spike or evaluation starts with a cheap pilot (one or two cases) that confirms the effect being measured actually occurs in the setup: for example, tool reads happen, or the session to fork exists. If it doesn't, stop and report that the setup can't answer the question, before the full run.
- Never develop in the main checkout. It stays on `main` with a clean tree. Before the first edit, create a git worktree on a new branch (a Paseo worktree workspace, whose setup in `paseo.json` copies `.env` and installs) and do all edits, installs, builds and commits there. This holds for small changes too.
- Commit in small logical commits on your branch; do not push, do not touch other worktrees.
- Finished work never sits on a local branch waiting. Once it is verified, do one of two things:
  - Merge it into `main` yourself, if you judge it does not need the owner's approval. Close the issue as described above.
  - Otherwise publish a preview build, always, so the owner can try it, and put the install command in the issue comment.

  A subagent working for a supervisor reports back instead; the supervisor does this step.
- The one push an agent may make is a preview build: `mise run preview:publish -- <branch> --push` force-pushes the orphan ref `preview/<slug>` and nothing else (the script refuses any other ref). Source branches stay local. See `DEVELOPMENT.md` (preview builds). Deleting a preview ref from the remote is also allowed (`git push origin --delete preview/<slug>`), and is part of cleanup.
- A supervisor asked to "spin off" an issue creates the worktree, starts an Implementer agent in it with a full brief, and labels the issue `in-progress`. An empty worktree is not a spin-off.
- A supervisor owns every agent it started until that work is merged and cleaned up:
  - Set a recurring check (a Paseo heartbeat, every 5 to 10 minutes) as soon as the first agent starts, without being asked. Unblock or replace agents that are stuck.
  - When an agent reports, review the branch, then publish its preview and comment on the issue, saying which tests have run. Run the full gates one branch at a time, before merging at the latest.
  - Once the owner approves the preview, merge, close the issue, archive the Paseo workspace, remove the worktree and branch, and delete the branch's preview refs, local and on the remote (or ask the agent to). Cleanup is not done while a `preview/<slug>` for a merged branch is still on the remote.
- This repository and its issues are public. Never put anything from a repository under review into an issue, comment, commit message, branch name, test, fixture, doc, screenshot, spike corpus or agent brief, or into anything pushed (preview refs, spike branches): no repository or organisation names, PR or issue numbers, PR titles, branch names, file paths, identifiers, code, diagram source, commit hashes, or people's names and logins.
  - When a report or screenshot from the owner shows such details, describe the problem with neutral placeholders (`acme/app#123`, `example_module.py`, `some_function`) and say only what is needed to reproduce it.
  - Examples and test data come from this repo, the bundled demo, or public open-source projects.
  - If you find such details already published, tell the owner. Edits leave a public edit history that only the owner can delete.
- Durable guidance about how to work on this repo goes in this file, not in an agent's private memory.
- When done, report: what was built, what was verified (commands + results), what is stubbed or missing, and anything in the PRD you deviated from.
