/**
 * Shared reply box (issue #136): the composer at the bottom of a comment
 * thread and of a conversation card.
 *
 * - Typed text is local state only (issue #444): keystrokes never touch
 *   the store or the server, so no save echo can overwrite newer text
 *   and no per-keystroke patch re-renders the review. A short debounced
 *   write (plus an unmount/blur flush) persists the draft to
 *   localStorage, keyed by review + annotation + box, so it survives
 *   reloads.
 * - A successful send or discard clears the box and its stored draft. A
 *   stale debounced write can never resurrect sent text: the pending
 *   write is cancelled and the clear is written last (keystroke
 *   generations: a send/discard consumes the current generation, and the
 *   unmount flush skips a consumed generation). A failed send keeps the
 *   text and re-arms its persist.
 * - Discard clears the box (the caller decides what else that means);
 *   Cmd/Ctrl+Enter sends.
 * - What Send does is the caller's `onSend` (agent `reply` action on Ask
 *   threads and conversation cards, plain comment reply on notes).
 */
import { useEffect, useRef, useState } from "react";
import { friendlyError } from "../api/client.js";
import { toast } from "../floating/Toast.js";
import { Button } from "../ui/index.js";
import { clearDraft, readDraft, writeDraft, type DraftSlot } from "./draftStorage.js";

interface Props {
  reviewId: string;
  annotationId: string;
  placeholder: string;
  /** Accessible name for the textarea. */
  ariaLabel: string;
  sendLabel: string;
  discardLabel: string;
  rows?: number;
  /** Send the text; the box clears on success. */
  onSend: (text: string) => Promise<unknown>;
  /** Discard action (clear the draft, or delete a new thread); the box clears on success. */
  onDiscard: () => Promise<unknown>;
  /** Follows the sending state (callers disable sibling controls with it). */
  onSendingChange?: (sending: boolean) => void;
  /**
   * Issue #271: disable Send while the reason holds (e.g. an answer is
   * still pending on a conversation card). The textarea stays editable
   * and the draft is kept; the tip says why.
   */
  sendDisabled?: boolean;
  sendDisabledTip?: string;
  /**
   * Keep Discard enabled with an empty box (a new thread's Discard
   * deletes the thread itself, so it must work before anything is typed).
   */
  allowEmptyDiscard?: boolean;
  /**
   * Issue #273: which box this is — a fresh thread's `reply` box or an
   * existing thread's `followup` box. Selects the localStorage slot; the
   * two boxes on a thread never share a draft.
   */
  slot?: DraftSlot;
  /**
   * Issue #364: Ask inside a thread uses this Reply box — the selected
   * quote rides as a removable chip instead of opening a second composer.
   */
  quoteChip?: string | null;
  onRemoveQuoteChip?: () => void;
}

export function ReplyBox({
  reviewId,
  annotationId,
  placeholder,
  ariaLabel,
  sendLabel,
  discardLabel,
  rows,
  onSend,
  onDiscard,
  onSendingChange,
  allowEmptyDiscard,
  sendDisabled,
  sendDisabledTip,
  slot,
  quoteChip,
  onRemoveQuoteChip,
}: Props) {
  const boxSlot = slot ?? "reply";
  const [draft, setDraft] = useState(() => readDraft(reviewId, annotationId, boxSlot));
  const [sending, setSending] = useState(false);
  const saveTimer = useRef<number | undefined>(undefined);
  // Keystroke generation: bumped on every change; a successful send or
  // discard records the generation it settled, so a debounce tick from
  // an earlier generation is stale and must never persist (it would
  // write the just-sent text back over the cleared draft).
  const seqRef = useRef(0);
  const clearedSeqRef = useRef(-1);
  const mountedRef = useRef({ annotationId, boxSlot });
  if (mountedRef.current.annotationId !== annotationId || mountedRef.current.boxSlot !== boxSlot) {
    mountedRef.current = { annotationId, boxSlot };
    setDraft(readDraft(reviewId, annotationId, boxSlot));
  }

  // Flush an unsent draft on unmount so debounced text is never lost —
  // but never a consumed one: since #203 the box unmounts while a sent
  // turn is being written, often before the send settles, and flushing
  // the sent text would resurrect it, so the remounted box (answer
  // arrived) would hold the sent text again. The check is the #195
  // generation rule: the current keystroke generation has been consumed
  // by a send/discard that has not since failed (a failure re-arms the
  // persist, lowering clearedSeq).
  const draftRef = useRef(draft);
  draftRef.current = draft;
  useEffect(
    () => () => {
      window.clearTimeout(saveTimer.current);
      const current = draftRef.current;
      const consumed = clearedSeqRef.current >= seqRef.current && seqRef.current > 0;
      if (!consumed && current.trim() !== "") {
        writeDraft(reviewId, annotationId, boxSlot, current);
      }
    },
    [reviewId, annotationId, boxSlot],
  );

  const setSendingBoth = (b: boolean): void => {
    setSending(b);
    onSendingChange?.(b);
  };

  const persistDraft = (value: string): void => {
    window.clearTimeout(saveTimer.current);
    const seq = seqRef.current;
    saveTimer.current = window.setTimeout(() => {
      // A send or discard consumed this keystroke: the text is
      // consumed, never persist it back.
      if (seq <= clearedSeqRef.current) return;
      writeDraft(reviewId, annotationId, boxSlot, value);
    }, 250);
  };

  // Consume the current text for a send or discard. The generation is
  // marked consumed *now* and the pending write cancelled, and the clear
  // is written last — so no stale tick can resurrect the sent text (#195).
  const consumeDraft = (): void => {
    window.clearTimeout(saveTimer.current);
    clearedSeqRef.current = seqRef.current;
    clearDraft(reviewId, annotationId, boxSlot);
  };

  // A failed send/discard keeps the text: re-arm its persist.
  const restoreDraftPersist = (): void => {
    clearedSeqRef.current = seqRef.current - 1;
    persistDraft(draftRef.current);
  };

  const handleDiscard = (): void => {
    if (sending) return;
    setSendingBoth(true);
    consumeDraft();
    onDiscard()
      .then(() => {
        clearedSeqRef.current = seqRef.current;
        setDraft("");
      })
      .catch((err: unknown) => {
        restoreDraftPersist();
        toast(`Couldn't clear the reply: ${friendlyError(err)}`);
      })
      .finally(() => setSendingBoth(false));
  };

  const handleSend = (): void => {
    const text = draft.trim();
    if (!text || sending || sendDisabled) return;
    setSendingBoth(true);
    consumeDraft();
    onSend(text)
      .then(() => {
        clearedSeqRef.current = seqRef.current;
        setDraft("");
      })
      .catch((err: unknown) => {
        restoreDraftPersist();
        toast(`Couldn't send the reply: ${friendlyError(err)}`);
      })
      .finally(() => setSendingBoth(false));
  };

  return (
    <div className="composer">
      {quoteChip ? (
        <div className="qchip" data-quote-chip={annotationId}>
          <span className="qchip-q">“{quoteChip}”</span>
          <button
            type="button"
            className="qchip-x"
            aria-label="Remove quote"
            data-tip="Remove quote"
            onClick={onRemoveQuoteChip}
          >
            ✕
          </button>
        </div>
      ) : null}
      <textarea
        id={`ta-${annotationId}`}
        rows={rows ?? 1}
        placeholder={placeholder}
        aria-label={ariaLabel}
        value={draft}
        onChange={(e) => {
          seqRef.current += 1;
          setDraft(e.target.value);
          persistDraft(e.target.value);
        }}
        onBlur={() => {
          // Flush the typed text when focus leaves (Send/Discard clear
          // after this, so the clear is still written last).
          const consumed = clearedSeqRef.current >= seqRef.current && seqRef.current > 0;
          if (!consumed && draftRef.current.trim() !== "") {
            window.clearTimeout(saveTimer.current);
            writeDraft(reviewId, annotationId, boxSlot, draftRef.current);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            handleSend();
          }
        }}
      />
      <div className="row">
        <Button
          variant="secondary"
          size="sm"
          type="button"
          data-discard={annotationId}
          data-tip={discardLabel}
          disabled={sending || (!allowEmptyDiscard && draft.trim() === "")}
          onClick={handleDiscard}
        >
          {discardLabel}
        </Button>
        <Button
          variant="primary"
          size="sm"
          type="button"
          data-send={annotationId}
          data-tip={sendDisabled ? sendDisabledTip : undefined}
          disabled={sending || draft.trim() === "" || sendDisabled}
          onClick={handleSend}
        >
          {sendLabel}
        </Button>
      </div>
    </div>
  );
}
