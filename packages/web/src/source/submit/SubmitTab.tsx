/**
 * Submit tab (issue #466): one comment box (the review body) over the
 * compact pending-inline list, then one dropdown action.
 *
 * - The box is the review body (optional). Its draft is stored
 *   server-side (`PUT …/submit-body`, debounced, echo-guarded like the
 *   old Outbox drafts) so it survives reloads.
 * - Under it, every pending inline thread: `file:line` chip + first
 *   line of text (single-line ellipsis). Clicking jumps to the thread;
 *   the trash deletes it. General (non-inline) pending threads still
 *   post into the body, as before — they are not listed here.
 * - "Submit review ▾" opens Comment / Approve / Request changes;
 *   picking one posts ONE review (body + every pending inline comment,
 *   never a top-level comment) through the existing Submit path with
 *   its crash-safe lease. The button stays enabled even with an empty
 *   box and nothing pending (issue #486): Approve needs no text, while
 *   Comment and Request changes are disabled until there is text or a
 *   pending comment, with the reason as their tooltip and a hint line
 *   in the menu (a disabled button's tooltip alone shows unreliably).
 * - Submitting locks the inputs and the button names the kind
 *   ("Approving…"). Submitted shows the banner + View on GitHub.
 *   Failed shows the plain banner with Retry as the same dropdown.
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router";
import type { NavigateFunction } from "react-router";
import type { Thread } from "@unvibe/shared";
import { isDocumentReview } from "@unvibe/shared";
import { api, apiErrorCode, friendlyError } from "../../api/client.js";
import { toast } from "../../floating/Toast.js";
import { refreshErrorNotice } from "../../versions/versionUtils.js";
import { Icon } from "../../components/Icon.js";
import {
  inlinePendingThreads,
  outboxThreads,
  threadPostText,
  threadLocationLabel,
} from "../../comments/threads.js";
import { jumpToThread } from "../../comments/jumpToThread.js";
import { useReview } from "../../state/store.js";
import { STATIC_DEMO, DEMO_SUBMIT_DISABLED_REASON } from "../../demo.js";
import { Button } from "../../ui/index.js";

type Kind = "COMMENT" | "APPROVE" | "REQUEST_CHANGES";

const KIND_LABEL: Record<Kind, string> = {
  COMMENT: "Comment",
  APPROVE: "Approve",
  REQUEST_CHANGES: "Request changes",
};

const BUSY_LABEL: Record<Kind, string> = {
  COMMENT: "Posting…",
  APPROVE: "Approving…",
  REQUEST_CHANGES: "Requesting changes…",
};

export function SubmitTab({
  reviewId,
  onBackToDescription,
}: {
  reviewId: string;
  onBackToDescription: () => void;
}): React.JSX.Element {
  const snapshot = useReview((s) => s.snapshot);
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number; width: number } | null>(null);
  const [busy, setBusy] = useState<Kind | null>(null);
  const [done, setDone] = useState<{ commentCount: number; kind: Kind; reviewUrl?: string } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [conflict, setConflict] = useState<string | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // Box draft: local state survives re-renders; saves debounce to the
  // server (the box posts, so the draft MUST be server-side, like the
  // old Outbox drafts). The echo guard mirrors DraftArea (issue #444):
  // our own save's echo never overwrites newer typing, and local typing
  // wins over a stale server value.
  const serverBody = snapshot?.submitBody ?? "";
  const [value, setValue] = useState(serverBody);
  const timer = useRef<number | undefined>(undefined);
  const sentRef = useRef<Set<string>>(new Set());
  const dirtyRef = useRef(false);
  const valueRef = useRef(value);
  valueRef.current = value;
  const serverRef = useRef(serverBody);
  serverRef.current = serverBody;

  useEffect(() => {
    if (serverBody === valueRef.current) {
      dirtyRef.current = false;
      return;
    }
    if (sentRef.current.has(serverBody)) {
      sentRef.current.delete(serverBody);
      return;
    }
    if (dirtyRef.current) return;
    setValue(serverBody);
  }, [serverBody]);

  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      const current = valueRef.current;
      if (current !== serverRef.current) {
        sentRef.current.add(current);
        api.updateSubmitBody(reviewId, current).catch(() => {});
      }
    },
    [reviewId],
  );

  const persist = (next: string): void => {
    if (sentRef.current.size > 50) sentRef.current.clear();
    sentRef.current.add(next);
    api.updateSubmitBody(reviewId, next).catch((err: unknown) => {
      toast(`Couldn't save the draft: ${friendlyError(err)}`);
    });
  };

  const pending = inlinePendingThreads(snapshot);
  const allPending = outboxThreads(snapshot).length;
  const pendingRows = (disabled: boolean): React.JSX.Element[] =>
    pending.map((t) => (
      <InlineRow key={t.id} reviewId={reviewId} thread={t} disabled={disabled} navigate={navigate} />
    ));
  // Issue #486: content gates Comment/Request changes only — an empty
  // APPROVE is a valid submit, so the menu button itself is never gated
  // on content (only on busy; demo/loading/failed/no-PR return above).
  const hasContent = value.trim() !== "" || allPending > 0;
  const emptyHint = "Write a note or add an inline comment first";
  const ingestStatus = snapshot?.ingest.status ?? "ready";

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    const onPointer = (e: PointerEvent): void => {
      const t = e.target as Node;
      if (!btnRef.current?.contains(t) && !menuRef.current?.contains(t)) setMenuOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer, true);
    };
  }, [menuOpen]);

  const reloadSnapshot = (): void => {
    api
      .review(reviewId)
      .then((snap) => useReview.getState().setSnapshot(snap))
      .catch(() => {});
  };

  const doRefresh = (): void => {
    api
      .refresh(reviewId)
      .then(() => api.review(reviewId))
      .then((snap) => {
        useReview.getState().setSnapshot(snap);
        setConflict(null);
        setFailed(null);
        toast("Review refreshed. Check the list before submitting.");
      })
      .catch((err: unknown) => {
        toast(refreshErrorNotice(err));
      });
  };

  const doSubmit = (kind: Kind): void => {
    setMenuOpen(false);
    setFailed(null);
    setConflict(null);
    setBusy(kind);
    // Flush any unsaved box text first: the POST carries the box, and
    // the draft save below is best-effort convergence only.
    const text = valueRef.current;
    window.clearTimeout(timer.current);
    if (text !== serverRef.current) {
      sentRef.current.add(text);
      api.updateSubmitBody(reviewId, text).catch(() => {});
    }
    api
      .submit(reviewId, { body: text, event: kind, expectedCount: allPending })
      .then((res) => {
        setBusy(null);
        if (res.posted) {
          setDone({
            commentCount: res.commentCount,
            kind,
            ...(res.reviewUrl ? { reviewUrl: res.reviewUrl } : {}),
          });
          reloadSnapshot();
          return;
        }
        setFailed(res.reason ?? "Nothing was posted.");
      })
      .catch((err: unknown) => {
        setBusy(null);
        const message = err instanceof Error ? err.message : String(err);
        const code = apiErrorCode(err);
        if (/409/.test(message) && (code === "head-moved" || (code === undefined && /head moved|refresh/i.test(message)))) {
          setConflict(friendlyError(err));
        } else {
          setFailed(friendlyError(err));
        }
      });
  };

  // Pending work is submittable even when the diff came back empty
  // (issue #466: an emptied diff must not strand it); only a missing
  // or failed open blocks the tab.
  if (ingestStatus === "loading" || ingestStatus === "failed") {
    return (
      <p className="hint" style={{ padding: 16 }}>
        {ingestStatus === "loading" ? "Loading…" : "No submit — the review couldn't be opened."}
      </p>
    );
  }
  // Document reviews and branches without a PR have nothing to submit
  // to; the static demo never posts (issue #334 keeps its visibly
  // disabled affordance, here as a disabled box with the reason).
  if (snapshot && isDocumentReview(snapshot)) {
    return (
      <p className="hint" style={{ padding: 16 }}>
        No submit — document reviews have no PR.
      </p>
    );
  }
  if (STATIC_DEMO) {
    return (
      <div className="submitbox" id="submit">
        <textarea placeholder="Write a comment…" aria-label="Comment text" disabled />
        <p className="inlinenote" style={{ color: "var(--note)" }}>{DEMO_SUBMIT_DISABLED_REASON}</p>
      </div>
    );
  }
  if ((snapshot?.review.prNumber ?? null) === null) {
    return (
      <div className="submitbox" id="submit">
        <p className="hint">This branch has no PR, so there is nothing to submit to.</p>
        {pendingRows(false)}
      </div>
    );
  }

  if (done) {
    const kindWord =
      done.kind === "APPROVE" ? "an approving" : done.kind === "REQUEST_CHANGES" ? "a request-changes" : "a comment";
    return (
      <div className="submitbox" id="submit">
          <div className="banner ok">
            <Icon name="check" />
            <span>
              <b>Review posted.</b> Your text and {done.commentCount} inline comment{done.commentCount === 1 ? "" : "s"}{" "}
              reached GitHub as {kindWord} review.{" "}
              {done.reviewUrl ? (
                <a className="extlink" href={done.reviewUrl} target="_blank" rel="noreferrer noopener">
                  View on GitHub <Icon name="open" />
                </a>
              ) : null}
            </span>
          </div>
          <div className="frow" style={{ justifyContent: "flex-end" }}>
            <Button variant="secondary" size="sm" type="button" onClick={onBackToDescription}>
              Back to the description
            </Button>
          </div>
        </div>
    );
  }

  const disabled = busy !== null;
  return (
    <div className="submitbox" id="submit">
        {failed ? (
          <div
            className="banner err"
            title={failed}
          >
            <Icon name="warn" />
            <span>
              <b>Couldn't submit.</b> GitHub didn't accept the review. Nothing was posted; your comment and inline
              comments are kept.
            </span>
          </div>
        ) : null}
        {conflict ? (
          <>
            <div className="banner err">
              <span>
                <b>The PR has new commits.</b> {conflict}
              </span>
            </div>
            <div className="frow" style={{ justifyContent: "flex-end", marginBottom: 10 }}>
              <Button variant="primary" size="sm" type="button" onClick={doRefresh}>
                Refresh the review
              </Button>
            </div>
          </>
        ) : null}
        {busy ? (
          <div className="banner">
            <span className="spin">
              <Icon name="refresh" />
            </span>
            <span>
              <b>{BUSY_LABEL[busy]}</b> your text and {pending.length} inline comment{pending.length === 1 ? "" : "s"}{" "}
              {busy === "APPROVE" ? "as an approving" : busy === "REQUEST_CHANGES" ? "as a request-changes" : "as a"}{" "}
              review. Closing this tab is safe.
            </span>
          </div>
        ) : null}
        <textarea
          placeholder="Write a comment…"
          aria-label="Comment text"
          value={value}
          disabled={disabled}
          onChange={(e) => {
            setValue(e.target.value);
            dirtyRef.current = true;
            window.clearTimeout(timer.current);
            const next = e.target.value;
            timer.current = window.setTimeout(() => persist(next), 400);
          }}
        />
        {pending.length === 0 && value.trim() === "" ? (
          <p className="inlinenote">Nothing pending. Inline comments you add to the review collect here and post with it.</p>
        ) : null}
        {pendingRows(disabled)}
        <div className="frow" style={{ justifyContent: "flex-end", marginTop: 10 }}>
          <span className="dropwrap">
            <Button
              ref={btnRef}
              variant="primary"
              size="sm"
              type="button"
              data-submitgo=""
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              disabled={disabled}
              title="Submit as a review"
              onClick={() => (failed ? doSubmitMenu() : menuOpen ? setMenuOpen(false) : openMenu())}
            >
              {busy ? BUSY_LABEL[busy] : failed ? "Retry" : "Submit review"} <Icon name="down" />
            </Button>
          </span>
        </div>
        {menuOpen && !disabled
          ? createPortal(
              <div
                className="fmenu"
                role="menu"
                aria-label="Submit as"
                ref={menuRef}
                style={
                  menuPos
                    ? { position: "fixed", top: menuPos.top, left: menuPos.left, width: menuPos.width }
                    : { position: "fixed", top: 0, left: 0, visibility: "hidden" }
                }
              >
                {(Object.keys(KIND_LABEL) as Kind[]).map((k) => {
                  const needsContent = k !== "APPROVE" && !hasContent;
                  return (
                    <button
                      key={k}
                      type="button"
                      role="menuitem"
                      data-kind={k}
                      disabled={needsContent}
                      aria-disabled={needsContent || undefined}
                      title={needsContent ? emptyHint : undefined}
                      onClick={needsContent ? undefined : () => doSubmit(k)}
                    >
                      <span className="lbl">{KIND_LABEL[k]}</span>
                    </button>
                  );
                })}
                {!hasContent ? (
                  <div className="fgroup" role="presentation">
                    {emptyHint}
                  </div>
                ) : null}
              </div>,
              document.body,
            )
          : null}
      </div>
  );

  // Retry is the same dropdown: reopen the menu so the kind is re-picked.
  function doSubmitMenu(): void {
    setFailed(null);
    openMenu();
  }

  // Portal menu placement (like the other `.fmenu` menus): fixed under
  // the button, flipping above it when there is no room below, so no
  // ancestor's overflow can clip it (issue #466).
  function openMenu(): void {
    const r = btnRef.current?.getBoundingClientRect();
    const width = 240;
    const estH = hasContent ? 140 : 168;
    const below = (r?.bottom ?? 0) + 4;
    const top = below + estH > window.innerHeight - 8 ? Math.max(8, (r?.top ?? 0) - 4 - estH) : below;
    const left = r ? Math.max(8, Math.min(r.right - width, window.innerWidth - width - 8)) : 8;
    setMenuPos({ top, left, width });
    setMenuOpen(true);
  }
}

function InlineRow({
  reviewId,
  thread,
  disabled,
  navigate,
}: {
  reviewId: string;
  thread: Thread;
  disabled: boolean;
  navigate: NavigateFunction;
}): React.JSX.Element {
  const snapshot = useReview((s) => s.snapshot);
  const chip = threadLocationLabel(snapshot, thread);
  const firstLine = threadPostText(thread).split("\n")[0] ?? "";
  return (
    <div
      className="ob-item"
      role="button"
      tabIndex={disabled ? -1 : 0}
      title="Jump to this comment"
      onClick={() => {
        if (!disabled) jumpToThread(reviewId, thread, navigate);
      }}
      onKeyDown={(e) => {
        if ((e.key === "Enter" || e.key === " ") && !disabled) {
          e.preventDefault();
          jumpToThread(reviewId, thread, navigate);
        }
      }}
    >
      <span className="file">{chip}</span>
      <span className="txt">{firstLine}</span>
      <button
        className="ib"
        type="button"
        title="Delete"
        aria-label="Delete comment"
        disabled={disabled}
        onClick={(e) => {
          e.stopPropagation();
          api.deleteComment(reviewId, thread.id).catch((err: unknown) => {
            toast(`Couldn't delete the comment: ${friendlyError(err)}`);
          });
        }}
      >
        <Icon name="trash" />
      </button>
    </div>
  );
}
