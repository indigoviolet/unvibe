/**
 * Load a review's snapshot into the store (issue #450): the kept copy
 * first (only when the store holds no snapshot for this review yet, so a
 * kept copy resolving after the fresh fetch never downgrades it), then
 * the fresh `GET /api/reviews/:id`, which replaces it and refreshes the
 * kept copy. A failed fetch keeps what's shown, except on 404 (deleted
 * review or data reset): the kept copy is dropped and the store cleared
 * for this review.
 *
 * Shared by the guide and the debug page: the review identity (title,
 * repo, PR) rides the snapshot, so any page that shows it must load it —
 * a debug page opened directly would otherwise name the review by its id.
 */
import { useEffect } from "react";
import { api, parseApiError } from "../api/client.js";
import { useReview } from "../state/store.js";
import { clearKeptSnapshot, loadKeptSnapshot, setKeptSnapshot, shouldApplyKept } from "./keptSnapshot.js";

export function useLoadReviewSnapshot(reviewId: string): void {
  const setSnapshot = useReview((s) => s.setSnapshot);
  useEffect(() => {
    let cancelled = false;
    loadKeptSnapshot(reviewId)
      .then((kept) => {
        if (cancelled || !kept) return;
        if (shouldApplyKept(useReview.getState().snapshot, reviewId)) setSnapshot(kept);
      })
      .catch(() => {
        // No kept copy: the caller's loading state stands in.
      });
    api
      .review(reviewId)
      .then((snap) => {
        if (cancelled) return;
        setSnapshot(snap);
        void setKeptSnapshot(reviewId, snap);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (parseApiError(err).status === 404) {
          void clearKeptSnapshot(reviewId);
          const cur = useReview.getState().snapshot;
          if (cur?.review.id === reviewId) useReview.getState().clear();
        }
        // Anything else (network, 5xx, review still opening) keeps
        // what's shown — kept or loading.
      });
    return () => {
      cancelled = true;
    };
  }, [reviewId, setSnapshot]);
}
