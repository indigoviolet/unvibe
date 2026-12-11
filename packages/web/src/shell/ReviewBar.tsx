/**
 * Review bar (issue #141): the only bar on a review, carrying everything
 * review-specific. Full width above both panes; stays in place when the
 * panes scroll.
 *
 * - Left: a home control back to the start page (first in focus order),
 *   then the review identity (`owner/name#N`, linking to GitHub for PR
 *   reviews, #94, new tab, #244: boxed with the shared Button styling
 *   like the Comments button; #245: the PR status icon sits INSIDE the
 *   link box after owner/repo#N, #234: none when open) — #254: document
 *   reviews show a document icon plus the document's short name (its
 *   `DocumentContent.title`; no filename is stored) with an ellipsis and
 *   the full name on hover — the stack badge (#321) sits INSIDE the PR
 *   link right after the PR number — and the Refresh
 *   button next to the link (#241: same handler/check as the diff
 *   toolbar owned, tooltip "Pull new commits from GitHub" (#420), hidden for document reviews which
 *   never had it), the Explain menu next to it (#421: icon-only
 *   history button, tooltip "Explain changes since…", opening the
 *   shared `.fmenu` portal timeline menu; hidden wherever Pull hides,
 *   and with nothing pickable),
 *   and Debug as an icon button (hidden until the review finishes
 *   opening, issue #92), Re-do guide as an icon button (#345, moved
 *   from the Debug page; hidden for the demo and for failed/empty
 *   opens, disabled while the review is still opening), then
 *   Collapse/Expand threads as an icon button
 *   (#326, moved from the guide header; hidden when there are no
 *   threads). #235: no PR title here (it lives as the guide
 *   heading), no open-externally button (the GitHub link opens the PR),
 *   no preview/full-access badges (front page only). No Settings gear:
 *   Settings is reached from the start page. #245: every control is one
 *   height (the theme's small control height) and centred on one line.
 * - Middle: the `[ Guide | Source ]` pane selector. Each segment toggles
 *   its pane (issue #83); `#toggleRight` stays on the Source segment.
 * - Right: Comments and Submit side by side, Submit as the primary button,
 *   plus the live job count (running · queued, issue #98) once the review
 *   is open and at least one job is live — a link to the Debug jobs list.
 */
import { useEffect, useRef } from "react";
import { Link } from "react-router";
import { GUIDE_PERSONA_ID, ingestStatusOf, isBriefReview, isDocumentReview, jobCounts } from "@unvibe/shared";
import { Jcount } from "./Jcount.js";
import { inlinePendingThreads } from "../comments/threads.js";
import { Icon } from "../components/Icon.js";
import { api } from "../api/client.js";
import { useReview } from "../state/store.js";
import { useRefresh } from "../versions/useRefresh.js";
import { PrBadges } from "../ui/index.js";
import { StackBadge } from "../start/StackBadge.js";
import type { PrStackInfo } from "@unvibe/shared";
import { useNavigate } from "react-router";
import { useState } from "react";
import { ExplainMenu } from "./ExplainMenu.js";
import { RedoGuideButton } from "./RedoGuideButton.js";
import { GuideCopyButton } from "../guide/GuideCopyButton.js";
import { usePersonas } from "./usePersonas.js";
import { useReviewIdentity } from "./reviewIdentity.js";
import { STATIC_DEMO } from "../demo.js";

export function ReviewBar({
  reviewId,
  guideOpen,
  sourceOpen,
  onToggleGuide,
  onToggleSource,
  onOpenSubmit,
}: {
  reviewId: string;
  guideOpen: boolean;
  sourceOpen: boolean;
  onToggleGuide: () => void;
  onToggleSource: () => void;
  onOpenSubmit: () => void;
}): React.JSX.Element {
  const { short, prUrl, prState, reviewDecision } = useReviewIdentity(reviewId);
  const navigate = useNavigate();
  const [stackInfo, setStackInfo] = useState<PrStackInfo | null>(null);
  // #92: the Debug page needs a finished open (its reads refuse earlier
  // states), so the icon waits until the review is ready. One snapshot
  // subscription (never behind a short-circuit) so the hook order is
  // stable across the loading → ready transition.
  const collapseAll = useReview((s) => s.collapseAll);
  const setCollapseAll = useReview((s) => s.setCollapseAll);
  const snapshot = useReview((s) => s.snapshot);
  // Issue #468: an alternate review shows only its persona's emoji
  // after the PR link (full name in the hover title and accessible
  // name); the default review shows nothing. A stored persona absent
  // from loaded settings was deleted after its review was written:
  // the bar keeps its row, marked with the 👻 ghost.
  const personas = usePersonas();
  const altPersona =
    snapshot && !isDocumentReview(snapshot) && snapshot.review.guidePersonaId !== GUIDE_PERSONA_ID
      ? (personas ?? []).find((p) => p.id === snapshot.review.guidePersonaId) ?? null
      : null;
  const ghost =
    snapshot !== null &&
    !isDocumentReview(snapshot) &&
    snapshot.review.guidePersonaId !== GUIDE_PERSONA_ID &&
    personas !== null &&
    altPersona === null;
  const altMark = altPersona
    ? { emoji: altPersona.emoji, label: `by ${altPersona.name}` }
    : ghost
      ? { emoji: "\u{1F47B}", label: "by a deleted persona" }
      : null;
  const ingestReady =
    (snapshot?.ingest.status ?? "ready") === "ready" && (snapshot?.version?.n ?? 0) >= 1;
  // #98: live job count for this review (running · queued). The open
  // itself is not a job (ingest state, never a snapshot job), so the count
  // waits for the finished open like the Debug icon. Nothing renders when
  // idle, so no space is reserved; last in the right corner so appearing
  // never shifts the title or the buttons. Plain link text (no live
  // region) so screen readers are not spammed on every change.
  const counts = jobCounts(snapshot?.jobs ?? []);
  const showJobs = ingestReady && counts.running + counts.queued > 0;
  // Issue #466: the review bar's only review action is the fixed-width
  // Submit link (icon + pending-inline count, no words). Fixed width so
  // the Guide|Source segment never shifts when the count appears or
  // disappears. Hidden on document reviews, which have no PR to submit.
  const submitCount = inlinePendingThreads(snapshot).length;
  // #241: Refresh lives here now (moved from the diff toolbar). Same
  // handler/check/banner as before; hidden for document reviews, which
  // never had it. Tooltip says it pulls new commits from GitHub (#420).
  const { refreshing, doRefresh } = useRefresh(reviewId);
  const isDocument = snapshot ? isDocumentReview(snapshot) : false;
  // Issue #475: a brief shows the multi-PR identity (title, pill,
  // N PRs · M repos) instead of a PR link, and never pulls, explains
  // changes, re-does or submits — the set stays pinned.
  const brief = snapshot && isBriefReview(snapshot) ? snapshot.brief : null;
  const briefRepoCount = brief ? new Set(brief.prs.map((p) => `${p.owner}/${p.name}`)).size : 0;
  // Refresh on open: a cheap fetch-and-compare, no agent time (PRD §8).
  // A no-op for reviews with no git source (demo) or document reviews.
  // Check-only: new commits are picked up into the snapshot (never
  // auto-applied, no jobs start); PR state and decision update silently
  // through the snapshot WS patch (#230). The history menu's dot reads
  // the new commits off the snapshot. No polling. The guard keeps
  // StrictMode/remounts to one call per review open.
  const sourceRepoId = snapshot?.review.repoId;
  const stackRepoId = snapshot?.review.repoId;
  const stackPrNumber = snapshot?.review.prNumber;
  // #321: stack badge in the header — same per-repo data, fetched on open.
  useEffect(() => {
    if (!stackRepoId || stackRepoId === "demo" || stackPrNumber === undefined) return;
    let cancelled = false;
    api.repoStacks(stackRepoId).then((r) => { if (!cancelled) setStackInfo(r.stacks[stackPrNumber] ?? null); }).catch(() => {});
    return () => { cancelled = true; };
  }, [stackRepoId, stackPrNumber]);
  const autoRefreshKey = useRef<string | null>(null);
  useEffect(() => {
    if (!sourceRepoId || sourceRepoId === "demo") return;
    if (snapshot && (isDocumentReview(snapshot) || isBriefReview(snapshot))) return;
    // Issue #449: the check waits until the open finishes. Firing while
    // loading 409s ("the review is still opening") and used to toast
    // the generic failure on every open — without ever actually checking.
    // The key is only claimed on a ready snapshot, so a fresh open
    // checks exactly once, when the ingest has landed.
    if (!snapshot || ingestStatusOf(snapshot) !== "ready") return;
    const key = `${reviewId}@${sourceRepoId}`;
    if (autoRefreshKey.current === key) return;
    autoRefreshKey.current = key;
    let cancelled = false;
    api
      .refresh(reviewId)
      .then((r) => {
        if (cancelled) return;
        if (r.newVersion) void api.review(reviewId).then((snap) => {
          if (!cancelled) useReview.getState().setSnapshot(snap);
        }).catch(() => {});
      })
      // Issue #449: the automatic check is silent on failure — no toast.
      // A manual Pull press reports through useRefresh instead.
      .catch(() => {
        if (!cancelled) console.debug("[reviewbar] auto-refresh failed; manual Pull reports");
      });
    return () => {
      cancelled = true;
    };
  }, [reviewId, sourceRepoId, snapshot]);
  // #254: the browser tab names the document on a document review. PR and
  // branch reviews keep today's title ("Unvibe").
  useEffect(() => {
    if (!snapshot) return;
    if (!isDocumentReview(snapshot)) return;
    const name = snapshot.document.title;
    const prev = document.title;
    document.title = name;
    return () => {
      document.title = prev;
    };
  }, [snapshot]);
  const stackBadge =
    stackInfo && stackPrNumber !== undefined && stackRepoId ? (
      <StackBadge
        info={stackInfo}
        currentNumber={stackPrNumber}
        onOpenPr={(prNumber, title) => {
          void api.createReview({ repoId: stackRepoId, pr: prNumber, title }).then((snap) => navigate(`/review/${snap.review.id}`)).catch(() => {});
        }}
      />
    ) : null;
  return (
    <div className="rbar" id="reviewbar">
      <div className="rid">
        <Link
          className="ib"
          to="/"
          aria-label="Back to the start page"
          title="Back to the start page"
        >
          <Icon name="home" />
        </Link>
        {brief ? (
          <span className="briefid" title={brief.title}>
            <span className="t">{brief.title}</span>
            <span className="prtag">brief</span>
            <span className="hint">
              {brief.prs.length} PR{brief.prs.length === 1 ? "" : "s"} ·{" "}
              {briefRepoCount} repo{briefRepoCount === 1 ? "" : "s"}
            </span>
          </span>
        ) : isDocument ? (
          <span className="docid" title={short}>
            <Icon name="doc" />
            <span className="docname">{short}</span>
          </span>
        ) : prUrl ? (
          <a
            className="ui-btn"
            data-variant="secondary"
            data-size="sm"
            href={prUrl}
            target="_blank"
            rel="noreferrer"
            title="Open PR on GitHub"
          >
            {short}
            {stackBadge}
            <PrBadges prState={prState} reviewDecision={reviewDecision} />
          </a>
        ) : (
          <>
            <span className="num">{short}</span>
            {stackBadge}
          </>
        )}
        {/* Issue #468: alternate reviews show only the persona emoji. */}
        {altMark ? (
          <span
            role="img"
            aria-label={altMark.label}
            data-tip={altMark.label}
            title={altMark.label}
            style={{ fontSize: 15, lineHeight: 1 }}
          >
            {altMark.emoji}
          </span>
        ) : null}
        {!isDocument && !brief && !STATIC_DEMO ? (
          <button
            className="ib"
            type="button"
            data-tip={refreshing ? "Pulling new commits from GitHub…" : "Pull new commits from GitHub"}
            aria-label="Pull new commits from GitHub"
            disabled={refreshing}
            onClick={() => void doRefresh()}
          >
            <Icon name="pull" />
          </button>
        ) : null}
        {/* #421: Explain changes since a picked commit — icon-only
            like Pull, hidden wherever Pull hides (plus old versions
            and with nothing pickable). */}
        {!brief ? <ExplainMenu reviewId={reviewId} /> : null}
        {ingestReady && !STATIC_DEMO ? (
          <Link
            className="ib"
            to={`/review/${encodeURIComponent(reviewId)}/debug`}
            aria-label="Debug"
            title="Debug"
          >
            <Icon name="bug" />
          </Link>
        ) : null}
        {/* #384: guide copy lives with the other review actions (after
            Debug, before Re-do); hidden wherever there is no guide. */}
        <GuideCopyButton reviewId={reviewId} />
        {/* #345: re-do lives next to the other review actions (after
            Debug, before Collapse threads); hidden for the demo and for
            failed/empty opens, disabled while the review is opening. */}
        {!brief ? <RedoGuideButton reviewId={reviewId} /> : null}
        {(snapshot?.annotations?.length ?? 0) > 0 ? (
          <button
            className="ib"
            type="button"
            data-testid="collapse-threads"
            data-tip={collapseAll ? "Expand threads" : "Collapse threads"}
            aria-label={collapseAll ? "Expand threads" : "Collapse threads"}
            aria-pressed={collapseAll}
            onClick={() => setCollapseAll(!collapseAll)}
          >
            <Icon name={collapseAll ? "unfold" : "fold"} />
          </button>
        ) : null}
      </div>
      <span className="seg" role="group" aria-label="Panes">
        <button type="button" aria-pressed={guideOpen} onClick={onToggleGuide}>
          Guide
        </button>
        <button
          id="toggleRight"
          type="button"
          aria-pressed={sourceOpen}
          onClick={onToggleSource}
        >
          Source
        </button>
      </span>
      <span className="ra">
        {/* Reset demo lives in the demo banner on the static demo (issue
            #341), not here — one copy only. */}
        {!isDocument && !brief ? (
          <button
            className="racount"
            type="button"
            data-submitlink=""
            title="Open the Submit tab"
            aria-label={submitCount > 0 ? `Open the Submit tab, ${submitCount} pending` : "Open the Submit tab"}
            onClick={onOpenSubmit}
          >
            <Icon name="comment" />
            {submitCount > 0 ? <span className="mono">{submitCount > 99 ? "99+" : submitCount}</span> : null}
          </button>
        ) : null}
        {showJobs ? <Jcount reviewId={reviewId} counts={counts} /> : null}
      </span>
    </div>
  );
}
