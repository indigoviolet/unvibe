/**
 * App shell: guide column (left) + source pane (right) with a drag handle.
 *
 * Mirrors the prototype's layout rules:
 * - docked at window widths >= 900px, overlay below that;
 * - handle: pointer drag + ArrowLeft/ArrowRight (±40px),
 *   clamped to [320, innerWidth - 420];
 * - default width (w - 6) / 2 — an even split either side of the
 *   6px handle (#479) — until the user changes it. A width from a
 *   real user resize (drag, Arrow keys, Split widen) persists under
 *   `unvibe.paneWidth.v2`; the computed default is never persisted,
 *   and the pre-#479 key (which auto-saved the old default on every
 *   open) is deliberately not read, so every install gets the even
 *   default once.
 *
 * The review bar's `[ Guide | Source ]` selector toggles each pane
 * (issue #83): both on is the two-pane layout; either pane alone fills
 * the window. At least one pane stays visible: turning off the only
 * visible pane switches to the other. The split width is never
 * overwritten by a full-width state, so restoring two panes restores
 * it. The displayed width is always clamped to the current window
 * (on load and on resize) without overwriting the stored width: a
 * pane stored wide on a wide window shrinks for display on a narrow
 * one and restores when the window widens again (#479 follow-up).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { GuidePage } from "../guide/GuidePage.js";
import { REVEAL_EVENT } from "../source/diff/revealSource.js";
import { OPEN_FILE_EVENT } from "../source/file/openFile.js";
import { SourcePane } from "../source/SourcePane.js";
import { WIDEN_EVENT } from "../source/diff/DiffView.js";
import { SHOW_GUIDE_EVENT, openSubmitTab } from "./panes.js";
import { TopBar } from "./TopBar.js";
import { DemoBanner } from "./DemoBanner.js";

const DOCK_WIDTH = 900;
// #479 follow-up: v2 because the old key auto-saved the computed
// default on every open; the new key is written only by a real user
// resize, and the old key is not read at all.
const PANE_WIDTH_KEY = "unvibe.paneWidth.v2";

function clampWidth(v: number): number {
  return Math.max(320, Math.min(window.innerWidth - 420, v));
}

function persistWidth(w: number): void {
  try {
    localStorage.setItem(PANE_WIDTH_KEY, String(w));
  } catch {
    // Private mode: ignore.
  }
}

/** The logical pane width: the stored user width, else the even default. */
function initialWidth(): number {
  try {
    const saved = Number(localStorage.getItem(PANE_WIDTH_KEY));
    // Raw (unclamped): the display clamp shrinks it for a narrow
    // window without losing it for a wider one.
    if (Number.isFinite(saved) && saved >= 320) return saved;
  } catch {
    // Private mode: fall through to the default.
  }
  // #479: an even split by default — the source pane takes half of
  // what is left after the 6px handle, at every width.
  return Math.round((window.innerWidth - 6) / 2);
}

export function AppShell({ reviewId }: { reviewId: string }) {
  const [guideOpen, setGuideOpen] = useState(true);
  const [sourceOpen, setSourceOpen] = useState<boolean | null>(null); // null = follow width
  const [paneWidth, setPaneWidth] = useState<number>(() => initialWidth());
  // Displayed width: the logical width clamped to the current
  // window. Recomputed every render (resize re-renders via the tick
  // below); the logical width is untouched by the clamp, so widening
  // the window restores a pane stored wide.
  const displayWidth = clampWidth(paneWidth);
  const [tab, setTab] = useState<"desc" | "diff" | "submit">("diff");
  const drag = useRef<{ x0: number; w0: number } | null>(null);

  const sourceVisible = sourceOpen ?? window.innerWidth >= DOCK_WIDTH;
  const docked = window.innerWidth >= DOCK_WIDTH && guideOpen && sourceVisible;

  // Pane toggles (issue #83): each segment toggles its pane, and turning
  // off the only visible pane switches to the other one instead.
  const toggleSource = useCallback(() => {
    if (sourceVisible && !guideOpen) {
      setGuideOpen(true);
      setSourceOpen(false);
    } else {
      setSourceOpen(!sourceVisible);
    }
  }, [sourceVisible, guideOpen]);
  const toggleGuide = useCallback(() => {
    if (guideOpen && !sourceVisible) {
      setSourceOpen(true);
      setGuideOpen(false);
    } else {
      setGuideOpen(!guideOpen);
    }
  }, [guideOpen, sourceVisible]);

  // Re-render on resize so dock/overlay and the display clamp
  // follow the window.
  const [, setTick] = useState(0);
  useEffect(() => {
    const onResize = (): void => setTick((t) => t + 1);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // `revealSource` (guide citations): open the pane. Tab switching lives
  // in `SourcePane` (it inspects the ref); the diff pane scrolls and
  // highlights once mounted. The guide stays as it is, so revealing from
  // a guide-only layout restores the two-pane layout.
  useEffect(() => {
    const onReveal = (): void => {
      setSourceOpen(true);
    };
    window.addEventListener(REVEAL_EVENT, onReveal);
    window.addEventListener(OPEN_FILE_EVENT, onReveal);
    return () => {
      window.removeEventListener(REVEAL_EVENT, onReveal);
      window.removeEventListener(OPEN_FILE_EVENT, onReveal);
    };
  }, []);

  // Navigation to guide content from the source pane ("Open as page",
  // the comments menu jumping to a guide thread) while only
  // the source pane is showing: bring the guide back without hiding the
  // source pane.
  useEffect(() => {
    const onShowGuide = (): void => {
      setGuideOpen(true);
    };
    window.addEventListener(SHOW_GUIDE_EVENT, onShowGuide);
    return () => window.removeEventListener(SHOW_GUIDE_EVENT, onShowGuide);
  }, []);

  // Choosing Split in a narrow pane widens it (prototype rule). A no-op
  // while the source pane is full width (guide closed). Picking Split
  // is a user resize, so the widened width persists like a drag.
  useEffect(() => {
    const onWiden = (): void => {
      if (!guideOpen) return;
      if (clampWidth(paneWidth) >= window.innerWidth * 0.48) return;
      const next = clampWidth(Math.round(window.innerWidth * 0.52));
      setPaneWidth(next);
      persistWidth(next);
    };
    window.addEventListener(WIDEN_EVENT, onWiden);
    return () => window.removeEventListener(WIDEN_EVENT, onWiden);
  }, [guideOpen, paneWidth]);
  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      // Drag from the displayed width: a pane stored wide but clamped
      // for this window drags from what the user actually sees.
      drag.current = { x0: e.clientX, w0: clampWidth(paneWidth) };
      (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    },
    [paneWidth],
  );
  const onPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const next = clampWidth(d.w0 + (d.x0 - e.clientX));
    setPaneWidth(next);
    persistWidth(next);
  }, []);
  const onPointerUp = useCallback(() => {
    drag.current = null;
  }, []);
  const onHandleKey = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    const delta = e.key === "ArrowLeft" ? 40 : e.key === "ArrowRight" ? -40 : 0;
    if (!delta) return;
    // Base the step on the displayed (clamped) width, then persist.
    setPaneWidth((w) => {
      const next = clampWidth(clampWidth(w) + delta);
      persistWidth(next);
      return next;
    });
  }, []);

  // Source-only is a plain full-width section at any window width; the
  // overlay only covers the guide when both panes are on in a narrow
  // window.
  const rightClass = "col" + (!sourceVisible ? " hide" : docked || !guideOpen ? "" : " overlay");
  const guideClass = "col" + (guideOpen ? "" : " hide");

  return (
    <div className="app with-reviewbar">
      <TopBar
        reviewId={reviewId}
        guideOpen={guideOpen}
        sourceOpen={sourceVisible}
        onToggleGuide={toggleGuide}
        onToggleSource={toggleSource}
        onOpenSubmit={() => {
          setSourceOpen(true);
          openSubmitTab();
        }}
      />
      <DemoBanner reviewId={reviewId} />
      <div
        className="cols"
        style={{ gridTemplateColumns: docked ? `minmax(0, 1fr) 6px ${displayWidth}px` : "minmax(0, 1fr)" }}
      >
        <main className={guideClass} id="page">
          <GuidePage reviewId={reviewId} />
        </main>
        <div
          id="handle"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize source pane"
          tabIndex={0}
          hidden={!docked}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onKeyDown={onHandleKey}
        />
        <section className={rightClass} id="right" aria-label="Description, files and diff">
          <SourcePane reviewId={reviewId} tab={tab} onTab={setTab} />
        </section>
      </div>
    </div>
  );
}
