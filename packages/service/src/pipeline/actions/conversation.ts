/**
 * Conversation cards, issue #136 (Explain is Ask with a default question).
 *
 * One stored card holds a list of turns; a turn is a question plus its
 * answer stored as blocks. This module owns the shared fill path every
 * turn goes through — first Explain turns, reply turns, retries and
 * follow-up answers alike:
 *
 * - `runInFork` (streaming, citation check + one repair turn, usage,
 *   contribution handling), continuing on the card's session for later
 *   turns instead of forking again;
 * - diagram finalize + one repair turn (`finalizeFresh` / `repairDiagrams`,
 *   #130), so a diagram in any answer renders;
 * - failed-turn handling (`DegradedTurnError`, #51/#180): a turn that
 *   fails on observed facts (empty answer, dead review-tool connection)
 *   fails the job and leaves no blocks behind. The reply's wording is
 *   never judged.
 *
 * Prompts (slice 2): the first turn of both Explain and Ask uses the
 * merged `ask.md`; later turns on a live session use the short
 * `ask_turn.md` (change list + question only), while rebuilt sessions get
 * the full prompt with the stored turns as the transcript.
 *
 * This module also owns the `explain` / `ask` / `reply` / `retry`
 * actions: one stored card, created by either first question and
 * extended by turns.
 */
import { randomBytes } from "node:crypto";
import type { ActionAnchor, Anchor, Persona, Thread, Block, Job, Reply, ReviewSnapshot } from "@unvibe/shared";
import { JOB_PRIORITY, dedupeBlockIds, parseBlocks } from "@unvibe/shared";
import { buildAnchor, newAnnotationId } from "../../comments/threads.js";
import { nextReplySeq } from "@unvibe/shared";
import {
  excerptQuote,
  itemIdForAnchor,
  mirrorPromotedAnswer,
  recordInteraction,
  replyRefForId,
  turnsTextFor,
} from "../../interaction/index.js";
import { isReplayRunner } from "../../agent/factory.js";
import {
  anchorKey,
  baseVersionOf,
  cancelAnnotationJob,
  captureJobId,
  findActiveJob,
  getSnapshotOrThrow,
  minimalFollowupVariables,
  minimalTurnVariables,
  normalizeBlockAnchor,
  suppressFillError,
  type ActionContext,
} from "./common.js";
import { anchorSameHost } from "./explain-host.js";
import { probeConversationSessionFor } from "./ask-probe.js";
import { aliasCanonicalizer, remapAliasTargets } from "./validate-apply.js";
import { newCardForTurn } from "./events.js";
import { finalizeFresh, repairDiagrams } from "./diagram-finalize.js";
import { personaCardForAnchor, personaFor, variantFor } from "./persona.js";

/** Fresh answer id (`ans_<12 hex>`, assigned by the app). */
export function newTurnId(): string {
  return `ans_${randomBytes(6).toString("hex")}`;
}

/**
 * True when a reply still owns work: filling, failed, or job-attached
 * (issue #152: promote keeps exactly these replies on the link).
 */
export function isReplyUnsettled(r: Reply): boolean {
  return (
    ((r.working ?? "") !== "" && r.working !== null) ||
    ((r.error ?? "") !== "" && r.error !== null) ||
    r.jobId !== undefined
  );
}

/**
 * Threads that own fillable replies, plus promoted links still holding
 * unsettled replies (issue #152: opened as a page mid-fill, the fill
 * keeps running against the link's replies and mirrors onto the page
 * cards).
 */
export function holdsFillableReplies(ann: Thread | undefined): ann is Thread {
  if (!ann) return false;
  if (ann.type === "thread") return true;
  return ann.type === "link" && (ann.promotedReplies?.length ?? 0) > 0;
}

/**
 * The conversation card hosted on a hunk (issue #138), if the hunk's
 * idle summary has been activated. Matched by content hash: a hunk whose
 * content changed gets a new hash, so the old card stays with the old
 * version and is never drawn on the new hunk.
 */
export function hunkCardFor(
  snapshot: ReviewSnapshot,
  fileKey: string,
  contentHash: string,
): Thread | undefined {
  return (snapshot.annotations ?? []).find(
    (a) =>
      (a.type === "thread" || a.type === "link") &&
      a.anchor.host.kind === "hunk" &&
      a.anchor.host.fileKey === fileKey &&
      a.anchor.host.contentHash === contentHash,
  );
}

/**
 * Ensure the hunk's conversation card (issue #138): created from the
 * stored summary text with no agent call — the first turn carries the
 * default question and the summary parsed into blocks (so inline code
 * and citations render). Reuses and reopens the stored card when the
 * hunk is already activated. The card gets no session here; the first
 * reply in its reply box creates one.
 */
export async function ensureHunkCard(
  ctx: ActionContext,
  fileKey: string,
  contentHash: string,
): Promise<{ annotationId: string; replyId: string }> {
  const { reviews, reviewId } = ctx;
  const snapshot = getSnapshotOrThrow(reviews, reviewId);
  const file = (snapshot.files ?? []).find((f) => f.fileKey === fileKey);
  if (!file) throw new Error(`unknown file ${fileKey}`);
  if (!file.hunks.some((h) => h.contentHash === contentHash)) {
    throw new Error(`unknown hunk ${fileKey}:${contentHash}`);
  }
  const summary = (snapshot.hunkStates ?? []).find((s) => s.contentHash === contentHash)?.summary?.trim();
  if (!summary) throw new Error(`hunk ${fileKey}:${contentHash} has no summary yet`);
  const existing = hunkCardFor(snapshot, fileKey, contentHash);
  if (existing) {
    if (!existing.open) {
      await reviews.mutate(reviewId, (draft) => {
        const target = (draft.annotations as unknown as Thread[]).find((a) => a.id === existing.id);
        if (target) target.open = true;
      });
    }
    const firstTurn = (existing.replies ?? [])[0];
    if (!firstTurn) throw new Error(`hunk card ${existing.id} has no replies`);
    return { annotationId: existing.id, replyId: firstTurn.id };
  }
  const version = snapshot.version.n;
  const annotationId = newAnnotationId();
  const replyId = newTurnId();
  const blocks = parseBlocks(summary) as Block[];
  if (blocks.length === 0) throw new Error(`hunk ${fileKey}:${contentHash} summary produced no content`);
  const turn: Reply = {
    id: replyId,
    seq: 1,
    kind: "explain",
    who: "agent",
    question: null,
    blocks,
    revision: 1,
    undoStack: [],
    working: null,
  };
  await reviews.mutate(reviewId, (draft) => {
    (draft.annotations as unknown as Thread[]).push({
      id: annotationId,
      type: "thread",
      anchor: {
        host: { kind: "hunk", fileKey, contentHash },
        quotedText: "",
        prefix: "",
        suffix: "",
        position: 0,
        version,
      },
      open: true,
      pinned: true,
      replies: [turn],
      post: false,
    } as unknown as Thread);
  });
  return { annotationId, replyId };
}

/**
 * `hunk_card`: the explicit hunk control (issue #138). Activates the
 * hunk's idle summary into its conversation card — or reopens it — with
 * no agent call. Selecting summary text and choosing Explain/Ask reaches
 * the same card through those actions with a hunk anchor.
 */
export async function hunkCardAction(
  ctx: ActionContext,
  fileKey: string,
  contentHash: string,
): Promise<{ annotationId: string; replyId: string }> {
  return ensureHunkCard(ctx, fileKey, contentHash);
}

/**
 * Create a conversation card with its first turn in the working state.
 * `question` is null for Explain (the default question), else the
 * reader's text. Returns the card + turn ids.
 */
export async function createConversationCard(
  ctx: ActionContext,
  anchor: Anchor,
  question: string | null,
  workingLabel: string,
  kind: "ask" | "explain" = "ask",
): Promise<{ annotationId: string; replyId: string }> {
  const { reviews, reviewId } = ctx;
  const annotationId = newAnnotationId();
  const replyId = newTurnId();
  const turn: Reply = {
    id: replyId,
    seq: 1,
    kind,
    who: "agent",
    question,
    blocks: [],
    revision: 1,
    undoStack: [],
    working: workingLabel,
  };
  await reviews.mutate(reviewId, (draft) => {
    draft.annotations.push({
      id: annotationId,
      type: "thread",
      anchor,
      open: true,
      // Issue #204: new Explain/Ask threads open pinned inline.
      pinned: true,
      replies: [turn],
      post: false,
      working: workingLabel,
    } as unknown as Thread);
  });
  return { annotationId, replyId };
}

/** Push a follow-up reply in the working state onto an open thread. */
export async function pushConversationTurn(
  ctx: ActionContext,
  annotationId: string,
  question: string,
  workingLabel: string,
  kind: "ask" | "explain" = "ask",
): Promise<string> {
  const { reviews, reviewId } = ctx;
  const replyId = newTurnId();
  await reviews.mutate(reviewId, (draft) => {
    const found = (draft.annotations as unknown as Thread[]).find((a) => a.id === annotationId);
    if (!found || (found.type !== "thread" && found.type !== "link")) throw new Error(`unknown conversation ${annotationId}`);
    const last = (found.replies ?? [])[(found.replies ?? []).length - 1];
    if (last?.error) {
      throw new Error(`this conversation has a failed turn; retry it first`);
    }
    // Issue #365: the stable per-thread sequence is stamped at creation
    // and never reused, so `ann:<thread>#r<seq>` survives deletes.
    const seq = nextReplySeq((found.replies ?? []) as Reply[]);
    (found.replies ?? []).push({
      id: replyId,
      seq,
      kind,
      who: "agent",
      question,
      blocks: [],
      revision: 1,
      undoStack: [],
      working: workingLabel,
    } as Reply);
    found.working = workingLabel;
    found.error = null;
    found.open = true;
  });
  return replyId;
}

export interface ConversationTurnOptions {
  anchor: Anchor;
  /**
   * `ask` for first turns (both questions) and rebuilt sessions
   * (with the stored turns as the transcript); `ask_turn` for
   * follow-ups on a live or loaded session (issue #143: only what is
   * new — the turn's own reply ID plus its thread ID, the question
   * and changed hunks; a quote chip adds its quote, item ID and
   * offsets). Both are minimal (issue #365): no card, block,
   * thread-transcript or shared-log text.
   */
  template: "ask" | "ask_turn";
  /** User question text (L4 message + echo-strip candidate). */
  message: string;
  /**
   * Issue #365: in-thread turns quote the chip's selected text, not
   * the thread anchor's. First turns always use the anchor quote.
   */
  quoteOverride?: string;
  /**
   * Issue #365: in-thread turns address the source reply
   * (`ann:<thread>#r<seq>`), not the thread anchor's item.
   */
  itemIdOverride?: string;
  /** Issue #365: the chip's recorded offsets win over the anchor's. */
  offsetsOverride?: { start: number; end: number };
  /**
   * Issue #349 step 2: answer as this persona (its model and lens),
   * continuing its own session for the card. `personaCardId` is the
   * guide card the version belongs to; the prompt carries the variant's
   * text instead of the guide's.
   */
  persona?: import("@unvibe/shared").Persona;
  /** Guide card id the persona version belongs to (with `persona`). */
  personaCardId?: string;
  /**
   * Stored turns rendered as "conversation so far", sent instead of the
   * empty thread when the session was rebuilt (restart, idle close) and
   * the agent never saw the earlier turns. Only with template `ask`.
   */
  transcript?: string;
  /** Continue on this session instead of forking (later turns, live session). */
  continueSessionId?: string;
  dedupeKey?: { anchor: string; requestKind: string; revision?: number; baseVersion: string };
  skipDedupe?: boolean;
  echoCandidates: string[];
  /**
   * Replay marker kind: `explain` for default-question first turns,
   * `ask` for everything else (matches the recorded kinds).
   */
  replayKind: "explain" | "ask";
  /** Human label for the repair-turn prompt (question, else `Explain: <quote>`). */
  cardLabel: string;
  workingLabel: string;
}

/**
 * Fill an existing turn via `runInFork`. The turn keeps its id (retry
 * fills in place). Returns the job id when the job started in time.
 */
export async function runConversationTurn(
  ctx: ActionContext,
  annotationId: string,
  replyId: string,
  opts: ConversationTurnOptions,
): Promise<{ jobId?: string; deduplicated?: boolean }> {
  const { pipeline, reviews, reviewId } = ctx;
  const live = getSnapshotOrThrow(reviews, reviewId);
  const key = opts.dedupeKey ?? {
    anchor: `ann:${annotationId}:${opts.message.slice(0, 80)}`,
    requestKind: "ask",
    baseVersion: baseVersionOf(live),
  };
  if (!opts.skipDedupe) {
    const active = findActiveJob(ctx.jobs, reviewId, key);
    if (active) return { jobId: active.id, deduplicated: true };
  }

  // Reset to the working state (retry clears a visible error here). The
  // turn's blocks are cleared too: a failed attempt's streamed partials
  // are not a finished answer (#270), so the refill starts clean and can
  // never concatenate the failed output with the new one.
  // Promoted links still holding turns fill the same way (issue #152).
  await reviews.mutate(reviewId, (draft) => {
    const found = (draft.annotations as unknown as Thread[]).find((a) => a.id === annotationId);
    const turn = holdsFillableReplies(found) ? (found.replies ?? []).find((t) => t.id === replyId) : undefined;
    if (!found || !turn) return;
    found.working = opts.workingLabel;
    found.error = null;
    if (found.type === "thread") found.open = true;
    turn.working = opts.workingLabel;
    turn.error = null;
    turn.blocks = [];
    mirrorPromotedAnswer(draft, replyId);
  });

  const latest = getSnapshotOrThrow(reviews, reviewId);
  // Issue #365: minimal turns.
  // - First turns and rebuilt sessions (`ask`) carry the quote, the
  //   exact item ID, the offsets and the question, plus changed hunk
  //   IDs only when the code moved since the anchor version. `ask`
  //   carries the stored turns only when the caller passes them
  //   (rebuilt sessions, which never saw the earlier turns); first
  //   turns send "(none)".
  // - Follow-ups on a live or loaded session (`ask_turn`, issue #143)
  //   carry only what is new: the turn's own reply ID plus the thread
  //   ID it follows, the question, and changed hunks. The anchor quote
  //   never rides along — the session already holds it — except with
  //   a quote chip, which carries its own quote, item ID and offsets.
  // Card, block, thread-transcript or shared-log text never rides
  // along: the model fetches what it needs with `get_item` + code tools.
  const minimalInput = {
    message: opts.message,
    ...(opts.quoteOverride !== undefined ? { quoteOverride: opts.quoteOverride } : {}),
    ...(opts.itemIdOverride !== undefined ? { itemIdOverride: opts.itemIdOverride } : {}),
    ...(opts.offsetsOverride !== undefined ? { offsetsOverride: opts.offsetsOverride } : {}),
  };
  let variables: Record<string, unknown>;
  // Issue #458: an over-window thread session is not resumed — the turn
  // replays compactly on a fresh fork instead (see below).
  let template = opts.template;
  let continueSessionId = opts.continueSessionId;
  if (opts.template === "ask_turn") {
    const thread = latest.annotations.find((a) => a.id === annotationId);
    if (!thread || (thread.type !== "thread" && thread.type !== "link")) {
      throw new Error(`unknown conversation ${annotationId}`);
    }
    const followupVars = minimalFollowupVariables(latest, thread, replyId, opts.anchor, {
      message: opts.message,
      // A chip follow-up resends its own selection (quote, item ID,
      // offsets); a plain follow-up sends none of those.
      ...(opts.quoteOverride !== undefined || opts.itemIdOverride !== undefined
        ? {
            chip: {
              quote: opts.quoteOverride ?? opts.anchor.quotedText,
              itemId: opts.itemIdOverride ?? itemIdForAnchor(latest, opts.anchor),
              ...(opts.offsetsOverride !== undefined ? { offsets: opts.offsetsOverride } : {}),
            },
          }
        : {}),
    });
    if (
      continueSessionId !== undefined &&
      ctx.sessions?.sessionOverBudget(continueSessionId, JSON.stringify(followupVars).length + 4000) === true
    ) {
      // The thread session outgrew the window (the #458 failure: the
      // follow-up's own prompt is small but the resumed history is
      // over). Fork fresh off the current base and replay the earlier
      // turns compactly — questions and answers, not tool results —
      // through the full first-turn prompt. The fork path re-checks
      // the base budget itself.
      template = "ask";
      continueSessionId = undefined;
      variables = minimalTurnVariables(latest, opts.anchor, {
        ...minimalInput,
        threadText: turnsTextFor(thread),
        thread,
      });
    } else {
      variables = followupVars;
    }
  } else {
    // Issue #458: the thread, when one exists yet, narrows the
    // changed-hunks list to hunks this thread is about.
    const owner = latest.annotations.find((a) => a.id === annotationId);
    variables = minimalTurnVariables(latest, opts.anchor, {
      ...minimalInput,
      threadText: opts.transcript ?? "(none)",
      ...(owner && (owner.type === "thread" || owner.type === "link") ? { thread: owner } : {}),
    });
  }
  const capture = captureJobId();
  // Issue #453: finished-block high-water mark for the onPartial gate
  // below (persist only when the count grows). Per turn by closure.
  let lastPartialBlocks = 0;
  const replay = isReplayRunner(pipeline.runner) ? { kind: opts.replayKind } : undefined;
  // Connection retry (#51): a continued turn that observably hits a dead
  // review-MCP URL falls back to a fresh fork with the full first-turn
  // prompt (the short follow-up prompt assumes the live session's
  // history). Only built for continued turns; anything else retries on
  // a fresh fork already. The transcript is the stored turns as text
  // (`threadTextFor` renders comment messages, not turns).
  const retryOwner = continueSessionId ? latest.annotations.find((a) => a.id === annotationId) : undefined;
  // The retry is a full first-turn prompt: minimal variables plus the
  // stored turns (which the short follow-up prompt assumes as live
  // history). Tombstoned turns stay out of the transcript.
  const retryVariables = retryOwner
    ? minimalTurnVariables(latest, opts.anchor, {
        ...minimalInput,
        threadText: turnsTextFor(retryOwner),
        thread: retryOwner,
      })
    : undefined;

  const done = pipeline.runInFork({
    reviewId,
    kind: "ask",
    template,
    variables,
    priority: JOB_PRIORITY.userRequested,
    ...(opts.persona ? { persona: opts.persona } : {}),
    dedupeKey: key,
    annotationId,
    // Persistent conversation: the next turn's change list resumes from
    // this turn's cursor (sharedctx wire advances it only on success).
    conversationKey: annotationId,
    ...(continueSessionId ? { continueSessionId } : {}),
    retryTemplate: "ask",
    ...(retryVariables ? { retryVariables } : {}),
    // Issue #50: the app shows the selection in the card header; a body
    // line that merely repeats it is dropped when the reply is parsed.
    echoCandidates: opts.echoCandidates,
    ...(replay ? { replay } : {}),
    onJob: (job: Job) => {
      capture.onJob(job);
      void reviews
        .mutate(reviewId, (draft) => {
          const found = (draft.annotations as unknown as Thread[]).find((a) => a.id === annotationId);
          if (found) {
            found.jobId = job.id;
            const turn = holdsFillableReplies(found) ? (found.replies ?? []).find((t) => t.id === replyId) : undefined;
            if (turn) turn.jobId = job.id;
          }
        })
        .catch(() => {});
    },
    onPartial: (cards) => {
      // Stream finished cards into the turn as blocks. A multi-card
      // reply repeats block IDs across cards (#116): dedupe so one anchor
      // matches one block.
      const blocks = dedupeBlockIds(cards.flatMap((c) => c.blocks));
      if (blocks.length === 0) return;
      // Issue #453: persist only when the finished block count grows —
      // not on every text delta that merely extends the last block. The
      // streaming text stays live through WS text events; the snapshot
      // catches up here and at the final apply.
      if (blocks.length <= lastPartialBlocks) return;
      lastPartialBlocks = blocks.length;
      void reviews
        .mutate(reviewId, (draft) => {
          const found = (draft.annotations as unknown as Thread[]).find((a) => a.id === annotationId);
          const turn = holdsFillableReplies(found) ? (found.replies ?? []).find((t) => t.id === replyId) : undefined;
          if (turn && !turn.error) {
            turn.blocks = blocks as Block[];
            // Promoted mid-fill (issue #152): the page card is the
            // visible copy, so every partial lands there too.
            mirrorPromotedAnswer(draft, replyId);
          }
        }, "conversation-partial")
        .catch(() => {});
    },
  });

  // Fail-fast (no job ever enqueued, e.g. UNVIBE_AGENT=none): surface
  // the fill error in the HTTP response itself so the UI can show the
  // clear "no agent configured" state. Normal job errors stay on the job.
  // Handlers return the fill error (or null); the no-job branch awaits
  // the handler so the response carries a settled outcome.
  const handled: Promise<string | null> = done.then(
    async (res): Promise<string | null> => {
      // The job (if any) already reported via onJob; unblock the HTTP
      // response even when no job was ever enqueued (fail-fast agent).
      capture.settled();
      const blocks = res.cards.flatMap((c) => c.blocks) as Block[];
      // Stored targets are canonical (real file keys); repaired tokens
      // resolve to their fix, unverified stay flagged (PRD §4.5). Dedupe
      // repeated block IDs from multi-card replies (#116).
      const canon = aliasCanonicalizer(getSnapshotOrThrow(reviews, reviewId), ctx.fixturesDir);
      const fixed = dedupeBlockIds(remapAliasTargets(blocks, res.validation.tokens, canon));
      // Inline diagrams go through the same finalize + one repair turn as
      // Add-diagram blocks (#130), so stored blocks carry a real status.
      // A failed repair keeps the error-status blocks; the card prose is
      // unaffected.
      let stored: Block[];
      {
        const first = await finalizeFresh(ctx, fixed);
        if (first.needsRepair) {
          try {
            const repaired = await repairDiagrams(
              ctx,
              {
                card: opts.cardLabel,
                dedupeAnchor: `ann:${annotationId}`,
                requestKind: "ask-diagram-repair",
                annotationId,
                conversationKey: annotationId,
                echoCandidates: opts.echoCandidates,
              },
              first.blocks,
              first.messages,
            );
            stored = (await finalizeFresh(ctx, repaired)).blocks;
          } catch {
            stored = first.blocks;
          }
        } else {
          stored = first.blocks;
        }
      }
      await reviews.mutate(reviewId, (draft) => {
        const found = (draft.annotations as unknown as Thread[]).find((a) => a.id === annotationId);
        const turn = holdsFillableReplies(found) ? (found.replies ?? []).find((t) => t.id === replyId) : undefined;
        if (!found || !turn) return;
        // Promoted links are "closed" by shape but the fill lands
        // normally (issue #152): only real conversations take the
        // closed-while-filling branch.
        if (found.type === "thread" && !found.open && turn.blocks.length > 0) {
          // Closed while filling: keep the content for the dotted-link preview.
          turn.blocks = stored;
          turn.revision += 1;
          turn.working = null;
          found.working = null;
          return;
        }
        turn.blocks = stored;
        turn.revision += 1;
        turn.working = null;
        turn.error = null;
        turn.jobId = undefined;
        found.working = null;
        found.error = null;
        found.jobId = undefined;
        // Promoted mid-fill: the page card is the visible copy.
        mirrorPromotedAnswer(draft, replyId);
      }, "conversation-final");
      // New turn content enters the log in full (PRD §9.3 `new-card`).
      // Awaited so tests observe the entry once the fill settles. Runs
      // before the promoted-turn drop below: the event is built from the
      // link's turns, which a settled promote then moves off the link.
      try {
        const jobId = (await capture.wait())?.id;
        const sessionId = jobId ? ctx.jobs.get(jobId)?.sessionId : undefined;
        const snap = getSnapshotOrThrow(reviews, reviewId);
        const filled = snap.annotations.find((a) => a.id === annotationId);
        // The card's session may have been rebuilt under a new id while
        // the turn ran: store what the job actually used — unless the
        // turns already moved off a settled promoted link.
        const stillOwnsTurn = (filled?.replies ?? []).some((t) => t.id === replyId);
        if (sessionId && filled && stillOwnsTurn && filled.sessionId !== sessionId) {
          await reviews.mutate(reviewId, (draft) => {
            const target = (draft.annotations as unknown as Thread[]).find((a) => a.id === annotationId);
            if (target && (target.replies ?? []).some((t) => t.id === replyId)) target.sessionId = sessionId;
          });
        }
        const event = filled ? newCardForTurn(reviewId, snap, filled, replyId, sessionId) : null;
        if (event) await recordInteraction(event);
      } catch {
        // Logging never fails the action.
      }
      // A promoted turn that just settled may be the last one the link
      // owns: with nothing left to fill or retry, the turns move off the
      // link (the page holds the content) and the session closes, since
      // pages have no reply box.
      await dropSettledPromotedTurns(ctx, annotationId);
      return null;
    },
    async (err: Error): Promise<string | null> => {
      capture.settled();
      if (await suppressFillError(ctx, annotationId)) return null;
      const message = err instanceof Error ? err.message : String(err);
      await reviews.mutate(reviewId, (draft) => {
        const found = (draft.annotations as unknown as Thread[]).find((a) => a.id === annotationId);
        const turn = holdsFillableReplies(found) ? (found.replies ?? []).find((t) => t.id === replyId) : undefined;
        if (!found || !turn) return;
        found.working = null;
        turn.working = null;
        found.error = message;
        turn.error = message;
        // A failed turn must leave no answer behind: streamed partials
        // (a cut-off citation, a partial trailing block) are not a
        // finished answer (#51, #270). The raw output stays on the job
        // for the Debug page; the card shows the banner plus Retry.
        turn.blocks = [];
        // A failed promoted turn stays retryable from the page: its
        // (emptied) blocks still mirror (issue #152).
        mirrorPromotedAnswer(draft, replyId);
      }, "conversation-error");
      // Failures produce no shared knowledge: visible error only, no log.
      return message;
    },
  );

  const job = await capture.wait();
  if (job) {
    // A late handler throw must never become an unhandled rejection.
    handled.catch(() => {});
    return { jobId: job.id };
  }
  // No job: the fill settled inline (fail-fast agent). Its error, if any,
  // is already on the turn's visible error state, so the response stays
  // 200 with no job to stream on.
  await handled;
  return {};
}

/** Cancel the job filling a conversation turn (used by close/delete). */
export function cancelConversationJob(ctx: ActionContext, snapshot: { annotations: Thread[] }, annotationId: string): void {
  const found = snapshot.annotations.find((a) => a.id === annotationId);
  const turnJob = holdsFillableReplies(found)
    ? [...(found.replies ?? [])].reverse().find((t) => t.jobId)?.jobId
    : undefined;
  cancelAnnotationJob(ctx.jobs, ctx.reviewId, found?.jobId ?? turnJob);
}

/**
 * Drop a promoted link's turns once every moved turn has settled
 * successfully (issue #152): the page holds the content, the session
 * closes since pages have no reply box. Failed turns stay for Retry.
 */
export async function dropSettledPromotedTurns(ctx: ActionContext, annotationId: string): Promise<void> {
  const { reviews, reviewId } = ctx;
  const snapshot = getSnapshotOrThrow(reviews, reviewId);
  const found = snapshot.annotations.find((a) => a.id === annotationId);
  if (!found || found.type !== "link" || (found.replies?.length ?? 0) === 0) return;
  if ((found.replies ?? []).some(isReplyUnsettled)) return;
  const sessionId = found.sessionId;
  await reviews.mutate(reviewId, (draft) => {
    const target = (draft.annotations as unknown as Thread[]).find((a) => a.id === annotationId);
    if (!target || target.type !== "link") return;
    if ((target.replies ?? []).some(isReplyUnsettled)) return;
    target.replies = [];
    delete (target as { promotedReplies?: unknown }).promotedReplies;
    delete (target as { sessionId?: unknown }).sessionId;
  });
  // The card's session belongs to the card: close it so it does not linger.
  if (sessionId && ctx.sessions) {
    try {
      await ctx.sessions.closeConversation(sessionId);
    } catch {
      // best-effort
    }
  }
}

export interface ExplainRequest {
  quote: string;
  anchor?: ActionAnchor;
  /** Issue #166: the client's recorded selection offsets, when selected. */
  offsets?: { start: number; end: number };
  /** Issue #273: append inside this thread instead of starting a new one. */
  threadId?: string;
  /** Reply the selection came from; gets the in-thread link to the new reply. */
  sourceReplyId?: string;
  /** Issue #349 step 2: open on a persona's version (answered by that persona). */
  personaId?: string;
}

export interface AskRequest {
  quote: string;
  anchor?: ActionAnchor;
  message: string;
  /** Issue #166: the client's recorded selection offsets, when selected. */
  offsets?: { start: number; end: number };
  /** Issue #273: append inside this thread instead of starting a new one. */
  threadId?: string;
  /** Reply the selection came from; gets the in-thread link to the new reply. */
  sourceReplyId?: string;
  /** Issue #349 step 2: open on a persona's version (answered by that persona). */
  personaId?: string;
}

/**
 * Issue #349 step 2: the persona owning a thread (its model and lens
 * answer every turn), resolved from the thread's stored persona. The
 * persona's card is `thread.personaCardId`. Null when the thread is a
 * guide thread (or the persona was deleted since).
 */
export function personaForThread(
  ctx: Pick<ActionContext, "settings">,
  thread: Pick<Thread, "personaId"> | undefined,
): Persona | null {
  const personaId = thread?.personaId;
  if (!personaId || !ctx.settings) return null;
  const found = ctx.settings.get().personas?.find((p) => p.id === personaId) ?? null;
  if (!found || !found.enabled) return null;
  return found;
}

/** New reply id alias (replies use `ans_…`). */
export const newReplyId = newTurnId;

/** The default question, fixed in code (the merged prompt takes it as the message). */
export const DEFAULT_QUESTION = "Explain this.";

function questionEchoCandidates(quote: string, message: string): string[] {
  // Issue #50: the app shows the selection in the card header, and a
  // first-turn question in the answer heading; a body line that merely
  // repeats either is dropped when the reply is parsed.
  return [quote, message];
}

/**
 * Issue #273: append an agent reply inside an existing thread. The new
 * reply carries `kind`/`question`; the source reply (when given) gets
 * `linkTo`/`linkText` pointing at it so the selected text hyperlinks to
 * the answer. Returns the thread + new reply ids.
 */
async function appendInThreadReply(
  ctx: ActionContext,
  threadId: string,
  kind: "ask" | "explain",
  question: string | null,
  message: string,
  quote: string,
  sourceReplyId?: string,
  workingLabel?: string,
  replayKind?: "ask" | "explain",
  cardLabel?: string,
  /** Issue #365: the chip's recorded offsets travel on the turn. */
  offsets?: { start: number; end: number },
): Promise<{ annotationId: string; replyId: string; jobId?: string; deduplicated?: boolean }> {
  const { reviews, reviewId } = ctx;
  const snapshot = getSnapshotOrThrow(reviews, reviewId);
  const thread = snapshot.annotations.find((a) => a.id === threadId);
  if (!thread || (thread.type !== "thread" && thread.type !== "link")) {
    throw new Error(`unknown thread ${threadId}`);
  }
  const label = workingLabel ?? (kind === "explain" ? "Thinking" : "Writing answer");
  const replyId = await pushConversationTurn(ctx, threadId, question ?? message, label, kind);
  if (sourceReplyId) {
    await reviews.mutate(reviewId, (draft) => {
      const target = (draft.annotations as unknown as Thread[]).find((a) => a.id === threadId);
      const src = target?.replies.find((r) => r.id === sourceReplyId);
      if (src) {
        src.linkTo = replyId;
        src.linkText = quote.slice(0, 200);
      }
      const created = target?.replies.find((r) => r.id === replyId);
      if (created && quote && kind === "explain" && (created.question ?? "") === "") {
        created.question = quote.slice(0, 240);
      }
    });
  }
  const live = getSnapshotOrThrow(reviews, reviewId);
  const ann = live.annotations.find((a) => a.id === threadId)!;
  // Issue #365: in-thread turns address the source reply exactly
  // (`ann:<thread>#r<seq>`); without a chip they address the anchor.
  // An unknown source reply (deleted mid-flight) falls back to the anchor.
  const itemId = sourceReplyId
    ? (replyRefForId(ann, sourceReplyId) ?? itemIdForAnchor(live, ann.anchor))
    : itemIdForAnchor(live, ann.anchor);
  const probe = await probeConversationSessionFor(ctx, ann);
  const isLive = probe.continueSessionId !== undefined && !probe.rebuilt;
  // Issue #349 step 2: threads opened on a persona's version stay on
  // that persona (its model and lens), in its own session for the card.
  const threadPersona = personaForThread(ctx, ann);
  const res = await runConversationTurn(ctx, threadId, replyId, {
    anchor: ann.anchor,
    template: isLive ? "ask_turn" : "ask",
    message,
    quoteOverride: quote,
    itemIdOverride: itemId,
    ...(offsets ? { offsetsOverride: offsets } : {}),
    ...(probe.transcript !== undefined && !isLive ? { transcript: probe.transcript } : {}),
    ...(probe.continueSessionId ? { continueSessionId: probe.continueSessionId } : {}),
    ...(threadPersona && ann.personaCardId
      ? { persona: threadPersona, personaCardId: ann.personaCardId }
      : {}),
    skipDedupe: true,
    echoCandidates: questionEchoCandidates(quote, message),
    replayKind: replayKind ?? (kind === "explain" ? "explain" : "ask"),
    cardLabel: cardLabel ?? message,
    workingLabel: label,
  });
  return { annotationId: threadId, replyId, ...res };
}

export async function explainAction(
  ctx: ActionContext,
  req: ExplainRequest,
): Promise<{ annotationId: string; replyId: string; jobId?: string; deduplicated?: boolean; reused?: boolean }> {
  const { reviews, reviewId } = ctx;
  // Empty quotes are legal: the anchor still scopes the turn.
  if (typeof req.quote !== "string") throw new Error("quote is required");
  // Issue #273: inside a thread, Explain appends a reply there (never a nested box).
  if (req.threadId) {
    return appendInThreadReply(ctx, req.threadId, "explain", req.quote, DEFAULT_QUESTION, req.quote, req.sourceReplyId, "Thinking", "explain", `Explain: ${excerptQuote(req.quote)}`, req.offsets);
  }
  if (!req.anchor) throw new Error("anchor is required");
  // Issue #138: a hunk anchor activates the hunk's idle summary into a
  // thread (no agent call), then this same Explain appends inside that
  // thread on the selected summary text.
  if (req.anchor.where === "hunk") {
    const ensured = await ensureHunkCard(ctx, req.anchor.fileKey, req.anchor.contentHash);
    // Issue #166: the recorded offsets belong to the idle summary text —
    // dropped here; the in-thread reply places by text match.
    return explainAction(ctx, {
      quote: req.quote,
      threadId: ensured.annotationId,
      sourceReplyId: ensured.replyId,
    });
  }
  const before = getSnapshotOrThrow(reviews, reviewId);
  const normalized = normalizeBlockAnchor(before, req.anchor);
  // Validate the host exists (buildAnchor throws on unknown hosts).
  const anchor = buildAnchor(before, normalized, req.quote, {
    ...(req.offsets !== undefined
      ? { startOffset: req.offsets.start, endOffset: req.offsets.end }
      : {}),
  });
  // Issue #349 step 2: a persona Explain opens on that persona's version
  // of the card (answered by the persona). Guide threads keep today's
  // keys so the two never dedupe against each other.
  const persona = req.personaId ? personaFor(ctx, req.personaId) : undefined;
  const personaCardId = req.personaId ? personaCardForAnchor(before, anchor) : null;
  if (req.personaId) {
    if (!persona || !personaCardId) throw new Error(`persona ${req.personaId} cannot answer here`);
    if (!variantFor(before, personaCardId, req.personaId)) {
      throw new Error(`persona ${req.personaId} has not run on card ${personaCardId} yet`);
    }
  }
  const key = {
    anchor: `${persona ? `persona:${req.personaId}:` : ""}${anchorKey(normalized)}:${req.quote.slice(0, 80)}`,
    requestKind: "explain",
    baseVersion: baseVersionOf(before),
  };

  // Dedupe: identical active request, or an already-stored identical card.
  const active = findActiveJob(ctx.jobs, reviewId, key);
  if (active) {
    const existing = before.annotations.find(
      (a) => (a.type === "thread" || a.type === "link") && a.anchor.quotedText === req.quote && a.jobId === active.id,
    );
    return {
      annotationId: existing?.id ?? "",
      replyId: existing?.replies?.[0]?.id ?? "",
      jobId: active.id,
      deduplicated: true,
    };
  }
  // PRD §12 reuse (#10): the same anchor+quote on the same base version
  // reopens the stored card instead of generating a second one. Closed
  // cards reopen (dotted-link → expand in place); deleted cards
  // are gone so a repeat is legitimately a new request. A new base version
  // (new commits) invalidates: anchor.version must match current version.
  const storedDup = before.annotations.find(
    (a) =>
      (a.type === "thread" || a.type === "link") &&
      a.anchor.quotedText === req.quote &&
      anchorSameHost(a.anchor, anchor) &&
      (a.personaId ?? null) === (req.personaId ?? null) &&
      a.anchor.version === before.version.n &&
      !a.error &&
      !(a.replies ?? []).some((t) => t.error) &&
      (a.replies ?? []).some((t) => t.kind !== "comment" && t.blocks.length > 0),
  );
  if (storedDup) {
    if (!storedDup.open) {
      await reviews.mutate(reviewId, (draft) => {
        const found = (draft.annotations as unknown as Thread[]).find((x) => x.id === storedDup.id);
        if (found) found.open = true;
      });
    }
    const firstAgent = (storedDup.replies ?? []).find((t) => t.kind !== "comment" && t.blocks.length > 0);
    return { annotationId: storedDup.id, replyId: firstAgent?.id ?? "", reused: true };
  }

  // Immediately visible working state.
  const { annotationId, replyId } = await createConversationCard(ctx, anchor, null, "Thinking", "explain");
  if (persona && personaCardId) {
    await reviews.mutate(reviewId, (draft) => {
      const found = (draft.annotations as unknown as Thread[]).find((a) => a.id === annotationId);
      if (found) {
        found.personaId = persona.id;
        found.personaCardId = personaCardId;
      }
    });
  }

  const res = await runConversationTurn(ctx, annotationId, replyId, {
    anchor,
    template: "ask",
    message: DEFAULT_QUESTION,
    ...(persona && personaCardId ? { persona, personaCardId } : {}),
    dedupeKey: key,
    echoCandidates: questionEchoCandidates(req.quote, DEFAULT_QUESTION),
    replayKind: "explain",
    cardLabel: `Explain: ${excerptQuote(req.quote)}`,
    workingLabel: "Thinking",
  });
  return { annotationId, replyId, ...res };
}

export async function askAction(
  ctx: ActionContext,
  req: AskRequest,
): Promise<{ annotationId: string; replyId: string; jobId?: string; deduplicated?: boolean; reused?: boolean }> {
  const { reviews, reviewId } = ctx;
  if (!req.message || req.message.trim() === "") throw new Error("ask message is required");
  // Empty quotes are legal: diff-line clicks and description flows often
  // carry no quote (the header falls back to file:line). Only the type is
  // enforced (the dispatcher 400s a missing quote).
  if (typeof req.quote !== "string") throw new Error("quote is required");
  // Issue #273: inside a thread, Ask appends a reply there (never a nested box).
  if (req.threadId) {
    return appendInThreadReply(ctx, req.threadId, "ask", req.message, req.message, req.quote, req.sourceReplyId, "Writing answer", "ask", req.message, req.offsets);
  }
  if (!req.anchor) throw new Error("anchor is required");
  // Issue #138: a hunk anchor activates the hunk's idle summary into a
  // thread (no agent call), then this same Ask appends inside that thread.
  if (req.anchor.where === "hunk") {
    const ensured = await ensureHunkCard(ctx, req.anchor.fileKey, req.anchor.contentHash);
    // Issue #166: recorded offsets belong to the idle summary text (see
    // the explain branch) — dropped here too.
    return askAction(ctx, {
      quote: req.quote,
      threadId: ensured.annotationId,
      sourceReplyId: ensured.replyId,
      message: req.message,
    });
  }
  const before = getSnapshotOrThrow(reviews, reviewId);
  const normalized = normalizeBlockAnchor(before, req.anchor);
  const anchor = buildAnchor(before, normalized, req.quote, {
    ...(req.offsets !== undefined
      ? { startOffset: req.offsets.start, endOffset: req.offsets.end }
      : {}),
  });
  // Issue #349 step 2: a persona Ask opens on that persona's version
  // of the card (answered by the persona). Guide threads keep today's
  // keys so the two never dedupe against each other.
  const persona = req.personaId ? personaFor(ctx, req.personaId) : undefined;
  const personaCardId = req.personaId ? personaCardForAnchor(before, anchor) : null;
  if (req.personaId) {
    if (!persona || !personaCardId) throw new Error(`persona ${req.personaId} cannot answer here`);
    if (!variantFor(before, personaCardId, req.personaId)) {
      throw new Error(`persona ${req.personaId} has not run on card ${personaCardId} yet`);
    }
  }
  // PRD §12 key (#10): the question itself is part of the identity — two
  // different messages on the same anchor must not share a job/result.
  const messageKey = req.message.trim().slice(0, 120);
  const key = {
    anchor: `${persona ? `persona:${req.personaId}:` : ""}${anchorKey(normalized)}:${req.quote.slice(0, 80)}:${messageKey}`,
    requestKind: "ask",
    baseVersion: baseVersionOf(before),
  };

  const active = findActiveJob(ctx.jobs, reviewId, key);
  if (active) {
    const existing = before.annotations.find(
      (a) => (a.type === "thread" || a.type === "link") && a.jobId === active.id,
    );
    return {
      annotationId: existing?.id ?? "",
      replyId: existing?.replies?.[0]?.id ?? "",
      jobId: active.id,
      deduplicated: true,
    };
  }

  // PRD §12 reuse (#10): the same message on the same anchor and base
  // version returns the stored card without an agent call. A different
  // message is legitimately a new request; a deleted card is gone so a
  // repeat is a new request; a new base version invalidates via
  // anchor.version.
  const storedDup = before.annotations.find((a) => {
    if (a.type !== "thread" && a.type !== "link") return false;
    if (a.anchor.quotedText !== req.quote) return false;
    if (!anchorSameHost(a.anchor, anchor)) return false;
    if ((a.personaId ?? null) !== (req.personaId ?? null)) return false;
    if (a.anchor.version !== before.version.n) return false;
    if (a.error || (a.replies ?? []).some((t) => t.error)) return false;
    const first = (a.replies ?? [])[0];
    if (!first || first.question?.trim() !== req.message.trim()) return false;
    return first.blocks.length > 0;
  });
  if (storedDup) {
    if (!storedDup.open) {
      await reviews.mutate(reviewId, (draft) => {
        const found = (draft.annotations as unknown as Thread[]).find((x) => x.id === storedDup.id);
        if (found) found.open = true;
      });
    }
    return { annotationId: storedDup.id, replyId: storedDup.replies?.[0]?.id ?? "", reused: true };
  }

  // Card with the reader's question as its first turn (guide cards start
  // open in place, like Explain).
  const { annotationId, replyId } = await createConversationCard(ctx, anchor, req.message, "Thinking");
  if (persona && personaCardId) {
    await reviews.mutate(reviewId, (draft) => {
      const found = (draft.annotations as unknown as Thread[]).find((a) => a.id === annotationId);
      if (found) {
        found.personaId = persona.id;
        found.personaCardId = personaCardId;
      }
    });
  }

  const res = await runConversationTurn(ctx, annotationId, replyId, {
    anchor,
    template: "ask",
    message: req.message,
    ...(persona && personaCardId ? { persona, personaCardId } : {}),
    dedupeKey: key,
    echoCandidates: questionEchoCandidates(req.quote, req.message),
    replayKind: "ask",
    cardLabel: req.message,
    workingLabel: "Thinking",
  });
  return { annotationId, replyId, ...res };
}

/**
 * `reply`: follow-up user message on a conversation card, added as a turn
 * on the card's session. A live session gets the short prompt (only what
 * is new); a dead one falls back to a fresh fork with the stored turns
 * as the transcript — same card, same reply.
 */
export async function replyAction(
  ctx: ActionContext,
  annotationId: string,
  message: string,
): Promise<{ annotationId: string; replyId: string; jobId?: string }> {
  const { reviews, reviewId } = ctx;
  if (!message || message.trim() === "") throw new Error("reply message is required");
  const before = getSnapshotOrThrow(reviews, reviewId);
  const card = before.annotations.find((a) => a.id === annotationId);
  if (!card || (card.type !== "thread" && card.type !== "link")) throw new Error(`unknown conversation ${annotationId}`);

  const replyId = await pushConversationTurn(ctx, annotationId, message, "Writing answer");
  // Issue #444: the Reply-box draft lives in the browser's localStorage
  // and the box clears itself on send — nothing server-side to clear.
  const probe = await probeConversationSessionFor(ctx, card);
  const live = probe.continueSessionId !== undefined && !probe.rebuilt;
  // Issue #349 step 2: a persona thread's reply stays on that persona.
  const threadPersona = personaForThread(ctx, card);
  const res = await runConversationTurn(ctx, annotationId, replyId, {
    anchor: card.anchor,
    template: live ? "ask_turn" : "ask",
    message,
    ...(probe.transcript !== undefined && !live ? { transcript: probe.transcript } : {}),
    ...(probe.continueSessionId ? { continueSessionId: probe.continueSessionId } : {}),
    ...(threadPersona && card.personaCardId
      ? { persona: threadPersona, personaCardId: card.personaCardId }
      : {}),
    skipDedupe: true,
    echoCandidates: [card.anchor.quotedText, message],
    replayKind: "ask",
    cardLabel: message,
    workingLabel: "Writing answer",
  });
  return { annotationId, replyId, ...res };
}

/**
 * `retry`: rebuild the failed fill on the *same* annotation id (the last
 * failed turn — usually the last turn, but a turn pushed while an
 * earlier one still filled can leave the failure behind it, #270). The
 * queue's own retry can't re-trigger the completion applier, so a
 * rebuild (same anchor/message, same session when live) is the correct
 * retry; the visible error clears when the new attempt starts.
 * Promoted links still holding turns retry the same way (issue #152):
 * the refill mirrors onto the page card.
 */
export async function retryAction(
  ctx: ActionContext,
  annotationId: string,
): Promise<{ annotationId: string; replyId: string; jobId?: string }> {
  const { reviews, reviewId } = ctx;
  const snapshot = getSnapshotOrThrow(reviews, reviewId);
  const found = snapshot.annotations.find((a) => a.id === annotationId);
  if (!holdsFillableReplies(found)) throw new Error(`unknown conversation ${annotationId}`);
  const replies = found.replies ?? [];
  if (replies.length === 0) throw new Error(`nothing to retry: this thread has no reply to retry`);
  // The banner shows on every failed reply, so Retry must work from any
  // of them: refill the last failed reply, not just the last one (#270).
  const last = [...replies].reverse().find((t) => t.error) ?? replies[replies.length - 1];
  if (!last.error && !found.error) throw new Error(`nothing to retry: this thread has no failed reply`);
  const firstTurn = last.question === null;
  const probe = await probeConversationSessionFor(ctx, found);
  // A retry behind a later turn never continues the live session: its
  // history already holds the later turns, so the refill forks fresh
  // with the stored turns as the transcript (#270).
  const isLatest = last.id === replies[replies.length - 1].id;
  const live = probe.continueSessionId !== undefined && !firstTurn && !probe.rebuilt && isLatest;
  const message = last.question ?? DEFAULT_QUESTION;
  // Issue #349 step 2: a persona thread's retry stays on that persona.
  const retryPersona = personaForThread(ctx, found);
  const res = await runConversationTurn(ctx, annotationId, last.id, {
    anchor: found.anchor,
    template: firstTurn ? "ask" : live ? "ask_turn" : "ask",
    message,
    ...(retryPersona && found.personaCardId
      ? { persona: retryPersona, personaCardId: found.personaCardId }
      : {}),
    ...(probe.transcript !== undefined && !live && !firstTurn ? { transcript: probe.transcript } : {}),
    ...(probe.continueSessionId && (live || probe.rebuilt) ? { continueSessionId: probe.continueSessionId } : {}),
    skipDedupe: true,
    echoCandidates: questionEchoCandidates(found.anchor.quotedText, message),
    replayKind: firstTurn ? "explain" : "ask",
    cardLabel: firstTurn ? `Explain: ${excerptQuote(found.anchor.quotedText ?? "")}` : message,
    workingLabel: firstTurn ? "Thinking" : "Writing answer",
  });
  if (res.jobId && found.type === "link") {
    // Retry on a promoted link refills the page: the job moves to the
    // mapped card with the content (issue #152).
    const cardId = (found.promotedReplies ?? []).find((m) => m.replyId === last.id)?.cardId;
    if (cardId) {
      try {
        ctx.jobs.retarget(res.jobId, cardId);
      } catch {
        // Unknown job or already settled: the page still resolves the
        // working state through the promoted-turn mapping.
      }
    }
  }
  return { annotationId, replyId: last.id, ...res };
}
