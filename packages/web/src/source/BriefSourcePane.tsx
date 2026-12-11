/**
 * Source pane for design-brief reviews (issue #475): a plain `PRs`
 * header over the Start page's shared ChangeRow for every pinned PR,
 * grouped under an `owner/name` heading per repo. No Design
 * brief caret here (you are already in a brief) and no Files tab.
 * Build guide builds that PR's own guide in the background (the page
 * stays on the brief); clicking a row opens (or creates) that PR's
 * review, exactly as on the Start page. Nothing is ever posted.
 */
import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router";
import type { BriefContent, BriefPr, PrState, RepoChange, ReviewSummary } from "@unvibe/shared";
import { api, friendlyError } from "../api/client.js";
import { toast } from "../floating/Toast.js";
import { ChangeRow, changeKey } from "../start/ChangeRow.js";
import { getKeptReviews, setKeptReviews } from "../start/keptChanges.js";

/** Map a pinned brief PR onto the shared row's change shape. */
function briefChange(p: BriefPr, reviewId?: string): RepoChange {
  const state = (p.state ?? "").toLowerCase();
  const prState: PrState | undefined =
    state === "open" || state === "draft" || state === "merged" || state === "closed" ? state : undefined;
  return {
    kind: "pr",
    title: p.title,
    prNumber: p.prNumber,
    ...(p.branch ? { branch: p.branch } : {}),
    ...(p.author ? { author: p.author } : {}),
    ...(prState ? { prState } : {}),
    ...(reviewId ? { reviewId } : {}),
  };
}

export function BriefSourcePane({ brief }: { brief: BriefContent }): React.JSX.Element {
  const navigate = useNavigate();
  // The Reviews list the Start page already loads (kept copy first,
  // then the same api.reviews() refresh): a pinned PR with its own
  // review shows the review pill here too. No polling of our own —
  // the build path below refreshes it when a build settles.
  const [sessions, setSessions] = useState<ReviewSummary[]>(() => getKeptReviews()?.reviews ?? []);
  const [building, setBuilding] = useState<ReadonlySet<string>>(new Set());
  const [opening, setOpening] = useState<string | null>(null);

  const refreshSessions = useCallback(async () => {
    try {
      const r = await api.reviews();
      setSessions(r.reviews);
      try {
        setKeptReviews(r.reviews);
      } catch {
        // Storage is best effort; the rendered rows are already updated.
      }
    } catch {
      // Keep the shown rows; the next refresh can still land.
    }
  }, []);

  useEffect(() => {
    void refreshSessions();
  }, [refreshSessions]);

  const reviewIdFor = useCallback(
    (p: BriefPr): string | undefined =>
      sessions.find((s) => s.kind !== "brief" && s.repoId === p.repoId && s.prNumber === p.prNumber)?.id,
    [sessions],
  );

  // The same bounded settle wait the Start page's build uses: poll the
  // reviews list until the new review leaves loading, so the row swaps
  // Building… for its review pill instead of reading Building… forever.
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

  const createBody = (p: BriefPr) => ({
    repoId: p.repoId,
    pr: p.prNumber,
    branch: p.branch,
    title: p.title,
    ...(p.author ? { author: p.author } : {}),
  });

  // The Start page's build path, unchanged: create the PR's own review
  // (default Guide persona, pipeline starts) without navigating away.
  const buildFor = useCallback(
    (p: BriefPr) => {
      if (reviewIdFor(p)) return;
      const key = `${p.repoId}#${p.prNumber}`;
      if (building.has(key)) return;
      setBuilding((prev) => new Set(prev).add(key));
      void (async () => {
        try {
          const snap = await api.createReview(createBody(p));
          await refreshSessions();
          await awaitReviewSettled(snap.review.id);
          await refreshSessions();
        } catch (err) {
          toast(`Couldn't start the guide: ${friendlyError(err)}`);
        } finally {
          setBuilding((prev) => {
            if (!prev.has(key)) return prev;
            const next = new Set(prev);
            next.delete(key);
            return next;
          });
        }
      })();
    },
    [building, reviewIdFor, refreshSessions, awaitReviewSettled],
  );

  const openFor = useCallback(
    (p: BriefPr, c: RepoChange, i: number) => {
      const reviewId = reviewIdFor(p);
      if (reviewId) {
        navigate(`/review/${reviewId}`);
        return;
      }
      setOpening(changeKey(c, i));
      void (async () => {
        try {
          const snap = await api.createReview(createBody(p));
          void refreshSessions();
          navigate(`/review/${snap.review.id}`);
        } catch (err) {
          toast(`Couldn't open the review: ${friendlyError(err)}`);
        } finally {
          setOpening(null);
        }
      })();
    },
    [navigate, reviewIdFor, refreshSessions],
  );

  const groups: { key: string; prs: BriefPr[] }[] = [];
  for (const p of brief.prs) {
    const key = `${p.owner}/${p.name}`;
    let group = groups.find((g) => g.key === key);
    if (!group) {
      group = { key, prs: [] };
      groups.push(group);
    }
    group.prs.push(p);
  }
  // The heading always shows (even for a one-repo set) so the repo is
  // visible somewhere; rows themselves show just `#N`.

  const row = (p: BriefPr, i: number): React.JSX.Element => {
    const reviewId = reviewIdFor(p);
    const c = briefChange(p, reviewId);
    return (
      <ChangeRow
        key={`${p.repoId}#${p.prNumber}`}
        c={c}
        i={i}
        opening={opening}
        building={building.has(`${p.repoId}#${p.prNumber}`)}
        session={reviewId ? sessions.find((s) => s.id === reviewId) : undefined}
        designBriefOn={false}
        onBuild={() => buildFor(p)}
        onOpen={() => openFor(p, c, i)}
        owner={p.owner}
        name={p.name}
      />
    );
  };

  return (
    <>
      <div className="rstick">
        <div className="brief-pane-head">PRs</div>
      </div>
      <div className="brief-pane">
        {groups.map((g) => (
          <div className="brief-pane-group" key={g.key}>
            <h3 className="brief-group-head">
              <span>{g.key}</span>
            </h3>
            {g.prs.map((p, i) => row(p, i))}
          </div>
        ))}
      </div>
    </>
  );
}
