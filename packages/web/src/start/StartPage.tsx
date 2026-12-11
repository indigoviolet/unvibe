/**
 * Start page (`/`, PRD §4.2): everything follows one chosen repo.
 *
 * - A repo selector sits in the top bar next to the "Unvibe" brand, listing
 *   remembered repos and detected checkouts (grouped so detected ones are
 *   distinguishable; `owner/name` with the local path as the title).
 *   Selection persists in `localStorage` (`unvibe.start.repoId`); the `demo`
 *   pseudo-repo is never selectable.
 * - The Reviews list shows only the selected repo's reviews (filtered on
 *   `ReviewSummary.repoId`, which the service populates from the review
 *   row). The demo is a row inside the Reviews list ("Demo · no tokens",
 *   opening with `{ repoId: "demo" }`), shown regardless of the selected
 *   repo; when a demo review already exists as a session, that session row
 *   shows instead of a second demo entry.
 * - The PR / branch lists and "Open a PR by URL or number" are scoped to
 *   the selected repo. A pasted PR URL for a different known repo still
 *   works: it opens the review and switches the selector to that repo.
 *   A pasted PR URL (or `owner/name#N`) for a repo that is NOT in the
 *   list offers to clone it instead of erroring (#27): confirm clones via
 *   `POST /api/repos`, selects the new repo and opens the PR; cancel
 *   leaves the input as typed. Both sides parse with the shared
 *   `parseGitHubRepoInput`, so the page and the service always agree.
 *   The PR input never waits on the lists. List loads are tracked per
 *   selection (loading / loaded / failed): switching repos clears the old
 *   lists synchronously so stale data can never render, a nonce guarantees
 *   the clear is always paired with a fresh load (even re-selecting the
 *   current repo, which still fires `change`), and a 30 s timeout bounds
 *   the loading state so it can never stick forever. When storage holds
 *   the new repo's last successful fetch (#90), those kept rows show at
 *   once and the fresh fetch only refreshes underneath. A total failure
 *   shows an inline error with a Retry button (a background refresh keeps
 *   the kept rows rendered underneath); a single failed filter
 *   shows its error in that section while the others still render
 *   (the service already degrades gh/git failures to empty per source).
 *   A managed clone that could not be refreshed reports the service's
 *   `fetchError` note once above the lists. Managed clones read
 *   "owner/name (cloned)" in the selector.
 * - Sessions whose repo is in neither the remembered nor the detected
 *   list (a checkout that went away, or repos failing to load) are not
 *   dropped: they render in a labelled group at the end of Reviews with
 *   working open and Remove.
 * - With no repos at all, a short empty state offers both routes in:
 *   paste a PR URL below and Unvibe clones the repo and opens it, or add
  *   a repo in `/settings?tab=repositories` (the demo row still shows). The PR
 *   opener also renders whenever no repo is selected. Repos are never
 *   added via a path here.
 * - Readiness callouts fill in after render (never block page load); each
 *   links to the relevant Settings section. The agent/gh hints sit next to
 *   the lists they concern (`newreview-agent-hint` by Reviews,
 *   `newreview-gh-hint` by the PR lists).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import type {
  ContextRepoSource,
  CreateReviewRequest,
  Persona,
  ReadinessCheck,
  Repo,
  RepoChange,
  RepoWorktree,
  ReviewSummary,
} from "@unvibe/shared";
import { GUIDE_PERSONA_ID } from "@unvibe/shared";
import { CHANGES_DEFAULT_LIMIT, parseGitHubRepoInput } from "@unvibe/shared";
import { decodeChangesCursor, encodeChangesCursor, type ChangesCursor } from "@unvibe/shared";
import { changePrUrl, githubPrUrl } from "@unvibe/shared";
import { Combobox } from "@base-ui/react/combobox";
import { createPortal } from "react-dom";
import { Button, Card, DiffStat, InlineConfirm, PrBadges, ProcessingDots, Select } from "../ui/index.js";
import { api, friendlyError } from "../api/client.js";
import { connectEvents } from "../api/ws.js";
import { Jcount } from "../shell/Jcount.js";
import { Icon } from "../components/Icon.js";
import { ingestStepLabel } from "../guide/stageLabels.js";
import { Toast, toast } from "../floating/Toast.js";
import { Tooltip } from "../floating/Tooltip.js";
import { ScreenTopBar } from "../shell/ScreenTopBar.js";
import {
  appendChanges,
  appendKeptPage,
  clearAllKeptLists,
  getKeptDemo,
  getKeptLists,
  getKeptReadiness,
  getKeptRepos,
  getKeptReviews,
  getKeptStacks,
  getKeptViewer,
  initialKept,
  keptStatusText,
  pruneKeptLists,
  setKeptDemo,
  setKeptLists,
  setKeptReadiness,
  setKeptRepos,
  setKeptReviews,
  setKeptStacks,
  setKeptViewer,
} from "./keptChanges.js";
import { StackBadge } from "./StackBadge.js";
import { usePersonas } from "../shell/usePersonas.js";
import { clearKeptSnapshot } from "../review/keptSnapshot.js";
import type { PrStackInfo } from "@unvibe/shared";

const REPO_KEY = "unvibe.start.repoId";

/** Upper bound for a lists load: the page must never stick on "Loading…". */
const LISTS_TIMEOUT_MS = 30_000;

/** Per-call timeout note (#383): each list races its own timer, so a slow
    filter fails alone instead of holding back the other sections. */
const LISTS_CALL_TIMEOUT_MSG = "it took too long — the service may be busy";

/** Per-section list errors: a failed filter shows its error, not "Nothing found.". */
interface ListErrors {
  authoring: string | null;
  requested: string | null;
  branches: string | null;
}

const EMPTY_ERRORS: ListErrors = { authoring: null, requested: null, branches: null };

function changeKey(c: RepoChange, i: number): string {
  return `${c.kind}-${c.reviewId ?? c.prNumber ?? c.branch ?? i}`;
}

/**
 * Review-request scope (#95): rows the service marked team-only read as
 * "team"; everything else (direct rows, other lists, rows stored before
 * the scope existed) reads as direct, as the single list did before.
 * #385's "other" rows (the typed author's non-requested PRs) never
 * reach this function — they split into their own group by exact scope.
 */
export function reviewScopeOf(c: RepoChange): "direct" | "team" {
  return c.reviewScope === "team" ? "team" : "direct";
}

/** Recency windows for the review-request filter (#95): last update within. */
export type RecencyWindow = "all" | "1d" | "3d" | "1w" | "2w";

export const RECENCY_KEY = "unvibe.start.reviewRecency";

/**
 * Author choice (#228, #385): one control for the requested-review PR
 * groups ("Waiting on your review": requested of you / of your team,
 * plus "Not requested of you" while searching). `"all"` (the
 * default) shows everything; any other value is an author login whose
 * PRs the next load fetches from GitHub. The choice persists like the
 * recency window (a restored choice filters the default rows until a
 * search replaces them).
 */
export const AUTHOR_KEY = "unvibe.start.author";
export const AUTHOR_ALL = "all";

function readAuthor(): string {
  try {
    const saved = localStorage.getItem(AUTHOR_KEY);
    if (typeof saved === "string" && saved.trim() !== "") return saved;
  } catch {
    // Ignore: default below.
  }
  return AUTHOR_ALL;
}

/**
 * True when a row passes the author filter (#228). Requested-review
 * rows with no known author stay visible (their age is unknown, not
 * a mismatch — same rule as the recency window).
 */
export function matchesAuthor(rowAuthor: string | undefined, filter: string): boolean {
  if (filter === AUTHOR_ALL) return true;
  if (typeof rowAuthor !== "string" || rowAuthor === "") return true;
  return rowAuthor === filter;
}

/**
 * Author → row count across the requested-review groups (#228): the
 * only lists the filter reads. Each row occurrence counts.
 */
/**
 * #310: fold one filter's next-page token into the paging state.
 * `token` null means that filter's search is exhausted (its keys clear);
 * a token carries its searches' new end cursors (absent keys are left
 * alone, so parallel filters compose without clobbering each other).
 */
export function mergePageCursors(
  prev: ChangesCursor,
  filter: "authoring" | "review-requested",
  token: string | null,
): ChangesCursor {
  const next: ChangesCursor = { ...prev };
  const keys = filter === "authoring" ? (["authoring"] as const) : (["direct", "team", "reviewed", "authorOther"] as const);
  if (token === null) {
    for (const k of keys) next[k] = null;
    return next;
  }
  const decoded = decodeChangesCursor(token);
  for (const k of keys) {
    if (k in decoded) next[k] = decoded[k];
  }
  return next;
}

export function authorCounts(changes: Pick<RepoChange, "author">[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of changes) {
    if (typeof row.author === "string" && row.author !== "") {
      counts.set(row.author, (counts.get(row.author) ?? 0) + 1);
    }
  }
  return counts;
}

export const RECENCY_WINDOWS: {
  value: RecencyWindow;
  label: string;
  ms: number | null;
  emptyNote: string;
  branchesNote: string;
}[] = [
  { value: "all", label: "All", ms: null, emptyNote: "", branchesNote: "" },
  {
    value: "1d",
    label: "Last day",
    ms: 86400_000,
    emptyNote: "No PRs updated in the last day.",
    branchesNote: "No branches updated in the last day.",
  },
  {
    value: "3d",
    label: "Last 3 days",
    ms: 3 * 86400_000,
    emptyNote: "No PRs updated in the last 3 days.",
    branchesNote: "No branches updated in the last 3 days.",
  },
  {
    value: "1w",
    label: "Last week",
    ms: 7 * 86400_000,
    emptyNote: "No PRs updated in the last week.",
    branchesNote: "No branches updated in the last week.",
  },
  {
    value: "2w",
    label: "Last 2 weeks",
    ms: 14 * 86400_000,
    emptyNote: "No PRs updated in the last 2 weeks.",
    branchesNote: "No branches updated in the last 2 weeks.",
  },
];

function isRecencyWindow(v: unknown): v is RecencyWindow {
  return RECENCY_WINDOWS.some((w) => w.value === v);
}

function readRecency(): RecencyWindow {
  try {
    const saved = localStorage.getItem(RECENCY_KEY);
    if (isRecencyWindow(saved)) return saved;
  } catch {
    // Ignore: default below.
  }
  return "all";
}

/**
 * True when the row is recent enough for the window (#95). Recency means
 * last PR update; rows with no known update stay visible (their age is
 * unknown, not old).
 */
export function inRecencyWindow(c: RepoChange, windowMs: number | null, now = Date.now()): boolean {
  if (windowMs === null) return true;
  if (typeof c.updatedAt !== "number" || !Number.isFinite(c.updatedAt)) return true;
  return c.updatedAt >= now - windowMs;
}

/**
 * Newest first for the authoring list (#131): rows without a time sort
 * last (stable). Mirrors the service's `byUpdatedDesc`, so kept rows and
 * any unsorted response still read newest first.
 */
export function byUpdatedDesc(a: RepoChange, b: RepoChange): number {
  return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
}

export function timeAgo(ts: number): string {
  const d = Date.now() - ts;
  if (d < 60_000) return "just now";
  if (d < 3600_000) return `${Math.floor(d / 60_000)}m ago`;
  if (d < 86400_000) return `${Math.floor(d / 3600_000)}h ago`;
  if (d < 86400_000 * 30) return `${Math.floor(d / 86400_000)}d ago`;
  try {
    return new Date(ts).toLocaleDateString();
  } catch {
    return "";
  }
}

/** Parse "123" / "#123" / PR URL / "owner/repo#123" into a target or an error. */
function parsePrInput(
  raw: string,
  repos: Repo[],
  selectedId: string | null,
): { repoId: string; pr: number } | { offer: { owner: string; name: string; pr: number } } | { error: string } {
  const input = raw.trim();
  if (!input) return { error: "Enter a PR number or URL." };
  const num = input.match(/^#?(\d+)$/);
  if (num) {
    if (!selectedId) return { error: "Add a repo in Settings first, then enter its PR number." };
    return { repoId: selectedId, pr: Number(num[1]) };
  }
  // Repo-scoped forms (a PR URL or `owner/name#N`): the shared parser is
  // the single definition both sides validate against, so the page and
  // the service always agree on what a paste means. A repo that is not in
  // the list becomes a clone offer instead of an error.
  let ref: { owner: string; name: string; prNumber?: number } | null = null;
  try {
    ref = parseGitHubRepoInput(input);
  } catch {
    ref = null;
  }
  if (ref && ref.prNumber !== undefined) {
    const found = repos.find(
      (r) => r.owner.toLowerCase() === ref.owner.toLowerCase() && r.name.toLowerCase() === ref.name.toLowerCase(),
    );
    if (found) return { repoId: found.id, pr: ref.prNumber };
    return { offer: { owner: ref.owner, name: ref.name, pr: ref.prNumber } };
  }
  return { error: "Enter a PR number or a GitHub PR URL." };
}

interface DocRepoPick {
  repoId: string;
  source: ContextRepoSource;
  worktreePath: string;
  worktrees: RepoWorktree[];
}

/**
 * New document review (issue #222): paste Markdown, pick any number of
 * context repos, each read from a particular worktree, `origin/main`, or
 * the local copy. Creates the review and navigates to it; nothing is
 * generated up front.
 */
export function DocumentForm({ repos, onCreated }: { repos: Repo[]; onCreated: (id: string) => void }): React.JSX.Element {
  const realRepos = repos.filter((r) => r.id !== "demo");
  const [markdown, setMarkdown] = useState("");
  const [picks, setPicks] = useState<DocRepoPick[]>([
    { repoId: realRepos[0]?.id ?? "", source: "local", worktreePath: "", worktrees: [] },
  ]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadWorktrees = useCallback(async (index: number, repoId: string) => {
    try {
      const res = await api.repoWorktrees(repoId);
      setPicks((prev) =>
        prev.map((p, i) =>
          i === index ? { ...p, worktrees: res.worktrees, worktreePath: res.worktrees[0]?.path ?? "" } : p,
        ),
      );
    } catch {
      // The create call surfaces the same failure with words.
    }
  }, []);

  const setPick = (index: number, patch: Partial<DocRepoPick>): void => {
    setPicks((prev) => prev.map((p, i) => (i === index ? { ...p, ...patch } : p)));
    if (patch.repoId) void loadWorktrees(index, patch.repoId);
  };

  const create = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const snap = await api.createDocument({
        kind: "document",
        markdown,
        contextRepos: picks.map((p) => ({
          repoId: p.repoId,
          source: p.source,
          ...(p.source === "worktree" ? { worktreePath: p.worktreePath } : {}),
        })),
      });
      onCreated(snap.review.id);
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-testid="document-form" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <label className="hint" htmlFor="doc-markdown">
        Paste the document&apos;s Markdown
      </label>
      <textarea
        id="doc-markdown"
        data-testid="doc-markdown"
        rows={10}
        value={markdown}
        onChange={(e) => setMarkdown(e.target.value)}
        placeholder={"# Title\n\nPaste Markdown here…"}
        style={{ width: "100%", fontFamily: "monospace" }}
      />
      {picks.map((pick, i) => (
        <div key={i} className="frow" style={{ gap: 6, flexWrap: "wrap" }} data-testid={`doc-repo-${i}`}>
          <select
            aria-label={`Context repo ${i + 1}`}
            data-testid={`doc-repo-select-${i}`}
            value={pick.repoId}
            onChange={(e) => setPick(i, { repoId: e.target.value, worktreePath: "", worktrees: [] })}
          >
            <option value="">Pick a repo…</option>
            {realRepos.map((r) => (
              <option key={r.id} value={r.id}>
                {r.owner}/{r.name}
              </option>
            ))}
          </select>
          <select
            aria-label={`Read repo ${i + 1} from`}
            data-testid={`doc-repo-source-${i}`}
            value={pick.source}
            onChange={(e) => {
              const source = e.target.value as ContextRepoSource;
              setPick(i, { source });
              if (source === "worktree" && pick.repoId) void loadWorktrees(i, pick.repoId);
            }}
          >
            <option value="local">Local copy</option>
            <option value="origin-main">origin/main</option>
            <option value="worktree">A worktree</option>
          </select>
          {pick.source === "worktree" ? (
            <select
              aria-label={`Worktree ${i + 1}`}
              data-testid={`doc-repo-worktree-${i}`}
              value={pick.worktreePath}
              onChange={(e) => setPick(i, { worktreePath: e.target.value })}
            >
              {pick.worktrees.length === 0 ? <option value="">No worktrees found</option> : null}
              {pick.worktrees.map((w) => (
                <option key={w.path} value={w.path}>
                  {w.branch ? `${w.branch} · ` : ""}
                  {w.path}
                </option>
              ))}
            </select>
          ) : null}
          {picks.length > 1 ? (
            <Button variant="quiet" size="sm" type="button" onClick={() => setPicks((p) => p.filter((_, j) => j !== i))}>
              Remove
            </Button>
          ) : null}
        </div>
      ))}
      <div>
        <Button
          variant="quiet"
          size="sm"
          type="button"
          onClick={() =>
            setPicks((p) => [...p, { repoId: realRepos[0]?.id ?? "", source: "local", worktreePath: "", worktrees: [] }])
          }
        >
          Add another context repo
        </Button>
      </div>
      {error ? (
        <p className="hint" role="alert">
          {error}
        </p>
      ) : null}
      <div>
        <Button
          variant="primary"
          type="button"
          disabled={busy || markdown.trim() === "" || picks.some((p) => !p.repoId)}
          onClick={() => void create()}
        >
          {busy ? "Creating…" : "Create document review"}
        </Button>
      </div>
    </div>
  );
}

export interface AuthorOption {
  value: string;
  label: string;
}

/**
 * Single author control (#297 follow-up): a combobox in the select's
 * place, at the select's size and style. At rest it shows the current
 * choice ("All", or the chosen login) like the select did; typing
 * filters the dropdown of known authors (the #228 list with counts)
 * and picking one applies the client-side filter; Enter on a login that
 * isn't in the list fetches that author's PRs from GitHub (`gh pr list
 * --author`); "All" (or clearing the field + Enter) returns to all
 * PRs and clears any server search. Arrows/Enter move through the list,
 * Escape closes it — all native Base UI combobox behaviour with proper
 * listbox/option ARIA. Typing never fetches (no extra requests, no
 * prefetching); the draft text is never saved, only the committed
 * choice persists like before.
 *
 * Enter handling: when keyboard navigation highlighted an item, Base UI
 * commits it (and `stopEvent`s, so `!e.defaultPrevented` also holds) —
 * the handler yields so the highlight wins and only one commit runs. A
 * commit from anywhere (list pick, Show-all, repo switch) drops the
 * draft via the `value` effect, so the box always settles back on the
 * committed choice.
 */
function AuthorCombobox({
  value,
  options,
  onPick,
  onSearch,
}: {
  /** Committed choice: "all" or a login. */
  value: string;
  /** "All" plus the known authors (with counts), plus the committed
      unknown login when a server search is active. */
  options: AuthorOption[];
  /** Pick a listed login (runs the server search, like a typed login). */
  onPick: (login: string) => void;
  /** Fetch an unlisted login's PRs from GitHub. */
  onSearch: (login: string) => void;
}): React.JSX.Element {
  const display = options.find((o) => o.value === value)?.label ?? value;
  const [draft, setDraft] = useState<string | null>(null);
  // A commit from anywhere drops the draft: the box shows the choice.
  useEffect(() => {
    setDraft(null);
  }, [value]);
  const openRef = useRef(false);
  const boxRef = useRef<HTMLDivElement>(null);
  // What keyboard navigation highlighted last (null when nothing is).
  // The Enter handler yields to it so the highlight always wins.
  const highlightRef = useRef<string | null>(null);
  const commitDraft = (text: string): void => {
    const t = text.trim();
    // Untouched input: nothing to commit.
    if (t === display) return;
    if (t === "" || t === AUTHOR_ALL) onPick(AUTHOR_ALL);
    else if (options.some((o) => o.value !== AUTHOR_ALL && o.value === t)) onPick(t);
    else onSearch(t);
    setDraft(null);
  };
  return (
    <Combobox.Root
      value={value}
      items={options.map((o) => o.value)}
      itemToStringLabel={(v) => options.find((o) => o.value === v)?.label ?? v}
      onValueChange={(v) => {
        if (typeof v === "string") {
          onPick(v);
          setDraft(null);
        }
      }}
      inputValue={draft ?? display}
      // The input doubles as the filter query: at rest it shows the
      // committed choice, which must not filter the list down — only
      // typed text filters (matched against the option labels).
      filter={(item, query) => {
        if (draft === null) return true;
        const q = query.trim().toLowerCase();
        if (q === "") return true;
        const label = options.find((o) => o.value === item)?.label ?? item;
        return label.toLowerCase().includes(q);
      }}
      onInputValueChange={(v) => {
        // Escape with a closed popup clears the store input: ignore it
        // (a commit from anywhere resets the draft instead).
        if (v === "" && !openRef.current) return;
        setDraft(v);
      }}
      onOpenChange={(open) => {
        openRef.current = open;
        if (!open) setDraft(null);
      }}
      onItemHighlighted={(v) => {
        highlightRef.current = typeof v === "string" ? v : null;
      }}
      autoHighlight
    >
      <div className="author-combo" ref={boxRef}>
        <Combobox.Input
          aria-label="Author"
          placeholder="Type a login…"
          // At rest the box shows the choice; focusing selects it all
          // so typing replaces it instead of appending to it.
          onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.defaultPrevented || highlightRef.current !== null) return;
            e.preventDefault();
            commitDraft(e.currentTarget.value);
          }}
        />
        <Combobox.Trigger aria-label="Show authors">
          <svg width="10" height="6" viewBox="0 0 10 6" aria-hidden="true"><path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
        </Combobox.Trigger>
      </div>
      <Combobox.Portal>
        <Combobox.Positioner anchor={boxRef} sideOffset={4} align="start" side="bottom" className="ui-select-positioner">
          <Combobox.Popup className="ui-select-popup">
            <Combobox.Empty className="ui-select-empty">No matching authors — press Enter to search GitHub</Combobox.Empty>
            <Combobox.List>
              {(login: string) => {
                const label = options.find((o) => o.value === login)?.label ?? login;
                return (
                  <Combobox.Item key={login} value={login} className="ui-select-item">
                    <span>{label}</span>
                    <Combobox.ItemIndicator className="ui-select-check">✓</Combobox.ItemIndicator>
                  </Combobox.Item>
                );
              }}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}

/**
 * Issue #478: a background sessions refresh must not drop the row whose
 * removal is in flight. Cancelling a building review's jobs emits the
 * terminal job-counts event that reloads the list while the DELETE is
 * still running; a response that lands after the server-side delete
 * would unmount the row (and its inline confirm) before the pill's
 * "✓ Confirmed" flash, which is how the result is applied
 * (`sessionRemoved`). Hold the shown row at its old index until
 * `sessionRemoved` clears the deleting id; the fresh list is otherwise
 * applied (and kept) as-is.
 */
export function withDeletingRowHeld(
  fresh: ReviewSummary[],
  shown: ReviewSummary[] | null,
  deletingId: string | null,
): ReviewSummary[] {
  if (!deletingId || !shown || fresh.some((s) => s.id === deletingId)) return fresh;
  const index = shown.findIndex((s) => s.id === deletingId);
  if (index < 0) return fresh;
  const next = [...fresh];
  next.splice(Math.min(index, next.length), 0, shown[index]!);
  return next;
}

export function StartPage({ onBuildDesignBrief }: { onBuildDesignBrief?: (repoId: string, c: RepoChange) => void }): React.JSX.Element {
  const navigate = useNavigate();
  // Issue #468: persona emoji for alternate-review rows (null while loading).
  const personas = usePersonas();
  const [repos, setRepos] = useState<Repo[]>(() => getKeptRepos()?.repos ?? []);
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    try {
      const saved = localStorage.getItem(REPO_KEY);
      // The demo pseudo-repo is never a selection (an old build stored it).
      return saved && saved !== "demo" ? saved : null;
    } catch {
      return null;
    }
  });
  // Kept rows (#90) for the initially selected repo, read once: the list
  // states below all initialise from this one value.
  const [initial] = useState(() => initialKept(REPO_KEY));
  const [authoring, setAuthoring] = useState<RepoChange[]>(initial.kept?.authoring ?? []);
  const [requested, setRequested] = useState<RepoChange[]>(initial.kept?.requested ?? []);
  const [branches, setBranches] = useState<RepoChange[]>(initial.kept?.branches ?? []);
  const [listErrors, setListErrors] = useState<ListErrors>(EMPTY_ERRORS);
  // The repo the PR/branch lists below were loaded for (null = none yet or
  // cleared). The render gates on this so a newly selected repo never shows
  // the previous repo's data. With kept lists (#90) this starts as the
  // selected repo when a kept entry exists, so the kept rows render on the
  // first paint and the fetch only refreshes underneath. #383: the first
  // section to land sets this, so the block appears progressively — a
  // section whose response hasn't landed renders nothing (see below).
  const [listsFor, setListsFor] = useState<string | null>(initial.kept ? initial.repoId : null);
  // #383: sections whose response hasn't landed yet render nothing (no
  // rows, no "0" badge) until it does. Null when nothing is pending:
  // kept rows are showing, or every section has landed.
  const [pendingSections, setPendingSections] = useState<{
    authoring: boolean;
    requested: boolean;
    branches: boolean;
  } | null>(null);
  // Whole-load failure (every filter rejected, or the load timed out):
  // inline message + Retry.
  const [listsError, setListsError] = useState<string | null>(null);
  // Bumped on every explicit selection so the load effect re-runs even
  // when the id is unchanged: Base UI's Select calls `onValueChange` (and
  // `selectRepo` clears) even for the already-selected option, and without
  // this the effect's id-equality bail-out would leave no load in flight
  // — a permanent "Loading…" with no recovery.
  const [listsNonce, setListsNonce] = useState(0);
  // True once GET /api/repos has resolved (even demo-only).
  const [reposLoaded, setReposLoaded] = useState(false);
  // True when GET /api/repos itself failed (offline service).
  const [reposError, setReposError] = useState(false);
  const [demo, setDemo] = useState<RepoChange[]>(() => getKeptDemo()?.changes ?? []);
  // #321: stack info per PR number for the selected repo (load/Refresh only).
  // #447: kept per repo like the lists, so the markers show on first paint.
  const [stacks, setStacks] = useState<Record<number, PrStackInfo>>(
    () => (initial.repoId ? getKeptStacks(initial.repoId)?.stacks : undefined) ?? {},
  );
  const [opening, setOpening] = useState<string | null>(null);
  // #474: rows with a guide build in flight (per-row keys, so several
  // can build at once and the page never navigates away). While set,
  // the row reads "Building…" instead of its action.
  const [building, setBuilding] = useState<ReadonlySet<string>>(new Set());
  // #474/#475: the Design-brief experimental gate. Read once per mount
  // like the personas above; a failed fetch stays off (plain buttons,
  // no caret), never a broken page.
  const [designBriefOn, setDesignBriefOn] = useState(false);
  useEffect(() => {
    let cancelled = false;
    api
      .settings()
      .then((s) => {
        if (!cancelled) setDesignBriefOn(s.experimental?.designBrief === true);
      })
      .catch(() => {
        if (!cancelled) setDesignBriefOn(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  // Prior sessions (front-screen list, filtered to the selected repo
  // and to change reviews below — document reviews live on /documents).
  // #383: the last successful list is kept like the PR lists (#90) and
  // shows on first paint; the background refresh replaces it when it lands.
  const [sessions, setSessions] = useState<ReviewSummary[] | null>(() => getKeptReviews()?.reviews ?? null);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  // Issue #478: ref mirror of `deleting` for `loadSessions` (a stable
  // callback that must see the in-flight removal at response time).
  // Kept in sync by `removeSession`/`sessionRemoved` below.
  const deletingRef = useRef<string | null>(null);

  // PR by URL / number.
  const [prInput, setPrInput] = useState("");
  const [prError, setPrError] = useState<string | null>(null);
  // Clone offer for a pasted PR whose repo is not in the list (#27):
  // confirm clones, selects the repo and opens the PR; cancel keeps the
  // input as typed.
  const [prOffer, setPrOffer] = useState<{ owner: string; name: string; pr: number; input: string } | null>(null);
  const [cloningPr, setCloningPr] = useState<string | null>(null);
  // Stale-clone note from the lists (`fetchError` on RepoChangesResponse):
  // the three calls all carry it, so the first one wins and shows once.
  const [fetchNote, setFetchNote] = useState<string | null>(initial.kept?.fetchNote ?? null);
  // Kept lists (#90): when the shown rows came from storage, their fetch
  // time drives the quiet "Updated …" line. `refreshing` is true while a
  // background refresh is in flight on top of kept rows.
  const [keptFetchedAt, setKeptFetchedAt] = useState<number | null>(initial.kept?.fetchedAt ?? null);
  const [refreshing, setRefreshing] = useState(false);
  // Review-request recency filter (#95): remembered like the repo choice.
  const [recency, setRecency] = useState<RecencyWindow>(readRecency);
  // Author filter (#228): one single-select for the requested-review groups.
  const [authorFilter, setAuthorFilter] = useState<string>(readAuthor);
  // #297: the typed-login author search (fetched server-side via
  // `gh pr list --author`, not just the loaded rows). The search holds
  // the committed login once Enter is pressed.
  // #310: cursor paging — `pageCursors` holds the next-page cursors for
  // every PR search (round-tripped opaquely through `cursor`). Load more
  // appends one page per press; it never re-fetches. `loadingMore` locks
  // the button while a page is in flight (double-press guard);
  // `moreError` keeps the rows on a failed page with a Retry.
  const [pageCursors, setPageCursors] = useState<ChangesCursor>({});
  const [listsHaveMore, setListsHaveMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [authorSearch, setAuthorSearch] = useState<string | null>(null);

  // Readiness (fills in after render; never blocks).
  // #447: the last successful checks show on first paint.
  const [readiness, setReadiness] = useState<ReadinessCheck[] | null>(() => getKeptReadiness()?.checks ?? null);
  const [checking, setChecking] = useState(false);

  const loadSessions = useCallback(async () => {
    try {
      const r = await api.reviews();
      // Issue #478: hold a row whose removal is in flight (see
      // `withDeletingRowHeld`); the kept list below stays the fresh
      // server list, so storage never resurrects the deleted review.
      setSessions((prev) => withDeletingRowHeld(r.reviews, prev, deletingRef.current));
      setSessionsError(null);
      // #383: keep the last successful list like the PR lists (#90). A
      // failed refresh keeps the shown rows with the error note above them.
      try {
        setKeptReviews(r.reviews);
      } catch {
        // Storage is best effort; the rendered rows are already updated.
      }
    } catch {
      setSessionsError("Couldn't load your reviews.");
    }
  }, []);

  // Monotonic load id: a superseded selection's late responses are ignored.
  // (A late batch for the CURRENT id still applies: it is fresher than the
  // cleared state and newer than nothing else in flight.)
  // With kept lists (#90) a load is a background refresh when storage held
  // rows for the repo: the kept rows stay rendered, the fetch replaces them
  // when it lands, and a failed refresh keeps them with the error note.
  const loadSeq = useRef(0);
  const loadMoreSeq = useRef(0);
  const loadingMoreRef = useRef(false);
  const loadLists = useCallback(async (id: string) => {
    const seq = ++loadSeq.current;
    // A fresh load supersedes any in-flight Load more (its late rows are
    // dropped by the sequence check below).
    loadMoreSeq.current++;
    loadingMoreRef.current = false;
    setLoadingMore(false);
    setMoreError(null);
    setPageCursors({});
    const kept = getKeptLists(id);
    // #297/#307: capture whether this load is a typed author search.
    // A search-scoped response is never written to the kept lists —
    // neither on the current repo nor (below) on a repo this load went
    // stale for — so a return visit shows the default view, not a
    // narrowed search (a search matching nothing would otherwise keep
    // an empty requested list that reads exactly like this bug).
    const searched = authorSearch !== null;
    if (kept !== null) {
      // #447: a newly selected repo (or a remount) first-paints its kept
      // copy synchronously; the fetch below only refreshes underneath.
      // A typed search never shows kept default rows (it narrows
      // server-side instead).
      if (!searched) {
        setAuthoring(kept.authoring);
        setRequested(kept.requested);
        setBranches(kept.branches);
        setFetchNote(kept.fetchNote);
        setKeptFetchedAt(kept.fetchedAt);
      }
      const keptStacks = getKeptStacks(id);
      if (keptStacks) setStacks(keptStacks.stacks);
      setListsFor(id);
    }
    // A background refresh shows its quiet sign; a first load keeps the
    // existing "Loading…" state (no kept age to describe) and marks
    // every section pending so nothing renders until its response lands.
    if (kept !== null) {
      setRefreshing(true);
      setPendingSections(null);
    } else {
      setPendingSections({ authoring: true, requested: true, branches: true });
    }
    // Fresh loads always start from page one (no cursor): the typed
    // author search, if any, rides every PR-list call (branches are
    // git-local and ignore both).
    const opts = { limit: CHANGES_DEFAULT_LIMIT, ...(authorSearch !== null ? { author: authorSearch } : {}) };
    // #298: the same load/Refresh also checks the Reviews list's
    // statuses (one batched gh query per repo, no re-ingest). Best
    // effort and never polled — it rides this load only, and the
    // sessions reload below picks up what it stored.
    const statusRefresh = api.refreshReviewStatuses(id).catch(() => null);
    // #321: stack data rides the same load/Refresh (one paged query per repo).
    // #447: the result replaces the kept copy, on screen and in storage.
    // A failed refresh keeps the markers already shown.
    void api.repoStacks(id).then((r) => {
      if (loadSeq.current !== seq) return;
      setStacks(r.stacks);
      try {
        setKeptStacks(id, r.stacks);
      } catch {
        // Storage is best effort; the rendered markers are already updated.
      }
    }).catch(() => {
      // Best effort: a failed refresh keeps the shown markers.
    });
    // #383: the one managed-clone fetch per load, off the critical path.
    // Nothing waits on it: the fetch runs while the lists land, and only
    // once every list has settled does its outcome apply below (branches
    // re-read + the stale-clone note).
    const refreshPromise = api.refreshManagedClone(id).catch(() => null);
    const live = (): boolean => loadSeq.current === seq;
    type FilterOutcome =
      | { ok: true; changes: RepoChange[]; hasMore: boolean; cursor: string | null; fetchNote: string | null }
      | { ok: false; error: string };
    // One filter's call, raced against its own timeout so a slow filter
    // fails alone instead of holding back the others. Its rows (or its
    // error) apply the moment it lands — no all-settled wait.
    const runFilter = async (
      filter: "authoring" | "review-requested" | "recent",
      apply: (out: FilterOutcome) => void,
    ): Promise<FilterOutcome> => {
      let out: FilterOutcome;
      try {
        const res = await Promise.race([
          api.repoChanges(id, filter, opts),
          new Promise<never>((_, reject) => {
            window.setTimeout(() => reject(new Error(LISTS_CALL_TIMEOUT_MSG)), LISTS_TIMEOUT_MS);
          }),
        ]);
        out = { ok: true, changes: res.changes, hasMore: res.hasMore, cursor: res.cursor, fetchNote: res.fetchError ?? null };
      } catch (err) {
        out = { ok: false, error: friendlyError(err) };
      }
      if (live()) apply(out);
      return out;
    };
    const clearPending = (key: "authoring" | "requested" | "branches"): void => {
      setPendingSections((prev) => (prev === null ? prev : { ...prev, [key]: false }));
    };
    // The first section to land opens the block; the rest join it as they land.
    const openBlock = (): void => setListsFor(id);
    const [a, r, rec] = await Promise.all([
      runFilter("authoring", (out) => {
        if (out.ok) {
          setAuthoring(out.changes);
          setPageCursors((prev) => mergePageCursors(prev, "authoring", out.cursor));
          setListErrors((prev) => ({ ...prev, authoring: null }));
        } else {
          setListErrors((prev) => ({ ...prev, authoring: out.error }));
        }
        clearPending("authoring");
        openBlock();
      }),
      runFilter("review-requested", (out) => {
        if (out.ok) {
          setRequested(out.changes);
          setPageCursors((prev) => mergePageCursors(prev, "review-requested", out.cursor));
          setListErrors((prev) => ({ ...prev, requested: null }));
        } else {
          setListErrors((prev) => ({ ...prev, requested: out.error }));
        }
        clearPending("requested");
        openBlock();
      }),
      runFilter("recent", (out) => {
        if (out.ok) {
          // `recent` mixes branches and previous reviews; branches only
          // here (prior sessions come from GET /api/reviews, per repo).
          setBranches(out.changes.filter((c) => c.kind === "branch"));
          setListErrors((prev) => ({ ...prev, branches: null }));
        } else {
          setListErrors((prev) => ({ ...prev, branches: out.error }));
        }
        clearPending("branches");
        openBlock();
      }),
    ]);
    // Stale load (a newer selection superseded this one): refresh the old
    // repo's kept entry so a return visit shows fresh rows, but never
    // touch the current repo's state.
    if (!live()) {
      const fulfilled = [a, r, rec].filter((x) => x.ok).length;
      if (fulfilled > 0 && !searched) {
        try {
          setKeptLists(id, {
            authoring: a.ok ? a.changes : (kept?.authoring ?? []),
            requested: r.ok ? r.changes : (kept?.requested ?? []),
            branches: rec.ok ? rec.changes.filter((c) => c.kind === "branch") : (kept?.branches ?? []),
            fetchNote: [a, r, rec].flatMap((x) => (x.ok && x.fetchNote ? [x.fetchNote] : []))[0] ?? null,
          });
        } catch {
          // Best effort.
        }
      }
      return;
    }
    const fulfilled = [a, r, rec].filter((x) => x.ok).length;
    const freshAuthoring = a.ok ? a.changes : (kept?.authoring ?? []);
    const freshRequested = r.ok ? r.changes : (kept?.requested ?? []);
    const freshBranches = rec.ok ? rec.changes.filter((c) => c.kind === "branch") : (kept?.branches ?? []);
    // A managed clone that could not be refreshed reports its `fetchError`
    // (from the lists before #383, from the background refresh since):
    // show the first one, near the lists. A fresh success clears a stale
    // note; a total failure keeps the old one.
    const freshNote =
      [a, r, rec].flatMap((x) => (x.ok && x.fetchNote ? [x.fetchNote] : []))[0] ??
      (fulfilled === 0 ? (kept?.fetchNote ?? null) : null);
    // Failed filters reuse the kept rows merged above (already in state
    // from the kept entry or the landed sections): only apply the merged
    // rows for sections whose call failed, so a late success is never
    // clobbered by older kept rows.
    if (!a.ok) setAuthoring(freshAuthoring);
    if (!r.ok) setRequested(freshRequested);
    if (!rec.ok) setBranches(freshBranches);
    setFetchNote(freshNote);
    // #297: any full PR page means more PRs may exist (Load more below).
    setListsHaveMore([a, r, rec].some((x) => x.ok && x.hasMore === true));
    const rejected = [a, r, rec].filter((x): x is { ok: false; error: string } => !x.ok);
    setListsError(rejected.length === 3 ? rejected[0].error : null);
    // Keep the last successful response per repo. A total failure keeps
    // the old entry and its age, so the status line still describes what
    // is shown. #297: an author search is never kept — it narrows the
    // lists to one login, and a return visit must show the default view.
    if (fulfilled > 0 && !searched) {
      try {
        const saved = setKeptLists(id, {
          authoring: freshAuthoring,
          requested: freshRequested,
          branches: freshBranches,
          fetchNote: freshNote,
        });
        setKeptFetchedAt(saved.fetchedAt);
      } catch {
        // Storage is best effort; the rendered lists are already updated.
      }
    }
    setListsFor(id);
    setPendingSections(null);
    setRefreshing(false);
    // #383: apply the background fetch now that the lists have settled.
    // A fetched clone may have new branches: re-read the local list only
    // (the PR lists already came straight from gh) and update the
    // stale-clone note. A failed fetch shows the existing inline note;
    // the lists stay as they are, no toast.
    void refreshPromise.then((res) => {
      if (!live() || res === null || !res.fetched) return;
      if (res.fetchError) {
        setFetchNote(res.fetchError);
        return;
      }
      void api
        .repoChanges(id, "recent", { limit: CHANGES_DEFAULT_LIMIT })
        .then((recent) => {
          if (!live()) return;
          const fresh = recent.changes.filter((c) => c.kind === "branch");
          setBranches(fresh);
          setFetchNote(null);
          const entry = getKeptLists(id);
          if (entry) {
            try {
              setKeptLists(id, { ...entry, branches: fresh, fetchNote: null });
            } catch {
              // Best effort.
            }
          }
        })
        .catch(() => {
          // Best effort: the settled lists above stay rendered.
        });
    });
    // #230: the PR lists just synced stored reviews server-side (same gh
    // result, no extra calls) — reload the Reviews list so it shows the
    // fresh states. Best effort; list errors above already describe gh.
    // #298: wait for the batched status check too, so merged/closed PRs
    // (absent from the open PR lists) and new-commits tags show as well.
    void statusRefresh.then(() => {
      if (live()) void loadSessions();
    });
  }, [loadSessions, authorSearch]);

  /** Select a repo: with kept rows (#90) they render synchronously so the
      previous repo's data can never flash, and the load effect refreshes
      underneath. Without kept rows the old lists clear as before, so a
      first load behaves exactly as today. The nonce bump guarantees the
      effect fires a fresh load even when the id is unchanged. A typed
      author search (#297) never crosses repos, so it clears here. */
  const selectRepo = useCallback(
    (id: string) => {
      setAuthorSearch(null);
      setListsHaveMore(false);
      setMoreError(null);
      const keptStacks = getKeptStacks(id);
      setStacks(keptStacks?.stacks ?? {});
      const kept = getKeptLists(id);
      if (kept) {
        setAuthoring(kept.authoring);
        setRequested(kept.requested);
        setBranches(kept.branches);
        setListErrors(EMPTY_ERRORS);
        setListsError(null);
        setFetchNote(kept.fetchNote);
        setListsFor(id);
        setKeptFetchedAt(kept.fetchedAt);
        setRefreshing(true);
        // #383: kept rows render at once; nothing is pending.
        setPendingSections(null);
      } else {
        setAuthoring([]);
        setRequested([]);
        setBranches([]);
        setListErrors(EMPTY_ERRORS);
        setListsError(null);
        setFetchNote(null);
        setListsFor(null);
        setKeptFetchedAt(null);
        setRefreshing(false);
        // #383: every section is pending until its response lands.
        setPendingSections({ authoring: true, requested: true, branches: true });
      }
      setSelectedId(id);
      setListsNonce((n) => n + 1);
    },
    [],
  );

  const selectRecency = useCallback((w: RecencyWindow) => {
    setRecency(w);
    try {
      localStorage.setItem(RECENCY_KEY, w);
    } catch {
      // Ignore: the choice simply does not persist.
    }
  }, []);

  const selectAuthor = useCallback((login: string) => {
    const next = login.trim() !== "" ? login : AUTHOR_ALL;
    setAuthorFilter(next);
    // #385: every author choice runs the server search — a dropdown pick
    // narrows server-side exactly like a typed login does (dropdown and
    // typed box are one control). The paging token resets with it (a
    // cursor is only valid for the search that minted it). The
    // client-side filter (`matchesAuthor`) stays only as the
    // reload-restore fallback: a restored choice filters the default
    // rows until the next committed search replaces them.
    setAuthorSearch(next === AUTHOR_ALL ? null : next);
    setPageCursors({});
    try {
      localStorage.setItem(AUTHOR_KEY, next);
    } catch {
      // Ignore: the choice simply does not persist.
    }
  }, []);

  /**
   * #297/#385: commit a login as a server-side author search: the next
   * load fetches that author's PRs from GitHub instead of filtering the
   * loaded rows. Every choice goes through `selectAuthor`, so a typed
   * login and a dropdown pick behave the same.
   */
  const commitAuthorSearch = useCallback((login: string) => {
    selectAuthor(login);
  }, [selectAuthor]);

  /**
   * #310: Load more appends the next page of each PR list (one GraphQL
   * page per search, nothing re-fetched). A failed page keeps every
   * shown row and offers Retry on the same cursor; rows dedupe by PR
   * number, so a repeated page can never duplicate a row.
   */
  const loadMoreLists = useCallback(async () => {
    if (!selectedId || loadingMoreRef.current) return;
    const mySeq = ++loadMoreSeq.current;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    setMoreError(null);
    // Branches are git-local and uncapped: only the PR lists page.
    const cursor = encodeChangesCursor(pageCursors);
    const opts = { limit: CHANGES_DEFAULT_LIMIT, ...(authorSearch !== null ? { author: authorSearch } : {}), cursor };
    const settled = await Promise.race([
      Promise.allSettled([
        api.repoChanges(selectedId, "authoring", opts),
        api.repoChanges(selectedId, "review-requested", opts),
      ]),
      new Promise<null>((resolve) => {
        window.setTimeout(() => resolve(null), LISTS_TIMEOUT_MS);
      }),
    ]);
    // A fresh load superseded this page: drop it (its rows would be stale).
    if (loadMoreSeq.current !== mySeq) return;
    loadingMoreRef.current = false;
    setLoadingMore(false);
    if (settled === null) {
      setMoreError("it took too long — the service may be busy");
      return;
    }
    const [a, r] = settled;
    if (a.status === "rejected" || r.status === "rejected") {
      const reason = (a.status === "rejected" ? a : (r as PromiseRejectedResult)).reason;
      setMoreError(friendlyError(reason));
      return;
    }
    setAuthoring((prev) => appendChanges(prev, a.value.changes));
    setRequested((prev) => appendChanges(prev, r.value.changes));
    // #447: the appended page joins the kept default view (fetch time
    // untouched), so a reload first-paints every loaded page, not just
    // the first. A typed search never touches the kept lists (#307).
    if (authorSearch === null) {
      try {
        appendKeptPage(selectedId, a.value.changes, r.value.changes);
      } catch {
        // Storage is best effort; the rendered rows are already updated.
      }
    }
    setPageCursors((prev) =>
      mergePageCursors(mergePageCursors(prev, "authoring", a.value.cursor), "review-requested", r.value.cursor),
    );
    setListsHaveMore(a.value.hasMore || r.value.hasMore);
    // Same #230 sync as a fresh load (the pages just landed server-side).
    void loadSessions();
  }, [selectedId, pageCursors, authorSearch, loadSessions]);

  /** Clear both list filters (#228's way back clears the pair) and the
      typed author search (#297). */
  const showAllLists = useCallback(() => {
    selectRecency("all");
    setAuthorSearch(null);
    selectAuthor(AUTHOR_ALL);
  }, [selectRecency, selectAuthor]);

  const retryLists = useCallback(() => {
    if (!selectedId) return;
    // Retry keeps the shown rows (kept or fresh) and refreshes underneath;
    // a first load with nothing shown behaves as before.
    setListsError(null);
    if (getKeptLists(selectedId)) setRefreshing(true);
    void loadLists(selectedId);
  }, [selectedId, loadLists]);

  useEffect(() => {
    let cancelled = false;
    api
      .repos()
      .then((r) => {
        if (cancelled) return;
        setRepos(r.repos);
        setReposLoaded(true);
        setReposError(false);
        // #447: the last successful repos list shows on first paint; a
        // failed refresh keeps it with the note below.
        try {
          setKeptRepos(r.repos);
        } catch {
          // Storage is best effort; the rendered list is already updated.
        }
        // Kept lists (#90) must not outlive their repo: drop entries for
        // repos no longer listed (removed repo, changed login's list).
        try {
          pruneKeptLists(r.repos.map((x) => x.id));
        } catch {
          // Best effort.
        }
        // A changed login must not keep showing the previous user's PRs:
        // the viewer login rides alongside the kept lists, and a mismatch
        // clears them (the background refresh replaces them right away).
        api
          .viewer()
          .then((v) => {
            if (cancelled) return;
            try {
              const prev = getKeptViewer();
              if (prev !== null && v.login !== prev) clearAllKeptLists();
              if (v.login !== prev) setKeptViewer(v.login);
            } catch {
              // Best effort.
            }
          })
          .catch(() => {
            // Viewer unknown (offline/gh down): keep what is stored.
          });
        setSelectedId((prev) => {
          if (prev && prev !== "demo" && r.repos.some((x) => x.id === prev)) return prev;
          // Never auto-select the demo pseudo-repo: the lists below only
          // make sense for a real checkout.
          return r.repos.find((x) => x.id !== "demo")?.id ?? null;
        });
      })
      .catch(() => {
        if (cancelled) return;
        setReposLoaded(true);
        setReposError(true);
        // Offline service: repos stay empty; sessions below still render.
      });
    // Demo entry (repo-less `demo` change): no tokens, same pipeline path.
    // It renders as a row inside the Reviews list (see below).
    // #447: the last successful entry shows on first paint.
    api
      .repoChanges("demo")
      .then((r) => {
        if (cancelled) return;
        const changes = r.changes.filter((c) => c.kind === "demo");
        setDemo(changes);
        try {
          setKeptDemo(changes);
        } catch {
          // Storage is best effort; the rendered entry is already updated.
        }
      })
      .catch(() => {
        // Demo unavailable: the kept entry (if any) stays shown.
      });
    void loadSessions();
    // Readiness fills in after first paint (never blocks page load).
    // #447: the last successful checks show on first paint; a failed
    // refresh keeps them.
    api
      .readiness()
      .then((r) => {
        if (cancelled) return;
        setReadiness(r.checks);
        try {
          setKeptReadiness(r.checks);
        } catch {
          // Storage is best effort; the rendered callouts are already updated.
        }
      })
      .catch(() => {
        // Readiness unknown (offline/gh down): keep what is shown.
      });
    return () => {
      cancelled = true;
    };
  }, [loadSessions]);

  // Issue #463: live job counts for every row. The job queue publishes
  // per-review counts on the global channel on every counts change; a
  // live row patches in place and never reloads for a start. A terminal
  // transition (0 · 0) re-fetches the list once so the guide lands its
  // exact end state ("ready" or "Guide didn't finish"); a (re)connect
  // re-fetches too, so the drop window leaves no lag. No polling.
  // Other event types never reach this channel (per-review events ride
  // their review), but the type guard stays so a misrouted frame can
  // never touch the rows.
  useEffect(() => {
    let cancelled = false;
    const disconnect = connectEvents({
      reviewId: "global",
      onEvent: (event) => {
        if (cancelled || event.type !== "job-counts") return;
        const { reviewId, running, queued } = event;
        if (running + queued > 0) {
          setSessions((rows) =>
            rows === null
              ? rows
              : rows.map((r) =>
                  r.id === reviewId
                    ? { ...r, jobs: { running, queued }, guideStatus: "running" as const }
                    : r,
                ),
          );
        } else {
          void loadSessions();
        }
      },
      onStatus: (connected) => {
        if (connected && !cancelled) void loadSessions();
      },
    });
    return () => {
      cancelled = true;
      disconnect();
    };
  }, [loadSessions]);

  useEffect(() => {
    try {
      if (selectedId) localStorage.setItem(REPO_KEY, selectedId);
    } catch {
      // Ignore.
    }
    if (!selectedId) return;
    void loadLists(selectedId);
  }, [selectedId, listsNonce, loadLists]);

  const openReview = useCallback(
    async (key: string, body: CreateReviewRequest) => {
      setOpening(key);
      try {
        const snap = await api.createReview(body);
        await loadSessions();
        navigate(`/review/${snap.review.id}`);
      } catch (err) {
        toast(`Couldn't open the review: ${friendlyError(err)}`);
      } finally {
        setOpening(null);
      }
    },
    [navigate, loadSessions],
  );

  /**
   * #149: open a PR/branch row — a row that already has a review opens it
   * directly (no new review, no repeated agent work); otherwise the review
   * is created (the service reuses a ready review there too).
   */
  const openChange = useCallback(
    (c: RepoChange, i: number, body: CreateReviewRequest) => {
      if (c.reviewId) {
        navigate(`/review/${c.reviewId}`);
        return;
      }
      void openReview(changeKey(c, i), body);
    },
    [navigate, openReview],
  );

  // #321: open another stack member's review (starting one if needed).
  const openStackPr = useCallback(
    (prNumber: number, title: string) => {
      if (!selectedId) return;
      void openReview(`stack-${prNumber}`, { repoId: selectedId, pr: prNumber, title });
    },
    [openReview, selectedId],
  );

  /**
   * #474: wait for one review's ingest to leave loading (bounded).
   * The start page otherwise never refetches on ingest completion (it
   * follows job events), so callers refresh once more after this.
   * Transient list-fetch errors never end the wait early.
   */
  const awaitReviewSettled = useCallback(async (id: string): Promise<void> => {
    const deadline = Date.now() + 120_000;
    for (;;) {
      let settled = false;
      try {
        const list = await api.reviews();
        const found = list.reviews.find((r) => r.id === id);
        settled = !found || found.ingestStatus !== "loading";
      } catch {
        // Keep waiting through transient failures.
      }
      if (settled || Date.now() > deadline) return;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }, []);

  /**
   * #474: build a guide for a PR row without navigating away. The
   * create call is exactly the one opening the PR would make (same
   * ingest path, default Guide persona, automatic pipeline start); the
   * page stays put and refreshes its lists so the row swaps to its
   * review tag once the review exists. Per-row keys keep several builds
   * independent; the job queue's per-provider concurrency still applies.
   * The start page otherwise never refetches on ingest completion (it
   * follows job events), so the build waits for the new review to
   * settle (bounded) and refreshes once more — without this the row
   * would read Building… forever.
   */
  const buildGuide = useCallback(
    (c: RepoChange, i: number) => {
      if (!selectedId || c.kind !== "pr" || c.reviewId) return;
      const key = changeKey(c, i);
      if (building.has(key)) return;
      setBuilding((prev) => new Set(prev).add(key));
      const done = (): void => {
        setBuilding((prev) => {
          if (!prev.has(key)) return prev;
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      };
      void (async () => {
        try {
          const snap = await api.createReview({
            repoId: selectedId,
            pr: c.prNumber,
            branch: c.branch,
            title: c.title,
            ...(c.author ? { author: c.author } : {}),
          });
          const id = snap.review.id;
          await loadSessions();
          // Surface the new review id so the row swaps Building… for
          // its tag (the service marks pressed rows, loading ones too).
          await loadLists(selectedId);
          // Wait for the ingest to settle, then land the final state.
          await awaitReviewSettled(id);
          await loadSessions();
          await loadLists(selectedId);
        } catch (err) {
          toast(`Couldn't start the guide: ${friendlyError(err)}`);
        } finally {
          done();
        }
      })();
    },
    [selectedId, building, loadSessions, loadLists, awaitReviewSettled],
  );

  // #346: removing a review is the shared inline confirm. The work
  // (the DELETE) runs on ✓; the row disappears in `doneRemove` after
  // the pill's "✓ Confirmed" flash. A rejection stays inline in the
  // pill (retry or cancel), so no toast here. `sessionRemoved` below
  // applies the result after the flash.
  const removeSession = useCallback(async (id: string) => {
    deletingRef.current = id;
    setDeleting(id);
    try {
      await api.deleteReview(id);
      // Issue #450: the review is gone server-side — its kept snapshot
      // must not paint on a reopened URL.
      void clearKeptSnapshot(id);
    } catch (err) {
      deletingRef.current = null;
      setDeleting(null);
      throw err;
    }
  }, []);

  const sessionRemoved = useCallback((id: string) => {
    // Clear the hold before filtering, in the same task: a refresh
    // landing afterwards applies the fresh (row-less) list as-is.
    deletingRef.current = null;
    setSessions((prev) => (prev ? prev.filter((s) => s.id !== id) : prev));
    setConfirmDelete(null);
    setDeleting(null);
  }, []);

  // #352: failed rows offer Retry next to Remove. It re-runs the failed
  // ingest (#92), then reloads the list so the row reads loading. A
  // rejection toasts — the row keeps showing the error line.
  // #474: the row flips to loading optimistically, so the Reviews row
  // reads Opening… (and the PR row Building…) for the whole retry —
  // without this the client only reloads after the retry resolves and
  // a slow retry never shows its working state.
  const retrySession = useCallback(
    async (id: string) => {
      setSessions((prev) =>
        prev ? prev.map((s) => (s.id === id ? { ...s, ingestStatus: "loading", ingestStep: "fetching" } : s)) : prev,
      );
      try {
        await api.retryReview(id);
        await awaitReviewSettled(id);
      } catch (err) {
        toast(`Couldn't retry the review: ${friendlyError(err)}`);
      } finally {
        await loadSessions();
      }
    },
    [loadSessions, awaitReviewSettled],
  );

  const recheck = useCallback(async () => {
    setChecking(true);
    try {
      const r = await api.readiness(true);
      setReadiness(r.checks);
      try {
        setKeptReadiness(r.checks);
      } catch {
        // Storage is best effort; the rendered callouts are already updated.
      }
    } catch (err) {
      toast(`Couldn't re-check: ${friendlyError(err)}`);
    } finally {
      setChecking(false);
    }
  }, []);

  const openPrInput = useCallback(() => {
    const parsed = parsePrInput(prInput, repos, selectedId);
    if ("error" in parsed) {
      setPrError(parsed.error);
      setPrOffer(null);
      return;
    }
    if ("offer" in parsed) {
      setPrError(null);
      setPrOffer({ ...parsed.offer, input: prInput });
      return;
    }
    setPrError(null);
    setPrOffer(null);
    // A pasted URL for a different known repo opens that repo's PR and
    // switches the selector to it.
    if (parsed.repoId !== selectedId) selectRepo(parsed.repoId);
    void openReview(`pr-${parsed.pr}`, { repoId: parsed.repoId, pr: parsed.pr });
  }, [prInput, repos, selectedId, openReview, selectRepo]);

  const cloneAndOpenPr = useCallback(async () => {
    if (!prOffer || cloningPr) return;
    const label = `${prOffer.owner}/${prOffer.name}`;
    setCloningPr(label);
    setPrError(null);
    try {
      const added = await api.addRepo({ url: prOffer.input });
      // Find the clone in the returned list (the service answers the full
      // list, not the row): prefer the managed match, fall back to any
      // owner/name match.
      const lower = (s: string) => s.toLowerCase();
      const match = (r: Repo) => lower(r.owner) === lower(prOffer.owner) && lower(r.name) === lower(prOffer.name);
      const repo =
        added.repos.find((r) => r.id !== "demo" && r.managed === true && match(r)) ??
        added.repos.find((r) => r.id !== "demo" && match(r));
      if (!repo) throw new Error("it was cloned but is missing from your repos — reload the page");
      setRepos(added.repos);
      selectRepo(repo.id);
      try {
        localStorage.setItem(REPO_KEY, repo.id);
      } catch {
        // Ignore: selection still applies for this page load.
      }
      setPrOffer(null);
      void openReview(`pr-${added.prNumber ?? prOffer.pr}`, {
        repoId: repo.id,
        pr: added.prNumber ?? prOffer.pr,
      });
    } catch (err) {
      setPrError(`Couldn't clone ${label}: ${friendlyError(err)}`);
    } finally {
      setCloningPr(null);
    }
  }, [prOffer, cloningPr, openReview, selectRepo]);

  // "Open a PR by URL or number", shared by every branch below that can
  // open one: the selected repo's lists, the no-selection hint, and the
  // no-repos state (a fresh install pastes a PR URL here and Unvibe clones
  // it — the main case for the clone offer). Bare numbers still need a
  // selected repo; PR URLs and `owner/name#N` offer to clone when unknown.
  const renderPrOpener = (): React.JSX.Element => (
    <>
      <div className="divider">Open a PR by URL or number</div>
      <div className="frow" style={{ display: "flex", gap: 6, flexWrap: "nowrap", marginBottom: 8, width: "100%" }}>
        <input
          type="text"
          aria-label="Open a PR by URL or number"
          placeholder="PR number or GitHub PR URL"
          value={prInput}
          onChange={(e) => {
            setPrInput(e.target.value);
            setPrError(null);
            setPrOffer(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") openPrInput();
          }}
          className="ui-input"
          style={{ flex: "1 1 auto", minWidth: 0, maxWidth: "none" }}
        />
        <Button variant="primary" type="button" onClick={openPrInput} disabled={opening !== null || cloningPr !== null}>
          Open PR
        </Button>
      </div>
      {prError ? (
        <p className="hint" role="alert">
          {prError}
        </p>
      ) : null}
      {prOffer && !cloningPr ? (
          <div
            className="ci"
            data-testid="pr-clone-offer"
            // #281: opaque box above the watermark (see the readiness callout).
            style={{ background: "var(--surface)" }}
          >
          <div style={{ minWidth: 0 }}>
            <span className="hint">
              {prOffer.owner}/{prOffer.name} isn&apos;t in your repos. Clone it and open #
              {prOffer.pr}?
            </span>
          </div>
          <div className="frow" style={{ gap: 4, alignItems: "center" }}>
            <Button variant="primary" type="button" onClick={() => void cloneAndOpenPr()}>
              Clone and open #{prOffer.pr}
            </Button>
            <Button variant="secondary" type="button" onClick={() => setPrOffer(null)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
      {cloningPr ? (
        <p className="hint" data-testid="pr-cloning">
          Cloning {cloningPr}…
        </p>
      ) : null}
    </>
  );

  // The demo pseudo-repo is never selectable; detected checkouts group
  // separately so they read as auto-found rather than remembered.
  const remembered = repos.filter((r) => !r.detected && r.id !== "demo");
  const detected = repos.filter((r) => r.detected && r.id !== "demo");
  const realRepos = repos.filter((r) => r.id !== "demo");
  const selected = realRepos.find((r) => r.id === selectedId) ?? null;
  // Issue #475: the real confirm-screen entry. The caret renders only
  // when the flag is on AND a handler is present (with the flag off
  // the slot is not reserved). Rows belong to the selected repo, whose
  // id the rows themselves do not carry — close over it here.
  const onBuildBrief =
    onBuildDesignBrief && selected ? (c: RepoChange) => onBuildDesignBrief(selected.id, c) : undefined;
  const problems = (readiness ?? []).filter((c) => c.status !== "ok");
  const ghProblem = problems.find((c) => c.id === "gh");
  const mainProblem = problems.find((c) => c.id === "agent:main");
  const allReady = readiness !== null && problems.length === 0;

  // Reviews for the selected repo only (`ReviewSummary.repoId` comes from
  // the service's review row, so this stays correct for remembered and
  // detected repos alike). Demo sessions (`repoId: "demo") never match a
  // real selection; they render as the demo row instead (no duplicates).
  // Document reviews (`kind: "document"`) live on the documents screen,
  // never here. Sessions whose repo is neither demo nor known (a checkout
  // that went away, or repos failing to load) render in their own group
  // below so they stay openable and removable.
  // #228 leaves Reviews unfiltered (owner decision): only the
  // requested-review groups below read the author filter.
  const changeSessions = (sessions ?? []).filter((s) => s.kind !== "document" && s.kind !== "web");
  const visibleSessions = changeSessions.filter((s) => s.repoId === selectedId);
  const demoSessions = (sessions ?? []).filter((s) => s.repoId === "demo");
  const showDemoEntry = demoSessions.length === 0 && demo.length > 0;
  const knownIds = new Set(repos.map((r) => r.id));
  const orphanSessions = reposLoaded
    ? changeSessions.filter((s) => s.repoId !== "demo" && !knownIds.has(s.repoId))
    : [];
  // Quiet kept-lists sign (#90, #148): how old the shown rows are, plus a
  // refresh marker while the background fetch is in flight. Short plain
  // sentence case. It rides the refresh icon's tooltip, so no text line
  // ever appears or shifts the layout.
  const keptStatus =
    listsFor !== null && listsFor === selectedId ? keptStatusText(keptFetchedAt, refreshing) : null;

  // Review requests, split (#95): asked of you by name vs only of a team
  // you belong to (a PR asking both reads once, as direct). The service
  // returns every PR list newest-first; the recency window only hides
  // rows. #131 extends the window (and the newest-first order) to "Your
  // PRs" and to Recent branches (by last commit date); Reviews stays
  // unfiltered, ordered by recent activity.
  // reviewScopeOf maps "other" to direct, so the direct group must
  // exclude it explicitly (it has its own group below).
  const directRequested = requested.filter((c) => reviewScopeOf(c) === "direct" && c.reviewScope !== "other");
  const teamRequested = requested.filter((c) => reviewScopeOf(c) === "team");
  // #385: the typed author's open PRs that request no review from you
  // (scope "other"): shown under "Not requested of you" during an
  // author search only — the default view never receives them.
  const otherRequested = requested.filter((c) => c.reviewScope === "other");
  const windowMs = RECENCY_WINDOWS.find((w) => w.value === recency)?.ms ?? null;
  const windowEmptyNote = RECENCY_WINDOWS.find((w) => w.value === recency)?.emptyNote ?? "";
  const branchesEmptyNote = RECENCY_WINDOWS.find((w) => w.value === recency)?.branchesNote ?? "";
  // #228: author options (with counts) from the requested-review
  // groups only — the only lists the filter reads. Computed from the
  // unfiltered groups, so the options stay stable while either filter
  // is active. Sorted by login. #297: a committed typed login rides as
  // an extra option so the select keeps showing it (the server already
  // narrowed the rows to it).
  const authorOptions = (() => {
    const counts = authorCounts(requested);
    const logins = [...counts.keys()].sort((a, b) => a.localeCompare(b));
    if (authorSearch !== null && !counts.has(authorSearch)) logins.push(authorSearch);
    logins.sort((a, b) => a.localeCompare(b));
    return [
      { value: AUTHOR_ALL, label: "All" },
      ...logins.map((login) => ({
        value: login,
        label: login === authorSearch && !counts.has(login) ? login : `${login} (${counts.get(login)})`,
      })),
    ];
  })();
  // When a picked author is gone from the lists (repo switch, refresh),
  // fall back to All rather than filtering everything out silently.
  const effectiveAuthor =
    authorFilter !== AUTHOR_ALL && !authorOptions.some((o) => o.value === authorFilter) ? AUTHOR_ALL : authorFilter;
  const visibleDirect = directRequested
    .filter((c) => matchesAuthor(c.author, effectiveAuthor))
    .filter((c) => inRecencyWindow(c, windowMs));
  const visibleTeam = teamRequested
    .filter((c) => matchesAuthor(c.author, effectiveAuthor))
    .filter((c) => inRecencyWindow(c, windowMs));
  const visibleOther = otherRequested
    .filter((c) => matchesAuthor(c.author, effectiveAuthor))
    .filter((c) => inRecencyWindow(c, windowMs));
  const visibleAuthoring = [...authoring]
    .sort(byUpdatedDesc)
    .filter((c) => inRecencyWindow(c, windowMs));
  const visibleBranches = [...branches]
    .sort(byUpdatedDesc)
    .filter((c) => inRecencyWindow(c, windowMs));
  // #228: empty notes when the author filter (not recency, not genuinely
  // empty) hides every row; the way back clears both filters.
  const authorEmptyNote = (noun: string): string | null =>
    effectiveAuthor !== AUTHOR_ALL ? `No ${noun} by ${effectiveAuthor}.` : null;

  return (
    <div className="app start">
      <Toast />
      <Tooltip />
      <ScreenTopBar showBadge />
      {/* Brain/disco-ball beside the start screen's content (issue #281,
          variant A Watermark): #275's faint, tilted, off-centre, fixed
          watermark. Static and pointer-transparent; the top bar and the
          content below sit above it. */}
      <div className="start-watermark" aria-hidden="true">
        <img src={`${import.meta.env.BASE_URL}disco-ball.svg`} alt="" />
      </div>
      <main className="col" style={{ padding: 24 }}>
        <div className="doc" style={{ maxWidth: 760 }}>
          {realRepos.length > 0 && selectedId ? (
            // #274: the repo picker is the left-aligned page heading.
            <div style={{ display: "flex", justifyContent: "flex-start", marginBottom: 4 }}>
              <span style={{ maxWidth: "100%" }}>
                <Select
                  aria-label="Repo"
                  value={selectedId}
                  title={selected?.localPath ?? ""}
                  className="repo-title-select"
                  onValueChange={selectRepo}
                  options={[
                    ...(remembered.length > 0
                      ? [{ label: "Repos", options: remembered.map((r) => ({ value: r.id, label: `${r.owner}/${r.name}${r.managed ? " (cloned)" : ""}` })) }]
                      : []),
                    ...(detected.length > 0
                      ? [{ label: "Found on this machine", options: detected.map((r) => ({ value: r.id, label: `${r.owner}/${r.name}` })) }]
                      : []),
                  ]}
                />
              </span>
            </div>
          ) : null}
          {/* Readiness callouts: one compact row per problem, each linking
              to the relevant Settings section. Nothing when all is well
              (apart from the quiet ready line at the bottom of the page). */}
          {problems.length > 0 ? (
            <div aria-label="Environment problems" style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 8 }}>
              {problems.map((c) => (
                <div
                  key={c.id}
                  className="ci"
                  data-testid={`readiness-callout-${c.id}`}
                  // #281: opaque box above the watermark (the ball must
                  // never show inside a card or notice box).
                  style={{ border: "1px solid var(--line)", alignItems: "center", background: "var(--surface)" }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13 }}>
                      <b>{c.label}:</b> {c.summary}
                    </div>
                    {c.fix ? <div className="hint">{c.fix}</div> : null}
                  </div>
                  <div className="frow" style={{ gap: 6 }}>
                    <Link className="tbtn" to={`/settings?tab=${(c.settingsAnchor ?? "#environment").replace(/^#/, "")}`}>
                      Settings
                    </Link>
                    <Link className="tbtn" to="/doctor">
                      Doctor
                    </Link>
                    <Button variant="quiet" size="sm" type="button" onClick={() => void recheck()} disabled={checking}>
                      {checking ? "Checking…" : "Re-check"}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          {/* Reviews for the selected repo, then the demo row. */}
          <h1 className="divider">Reviews</h1>
          {mainProblem ? (
            <p className="hint" data-testid="newreview-agent-hint">
              The main model isn&apos;t ready ({mainProblem.summary}), so the guide may not be written. You can
              still open the diff and comment.
            </p>
          ) : null}
          {sessions === null ? (
            sessionsError ? (
              <p className="hint" role="alert">
                {sessionsError}
              </p>
            ) : (
              <p className="hint">Loading reviews…</p>
            )
          ) : (
            <div aria-label="Reviews" style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              {/* #383: a failed background refresh keeps the kept rows with the note above them. */}
              {sessionsError ? (
                <p className="hint" role="alert">
                  {sessionsError}
                </p>
              ) : null}
              {visibleSessions.map((s) => (
                <SessionRow
                  key={s.id}
                  s={s}
                  opening={opening}
                  deleting={deleting}
                  confirmDelete={confirmDelete}
                  setConfirmDelete={setConfirmDelete}
                  removeSession={removeSession}
                  sessionRemoved={sessionRemoved}
                  retrySession={retrySession}
                  onOpen={() => navigate(`/review/${s.id}`)}
                  stackInfo={s.prNumber !== undefined ? stacks[s.prNumber] : undefined}
                  onOpenStackPr={openStackPr}
                  personas={personas}
                />
              ))}
              {demoSessions.map((s) => (
                <SessionRow
                  key={s.id}
                  s={s}
                  opening={opening}
                  deleting={deleting}
                  confirmDelete={confirmDelete}
                  setConfirmDelete={setConfirmDelete}
                  removeSession={removeSession}
                  sessionRemoved={sessionRemoved}
                  retrySession={retrySession}
                  onOpen={() => navigate(`/review/${s.id}`)}
                  personas={personas}
                />
              ))}
              {visibleSessions.length === 0 && demoSessions.length === 0 && orphanSessions.length === 0 ? (
                <p className="hint" data-testid="sessions-empty">
                  {reposLoaded && realRepos.length === 0 ? (
                    <>
                      No reviews yet. <Link to="/settings?tab=repositories">Add a repo in Settings</Link>{" "}
                      to open your first review — or try the demo below.
                    </>
                  ) : (
                    <>
                      No reviews for {selected ? `${selected.owner}/${selected.name}` : "this repo"}{" "}
                      yet. Open a PR or branch below to start one.
                    </>
                  )}
                </p>
              ) : null}
              {showDemoEntry
                ? demo.map((c, i) => (
                    <div key={changeKey(c, i)} className="ci" data-testid="demo-entry">
                      <button
                        className="cj"
                        type="button"
                        disabled={opening !== null}
                        onClick={() => void openReview(changeKey(c, i), { repoId: "demo" })}
                      >
                        <span className="cw">Demo · no agent needed</span>
                        <span className="cx2">{c.title}</span>
                        {/* #352: opening reads under the title, never on the right. */}
                        {opening === changeKey(c, i) ? (
                          <span className="hint" role="status">
                            Opening… <ProcessingDots />
                          </span>
                        ) : null}
                      </button>
                    </div>
                  ))
                : null}
              {orphanSessions.length > 0 ? (
                <div data-testid="orphan-sessions">
                  <p className="hint" data-testid="orphan-sessions-label">
                    These reviews are for repos that are no longer in your list. You can still open or
                    remove them.
                  </p>
                  {orphanSessions.map((s) => (
                    <SessionRow
                      key={s.id}
                      s={s}
                      opening={opening}
                      deleting={deleting}
                      confirmDelete={confirmDelete}
                      setConfirmDelete={setConfirmDelete}
                      removeSession={removeSession}
                      sessionRemoved={sessionRemoved}
                      retrySession={retrySession}
                      onOpen={() => navigate(`/review/${s.id}`)}
                      personas={personas}
                    />
                  ))}
                </div>
              ) : null}
            </div>
          )}

          {/* PRs and branches for the selected repo. The PR input never
              waits on the lists; the lists track loading / loaded / failed
              per selection below it. Document reviews live on the
              documents screen (the top-bar icon). */}
          {/* #447: the kept repos list renders before the fetch settles,
              so the selector and everything below show on first paint.
              A failed refresh keeps it with the note below. */}
          {realRepos.length === 0 ? (
            reposLoaded ? (
              <div data-testid="no-repos">
                <div className="divider">Repos</div>
                {reposError ? (
                  <p className="hint" role="alert">
                    Couldn&apos;t load the repo list. Check the service is running, then reload the
                       page — or <Link to="/settings?tab=repositories">manage repos in Settings</Link>.
                  </p>
                ) : (
                  <>
                    <p className="hint">
                      No repos yet. Paste a PR URL below and Unvibe will clone the repo and open
                       it — or <Link to="/settings?tab=repositories">add one in Settings</Link> to
                      browse its PRs and branches.
                    </p>
                    {renderPrOpener()}
                  </>
                )}
              </div>
            ) : null
          ) : !selectedId ? (
            <>
              <p className="hint">Pick a repo above to browse its PRs and branches, or open a PR below.</p>
              {renderPrOpener()}
            </>
          ) : (
            <>
              {reposError ? (
                <p className="hint" role="alert" data-testid="repos-error">
                  Couldn&apos;t refresh the repo list — showing the last known repos.
                </p>
              ) : null}
              {renderPrOpener()}
              {ghProblem ? (
                <p className="hint" data-testid="newreview-gh-hint">
                  Listing PRs needs gh ({ghProblem.summary}). You can still open a local branch below.
                </p>
              ) : null}

              {listsFor !== selectedId ? (
                <p className="hint" data-testid="repo-lists-loading">
                  Loading {selected ? `${selected.owner}/${selected.name}` : "repo"}…
                </p>
              ) : listsError && keptFetchedAt === null ? (
                <p className="hint" role="alert" data-testid="lists-error">
                  Couldn&apos;t load PRs and branches for {selected ? `${selected.owner}/${selected.name}` : "this repo"}: {listsError}{" "}
                  <Button variant="quiet" size="sm" type="button" onClick={retryLists}>
                    Retry
                  </Button>
                </p>
              ) : (
                <Card as="section" variant="plain" className="prblock" aria-label="PRs and branches" data-testid="pr-block">
                  <div className="prblock-head">
                    <h2 className="prblock-title">PRs and branches</h2>
                    <div className="prblock-tools">
                      {/* Manual refresh (#148): the same load the Retry
                          button below triggers. The last-fetch time rides
                          the tooltip; the icon spins while fetching. */}
                      <button
                        className="ib"
                        type="button"
                        onClick={retryLists}
                        title={keptStatus ?? "Refresh lists"}
                        aria-label="Refresh lists"
                        data-testid="lists-refresh"
                      >
                        <span className={refreshing ? "spin" : undefined} aria-hidden="true">
                          <Icon name="refresh" />
                        </span>
                      </button>
                      {/* Recency filter (#95, #131, #148): one compact
                          control for everything in this block — "Your
                          PRs", both review groups and Recent branches (by
                          last commit date). Reviews above stays
                          unfiltered. The author control (#228, #385) lives
                          with the "Waiting on your review" section below:
                          it fetches that author's PRs for those groups
                          (plus "Not requested of you" while searching). */}
                      <span style={{ width: 150, flex: "none" }}>
                        <Select
                          aria-label="Updated within"
                          value={recency}
                          onValueChange={(v) => {
                            if (isRecencyWindow(v)) selectRecency(v);
                          }}
                          options={RECENCY_WINDOWS.map((w) => ({ value: w.value, label: w.label }))}
                        />
                      </span>
                    </div>
                  </div>
                  {listsError ? (
                    <p className="hint" role="alert" data-testid="lists-error">
                      Couldn&apos;t load PRs and branches for {selected ? `${selected.owner}/${selected.name}` : "this repo"}: {listsError}{" "}
                      <Button variant="quiet" size="sm" type="button" onClick={retryLists}>
                        Retry
                      </Button>
                    </p>
                  ) : null}
                  {fetchNote ? (
                    <p className="hint" data-testid="fetch-note">
                      {fetchNote}
                    </p>
                  ) : null}
                  {/* #383: a section whose response hasn't landed renders
                      nothing until it does — the slowest never holds back
                      the others. */}
                  {pendingSections?.authoring ? null : (
                  <ChangeSection
                    title="Your PRs"
                    changes={visibleAuthoring}
                    error={listErrors.authoring}
                    errorTestId="changes-error-authoring"
                    opening={opening}
                    building={building}
                    sessions={sessions}
                    designBriefOn={designBriefOn}
                    onBuildBrief={onBuildBrief}
                    onBuild={buildGuide}
                    emptyTestId="authoring-empty"
                    filteredNote={
                      authoring.length > 0 && visibleAuthoring.length === 0 ? windowEmptyNote : null
                    }
                    onShowAll={() => selectRecency("all")}
                    owner={selected?.owner ?? null}
                    name={selected?.name ?? null}
                    stacks={stacks}
                    onOpenStackPr={openStackPr}
                    onOpen={(c, i) =>
                      openChange(c, i, {
                        repoId: selectedId,
                        pr: c.prNumber,
                        branch: c.branch,
                        title: c.title,
                        ...(c.author ? { author: c.author } : {}),
                      })
                    }
                  />
                  )}
                  {pendingSections?.requested ? null : (
                  <>
                  {/* Waiting on your review (#228): the heading carries
                      the author filter on its line, right-aligned — the
                      same heading-row pattern as "PRs and branches" above
                      (same control height, same right edge as the rows).
                      The filter reads and filters only these two groups
                      ("Your PRs", branches and Reviews stay unfiltered).
                      Authors with counts come from the two groups; the
                      choice persists like the time filter. */}
                  <div className="prblock-head" style={{ marginTop: 14 }}>
                    <h2 className="prblock-title prblock-title-group">Waiting on your review</h2>
                    <div className="prblock-tools">
                      {/* #297 follow-up: one combobox in the select's place,
                          at the select's size and style — the select and the
                          typed box are a single control now. */}
                      <span style={{ width: 170, flex: "none" }}>
                        <AuthorCombobox
                          value={effectiveAuthor}
                          options={authorOptions}
                          onPick={selectAuthor}
                          onSearch={commitAuthorSearch}
                        />
                      </span>
                    </div>
                  </div>
                  {listErrors.requested ? (
                    <p className="hint" role="alert" data-testid="changes-error-requested">
                      {listErrors.requested}
                    </p>
                  ) : null}
                  <div className="subhead">
                    Requested of you
                    {visibleDirect.length === 0 && directRequested.length === 0 && !listErrors.requested ? (
                      <span className="cnt">0</span>
                    ) : null}
                  </div>
                  {visibleDirect.length === 0 ? (
                    directRequested.length === 0 ? null : (
                      <p className="hint subempty" data-testid="requested-direct-empty">
                        {authorEmptyNote("PRs") ?? windowEmptyNote}{" "}
                        <Button variant="quiet" size="sm" type="button" onClick={showAllLists}>
                          Show all
                        </Button>
                      </p>
                    )
                  ) : (
                    visibleDirect.map((c, i) => (
                      <ChangeRow
                        key={changeKey(c, i)}
                        c={c}
                        i={i}
                        opening={opening}
                        building={building.has(changeKey(c, i))}
                        session={c.reviewId ? sessions?.find((s) => s.id === c.reviewId) : undefined}
                        designBriefOn={designBriefOn}
                        onBuildBrief={onBuildBrief}
                        onBuild={buildGuide}
                        owner={selected?.owner ?? null}
                        name={selected?.name ?? null}
                        stackInfo={c.prNumber !== undefined ? stacks[c.prNumber] : undefined}
                        onOpenStackPr={openStackPr}
                        onOpen={(row, j) =>
                          openChange(row, j, {
                            repoId: selectedId,
                            pr: row.prNumber,
                            branch: row.branch,
                            title: row.title,
                            ...(row.author ? { author: row.author } : {}),
                          })
                        }
                      />
                    ))
                  )}
                  <div className="subhead">
                    Requested of your team
                    {visibleTeam.length === 0 && teamRequested.length === 0 && !listErrors.requested ? (
                      <span className="cnt">0</span>
                    ) : null}
                  </div>
                  {visibleTeam.length === 0 ? (
                    teamRequested.length === 0 ? null : (
                      <p className="hint subempty" data-testid="requested-team-empty">
                        {authorEmptyNote("PRs") ?? windowEmptyNote}{" "}
                        <Button variant="quiet" size="sm" type="button" onClick={showAllLists}>
                          Show all
                        </Button>
                      </p>
                    )
                  ) : (
                    visibleTeam.map((c, i) => (
                      <ChangeRow
                        key={changeKey(c, i)}
                        c={c}
                        i={i}
                        opening={opening}
                        building={building.has(changeKey(c, i))}
                        session={c.reviewId ? sessions?.find((s) => s.id === c.reviewId) : undefined}
                        designBriefOn={designBriefOn}
                        onBuildBrief={onBuildBrief}
                        onBuild={buildGuide}
                        owner={selected?.owner ?? null}
                        name={selected?.name ?? null}
                        stackInfo={c.prNumber !== undefined ? stacks[c.prNumber] : undefined}
                        onOpenStackPr={openStackPr}
                        onOpen={(row, j) =>
                          openChange(row, j, {
                            repoId: selectedId,
                            pr: row.prNumber,
                            branch: row.branch,
                            title: row.title,
                            ...(row.author ? { author: row.author } : {}),
                          })
                        }
                      />
                    ))
                  )}
                  {/* #385: the typed author's other open PRs — only
                      during an author search, after the two requested
                      groups. Mirrors the team block above. */}
                  {authorSearch !== null ? (
                    <>
                      <div className="subhead">
                        Not requested of you
                        {visibleOther.length === 0 && otherRequested.length === 0 && !listErrors.requested ? (
                          <span className="cnt">0</span>
                        ) : null}
                      </div>
                      {visibleOther.length === 0 ? (
                        otherRequested.length === 0 ? null : (
                          <p className="hint subempty" data-testid="requested-other-empty">
                            {authorEmptyNote("PRs") ?? windowEmptyNote}{" "}
                            <Button variant="quiet" size="sm" type="button" onClick={showAllLists}>
                              Show all
                            </Button>
                          </p>
                        )
                      ) : (
                        visibleOther.map((c, i) => (
                          <ChangeRow
                            key={changeKey(c, i)}
                            c={c}
                            i={i}
                            opening={opening}
                            building={building.has(changeKey(c, i))}
                            session={c.reviewId ? sessions?.find((s) => s.id === c.reviewId) : undefined}
                            designBriefOn={designBriefOn}
                            onBuildBrief={onBuildBrief}
                            onBuild={buildGuide}
                            owner={selected?.owner ?? null}
                            name={selected?.name ?? null}
                            stackInfo={c.prNumber !== undefined ? stacks[c.prNumber] : undefined}
                            onOpenStackPr={openStackPr}
                            onOpen={(row, j) =>
                              openChange(row, j, {
                                repoId: selectedId,
                                pr: row.prNumber,
                                branch: row.branch,
                                title: row.title,
                                ...(row.author ? { author: row.author } : {}),
                              })
                            }
                          />
                        ))
                      )}
                    </>
                  ) : null}
                  {/* #297: a committed typed login that matches no loaded
                      rows: the server already narrowed the groups to it, so
                      all three stay empty and this names it (with the way
                      back). #385: the text names what was searched — every
                      open PR by the author, not just requested ones. */}
                  {authorSearch !== null &&
                  visibleDirect.length === 0 &&
                  visibleTeam.length === 0 &&
                  visibleOther.length === 0 &&
                  !listErrors.requested ? (
                    <p className="hint subempty" data-testid="requested-author-search-empty">
                      No open PRs by {authorSearch}.{" "}
                      <Button variant="quiet" size="sm" type="button" onClick={showAllLists}>
                        Show all
                      </Button>
                    </p>
                  ) : null}
                  {/* #310: one more page per press, never a re-fetch. A
                      failed page keeps the rows and offers Retry on the
                      same cursor; the button locks while a page is in
                      flight so presses can't stack. */}
                  {listsHaveMore ? (
                    <div
                      style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 4, marginTop: 8, marginBottom: 8 }}
                    >
                      {moreError ? (
                        <p className="hint" role="alert" data-testid="lists-more-error">
                          {moreError}
                        </p>
                      ) : null}
                      <Button
                        variant="secondary"
                        type="button"
                        data-testid="lists-load-more"
                        disabled={refreshing || loadingMore}
                        onClick={loadMoreLists}
                      >
                        {refreshing || loadingMore ? "Loading…" : moreError ? "Retry" : "Load more PRs"}
                      </Button>
                    </div>
                  ) : null}
                  </>
                  )}
                  {pendingSections?.branches ? null : (
                  <ChangeSection
                    title="Recent branches"
                    changes={visibleBranches}
                    error={listErrors.branches}
                    errorTestId="changes-error-branches"
                    opening={opening}
                    building={building}
                    sessions={sessions}
                    designBriefOn={designBriefOn}
                    onBuildBrief={onBuildBrief}
                    onBuild={buildGuide}
                    emptyTestId="branches-empty"
                    filteredNote={branches.length > 0 && visibleBranches.length === 0 ? branchesEmptyNote : null}
                    onShowAll={() => selectRecency("all")}
                    owner={selected?.owner ?? null}
                    name={selected?.name ?? null}
                    onOpen={(c, i) => openChange(c, i, { repoId: selectedId, branch: c.branch })}
                  />
                  )}
                </Card>
              )}
            </>
          )}
          {allReady ? (
            <p className="hint" data-testid="readiness-ready" style={{ marginTop: 24 }}>
              Ready
            </p>
          ) : null}
        </div>
      </main>
    </div>
  );
}

export function SessionRow({
  s,
  opening,
  deleting,
  confirmDelete,
  setConfirmDelete,
  removeSession,
  sessionRemoved,
  retrySession,
  onOpen,
  stackInfo,
  onOpenStackPr,
  personas,
}: {
  s: ReviewSummary;
  opening: string | null;
  deleting: string | null;
  confirmDelete: string | null;
  setConfirmDelete: (id: string | null) => void;
  /** The DELETE itself; rejects on failure (stays inline in the pill). */
  removeSession: (id: string) => Promise<void>;
  /** Applies the result after the pill's "✓ Confirmed" flash. */
  sessionRemoved: (id: string) => void;
  /** Re-run a failed ingest, then reload; toasts on failure. Optional:
      rows without it (documents) never offer Retry. */
  retrySession?: (id: string) => Promise<void>;
  onOpen: () => void;
  stackInfo?: PrStackInfo;
  onOpenStackPr?: (prNumber: number, title: string, branch: string) => void;
  /**
   * Issue #468: personas for the alternate-review emoji (looked up by
   * the row's guide persona id). Absent while loading (or when the
   * caller has none): alternate rows show no mark until it arrives.
   */
  personas?: Persona[] | null;
}): React.JSX.Element {
  // #94: where the review names a GitHub PR, the number links to the PR
  // page (new tab). Branch-only reviews and the demo get no link. The
  // title button (and the row around it) still opens the review.
  const prUrl =
    s.prNumber !== undefined && s.repoId !== "demo"
      ? githubPrUrl(s.repoOwner, s.repoName, s.prNumber)
      : null;
  const canOpen = opening === null && deleting === null;
  const faded = s.prState === "merged" || s.prState === "closed";
  // Issue #468: an alternate review shows only its persona's emoji in
  // the row (full name in the hover title and accessible name); the
  // default review shows nothing. A stored persona absent from loaded
  // settings was deleted after its review was written: the row stays,
  // marked with the 👻 ghost. Null personas (still loading, or the
  // fetch failed) show no mark at all.
  const altPersona =
    s.guidePersonaId !== GUIDE_PERSONA_ID
      ? (personas ?? []).find((p) => p.id === s.guidePersonaId) ?? null
      : null;
  const ghost =
    s.guidePersonaId !== GUIDE_PERSONA_ID && personas !== null && altPersona === null;
  const altMark = altPersona
    ? { emoji: altPersona.emoji, label: `by ${altPersona.name}` }
    : ghost
      ? { emoji: "\u{1F47B}", label: "by a deleted persona" }
      : null;
  // #352: failed rows offer Retry next to Remove (same hover/focus
  // reveal); it re-runs the failed ingest, then the row reads loading.
  const [retrying, setRetrying] = useState(false);
  // Issue #475: a brief row shows the brief tag and the title only — no
  // meta line, no covers line, no hunks progress (briefs pin heads and
  // never refresh). Loading/failed briefs still name their phase.
  if (s.kind === "brief") {
    return (
      <div key={s.id} className="ci" data-testid={`session-${s.id}`}>
        <div className="cj" onClick={canOpen ? onOpen : undefined}>
          <button
            className="cj-open"
            type="button"
            disabled={!canOpen}
            onClick={(e) => {
              e.stopPropagation();
              onOpen();
            }}
            title={`${s.title} (brief)`}
          >
            <span className="cx2">{s.title}</span>
          </button>
          {s.ingestStatus !== "ready" ? (
            <span className="hint" role="status" data-testid="row-progress">
              {s.ingestStatus === "loading" ? (
                <>
                  Opening · {ingestStepLabel(s.ingestStep)} <ProcessingDots />
                </>
              ) : (
                <>{s.ingestError ? `Couldn't build this brief: ${s.ingestError}` : "Couldn't build this brief"}</>
              )}
            </span>
          ) : null}
        </div>
        <div className="frow" style={{ gap: 4, alignItems: "center" }}>
          <span className="prtag">brief</span>
          {s.ingestStatus === "failed" && retrySession ? (
            <span className="uic-idlehold" data-testid="row-retry">
              <Button
                variant="secondary"
                size="sm"
                type="button"
                disabled={retrying || deleting !== null}
                title={`Retry building ${s.title}`}
                onClick={() => {
                  setRetrying(true);
                  void retrySession(s.id).finally(() => setRetrying(false));
                }}
              >
                {retrying ? "Retrying…" : "Retry"}
              </Button>
            </span>
          ) : null}
          <InlineConfirm
            action="Remove"
            confirmAction="remove review"
            runningLabel="Removing…"
            danger
            disabled={deleting !== null}
            open={confirmDelete === s.id}
            onOpenChange={(v) => setConfirmDelete(v ? s.id : null)}
            onConfirm={() => removeSession(s.id)}
            onDone={() => sessionRemoved(s.id)}
            formatError={friendlyError}
            idleAriaLabel="Remove this review"
            title="Remove this brief"
          />
        </div>
      </div>
    );
  }
  return (
    <div key={s.id} className="ci" data-testid={`session-${s.id}`} style={faded ? { opacity: 0.55 } : undefined}>
      <div className="cj" onClick={canOpen ? onOpen : undefined}>
        <span className="cw">
          {s.repoOwner}/{s.repoName} ·{" "}
          {prUrl !== null && s.prNumber !== undefined ? (
            <a
              href={prUrl}
              target="_blank"
              rel="noreferrer"
              onClick={(e) => e.stopPropagation()}
              aria-label={`Open PR #${s.prNumber} on GitHub`}
            >
              #{s.prNumber}
            </a>
          ) : s.prNumber !== undefined ? (
            `#${s.prNumber}`
          ) : (
            s.branch
          )}
          {s.currentVersion > 1 ? ` · v${s.currentVersion}` : ""}
          {altMark ? (
            <>
              {" · "}
              <span
                role="img"
                aria-label={altMark.label}
                title={altMark.label}
                style={{ fontSize: 13 }}
              >
                {altMark.emoji}
              </span>
            </>
          ) : null}
          {" · "}
          {timeAgo(s.lastOpened)}
        </span>
        <button
          className="cj-open"
          type="button"
          disabled={!canOpen}
          onClick={(e) => {
            // #464: the button sits inside the row's `.cj` (which also
            // opens on click) — without stopping the bubble one click
            // calls onOpen twice and pushes the review entry twice, so
            // the first Back pops to the same URL and shows nothing.
            e.stopPropagation();
            onOpen();
          }}
          title={`${s.title} (${s.branch})`}
        >
          {s.kind === "document" ? (
            <span className="cx2" style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <Icon name="doc" />
              <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {s.title}
              </span>
            </span>
          ) : (
            <span className="cx2">{s.title}</span>
          )}
        </button>
        {/* #352: one place for the row's progress through every phase —
            the line under the title names the phase (opening, ingesting,
            building, failed, done) in the same muted style. The right side
            keeps only status icons and hover/focus actions, never a phase
            pill, so the row never reflows between phases. */}
        <span className="hint" role="status" data-testid="row-progress">
          {s.ingestStatus === "loading" ? (
            <>
              Opening · {ingestStepLabel(s.ingestStep)} <ProcessingDots />
            </>
          ) : s.ingestStatus === "failed" ? (
            <>{s.ingestError ? `Couldn't open this review: ${s.ingestError}` : "Couldn't open this review"}</>
          ) : s.ingestStatus === "empty" ? (
            <>{s.ingestError ?? "No changes to review: the diff is empty."}</>
          ) : (
            <>
              {/* #274: the count sits at the row's left edge with a thin
                  progress bar beside it (empty track at 0, filling in
                  proportion). */}
              <span className="pw">
                {s.reviewedHunks}/{s.totalHunks} hunks reviewed
                <span className="bar" aria-hidden="true">
                  <i
                    style={{
                      width: `${s.totalHunks > 0 ? Math.round((s.reviewedHunks / s.totalHunks) * 100) : 0}%`,
                    }}
                  />
                </span>
              </span>
              {s.pendingComments > 0 ? ` · ${s.pendingComments} in Outbox` : ""}
              {/* #463: the live chip replaces the processing dots for
                  running guides — the same `jcount` component as the
                  review bar, fed by the same job-queue counts. Nothing
                  renders at 0 · 0. */}
              {s.jobs.running + s.jobs.queued > 0 ? (
                <>
                  {" "}
                  <Jcount reviewId={s.id} counts={s.jobs} />
                </>
              ) : s.guideStatus === "error" ? (
                <>
                  {" · "}
                  <span className="err">Guide didn&apos;t finish</span>
                </>
              ) : null}
              {s.stale ? " · new commits" : ""}
            </>
          )}
        </span>
      </div>
      {/* #474: the PR badges sit AFTER Remove/Retry, at the row's right
          edge with the other rows' right-side content — before, they
          floated mid-row left of the hover-hidden (but layout-width)
          Remove slot. The remove confirm pill is right-anchored to
          the Remove slot and expands left, so it never covers them. */}
      <div className="frow" style={{ gap: 4, alignItems: "center" }}>
        {s.ingestStatus === "failed" && retrySession ? (
          <span className="uic-idlehold" data-testid="row-retry">
            <Button
              variant="secondary"
              size="sm"
              type="button"
              disabled={retrying || deleting !== null}
              title={`Retry opening ${s.title}`}
              onClick={() => {
                setRetrying(true);
                void retrySession(s.id).finally(() => setRetrying(false));
              }}
            >
              {retrying ? "Retrying…" : "Retry"}
            </Button>
          </span>
        ) : null}
        {/* #346: the Remove button expands in place into the shared
            inline confirm (no popover), so the row never reflows. */}
        <InlineConfirm
          action="Remove"
          confirmAction="remove review"
          runningLabel="Removing…"
          danger
          disabled={deleting !== null}
          open={confirmDelete === s.id}
          onOpenChange={(v) => setConfirmDelete(v ? s.id : null)}
          onConfirm={() => removeSession(s.id)}
          onDone={() => sessionRemoved(s.id)}
          formatError={friendlyError}
          idleAriaLabel="Remove this review"
          title="Remove this review"
        />
        <PrBadges prState={s.prState} reviewDecision={s.reviewDecision} />
        {stackInfo && s.prNumber !== undefined && onOpenStackPr ? (
          <StackBadge info={stackInfo} currentNumber={s.prNumber} onOpenPr={onOpenStackPr} />
        ) : null}
      </div>
    </div>
  );
}

/**
 * Head line for a start-page change row (#91): PR rows show `#N · branch`
 * when the branch is known and just `#N` when it is not (`gh search prs`
 * has no head-branch field, so `branch` is unset for these rows) — never
 * `#N · undefined` and never a dangling separator.
 */
export function changeHead(c: RepoChange): string {
  if (c.kind === "pr") {
    const num = c.prNumber !== undefined ? `#${c.prNumber}` : "PR";
    return c.branch ? `${num} · ${c.branch}` : num;
  }
  return c.branch ?? c.title;
}

/**
 * One PR/branch list row (#95, #100, #94): the head line carries the PR
 * number and branch, author, relative update time and diff size — each
 * omitted when unknown — above the title that opens the review. Where
 * the row names a GitHub PR, the number is a link to the PR page (new
 * tab); the title button (and the row around it) opens the review, so
 * the link never triggers the row and both stay keyboard-reachable.
 */
/**
 * #474 caret menu: the app's `.fmenu` (like the #466 Submit and #468
 * Re-do menus) in a fixed portal under the caret, flipping above when
 * there is no room below. One item ("Build design brief"); picking it
 * calls the row through and closes.
 */
function CaretMenu({
  btnRef,
  onPick,
  onClose,
}: {
  btnRef: React.RefObject<HTMLButtonElement | null>;
  onPick: () => void;
  onClose: () => void;
}): React.JSX.Element | null {
  const menuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const onDown = (e: PointerEvent): void => {
      const t = e.target as Node | null;
      if (t && !btnRef.current?.contains(t) && !menuRef.current?.contains(t)) onClose();
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [btnRef, onClose]);
  const rect = btnRef.current?.getBoundingClientRect();
  const width = 220;
  const estH = 60;
  const below = (rect?.bottom ?? 0) + 4;
  const top = below + estH > window.innerHeight - 8 ? Math.max(8, (rect?.top ?? 0) - 4 - estH) : below;
  const left = rect ? Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8)) : 8;
  return createPortal(
    <div className="fmenu caret-menu" role="menu" aria-label="Build options" ref={menuRef} style={{ position: "fixed", top, left, width, boxSizing: "border-box" }}>
      <button type="button" role="menuitem" onClick={onPick}>
        <span className="lbl">Build design brief</span>
      </button>
    </div>,
    document.body,
  );
}

function ChangeRow({
  c,
  i,
  opening,
  building,
  session,
  designBriefOn,
  onBuildBrief,
  onBuild,
  onOpen,
  owner,
  name,
  stackInfo,
  onOpenStackPr,
}: {
  c: RepoChange;
  i: number;
  opening: string | null;
  /** #474: this row has a guide build in flight (stays, reads Building…). */
  building: boolean;
  /** #474: the review this row already has, if it is in the list. */
  session?: ReviewSummary;
  /** #474/#475: the Design-brief experimental gate. */
  designBriefOn: boolean;
  /** Issue #475: open the brief confirm screen for this row's PR. */
  onBuildBrief?: (c: RepoChange) => void;
  /** #474: start a guide for this row without navigating away. */
  onBuild: (c: RepoChange, i: number) => void;
  onOpen: (c: RepoChange, i: number) => void;
  owner: string | null;
  name: string | null;
  stackInfo?: PrStackInfo;
  onOpenStackPr?: (prNumber: number, title: string, branch: string) => void;
}): React.JSX.Element {
  const hasSize = typeof c.additions === "number" || typeof c.deletions === "number";
  const prLabel = c.kind === "pr" ? (c.prNumber !== undefined ? `#${c.prNumber}` : "PR") : null;
  const prUrl = prLabel !== null && owner !== null && name !== null ? changePrUrl(c, owner, name) : null;
  const open = opening === null ? (): void => onOpen(c, i) : undefined;
  const [menuOpen, setMenuOpen] = useState(false);
  const caretRef = useRef<HTMLButtonElement | null>(null);
  // #474: a linked review that is still ingesting (or a retry in flight)
  // reads Building… on the PR row, like a build just started there.
  const buildingThis = building || session?.ingestStatus === "loading";
  const showCaret = designBriefOn && onBuildBrief !== undefined;
  // #474: with the Design brief flag on, ONE tight bordered split
  // button — the Build guide half builds, the chevron half (24px,
  // hairline divider) opens the caret menu; both halves are real
  // buttons and stay keyboard-focusable. Flag off (or no brief
  // handler): the same bordered button alone, same height/border/
  // surface/font. Reviewed/building rows carry the chevron separately
  // in the reserved `.slot-caret` below.
  const buildMain = showCaret ? (
    <span className="uic-idlehold">
      <span className="splitbtn">
        <Button variant="secondary" size="sm" className="splitbtn-main" type="button" onClick={() => onBuild(c, i)} disabled={building}>
          Build guide
        </Button>
        <Button
          ref={caretRef}
          variant="secondary"
          size="sm"
          className="splitbtn-caret"
          type="button"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-label="More build options"
          title="More build options"
          onClick={() => setMenuOpen((v) => !v)}
        >
          <Icon name="down" />
        </Button>
      </span>
    </span>
  ) : (
    <span className="uic-idlehold">
      <Button variant="secondary" size="sm" type="button" onClick={() => onBuild(c, i)} disabled={building}>
        Build guide
      </Button>
    </span>
  );
  return (
    <div className="ci" data-testid={`change-${c.kind}-${c.prNumber ?? c.branch ?? i}`}>
      {/* #274: branch rows show the name once (the title); the date sits right. */}
      <div className={c.kind === "branch" ? "cj cj-branch" : "cj"} onClick={open}>
        <span className="cw">
          {c.kind === "branch" ? (
            // #274: the title below already shows the branch name, so the
            // meta keeps only author, date and size (the date sits right).
            <>
              {c.author ?? ""}
              {typeof c.updatedAt === "number" ? `${c.author ? " · " : ""}${timeAgo(c.updatedAt)}` : ""}
              {hasSize ? (
                <>
                  {c.author || typeof c.updatedAt === "number" ? " · " : ""}
                  {/* #224: the shared diff stat; the file count is not shown. */}
                  <DiffStat added={c.additions} removed={c.deletions} />
                </>
              ) : null}
            </>
          ) : (
            <>
              {prLabel !== null ? (
                <>
                  {prUrl !== null ? (
                    <a
                      href={prUrl}
                      target="_blank"
                      rel="noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      aria-label={`Open PR ${prLabel} on GitHub`}
                    >
                      {prLabel}
                    </a>
                  ) : (
                    prLabel
                  )}
                  {c.branch ? ` · ${c.branch}` : ""}
                </>
              ) : (
                (c.branch ?? c.title)
              )}
              {c.author ? ` · ${c.author}` : ""}
              {c.kind === "pr" && typeof c.updatedAt === "number" ? ` · ${timeAgo(c.updatedAt)}` : ""}
              {hasSize ? (
                <>
                  {" · "}
                  {/* #224: the shared diff stat; the file count is not shown. */}
                  <DiffStat added={c.additions} removed={c.deletions} />
                </>
              ) : null}
            </>
          )}
        </span>
        <button
          className="cj-open"
          type="button"
          disabled={opening !== null}
          onClick={(e) => {
            // #464: the button sits inside the row's `.cj` (which also
            // opens on click) — without stopping the bubble one click
            // calls onOpen twice and pushes the review entry twice.
            e.stopPropagation();
            onOpen(c, i);
          }}
        >
          <span className="cx2">{c.title}</span>
        </button>
        {/* #352: the opening state reads under the title like every other
            phase — never as a right-side pill — so the title never moves. */}
        {opening === changeKey(c, i) ? (
          <span className="hint" role="status" data-testid="change-progress">
            Opening… <ProcessingDots />
          </span>
        ) : null}
      </div>
      {/* #474: PR rows always carry the action cell
          ([stack badge][PR badges][main][caret slot]) so tags, buttons
          and carets line up across rows. Branch rows are out of scope
          and keep the legacy cell. The review tag and Building… are
          always visible; only the Build guide button (plain or split)
          and the standalone caret hide until hover or focus (always
          visible on touch). */}
      {c.kind === "pr" ? (
        <div className="frow action-cell" style={{ gap: 4, alignItems: "center" }}>
          <span className="slot-badge">
            {stackInfo && c.prNumber !== undefined && onOpenStackPr ? (
              <StackBadge info={stackInfo} currentNumber={c.prNumber} onOpenPr={onOpenStackPr} />
            ) : null}
          </span>
          {/* The stack badge and the PR state/decision icons sit LEFT of
              the main action, each collapsing when empty, so neither
              can overflow onto it. The main slot holds ONLY the main
              action; every row's rightmost control (split/plain
              button, or the reserved chevron slot below) ends flush
              at the cell's shared right edge. */}
          <span className="slot-prbadges">
            <PrBadges prState={c.prState} reviewDecision={c.reviewDecision} />
          </span>
          <span className="slot-main">
            {buildingThis ? (
              <span className="hint">Building…</span>
            ) : c.reviewId ? (
              <span className="prtag">review</span>
            ) : (
              buildMain
            )}
          </span>
          {/* Reviewed/building rows (the split button carries its own
              chevron half on unreviewed rows): the compact 24px
              bordered chevron, its slot reserved whenever the flag is
              on so the tag/Building… never jumps on hover. */}
          {designBriefOn && (buildingThis || c.reviewId) ? (
            <span className="slot-caret">
              {showCaret ? (
                <span className="uic-idlehold">
                  <Button
                    ref={caretRef}
                    variant="secondary"
                    size="sm"
                    className="caretbtn"
                    type="button"
                    aria-haspopup="menu"
                    aria-expanded={menuOpen}
                    aria-label="More build options"
                    title="More build options"
                    onClick={() => setMenuOpen((v) => !v)}
                  >
                    <Icon name="down" />
                  </Button>
                </span>
              ) : null}
            </span>
          ) : null}
        </div>
      ) : c.reviewId || c.prState || c.reviewDecision || stackInfo ? (
        <div className="frow" style={{ gap: 4, alignItems: "center" }}>
          <PrBadges prState={c.prState} reviewDecision={c.reviewDecision} />
          {stackInfo && c.prNumber !== undefined && onOpenStackPr ? (
            <StackBadge info={stackInfo} currentNumber={c.prNumber} onOpenPr={onOpenStackPr} />
          ) : null}
          {c.reviewId ? <span className="prtag">review</span> : null}
        </div>
      ) : null}
      {menuOpen && showCaret && onBuildBrief ? (
        <CaretMenu
          btnRef={caretRef}
          onPick={() => {
            setMenuOpen(false);
            onBuildBrief(c);
          }}
          onClose={() => setMenuOpen(false)}
        />
      ) : null}
    </div>
  );
}

function ChangeSection({
  title,
  changes,
  error,
  errorTestId,
  opening,
  building,
  sessions,
  designBriefOn,
  onBuildBrief,
  onBuild,
  emptyTestId,
  filteredNote,
  onShowAll,
  onOpen,
  owner,
  name,
  stacks,
  onOpenStackPr,
}: {
  title: string;
  changes: RepoChange[];
  /** A failed filter shows its error; with kept rows (#90) the kept rows
      stay rendered underneath instead of emptying the section. */
  error: string | null;
  errorTestId: string;
  opening: string | null;
  /** #474: per-row guide-build keys currently in flight. */
  building: ReadonlySet<string>;
  /** #474: loaded reviews, to spot a row whose review is still opening. */
  sessions: ReviewSummary[] | null;
  /** #474/#475: the Design-brief experimental gate. */
  designBriefOn: boolean;
  /** Issue #475: open the brief confirm screen for this row's PR. */
  onBuildBrief?: (c: RepoChange) => void;
  /** #474: start a guide for a row without navigating away. */
  onBuild: (c: RepoChange, i: number) => void;
  /** #131: test id for the empty state (authoring and branches need one). */
  emptyTestId?: string;
  /** #131: when the recency window hides every row, this note replaces the
      generic empty text, with a way back to All. Null means genuinely empty. */
  filteredNote?: string | null;
  onShowAll?: (() => void) | null;
  onOpen: (c: RepoChange, i: number) => void;
  owner: string | null;
  name: string | null;
  stacks?: Record<number, PrStackInfo>;
  onOpenStackPr?: (prNumber: number, title: string, branch: string) => void;
}): React.JSX.Element {
  // #274 compact empty states: the heading carries a 0 count badge instead
  // of a full empty line. Filter notes (with their Show-all way back) stay.
  const genuinelyEmpty = changes.length === 0 && !error && !filteredNote;
  return (
    <>
      <div className="divider">
        {title}
        {genuinelyEmpty ? <span className="cnt">0</span> : null}
      </div>
      {error ? (
        <p className="hint" role="alert" data-testid={errorTestId}>
          {error}
        </p>
      ) : null}
      {changes.length === 0 && !error ? (
        filteredNote ? (
          <p className="hint subempty" data-testid={emptyTestId}>
            {filteredNote}{" "}
            <Button variant="quiet" size="sm" type="button" onClick={onShowAll ?? undefined}>
              Show all
            </Button>
          </p>
        ) : null
      ) : (
        changes.map((c, i) => (
          <ChangeRow key={changeKey(c, i)} c={c} i={i} opening={opening} building={building.has(changeKey(c, i))} session={c.reviewId ? sessions?.find((s) => s.id === c.reviewId) : undefined} designBriefOn={designBriefOn} onBuildBrief={onBuildBrief} onBuild={onBuild} onOpen={onOpen} owner={owner} name={name} stackInfo={c.prNumber !== undefined ? stacks?.[c.prNumber] : undefined} onOpenStackPr={onOpenStackPr} />
        ))
      )}
    </>
  );
}
