/**
 * Jump to a comment thread from a list row (issue #466: the Submit tab's
 * pending-inline list). Extracted from the removed Comments menu: opens
 * the thread, then switches page/tab and unfolds/unhides as needed.
 */
import type { NavigateFunction } from "react-router";
import type { Thread } from "@unvibe/shared";
import { api } from "../api/client.js";
import { anchorMatchesBlock } from "../guide/guideUtils.js";
import { requestGuideBlock } from "../guide/actions.js";
import { REVEAL_EVENT, ensureDiffVisible } from "../source/diff/revealSource.js";
import { revealSource } from "../source/reveal.js";
import { showGuidePane } from "../shell/panes.js";
import { useReview } from "../state/store.js";

export function jumpToThread(reviewId: string, thread: Thread, navigate: NavigateFunction): void {
  const snap = useReview.getState().snapshot;
  if (!snap) return;
  api.updateComment(reviewId, thread.id, { open: true }).catch(() => {});
  const host = thread.anchor.host;
  if (host.kind === "diff-line") {
    revealSource(`diff:${host.fileKey}:${host.line}`);
    window.setTimeout(() => {
      // The thread renders under the revealed line: keep it out from
      // behind the pinned diff rows (#132) instead of plain nearest-scroll.
      const el = document.getElementById(thread.id);
      if (el) ensureDiffVisible(el);
    }, 300);
    return;
  }
  // Issue #222: a document thread jumps to its block in the document.
  if (host.kind === "block" && snap.document) {
    const bare = host.blockId.includes("#") ? host.blockId.slice(host.blockId.indexOf("#") + 1) : host.blockId;
    if (snap.document.blocks.some((b) => b.id === bare)) {
      showGuidePane();
      navigate(`/review/${reviewId}`);
      revealSource(`doc:${bare}`);
      window.setTimeout(() => {
        document.getElementById(thread.id)?.scrollIntoView({ block: "center" });
      }, 300);
      return;
    }
  }
  if (host.kind === "description") {
    window.dispatchEvent(
      new CustomEvent(REVEAL_EVENT, { detail: { ref: `desc:${host.paragraphId}` } }),
    );
    window.setTimeout(() => {
      const el = document.getElementById(thread.id) ?? document.getElementById(host.paragraphId);
      el?.scrollIntoView({ block: "center" });
    }, 200);
    return;
  }
  // Guide thread: open its page, expand a collapsed card, scroll to it.
  // Jumping to a guide thread while only the source pane is showing
  // brings the guide back (#83). Comments never anchor hunks (the
  // service rejects them); anything else here is a corrupt snapshot,
  // not a jump target.
  if (host.kind !== "block") return;
  const holder = snap.pages
    .flatMap((p) => p.cards.map((c) => ({ page: p, card: c })))
    .find(({ card }) =>
      card.blocks.some((b) => anchorMatchesBlock(host.blockId, card.id, (b as { id: string }).id)),
    );
  if (!holder) return;
  const go = (): void => {
    showGuidePane();
    if (holder.card.collapsed) {
      api.action(reviewId, { kind: "collapse", cardId: holder.card.id, collapsed: false }).catch(() => {});
    }
    window.setTimeout(() => {
      const blockId = host.blockId.includes("#") ? host.blockId.split("#")[1] : host.blockId;
      requestGuideBlock(holder.card.id, blockId);
      window.setTimeout(() => {
        document.getElementById(thread.id)?.scrollIntoView({ block: "center" });
      }, 200);
    }, 120);
  };
  if (holder.page.kind === "root") navigate(`/review/${reviewId}`);
  else navigate(`/review/${reviewId}/page/${encodeURIComponent(holder.page.id)}`);
  go();
}
