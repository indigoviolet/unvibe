/**
 * The shared PR/branch list row (issue #475: extracted from
 * `StartPage.tsx` so the brief's source pane renders the exact same
 * row as the Start page — same hairlines, typography, PrBadges,
 * action cell, Building… and review pill; a pure move).
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { PrStackInfo, RepoChange, ReviewSummary } from "@unvibe/shared";
import { changePrUrl } from "@unvibe/shared";
import { Button, DiffStat, PrBadges, ProcessingDots } from "../ui/index.js";
import { Icon } from "../components/Icon.js";
import { StackBadge } from "./StackBadge.js";

export function changeKey(c: RepoChange, i: number): string {
  return `${c.kind}-${c.reviewId ?? c.prNumber ?? c.branch ?? i}`;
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

export function ChangeRow({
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
  // #475: the stack badge and PR state/decision icons sit INLINE on
  // the top metadata line (after the #N segment), vertically centred
  // with a small gap — the action cell on the right holds only the
  // action. The wrapper collapses when neither badge renders.
  const badges = (
    <span className="rowbadges">
      <PrBadges prState={c.prState} reviewDecision={c.reviewDecision} />
      {stackInfo && c.prNumber !== undefined && onOpenStackPr ? (
        <StackBadge info={stackInfo} currentNumber={c.prNumber} onOpenPr={onOpenStackPr} />
      ) : null}
    </span>
  );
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
              {badges}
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
              {badges}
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
      {/* #474/#475: PR rows always carry the action cell holding ONLY
          the action (main slot + caret slot), so tags, buttons and
          carets line up across rows; the stack/PR badges moved inline
          onto the meta line above (no blank gap is left of the hidden
          action at rest any more). Branch rows keep only their review
          pill on the right. The review tag and Building… are always
          visible; only the Build guide button (plain or split) and
          the standalone caret hide until hover or focus (always
          visible on touch). Every row's rightmost control (split/
          plain button, or the reserved chevron slot below) ends
          flush at the cell's shared right edge. */}
      {c.kind === "pr" ? (
        <div className="frow action-cell" style={{ gap: 4, alignItems: "center" }}>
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
      ) : c.reviewId ? (
        <div className="frow" style={{ gap: 4, alignItems: "center" }}>
          <span className="prtag">review</span>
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

