/**
 * Mock API layer (M1 web): an in-memory implementation of the same typed
 * `ApiClient` interface as the real service client, enabled with
 * `VITE_MOCK=1` (`mise run dev:mock`).
 *
 * - Serves a `ReviewSnapshot` fixture: the real urllib3/urllib3#5020 diff
 *   from `mock/diff.ts` + the guide fixture from `mock/guide.ts` (owned by
 *   the guide agent; pages/annotations/description from the generated
 *   `fixtures/urllib3-5020/snapshot.json`).
 * - Applies mutations locally **through the same store path WS patches use**:
 *   every mutation bumps `rev` and emits `{ type: "patch", baseRev, headRev,
 *   ops }` via the zustand store's `applyEvent`, so views update exactly as
 *   they will from live WS events.
 * - `summarizeHunk` returns canned text (prototype `HSUM`) after a short
 *   delay, mimicking the async agent job.
 */
import type {
  ActionResponse,
  AddRepoRequest,
  AddRepoResponse,
  ChangesFilter,
  Contribution,
  CreateDocumentRequest,
  CreateReviewRequest,
  CreateReviewResponse,
  DiffFilter,
  HunkScoreLevel,
  HunkState,
  Job,
  ModelsResponse,
  PickFolderResponse,
  Plotline,
  PromptExpanded,
  PromptsResponse,
  PromptTemplate,
  ReadinessResponse,
  RefreshResponse,
  RemoveRepoResponse,
  RepoRemovalPreview,
  ResetDataResponse,
  ResumeReviewResponse,
  Repo,
  RepoChange,
  RepoChangesResponse,
  RepoReviewStatusesResponse,
  ReposResponse,
  Review,
  ReviewAction,
  ReviewPageIdentity,
  ReviewSnapshot,
  ReviewsListResponse,
  ReviewSummary,
  SetSinceBaselineRequest,
  SetSinceBaselineResponse,
  Settings,
  SwitchOutcome,
  ReleaseNotes,
  UpdateBuildInfo,
  UpdateChannel,
  UpdateDiffFilterRequest,
  UpdateHunkRequest,
  UpdatePendingSwitch,
  ExplainReviewResponse,
  UpdateStatusResponse,
  UpdateSwitchResponse,
  Version,
  VersionStatus,
} from "@unvibe/shared";
import type { ApiClient } from "../api/client.js";
import { UpdateJobsBlockedError } from "../api/updateBlocked.js";
import { DEFAULT_REVIEW_VIEW_PREFS, GUIDE_PERSONA, SECOND_OPINION_PERSONA, blockPlainText, buildOutboxExportMarkdown, freshBlockId, githubPrUrl, outboxThreads, parseDocumentMarkdown, parseGitHubRepoInput, renderUntrustedMarkdown } from "@unvibe/shared";
import { useReview } from "../state/store.js";
import { HUNK_SUMMARIES, MOCK_FILES } from "./diff.js";
import { mockFileSlice, mockOutline } from "./fileContents.js";
import { MOCK_ANNOTATIONS, MOCK_DESCRIPTION as guideDescription, MOCK_PAGES } from "./guide.js";
import {
  mockAddedD2Block,
  mockDiagramSvg,
  mockErrorD2Block,
  mockMultilineD2Block,
  mockSeedD2Block,
  mockUnavailableD2Block,
} from "./d2diagrams.js";
import { demoAnswer, demoCardBlocks, demoHunkSummary, demoRealDiagramBlock, isDemoPersistedThread } from "./demo.js";
import { DEMO_COMMENTS_KEY, DEMO_SUBMIT_DISABLED_REASON, STATIC_DEMO } from "../demo.js";

export const MOCK_MODE: boolean =
  typeof import.meta !== "undefined" && import.meta.env?.VITE_MOCK === "1";

/**
 * Opt-in mock latency override for unit tests (issue #119): `setMockLatency(0)`
 * makes every `wait` below resolve on the next macrotask, so timer-heavy
 * component tests (DiffView) skip ~1.4 s of deliberate latency without
 * touching fake timers. Default `null` keeps the real waits (e2e and
 * timing-dependent unit tests are unaffected). Callers reset to `null`
 * when done.
 */
let mockLatencyMs: number | null = null;

export function setMockLatency(ms: number | null): void {
  mockLatencyMs = ms;
}

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, mockLatencyMs ?? ms));

// --- repos ---------------------------------------------------------------

const NOW = Date.now();

const SEED_REPOS: Repo[] = [
  { id: "urllib3", owner: "urllib3", name: "urllib3", localPath: "~/code/urllib3", lastOpened: NOW },
  {
    id: "demo-lib",
    owner: "you",
    name: "demo-lib",
    localPath: "~/code/demo-lib",
    lastOpened: 0,
    detected: true,
  },
];

const ADDED_KEY = "unvibe.mock.addedRepos";

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function getRepos(): Repo[] {
  // Static demo (#334): only the fixture repo under review — the filler
  // `you/demo-lib` detected repo would read as fake on a public page.
  // Issue #341: the demo repo row carries the real owner/name (like the
  // service's DEMO_REPO) so PR and line links point at GitHub.
  if (STATIC_DEMO)
    return [
      ...SEED_REPOS.filter((r) => !r.detected),
      { id: "demo", owner: "urllib3", name: "urllib3", localPath: "", lastOpened: NOW },
    ];
  const added = readJson<Repo[]>(ADDED_KEY, []);
  // Fresh-install state for specs (`unvibe.mock.noRepos`): seeds hidden,
  // repos added during the test still listed.
  let seeds = SEED_REPOS;
  try {
    if (localStorage.getItem("unvibe.mock.noRepos")) seeds = [];
  } catch {
    // Ignore.
  }
  return [...added, ...seeds];
}

// --- review snapshot -----------------------------------------------------

const MOCK_VERSION: Version = {
  n: 1,
  headSha: "bdcc1e493e",
  mergeBaseSha: "443cb01be1",
  baseRef: "main",
  fetchedAt: NOW,
  idMapping: {},
};

const MOCK_REVIEW: Review = {
  id: "demo",
  repoId: "urllib3",
  branch: "fix-obs-fold",
  prNumber: 5020,
  versions: [MOCK_VERSION],
  currentVersion: 1,
  guidePersonaId: "guide",
  createdAt: NOW - 3600000,
};

function seedHunkStates(): Map<string, HunkState> {
  const map = new Map<string, HunkState>();
  // Issue #169: every hunk carries a canned score (the hunk pass's
  // interestingness level); plotline assignment rides the same states.
  const scores: Record<string, HunkScoreLevel> = {};
  const plotlines: Record<string, string> = {};
  for (const f of MOCK_FILES) {
    f.hunks.forEach((h, i) => {
      scores[h.contentHash] =
        f.path === "src/urllib3/connection.py"
          ? "substantive"
          : f.path === "test/test_connection.py" && i === 2
            ? "routine"
            : f.path === "test/with_dummyserver/test_socketlevel.py" && i === 1
              ? "substantive"
              : f.path === "changelog/1362.bugfix.rst"
                ? "routine"
                : "mechanical";
      // Issue #432: the re-recorded guide claims every hunk for its
      // single plotline, so there is no "other" row.
      plotlines[h.contentHash] = "unfold-obs-fold";
    });
  }
  for (const f of MOCK_FILES) {
    f.hunks.forEach((h, i) => {
      // Mirror the prototype's mid-use seed: one reviewed+folded hunk.
      if (f.path === "test/test_connection.py" && i === 2) {
        map.set(h.contentHash, { contentHash: h.contentHash, folded: true, reviewed: true });
      }
      // Issue #138: one idle hunk summary to activate in tests.
      if (f.path === "src/urllib3/connection.py" && i === 0) {
        map.set(h.contentHash, {
          contentHash: h.contentHash,
          folded: false,
          reviewed: false,
          summary: "Unfolds folded header values before reading.",
        });
      }
      const prev = map.get(h.contentHash) ?? { contentHash: h.contentHash, folded: false, reviewed: false };
      map.set(h.contentHash, {
        ...prev,
        score: scores[h.contentHash] ?? "routine",
        ...(plotlines[h.contentHash] !== undefined ? { plotline: plotlines[h.contentHash] } : {}),
      });
    });
  }
  return map;
}

/**
 * Issue #169: the demo's plotlines — what the reader would name for the
 * bundled change. Issue #432: the re-recorded reader names one plotline
 * ("Unfold obsolete folded response headers", 8/8); every hunk is
 * assigned, so there is no "other" row.
 */
const MOCK_PLOTLINES: Plotline[] = [
  {
    id: "unfold-obs-fold",
    name: "Unfold obsolete folded response headers",
    description:
      "Replace each folded line break with one space and keep both header holders in sync, with socket and unit coverage.",
  },
];

/**
 * Mock description: the generated fixture's description (stable paragraph
 * ids, PR source). Owned by the guide agent in `mock/guide.ts`; the
 * comments milestone presents author mode (editable) in mock so
 * description editing is exercisable without a service.
 */
const MOCK_DESCRIPTION = { ...guideDescription, editable: true, source: "pr" as const };

/** Canned explanation blocks (fixture-shaped text + citations). */
function mockExplainBlocks(quote: string): import("@unvibe/shared").Block[] {
  const q = quote.replace(/</g, "&lt;").slice(0, 120) || "this text";
  return [
    {
      type: "paragraph",
      id: `b-mock-exp-${Date.now().toString(36)}`,
      text: `Mock explanation of <em>${q}</em>: the helper replaces each fold with one space before urllib3 reads the value.`,
      citations: [{ target: "diff:src-urllib3-connection.py:80-82" }],
    },
  ] as unknown as import("@unvibe/shared").Block[];
}

function mockExampleAside(): import("@unvibe/shared").Block {
  return {
    type: "aside",
    id: `b-mock-ex-${Date.now().toString(36)}`,
    kind: "Example",
    inner: [
      { type: "code", id: `b-mock-ex-${Date.now().toString(36)}-c`, code: "# mock example\n# urllib3 now returns: 'a=1; path=/ Max-Age=900'", citations: [] },
    ],
    citations: [],
  } as unknown as import("@unvibe/shared").Block;
}

function mockDiagramAside(): import("@unvibe/shared").Block {
  return mockAddedD2Block() as unknown as import("@unvibe/shared").Block;
}

type MockCardRef =
  | { kind: "page"; pageId: string; card: import("@unvibe/shared").Card }
  | { kind: "answer"; annotation: import("@unvibe/shared").Thread; turn: import("@unvibe/shared").Reply };

function findMockCard(cardId: string): MockCardRef | null {
  for (const p of mockPages) {
    const card = p.cards.find((c) => c.id === cardId);
    if (card) return { kind: "page", pageId: p.id, card };
  }
  for (const annotation of annotations) {
    const turn = (annotation.replies ?? []).find((t) => t.id === cardId);
    if (turn) return { kind: "answer", annotation, turn };
  }
  return null;
}

function mockCardBlocks(ref: MockCardRef): import("@unvibe/shared").Block[] {
  return (ref.kind === "page" ? ref.card.blocks : ref.turn.blocks) as import("@unvibe/shared").Block[];
}

/** Push undo + set blocks + bump revision on a page card or answer. */
function setMockCard(ref: MockCardRef, blocks: import("@unvibe/shared").Block[]): void {
  const cur = mockCardBlocks(ref);
  const body = ref.kind === "page" ? ref.card : ref.turn;
  (body.undoStack as { blocks: unknown }[]).push({
    blocks: JSON.parse(JSON.stringify(cur)),
  });
  (body as { blocks: unknown }).blocks = blocks;
  (body as { revision: number }).revision += 1;
}

/**
 * Qualify a block anchor the way the service stores it (#116, #136):
 * `<owner>#<block>` with the page card or answer holding the block
 * (aside inner blocks resolve like the service's `findBlock`). Unknown
 * blocks pass through. The web requires qualified hosts to attach an
 * annotation, so the mock must not store bare ones.
 */
function qualifyMockBlock(blockId: string): string {
  const found = findMockBlock(blockId);
  if (!found) return blockId;
  return `${found.ownerId}#${found.blockId}`;
}

/**
 * Static demo (#334): the passage an Explain/Ask is about — the quote plus
 * the host block's own text. The shared matcher runs on this, so the demo
 * replays the recording for the recorded passage (and only then). Card,
 * glossary and change-list context stay out on purpose: the service prompt
 * carries them, but the demo answers the passage the user asked about, and
 * anything without a recording gets the honest install message instead of
 * an ambient-context match.
 */
function demoHostBlockText(
  host:
    | { kind: string; blockId?: string; paragraphId?: string; commentId?: string; fileKey?: string; contentHash?: string }
    | undefined,
  quote: string,
): string {
  if (!host) return quote;
  if (host.kind === "block" && host.blockId) {
    const block = demoFindBlock(host.blockId);
    if (block) {
      try {
        return blockPlainText(block as never);
      } catch {
        return quote;
      }
    }
    return quote;
  }
  if (host.kind === "description" && host.paragraphId) {
    const text = demoDescriptionText(host.paragraphId);
    if (text) return text;
    return quote;
  }
  if (host.kind === "comment" && host.commentId) {
    const thread = annotations.find((a) => a.id === host.commentId);
    const reply = thread?.replies?.find((r) => (r as { kind?: string }).kind === "comment");
    if (reply) {
      try {
        const text = (reply.blocks as never[]).map((b) => blockPlainText(b as never)).join("\n\n");
        if (text.trim()) return text;
      } catch {
        // Fall through to the quote.
      }
    }
    return quote;
  }
  if (host.kind === "hunk" && host.fileKey && host.contentHash) {
    const thread = annotations.find(
      (a) =>
        (a.anchor.host as { kind?: string; fileKey?: string; contentHash?: string }).kind === "hunk" &&
        (a.anchor.host as { fileKey?: string }).fileKey === host.fileKey &&
        (a.anchor.host as { contentHash?: string }).contentHash === host.contentHash,
    );
    const first = thread?.replies?.[0];
    if (first) {
      try {
        const text = (first.blocks as never[]).map((b) => blockPlainText(b as never)).join("\n\n");
        if (text.trim()) return text;
      } catch {
        // Fall through to the quote.
      }
    }
    return quote;
  }
  // Code and diff-line hosts: the snapshot offers only the quote (the
  // service reveals the real lines from git, which the static demo has not).
  return quote;
}

/** Plain text of one description paragraph (tags stripped). */
function demoDescriptionText(paragraphId: string): string | null {
  try {
    const html = (description as { html?: string }).html ?? "";
    const m = html.match(new RegExp(`id="${paragraphId}"[^>]*>([\\s\\S]*?)</(?:p|li|h\\d)>`, "i"));
    if (!m) return null;
    return m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() || null;
  } catch {
    return null;
  }
}

function demoFindBlock(blockId: string): import("@unvibe/shared").Block | null {
  const hash = blockId.indexOf("#");
  const short = hash >= 0 ? blockId.slice(hash + 1) : blockId;
  const scan = (blocks: { id: string; type: string; inner?: { id: string }[] }[]): import("@unvibe/shared").Block | null => {
    for (const b of blocks) {
      if (b.id === blockId || b.id === short) return b as unknown as import("@unvibe/shared").Block;
      if (b.type === "aside") {
        for (const ib of b.inner ?? []) {
          if (ib.id === blockId || ib.id === short) return ib as unknown as import("@unvibe/shared").Block;
        }
      }
    }
    return null;
  };
  // Qualified ids name their card (`central#b1`): look there first. Block
  // ids restart at b1 in every card, so a global short-id scan would
  // return the wrong card's block (issue #341: the static demo answered
  // with the problem card's recording for central selections).
  if (hash >= 0) {
    const cardId = blockId.slice(0, hash);
    for (const p of mockPages) {
      const card = p.cards.find((c) => c.id === cardId);
      if (card) {
        const hit = scan(card.blocks as never[]);
        if (hit) return hit;
      }
    }
  }
  for (const p of mockPages) {
    for (const c of p.cards) {
      const hit = scan(c.blocks as never[]);
      if (hit) return hit;
    }
  }
  for (const a of annotations) {
    for (const t of a.replies ?? []) {
      const hit = scan(t.blocks as never[]);
      if (hit) return hit;
    }
  }
  return null;
}

/** Matching input for one demo turn: quote + question + host passage. */
function demoMatchText(quote: string, message: string | undefined, host: { kind: string; blockId?: string; paragraphId?: string; commentId?: string; fileKey?: string; contentHash?: string } | undefined): string {
  return [quote, message, demoHostBlockText(host, quote)].filter((s): s is string => !!s && s.trim() !== "").join("\n\n");
}

function findMockBlock(blockId: string): { ownerId: string; blockId: string } | null {
  const hash = blockId.indexOf("#");
  const owner = hash >= 0 ? blockId.slice(0, hash) : null;
  const short = hash >= 0 ? blockId.slice(hash + 1) : blockId;
  const scan = (
    blocks: { id: string; type: string; inner?: { id: string }[] }[],
    ownerId: string,
  ): { ownerId: string; blockId: string } | null => {
    for (const b of blocks) {
      if (b.id === blockId || b.id === short) return { ownerId, blockId: b.id };
      if (b.type === "aside") {
        for (const ib of b.inner ?? []) {
          if (ib.id === blockId || ib.id === short) return { ownerId, blockId: ib.id };
        }
      }
    }
    return null;
  };
  if (owner !== null) {
    for (const p of mockPages) {
      const c = p.cards.find((c) => c.id === owner);
      if (c) {
        const m = scan(c.blocks as never[], c.id);
        if (m) return m;
        return null;
      }
    }
    const ann = annotations.find((a) => a.id === owner);
    if (ann) {
      for (const t of ann.replies ?? []) {
        const m = scan(t.blocks as never[], t.id);
        if (m) return m;
      }
    }
    return null;
  }
  for (const p of mockPages) {
    for (const c of p.cards) {
      const m = scan(c.blocks as never[], c.id);
      if (m) return m;
    }
  }
  for (const a of annotations) {
    for (const t of a.replies ?? []) {
      const m = scan(t.blocks as never[], t.id);
      if (m) return m;
    }
  }
  return null;
}

/** Card controls in mock: slower/examples/diagram/undo through the patch path. */
function mockCardControl(a: { kind: string; cardId: string }): {
  accepted: boolean;
  cardId: string;
  jobId?: string;
  /** Mirrors the service: repeats that add nothing reuse. */
  reused?: boolean;
} {
  const ref = findMockCard(a.cardId);
  if (!ref) throw new Error(`unknown card ${a.cardId}`);
  // Issue #387: a Help-me-understand press rewrites the first paragraph
  // more slowly (a visible mock stand-in for the agent turn), so repeats
  // stack through the undo stack like the service.
  if (a.kind === "slower") {
    const blocks = mockCardBlocks(ref);
    const first = blocks.find((b) => b.type === "paragraph");
    if (!first || first.type !== "paragraph") return { accepted: true, cardId: a.cardId, reused: true };
    const cur = blocks.map((b) =>
      b === first && b.type === "paragraph" ? { ...b, text: `More slowly: ${b.text}` } : b,
    );
    setMockCard(ref, cur as never);
    emitPages();
    emitAnnotations();
    return { accepted: true, cardId: a.cardId };
  }
  if (a.kind === "examples" || a.kind === "diagram") {
    const blocks = mockCardBlocks(ref);
    const want = a.kind === "examples" ? "Example" : null;
    if (want && blocks.some((b) => b.type === "aside" && (b as { kind: string }).kind === want)) {
      return { accepted: true, cardId: a.cardId };
    }
    if (a.kind === "diagram" && blocks.some((b) => b.type === "diagram")) {
      return { accepted: true, cardId: a.cardId };
    }
    const cur = [...blocks];
    const insert = a.kind === "examples" ? mockExampleAside() : mockDiagramAside();
    // Fresh ID within this body (#116): the timestamp base collides only
    // across same-millisecond inserts, but the used-set makes it exact.
    // Aside inner IDs move with a restamped parent.
    const insertId = freshBlockId(cur as never[], (insert as { id: string }).id);
    const stamped =
      insert.type === "aside" && insert.id !== insertId
        ? {
            ...insert,
            id: insertId,
            inner: (insert.inner as { id: string }[]).map((ib) =>
              ib.id.startsWith(`${insert.id}-`) ? { ...ib, id: `${insertId}-${ib.id.slice(insert.id.length + 1)}` } : ib,
            ),
          }
        : { ...insert, id: insertId };
    // Blocks appear after the paragraphs they relate to: insert after the
    // first paragraph when one exists, else append.
    const at = cur.findIndex((b) => b.type === "paragraph");
    const nextBlocks = at >= 0 ? [...cur.slice(0, at + 1), stamped, ...cur.slice(at + 1)] : [...cur, stamped];
    setMockCard(ref, nextBlocks as never);
    emitPages();
    emitAnnotations();
    return { accepted: true, cardId: a.cardId };
  }
  if (a.kind === "undo") {
    const body = ref.kind === "page" ? ref.card : ref.turn;
    const prev = (body.undoStack as { blocks: unknown }[]).pop();
    if (!prev) return { accepted: true, cardId: a.cardId };
    (body as { blocks: unknown }).blocks = prev.blocks;
    (body as { revision: number }).revision += 1;
    emitPages();
    emitAnnotations();
    return { accepted: true, cardId: a.cardId };
  }
  throw new Error(`unknown mock card control ${(a as { kind: string }).kind}`);
}

/**
 * Issue #349 step 2 (mock): a persona's variant of a mock page card.
 * Created on the first persona run as a clone of the guide blocks (so
 * tabs appear with real shapes); later runs bump the revision.
 */
function ensureMockVariant(
  card: import("@unvibe/shared").Card,
  personaId: string,
): import("@unvibe/shared").CardVariant {
  if (!card.variants) card.variants = {};
  const existing = card.variants[personaId];
  if (existing) return existing;
  const clone = JSON.parse(JSON.stringify(card.blocks)) as import("@unvibe/shared").Block[];
  const created: import("@unvibe/shared").CardVariant = {
    personaId,
    blocks: clone,
    revision: 1,
    undoStack: [],
    working: null,
    error: null,
  };
  card.variants[personaId] = created;
  return created;
}

/** Issue #349 step 2 (mock): slower/examples/diagram/undo on a persona's variant. */
function mockVariantControl(a: { kind: string; cardId: string }, personaId: string): {
  accepted: boolean;
  cardId: string;
  jobId?: string;
  reused?: boolean;
} {
  const ref = findMockCard(a.cardId);
  if (!ref || ref.kind !== "page") throw new Error(`unknown card ${a.cardId}`);
  const card = ref.card;
  const variant = (card.variants as Record<string, import("@unvibe/shared").CardVariant> | undefined)?.[personaId];
  if (!variant) throw new Error(`persona ${personaId} has not run on card ${a.cardId} yet`);
  const pushVariantUndo = (): void => {
    (variant.undoStack as { blocks: unknown }[]).push({
      blocks: JSON.parse(JSON.stringify(variant.blocks)),
    });
  };
  if (a.kind === "slower") {
    const first = (variant.blocks as { type: string; text?: string }[]).find((b) => b.type === "paragraph");
    if (!first || typeof first.text !== "string") return { accepted: true, cardId: a.cardId, reused: true };
    pushVariantUndo();
    first.text = `More slowly: ${first.text}`;
    variant.revision += 1;
    emitPages();
    return { accepted: true, cardId: a.cardId };
  }
  if (a.kind === "examples" || a.kind === "diagram") {
    const blocks = variant.blocks as { type: string; kind?: string }[];
    if (a.kind === "examples" && blocks.some((b) => b.type === "aside" && b.kind === "Example")) {
      return { accepted: true, cardId: a.cardId };
    }
    if (a.kind === "diagram" && blocks.some((b) => b.type === "diagram")) {
      return { accepted: true, cardId: a.cardId };
    }
    pushVariantUndo();
    (variant.blocks as unknown[]).push((a.kind === "examples" ? mockExampleAside() : mockDiagramAside()) as never);
    variant.revision += 1;
    emitPages();
    return { accepted: true, cardId: a.cardId };
  }
  if (a.kind === "undo") {
    const prev = (variant.undoStack as { blocks: never }[]).pop();
    if (!prev) return { accepted: true, cardId: a.cardId };
    (variant.blocks as unknown) = prev.blocks;
    variant.revision += 1;
    emitPages();
    return { accepted: true, cardId: a.cardId };
  }
  throw new Error(`unknown mock card control ${(a as { kind: string }).kind}`);
}

function readChangesFailures(): string[] {
  try {
    const raw = localStorage.getItem("unvibe.mock.repoChangesFail");
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

/** Resolve once the `unvibe.mock.repoChangesHold` key is gone (or soon anyway). */
async function awaitChangesRelease(): Promise<void> {
  for (let i = 0; i < 400; i++) {
    try {
      if (!localStorage.getItem("unvibe.mock.repoChangesHold")) return;
    } catch {
      return;
    }
    await wait(50);
  }
}

/** Resolve once the `unvibe.mock.addRepoHold` key is gone (or soon anyway). */
async function awaitAddRelease(): Promise<void> {
  for (let i = 0; i < 400; i++) {
    try {
      if (!localStorage.getItem("unvibe.mock.addRepoHold")) return;
    } catch {
      return;
    }
    await wait(50);
  }
}

/**
 * Resolve once the `unvibe.mock.turnFillHold` key is gone (or soon
 * anyway). Holds conversation turn fills (ask/reply/retry answers) so
 * mid-fill sequences — e.g. Open as page while the answer is still
 * being written (issue #152) — are deterministic in tests.
 */
async function awaitTurnFillRelease(): Promise<void> {
  for (let i = 0; i < 400; i++) {
    try {
      if (!localStorage.getItem("unvibe.mock.turnFillHold")) return;
    } catch {
      return;
    }
    await wait(50);
  }
}

/** Extra clone latency in mock mode (`unvibe.mock.addRepoDelayMs`, default 150). */
function addRepoDelayMs(): number {
  try {
    const raw = localStorage.getItem("unvibe.mock.addRepoDelayMs");
    if (raw !== null) {
      const n = Number(raw);
      if (Number.isFinite(n) && n >= 0) return n;
    }
  } catch {
    // Fall through to the default.
  }
  return 150;
}

/** Forced add failure in mock mode (`unvibe.mock.addRepoFail` = error text). */
function addRepoFailure(): string | null {
  try {
    const raw = localStorage.getItem("unvibe.mock.addRepoFail");
    return raw ? raw : null;
  } catch {
    return null;
  }
}

/** Stale-clone note in mock mode (`unvibe.mock.repoChangesFetchError` = note). */
function changesFetchError(): string | null {
  try {
    const raw = localStorage.getItem("unvibe.mock.repoChangesFetchError");
    return raw ? raw : null;
  } catch {
    return null;
  }
}

let rev = 1;
/** Per-review diff view preferences (issue #168): the mock persists them. */
let mockViewPrefs: import("@unvibe/shared").ReviewViewPrefs = { ...DEFAULT_REVIEW_VIEW_PREFS };
const hunkStates = seedHunkStates();
/** Per-file fold state (issue #162): the mock persists it like the service. */
const fileStates = new Map<string, import("@unvibe/shared").FileState>();
/** Issue #169: the diff's score/plotline filter, remembered with the review. */
let mockDiffFilter: DiffFilter | undefined;
function seedAnnotations(): import("@unvibe/shared").Thread[] {
  const list = JSON.parse(JSON.stringify(MOCK_ANNOTATIONS)) as import("@unvibe/shared").Thread[];
  // Issue #204: conversation cards are pinned, like the service creates them.
  for (const a of list) if (a.type === "thread") a.pinned = true;
  return list;
}
/**
 * Static demo (#334): user-authored comment threads survive reloads in
 * localStorage. Stored threads are comment-only (no working/job state —
 * fills never persist) and merge onto the seeded fixture annotations.
 */
function loadDemoComments(): import("@unvibe/shared").Thread[] {
  if (!STATIC_DEMO) return [];
  try {
    const raw = localStorage.getItem(DEMO_COMMENTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return (parsed as import("@unvibe/shared").Thread[]).filter(isDemoPersistedThread);
  } catch {
    return [];
  }
}

function saveDemoComments(): void {
  if (!STATIC_DEMO) return;
  try {
    const kept = annotations.filter(isDemoPersistedThread).map((t) => {
      const copy = JSON.parse(JSON.stringify(t)) as typeof t;
      copy.working = null;
      copy.error = null;
      delete copy.jobId;
      for (const r of copy.replies ?? []) {
        r.working = null;
        r.error = null;
        delete r.jobId;
      }
      return copy;
    });
    localStorage.setItem(DEMO_COMMENTS_KEY, JSON.stringify(kept));
  } catch {
    // Private mode: the session still works, it just won't persist.
  }
}

let annotations: import("@unvibe/shared").Thread[] = [...seedAnnotations(), ...loadDemoComments()];
let mockPages: import("@unvibe/shared").Page[] = JSON.parse(
  JSON.stringify(MOCK_PAGES),
) as import("@unvibe/shared").Page[];

/**
 * Seed mock D2 cases into the first go-deeper card (issue #432: the
 * re-recorded reader's pending cards are g-pattern/g-sync/g-checks/
 * g-scope, and no page embeds a diagram anymore). The fixture's own
 * recorded on-demand diagram block (rendered fixture SVGs served by
 * `diagramSvg` below) covers the ok path; the seeds add an
 * unverified-anchor block, an unavailable block (no binary), a
 * failed-compile block (plain fallback + retry, #130) and a
 * multi-line-label block, so mock-mode tests exercise those branches
 * without touching the fixture.
 */
function seedMockD2Diagrams(pages: import("@unvibe/shared").Page[]): void {
  const card = pages
    .find((p) => p.id === "root")
    ?.cards.find((c) => c.id === "g-pattern");
  if (!card || card.blocks.some((b) => b.id === "b-mock-d2-edge")) return;
  const real = demoRealDiagramBlock();
  card.blocks = [
    ...(real ? [real as never] : []),
    ...card.blocks,
    mockSeedD2Block() as never,
    mockUnavailableD2Block() as never,
    mockErrorD2Block() as never,
    mockMultilineD2Block() as never,
  ];
}
// The static demo (#334) shows the real fixture, not mock test scaffolding.
if (!STATIC_DEMO) seedMockD2Diagrams(mockPages);
let description = { ...MOCK_DESCRIPTION };
function seedExistingComments(): import("@unvibe/shared").ExistingReviewComment[] {
  const made = (
    c: Omit<import("@unvibe/shared").ExistingReviewComment, "bodyHtml">,
  ): import("@unvibe/shared").ExistingReviewComment => ({ ...c, bodyHtml: renderUntrustedMarkdown(c.body) });
  return [
    made({
      id: 101,
      path: "src/urllib3/connection.py",
      line: 82,
      side: "RIGHT",
      body: "Already on GitHub: consider covering bare LF here too.",
      author: "teammate",
      createdAt: "2026-09-01T12:00:00Z",
      htmlUrl: "https://github.com/urllib3/urllib3/pull/5020#discussion_r101",
    }),
    made({
      id: 102,
      path: "src/urllib3/connection.py",
      line: 82,
      side: "RIGHT",
      body: "Good point — the fast path only checks for `\\r\\n`.",
      author: "author",
      replyTo: 101,
      createdAt: "2026-09-01T12:30:00Z",
      htmlUrl: "https://github.com/urllib3/urllib3/pull/5020#discussion_r102",
    }),
    made({
      id: 103,
      path: "src/urllib3/connection.py",
      line: 500,
      side: "RIGHT",
      body: "Outdated remark: this line moved since the comment.",
      author: "teammate",
      createdAt: "2026-08-20T12:00:00Z",
      htmlUrl: "https://github.com/urllib3/urllib3/pull/5020#discussion_r103",
    }),
    made({
      id: 104,
      path: "src/urllib3/retired.py",
      line: 10,
      side: "RIGHT",
      body: "Remark on a file no longer in the diff.",
      author: "review-bot",
      createdAt: "2026-08-10T12:00:00Z",
      htmlUrl: "https://github.com/urllib3/urllib3/pull/5020#discussion_r104",
    }),
    made({
      id: 105,
      path: "src/example/very/long/path/to/a/deeply/nested/module/with/a/long/name.py",
      line: 42,
      side: "RIGHT",
      body: "A made-up long comment for the menu: `some_function_with_a_rather_long_name(argument_one, argument_two)` plus a superlongunbrokenwordthatwouldotherwiseforcethemenuwiderthanthepanel and several more sentences so the body runs well past two lines in the menu at its minimum width.\n\nA second paragraph with **emphasis** and a list:\n\n- first point\n- second point",
      author: "teammate",
      createdAt: "2026-09-02T12:00:00Z",
      htmlUrl: "https://github.com/urllib3/urllib3/pull/5020#discussion_r105",
    }),
  ];
}

let existingComments: import("@unvibe/shared").ExistingReviewComment[] = seedExistingComments();

const SETTINGS_KEY = "unvibe.mock.settings";

/**
 * Static demo (#334): the public demo shows what a real install shows —
 * the service static catalogue (`STATIC_MODEL_INFO` in
 * `packages/service/src/settings/models.ts`) and its defaults
 * (`DEFAULT_SETTINGS` in `packages/service/src/settings/store.ts`),
 * never mock ids. Non-demo mock mode keeps the mock names below (e2e
 * asserts on them). The pi entry is real: it is the panel default in
 * the service defaults.
 */
const DEMO_MODEL_CATALOG: Record<string, import("@unvibe/shared").ModelInfo[]> = {
  claude: [
    { id: "claude-opus-5-5", name: "Opus 5.5" },
    { id: "claude-sonnet-5-5", name: "Sonnet 5.5" },
    { id: "claude-haiku-5-5", name: "Haiku 5.5" },
  ],
  codex: [
    { id: "gpt-6.1-sol", name: "Sol 6.1" },
    { id: "gpt-5.6-terra", name: "Terra 5.6" },
    { id: "gpt-6-luna", name: "Luna 6" },
  ],
  pi: [{ id: "muse-spark-1.3-contributor", name: "Muse Spark", description: "Panel default" }],
};

/** Role picks in the static demo: the real service defaults. */
const DEMO_ROLE_PICKS = {
  main: { provider: "claude", model: "claude-opus-5-5", effort: "" },
  small: { provider: "claude", model: "claude-haiku-5-5", effort: "" },
} as const;

/** Built-in Guide persona with the mock model (issue #379): the main agent, fixed. */
const MOCK_GUIDE_PERSONA = { ...GUIDE_PERSONA, provider: "claude", model: "mock-main" };

/** Built-in Second opinion persona with the mock model (issue #349). */
const MOCK_BUILT_IN_PERSONA = { ...SECOND_OPINION_PERSONA, provider: "codex", model: "mock-second" };

const DEFAULT_MOCK_SETTINGS: Settings = {
  uiTheme: "default",
  small: { provider: "claude", model: "mock-small", effort: "" },
  personas: [MOCK_GUIDE_PERSONA, MOCK_BUILT_IN_PERSONA],
  sessionsPerProvider: 16,
  inlineBudgetTokens: 40000, promptSizeLimitTokens: 400000,
  rebuildSupersededRatio: 0.2,
  rebuildAppendedTokens: 10000,
  logBatchTokens: 2000,
  cacheLifetimeMs: 300000,
  idleExitMinutes: 10,
  hunkSummaryLimit: 50,
  versionPickerEnabled: false,
  fullAccess: false,
  fullAccessAcknowledgedAt: null,
  autoGoDeeper: false,
  recordTraces: false,
  // Issue #422: experimental gates, all off by default.
  experimental: { explainTerms: false, markdownDocs: false, designBrief: false },
  extensionActiveRepoIds: null,
  extensionModel: { provider: "pi", model: "muse-spark-1.3-contributor", effort: "" },
};

function getMockSettings(): Settings {
  if (STATIC_DEMO) {
    // Real service defaults, and stored overrides from mock-mode runs are
    // ignored so a stale localStorage can't leak mock ids into the demo.
    // Saves refuse anyway (read-only banner).
    return {
      ...DEFAULT_MOCK_SETTINGS,
      small: { ...DEMO_ROLE_PICKS.small },
      personas: [{ ...GUIDE_PERSONA }, { ...SECOND_OPINION_PERSONA }],
    };
  }
  return { ...DEFAULT_MOCK_SETTINGS, ...readJson<Partial<Settings>>(SETTINGS_KEY, {}) };
}

function seedJobs(): Job[] {
  const jobs: Job[] = [
    {
      id: "job-reader-1",
      kind: "reader",
      provider: "claude",
      model: "mock-main",
      effort: "",
      reviewId: "demo",
      priority: 10,
      state: "done",
      sessionId: "sess-reader-1",
      promptSnapshot: "You are the reader: explore the repo and write the guided review.",
      tools: [
        {
          name: "Read",
          id: "mock-tool-1",
          detail: "{\"path\": \"src/urllib3/response.py\"}",
          result: "Returned the response module (212 lines).",
          resultOriginalLength: 41,
          startedAt: 1700000000000,
          finishedAt: 1700000001000,
        },
      ],
      turnRecords: [
        {
          label: "first",
          prompt: "You are the reader: explore the repo and write the guided review.",
          promptOriginalLength: 66,
          output: "## The problem\n\nFolded headers are unfolded lazily.\n\n```json\n{\"cardIds\": [\"problem\", \"central\"]}\n```\n",
          outputOriginalLength: 104,
          tools: [
            {
              name: "Read",
              id: "mock-tool-1",
              detail: "{\"path\": \"src/urllib3/response.py\"}",
              result: "Returned the response module (212 lines).",
              resultOriginalLength: 41,
              startedAt: 1700000000000,
              finishedAt: 1700000001000,
            },
          ],
          usage: { inputTokens: 48200, cachedReadTokens: 0, cachedWriteTokens: 0, outputTokens: 6300 },
          rawUsage: {
            usage: { inputTokens: 48200, cachedReadTokens: 0, cachedWriteTokens: 0, outputTokens: 6300, totalTokens: 54500 },
            _meta: { quota: { token_count: { inputTokens: 48200, cachedInputTokens: 0, cachedWriteTokens: 0, outputTokens: 6300, totalTokens: 54500 } } },
          },
          startedAt: 1700000000000,
          finishedAt: 1700000005000,
        },
      ],
      usage: { inputTokens: 48200, cachedReadTokens: 0, cachedWriteTokens: 0, outputTokens: 6300 },
      cacheHitRate: 0,
      progress: "Finished: 6 cards",
    },
    {
      id: "job-explain-1",
      kind: "ask",
      provider: "claude",
      model: "mock-main",
      effort: "",
      reviewId: "demo",
      priority: 100,
      state: "running",
      sessionId: "sess-reader-1",
      // Conversation fills are annotation-scoped on the service
      // (annotationId, never cardId): keep the seed faithful so no card
      // shows a stuck busy state.
      annotationId: "ann_seed_thread",
      promptSnapshot: "Explain the quoted text with citations to the diff.",
      usage: { inputTokens: 42500, cachedReadTokens: 38900, cachedWriteTokens: 0, outputTokens: 1200 },
      cacheHitRate: 0.478,
      progress: "Streaming answer…",
    },
    {
      id: "job-hunk-1",
      kind: "hunk-pass",
      provider: "codex",
      model: "mock-small",
      effort: "",
      reviewId: "demo",
      priority: 10,
      state: "queued",
      promptSnapshot: "Summarize this hunk in one line.",
    },
    {
      id: "job-critic-1",
      kind: "critic",
      provider: "claude",
      model: "mock-main",
      effort: "",
      reviewId: "demo",
      priority: 50,
      state: "backing-off",
      attempts: 2,
      nextRetryAt: Date.now() + 45000,
      error: "429 rate limited",
      promptSnapshot: "Critique the change: findings with evidence.",
    },
  ];
  // Static demo (#334): nothing is live — the seeded pipeline shape shows
  // as finished, so the job-count pill doesn't claim running work it never
  // does. Debug still lists the recorded jobs. Fills during the session
  // create and settle their own jobs, which the pill shows honestly.
  if (STATIC_DEMO) {
    // Real model ids too: debug lists the recorded jobs, and a real
    // install would have recorded the service defaults, never mock ids.
    const demoModel: Record<string, string> = {
      "mock-main": DEMO_ROLE_PICKS.main.model,
      "mock-small": DEMO_ROLE_PICKS.small.model,
      "mock-opus": "claude-opus-5-5",
      "mock-mini": "gpt-5.6-terra",
    };
    return jobs.map((j) => ({
      ...j,
      model: demoModel[j.model] ?? j.model,
      state: "done" as const,
      error: undefined,
      nextRetryAt: undefined,
    }));
  }
  return jobs;
}

let mockJobs: Job[] = seedJobs();

function seedContributions(): Contribution[] {
  return [
    {
      id: "ct-seed-1",
      sourceSession: "sess-reader-1",
      items: [
        {
          kind: "fact",
          text: "Folded header values are unfolded lazily on first access.",
          citations: [{ target: "diff:src-urllib3-connection.py:640-660" }],
        },
        { kind: "reader_note", text: "The reader found the regex section hard to follow.", citations: [] },
      ],
      status: "pending",
    },
    {
      id: "ct-seed-2",
      sourceSession: "t-seed",
      items: [
        {
          kind: "correction",
          text: "The central card overstates the scope: only response headers change.",
          target: "card:central#b-rule",
          citations: [],
        },
        { kind: "open_question", text: "Is the new helper covered by a socket-level test?", citations: [] },
      ],
      status: "pending",
    },
  ];
}

let mockContributions: Contribution[] = seedContributions();

/**
 * Mock shared-context debug document (issue #32): canned base + log plus
 * the live seed contributions, so the debug page shows all three parts and
 * delete visibly removes an item in mock mode.
 */
function mockSharedContext(reviewId: string): {
  reviewId: string;
  base: string;
  log: string;
  contributions: string;
} {
  const base = [
    "## Base",
    "",
    "1 base built for this review. The pack below is the current pack — what would be sent now, not a historical rebuild.",
    "",
    "### Base `v1|guide-mock|mock|mock-main`",
    "",
    "- version: `v1` · guide revision: `guide-mock` · provider/model: `mock/mock-main`",
    "- base tokens: 12000",
    "- appended since build: 0",
    "- superseded: 0.0%",
    "- last rebuild: built fresh",
    "",
    "### Current pack for `v1|guide-mock|mock|mock-main` (12000 tokens)",
    "",
    "#### L0 system",
    "",
    "```text",
    "You are helping a person read and review a code change.",
    "```",
    "",
    "#### L1 + L1b + L2",
    "",
    "```text",
    "PR #5020 on urllib3/urllib3",
    "Diff: 8 hunks, +42 −18",
    "### The central change [[card:central]]",
    "",
    "Unfold obsolete folded values.",
    "```",
    "",
  ].join("\n");
  const log = [
    "## Log",
    "",
    "2 entries. Entries up to seq 1 are already in base `v1|guide-mock|mock|mock-main`. Batch threshold 2000 tokens.",
    "",
    "### In base (1)",
    "",
    "```text",
    "- [1 new-card global] central card written",
    "```",
    "",
    "### Waiting for batch (1)",
    "",
    "```text",
    "- [2 thread-summary global] ask about retry settled",
    "```",
    "",
  ].join("\n");
  const parts = ["## Contributions", ""];
  if (reviewId === "demo" && mockContributions.length > 0) {
    parts.push(`${mockContributions.length} contributions.`, "");
    for (const c of mockContributions) {
      parts.push(`### ${c.id}`, "");
      parts.push(c.sourceThread ? `- thread: \`${c.sourceThread}\`` : `- session: \`${c.sourceSession}\``);
      if (c.replaces) parts.push(`- replaces: \`${c.replaces}\``);
      if (c.status === "merged" || c.items.some((i) => i.kind === "correction")) parts.push(`- status: ${c.status}`);
      for (const item of c.items) {
        const target = item.target ? ` → \`${item.target}\`` : "";
        parts.push(`- **${item.kind}**${target}: ${item.text}`);
        if (item.citations.length > 0) {
          parts.push(`  - cites: ${item.citations.map((cit) => `\`${cit.target}\``).join(", ")}`);
        }
      }
      parts.push("");
    }
  } else {
    parts.push("(no contributions yet)", "");
  }
  return { reviewId, base, log, contributions: parts.join("\n") };
}

/**
 * Test-only: reset hunk states and the snapshot revision to the seeded
 * fixture (component tests share this module's in-memory state).
 */
export function resetMockState(): void {
  mockReviewList = seedReviewList();
  try {
    localStorage.removeItem(READINESS_KEY);
  } catch {
    // Ignore.
  }
  hunkStates.clear();
  for (const [k, v] of seedHunkStates()) hunkStates.set(k, v);
  fileStates.clear();
  mockViewPrefs = { ...DEFAULT_REVIEW_VIEW_PREFS };
  annotations = seedAnnotations();
  mockPages = JSON.parse(JSON.stringify(MOCK_PAGES));
  seedMockD2Diagrams(mockPages);
  description = { ...MOCK_DESCRIPTION };
  existingComments = seedExistingComments();
  mockJobs = seedJobs();
  mockContributions = seedContributions();
  mockUpdatePending = null;
  mockUpdateDown = false;
  mockRedoPersonaById.clear();
  mockDiffFilter = undefined;
  try {
    localStorage.removeItem(UPDATE_KEY);
  } catch {
    // Ignore.
  }
  rev = 1;
}

function seedReviewList(): ReviewSummary[] {
  const total = MOCK_FILES.reduce((n, f) => n + f.hunks.length, 0);
  const reviewed = [...seedHunkStates().values()].filter((s) => s.reviewed).length;
  return [
    {
      id: "demo",
      repoId: "urllib3",
      repoOwner: "urllib3",
      repoName: "urllib3",
      title: "Unfold obsolete folded response headers",
      branch: "fix-obs-fold",
      prNumber: 5020,
      guidePersonaId: "guide",
      createdAt: NOW - 3600000,
      lastOpened: NOW - 600000,
      versionCount: 1,
      currentVersion: 1,
      stale: false,
      totalHunks: total,
      reviewedHunks: reviewed,
      pendingComments: 1,
      guideStatus: "ready",
      jobs: { running: 0, queued: 0 },
      ingestStatus: "ready",
    },
    {
      id: "r-old",
      repoId: "urllib3",
      repoOwner: "urllib3",
      repoName: "urllib3",
      title: "Fix retry backoff on 429s",
      branch: "fix-retry-backoff",
      prNumber: 5011,
      guidePersonaId: "guide",
      createdAt: NOW - 86400000 * 2,
      lastOpened: NOW - 86400000,
      versionCount: 2,
      currentVersion: 2,
      stale: true,
      totalHunks: total,
      reviewedHunks: 0,
      pendingComments: 0,
      guideStatus: "running",
      guideDetail: "Running: critic",
      jobs: { running: 1, queued: 0 },
      ingestStatus: "ready",
    },
    ...readExtraSessions(),
  ];
}

/**
 * Test-only extra sessions for the start page (`unvibe.mock.extraSessions`,
 * a JSON array of `ReviewSummary`): e.g. a review whose repo is no longer
 * in the repo list, which the page renders in its orphan group. Read at
 * seed time so `addInitScript` can set it before the page loads.
 */
function readExtraSessions(): ReviewSummary[] {
  try {
    const raw = localStorage.getItem("unvibe.mock.extraSessions");
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as ReviewSummary[]) : [];
  } catch {
    return [];
  }
}

let mockReviewList: ReviewSummary[] = seedReviewList();

function mockSummaries(): ReviewSummary[] {
  return [...mockReviewList].sort((a, b) => b.lastOpened - a.lastOpened);
}

const READINESS_KEY = "unvibe.mock.readiness";

function readMockReadiness(): ReadinessResponse {
  try {
    const raw = localStorage.getItem(READINESS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as ReadinessResponse;
      if (Array.isArray(parsed.checks)) return { ...parsed, cached: false };
    }
  } catch {
    // Fall through to healthy default.
  }
  return {
    checks: [
      { id: "git", label: "git", status: "ok", summary: "git found", fix: "", settingsAnchor: "#environment" },
      { id: "gh", label: "gh (GitHub CLI)", status: "ok", summary: "gh logged in as you", fix: "", settingsAnchor: "#environment" },
      { id: "agent:main", label: "Main model", status: "ok", summary: STATIC_DEMO ? "claude/claude-opus-5-5 ready" : "claude/mock-main ready", fix: "", settingsAnchor: "#models" },
      { id: "agent:small", label: "Small model", status: "ok", summary: STATIC_DEMO ? "claude/claude-haiku-5-5 ready" : "claude/mock-small ready", fix: "", settingsAnchor: "#models" },
    ],
    generatedAt: Date.now(),
    cached: false,
  };
}

/** Test-only: seed a failing readiness report (e2e for callouts). */
export function setMockReadiness(next: ReadinessResponse | null): void {
  try {
    if (next) localStorage.setItem(READINESS_KEY, JSON.stringify(next));
    else localStorage.removeItem(READINESS_KEY);
  } catch {
    // Ignore.
  }
}

/** Reviews that carry M5 staleness in mock mode (start page flags `r-old`). */
function isStaleReview(reviewId: string): boolean {
  return reviewId === "r-old" || reviewId === "stale-demo";
}

function staleVersionStatus(): VersionStatus {
  const tconn = MOCK_FILES.find((f) => f.path === "test/test_connection.py");
  const changed = tconn?.hunks[2];
  const oldId = changed ? `h:${tconn.fileKey}:${changed.contentHash}` : "h:unknown:old";
  return {
    fromVersion: 1,
    toVersion: 2,
    unchangedHunks: 7,
    changedHunks: 1,
    newHunks: 2,
    removedHunks: 0,
    renamedFiles: [],
    changedOldIds: [oldId],
    changedNewIds: [`${oldId}:new`],
    fetchedAt: NOW,
  };
}

function staleHunkStates(): HunkState[] {
  const states = [...hunkStates.values()];
  const tconn = MOCK_FILES.find((f) => f.path === "test/test_connection.py");
  const changed = tconn?.hunks[2];
  if (!changed) return states;
  return states.map((s) =>
    s.contentHash === changed.contentHash
      ? { ...s, reviewed: false, folded: false, stale: true, needsSummary: true }
      : s,
  );
}

const MOCK_VERSION_2: Version = { ...MOCK_VERSION, n: 2, headSha: "e4f5a6b7c8d", fetchedAt: NOW };

function currentSnapshot(reviewId = "demo"): ReviewSnapshot {
  const stale = isStaleReview(reviewId);
  const viewing = stale ? 2 : 1;
  const base: ReviewSnapshot = {
    review: {
      ...MOCK_REVIEW,
      id: reviewId,
      // Issue #393: a mock redo-with review keeps its recorded persona.
      guidePersonaId: mockRedoPersonaById.get(reviewId) ?? MOCK_REVIEW.guidePersonaId,
      // The real demo review uses repoId "demo" (service `pipeline/demo.ts`);
      // the mock snapshot matches so demo-only rules apply (no GitHub
      // link-out, no refresh). The summary list keeps its urllib3 row, so
      // the start-page fixtures are unaffected.
      repoId: reviewId === "demo" ? "demo" : MOCK_REVIEW.repoId,
      versions: stale ? [MOCK_VERSION, MOCK_VERSION_2] : [MOCK_VERSION],
      currentVersion: stale ? 2 : 1,
    },
    version: stale ? { ...MOCK_VERSION, n: viewing } : MOCK_VERSION,
    // Issue #421: the mock guide describes the mock head.
    guideHead: { version: 1, sha: MOCK_VERSION.headSha },
    files: MOCK_FILES,
    description,
    ingest: { status: "ready" },
    pages: reviewId === "demo" ? mockPages : MOCK_PAGES,
    annotations,
    hunkStates: stale && viewing === 2 ? staleHunkStates() : [...hunkStates.values()],
    fileStates: [...fileStates.values()],
    viewPrefs: { ...mockViewPrefs },
    jobs: mockJobs.filter((j) => j.reviewId === reviewId || (reviewId === "demo" && !j.reviewId)),
    contributions: reviewId === "demo" ? mockContributions : [],
    logTail: [],
    rev,
    existingComments,
    plotlines: [...MOCK_PLOTLINES],
    ...(mockDiffFilter !== undefined ? { diffFilter: { ...mockDiffFilter } } : {}),
    // The bundled demo is one version with one recorded commit, and that
    // commit is the head (#413): its sha matches the version's head, so
    // nothing earlier exists and the guide shows no Explain row.
    ...(reviewId === "demo"
      ? {
          commits: [
            {
              sha: MOCK_VERSION.headSha,
              subject: "Unfold obsolete line folding",
              body: "",
              committedAt: Date.parse("2026-11-02T10:00:00Z"),
              files: [],
              hunks: [],
            },
          ],
        }
      : {}),
  };
  if (stale && viewing === 2) base.versionStatus = staleVersionStatus();
  return withMockIdentity(base);
}

/**
 * Issue #450: the mock serves the review identity on its snapshots,
 * exactly like the real `GET /api/reviews/:id` (same values the mock
 * list carries, so the review page never fetches the list). Snapshots
 * without a list entry keep no identity, like an unknown review.
 */
function mockIdentity(entry: ReviewSummary): ReviewPageIdentity {
  const identity: ReviewPageIdentity = {
    repoOwner: entry.repoOwner,
    repoName: entry.repoName,
    title: entry.title,
    branch: entry.branch,
    prUrl:
      entry.prNumber !== undefined && entry.repoOwner !== "demo"
        ? githubPrUrl(entry.repoOwner, entry.repoName, entry.prNumber)
        : null,
  };
  if (entry.prNumber !== undefined) identity.prNumber = entry.prNumber;
  if (entry.prState !== undefined) identity.prState = entry.prState;
  if (entry.reviewDecision !== undefined) identity.reviewDecision = entry.reviewDecision;
  return identity;
}

function withMockIdentity(snapshot: ReviewSnapshot): ReviewSnapshot {
  const entry = mockReviewList.find((r) => r.id === snapshot.review.id);
  if (!entry) return snapshot;
  return { ...snapshot, identity: mockIdentity(entry) };
}

/** Emit the file fold list through the WS-patch path (tab switches keep it). */
function emitFileStates(): void {
  const baseRev = rev;
  rev += 1;
  useReview.getState().applyEvent({
    type: "patch",
    baseRev,
    headRev: rev,
    ops: [{ op: "replace", path: "/fileStates", value: [...fileStates.values()] }],
  });
}

/** Emit the hunk-states list through the WS-patch path. */
function emitHunkStates(): void {
  const baseRev = rev;
  rev += 1;
  useReview.getState().applyEvent({
    type: "patch",
    baseRev,
    headRev: rev,
    ops: [{ op: "replace", path: "/hunkStates", value: [...hunkStates.values()] }],
  });
}

/** Issue #169: emit the diff filter through the WS-patch path. */
function emitDiffFilter(): void {
  const baseRev = rev;
  rev += 1;
  useReview.getState().applyEvent({
    type: "patch",
    baseRev,
    headRev: rev,
    ops: [
      mockDiffFilter === undefined
        ? { op: "remove", path: "/diffFilter" }
        : { op: "replace", path: "/diffFilter", value: { ...mockDiffFilter } },
    ],
  });
}

function findHunkKey(hash: string): string | null {
  for (const f of MOCK_FILES) {
    const idx = f.hunks.findIndex((h) => h.contentHash === hash);
    if (idx >= 0) return `${f.fileKey}:${idx}`;
  }
  return null;
}

/** Emit the annotations list through the WS-patch path (drafts survive). */
function emitAnnotations(): void {
  saveDemoComments();
  const baseRev = rev;
  rev += 1;
  useReview.getState().applyEvent({
    type: "patch",
    baseRev,
    headRev: rev,
    ops: [{ op: "replace", path: "/annotations", value: JSON.parse(JSON.stringify(annotations)) }],
  });
}

// Playwright hook (mock mode only, like DiffView's `window.__revealSource`):
// stream N no-op annotation patches through the WS-patch path so specs can
// assert highlight idempotence under many snapshot updates without moving
// focus or disturbing the selection (issue #15).
if (MOCK_MODE && typeof window !== "undefined") {
  (window as unknown as { __streamPatches?: (n: number) => void }).__streamPatches = (n: number) => {
    for (let i = 0; i < n; i++) emitAnnotations();
  };
}

/** Emit the pages list through the WS-patch path (card state converges). */
function emitPages(): void {
  const baseRev = rev;
  rev += 1;
  useReview.getState().applyEvent({
    type: "patch",
    baseRev,
    headRev: rev,
    ops: [{ op: "replace", path: "/pages", value: JSON.parse(JSON.stringify(mockPages)) }],
  });
}

/** Emit the jobs list through the WS-patch path (job handover converges). */
function emitJobs(): void {
  const baseRev = rev;
  rev += 1;
  useReview.getState().applyEvent({
    type: "patch",
    baseRev,
    headRev: rev,
    ops: [{ op: "replace", path: "/jobs", value: JSON.parse(JSON.stringify(mockJobs)) }],
  });
}

/**
 * Mock agent job (issue #46): like the service, every agent-starting mock
 * action reports a real snapshot job (`running` now, `done` when its fill
 * lands) so the web's in-flight → job handover runs the same path as live.
 */
function trackMockJob(
  jobId: string,
  kind: Job["kind"],
  opts?: { cardId?: string; annotationId?: string; dedupeKey?: string; provider?: string; model?: string },
): void {
  if (mockJobs.some((j) => j.id === jobId)) return;
  mockJobs.push({
    id: jobId,
    kind,
    provider: opts?.provider ?? "claude",
    model: opts?.model ?? (STATIC_DEMO ? DEMO_ROLE_PICKS.main.model : "mock-main"),
    effort: "",
    reviewId: "demo",
    priority: 100,
    state: "running",
    ...(opts?.cardId !== undefined ? { cardId: opts.cardId } : {}),
    ...(opts?.annotationId !== undefined ? { annotationId: opts.annotationId } : {}),
    ...(opts?.dedupeKey !== undefined ? { dedupeKey: opts.dedupeKey } : {}),
  });
  emitJobs();
}

function settleMockJob(jobId: string): void {
  const job = mockJobs.find((j) => j.id === jobId);
  if (!job || job.state === "done") return;
  job.state = "done";
  emitJobs();
}

/**
 * Re-target a mock job at a page card (issue #152: like the service's
 * queue retarget, the moved fill's job addresses its new card so the
 * page shows the working state).
 */
function retargetMockJob(jobId: string, cardId: string): void {
  const job = mockJobs.find((j) => j.id === jobId);
  if (!job) return;
  job.cardId = cardId;
  emitJobs();
}

/**
 * Mirror a promoted turn's content onto its page card (issue #152: the
 * mock keeps the service's shape — turns stay on the link while
 * unsettled, the page card is the visible copy).
 */
function mirrorMockPromotedTurn(tid: string, replyId: string): void {
  const link = annotations.find((x) => x.id === tid);
  if (!link || link.type !== "link") return;
  const mapping = ((link as { promotedReplies?: { replyId: string; cardId: string }[] }).promotedReplies ?? []).find(
    (m) => m.replyId === replyId,
  );
  if (!mapping) return;
  const turn = (link.replies ?? []).find((t) => t.id === replyId);
  if (!turn) return;
  for (const p of mockPages) {
    const card = p.cards.find((c) => c.id === mapping.cardId);
    if (!card) continue;
    card.blocks = JSON.parse(JSON.stringify(turn.blocks));
    card.revision = turn.revision;
    card.undoStack = JSON.parse(JSON.stringify(turn.undoStack));
    emitPages();
    return;
  }
}

/**
 * Drop a promoted link's turns once every moved turn has settled
 * (issue #152, mirrors the service: the page holds the content).
 */
function dropSettledMockPromotedTurns(tid: string): void {  const link = annotations.find((x) => x.id === tid);
  if (!link || link.type !== "link" || (link.replies?.length ?? 0) === 0) return;
  const unsettled = (link.replies ?? []).some(
    (t) => ((t.working ?? "") !== "" && t.working !== null) || ((t.error ?? "") !== "" && t.error !== null) || t.jobId !== undefined,
  );
  if (unsettled) return;
  delete (link as { replies?: unknown }).replies;
  delete (link as { promotedReplies?: unknown }).promotedReplies;
  emitAnnotations();
}

/**
 * Ensure the hunk's conversation card in mock mode (issue #138, mirrors
 * the service): created from the stored summary text with no job — the
 * first turn carries the summary as a paragraph block. Reuses and
 * reopens the stored card when already activated.
 */
function ensureMockHunkCard(fileKey: string, contentHash: string): { id: string; replyId: string; blockId: string } {
  const file = MOCK_FILES.find((f) => f.fileKey === fileKey);
  if (!file?.hunks.some((h) => h.contentHash === contentHash)) {
    throw new Error(`unknown hunk ${fileKey}:${contentHash}`);
  }
  const summary = hunkStates.get(contentHash)?.summary?.trim();
  if (!summary) throw new Error(`hunk ${fileKey}:${contentHash} has no summary yet`);
  const existing = annotations.find(
    (x) =>
      x.type === "thread" &&
      (x.anchor.host as { kind?: string }).kind === "hunk" &&
      (x.anchor.host as { fileKey?: string }).fileKey === fileKey &&
      (x.anchor.host as { contentHash?: string }).contentHash === contentHash,
  );
  if (existing) {
    if (!existing.open) {
      existing.open = true;
      emitAnnotations();
    }
    const first = (existing.replies ?? [])[0] as unknown as { id: string; blocks: { id: string }[] } | undefined;
    if (!first) throw new Error(`hunk card ${existing.id} has no turns`);
    return { id: existing.id, replyId: first.id, blockId: first.blocks[0].id };
  }
  const stamp = Date.now().toString(36);
  const id = `ann_mock${Math.floor(Math.random() * 1e9).toString(36)}${stamp}`;
  const replyId = `ans_mock${Math.floor(Math.random() * 1e9).toString(36)}${stamp}`;
  const blockId = `b-hunk-${stamp}`;
  const safe = summary.replace(/</g, "&lt;");
  annotations.push({
    id,
    type: "thread",
    anchor: {
      host: { kind: "hunk", fileKey, contentHash },
      quotedText: "",
      prefix: "",
      suffix: "",
      position: 0,
      version: 1,
    },
    open: true,
    pinned: true,
    post: false,
    working: null,
    replies: [
      {
        id: replyId,
        seq: 1,
        kind: "explain",
        who: "agent",
        question: null,
        blocks: [{ type: "paragraph", id: blockId, text: safe, citations: [] }],
        revision: 1,
        undoStack: [],
        working: null,
      },
    ],
  } as unknown as import("@unvibe/shared").Thread);
  emitAnnotations();
  return { id, replyId, blockId };
}

/** Emit contributions (accept/dismiss flips status without a refetch). */
function emitContributions(): void {
  const baseRev = rev;
  rev += 1;
  useReview.getState().applyEvent({
    type: "patch",
    baseRev,
    headRev: rev,
    ops: [{ op: "replace", path: "/contributions", value: JSON.parse(JSON.stringify(mockContributions)) }],
  });
}

function emitDescription(): void {
  const baseRev = rev;
  rev += 1;
  useReview.getState().applyEvent({
    type: "patch",
    baseRev,
    headRev: rev,
    ops: [{ op: "replace", path: "/description", value: JSON.parse(JSON.stringify(description)) }],
  });
}

function emitExisting(): void {
  const baseRev = rev;
  rev += 1;
  useReview.getState().applyEvent({
    type: "patch",
    baseRev,
    headRev: rev,
    ops: [{ op: "replace", path: "/existingComments", value: JSON.parse(JSON.stringify(existingComments)) }],
  });
}

function stripMockHtml(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function mockReplyText(reply: { blocks?: Array<{ type: string }> }): string {
  const parts: string[] = [];
  for (const b of ((reply.blocks ?? []) as Array<Record<string, unknown>>)) {
    if (b["type"] === "paragraph") {
      const t = b["text"];
      const plain = (typeof t === "string" ? t : "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
      if (plain) parts.push(plain);
    }
  }
  return parts.join("\n\n");
}

function mockPostText(thread: import("@unvibe/shared").Thread): string {
  if (thread.draft !== undefined && thread.draft !== "") return thread.draft;
  const comments = (thread.replies ?? []).filter((r) => r.kind === "comment");
  const you = comments.find((r) => r.who === "you" && mockReplyText(r) !== "");
  if (you) return mockReplyText(you);
  const suggested = comments.find((r) => r.suggested && mockReplyText(r) !== "");
  if (suggested) return mockReplyText(suggested);
  const first = comments.find((r) => mockReplyText(r) !== "");
  return first ? mockReplyText(first) : "";
}

function mockCommentReply(who: "you" | "agent", text: string, suggested = false, seq = 1): import("@unvibe/shared").Reply {
  const esc = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return {
    id: `ans_mock${Math.floor(Math.random() * 1e9).toString(36)}`,
    seq,
    kind: "comment",
    who,
    question: null,
    blocks: [{ type: "paragraph", id: "b1", text: esc, citations: [] }],
    revision: 1,
    undoStack: [],
    ...(suggested ? { suggested: true } : {}),
  };
}

/** Mock Submit preview: same shape as the service `buildPreview`. */
function buildMockPreview(): import("@unvibe/shared").SubmitPreview {
  // Mirrors the service's locatePendingThreads: only comments are
  // submitted, never conversation cards.
  const pending = annotations.filter(
    (a) => a.replies.some((r) => r.kind === "comment") && (a as import("@unvibe/shared").Thread).post && !(a as import("@unvibe/shared").Thread).postedAt,
  ) as import("@unvibe/shared").Thread[];
  const alreadyPosted = annotations
    .filter((a) => a.replies.some((r) => r.kind === "comment") && a.post && a.postedAt)
    .map((a) => a.id);
  const comments = pending.map((thread) => {
    const host = thread.anchor.host;
    let location: import("@unvibe/shared").SubmitCommentLocation;
    if (host.kind === "diff-line") {
      const file = MOCK_FILES.find((f) => f.fileKey === host.fileKey);
      location = file
        ? { kind: "inline", path: file.path, line: host.line, side: "RIGHT" }
        : { kind: "general", reason: `unknown file ${host.fileKey}` };
    } else if (host.kind === "code") {
      // #81: review body with a permalink on the real service; the mock
      // has no real repo to link to, so it shows the same slot plainly.
      location = { kind: "general", reason: `${host.path}:${host.line} is outside the diff, so it goes in the review body with a link to the lines.` };
    } else {
      location = { kind: "general", reason: host.kind === "block" ? "Not tied to a line of the diff, so it posts as a general PR comment." : "A comment on the PR description posts as a general PR comment." };
    }
    return {
      threadId: thread.id,
      location,
      text: mockPostText(thread),
      ...(host.kind === "code" && thread.anchor.quotedText !== ""
        ? { quote: thread.anchor.quotedText }
        : {}),
    };
  });
  const general = comments.filter((c) => c.location.kind !== "inline").map((c) => c.text);
  return {
    comments,
    alreadyPosted,
    reviewBody: general.filter((t) => t.trim() !== "").join("\n\n---\n\n"),
    commitId: MOCK_VERSION.headSha,
    ...(description.pendingMarkdown !== undefined
      ? {
          description: {
            fromRev: description.rev,
            markdown: description.pendingMarkdown,
            html: description.pendingHtml ?? description.html,
          },
        }
      : {}),
  };
}

// --- mock client ---------------------------------------------------------

/**
 * #149: mirror the service dedupe — a PR review and a branch review of
 * the same branch are different sources. The list is newest-first, so
 * the first hit is the most recently active review.
 */
function findMockReview(repoId: string, pr: number | undefined, branch: string | undefined): ReviewSummary | null {
  for (const entry of mockReviewList) {
    if (entry.repoId !== repoId) continue;
    if (pr !== undefined) {
      if (entry.prNumber === pr) return entry;
    } else if (entry.branch === branch && entry.prNumber === undefined) {
      return entry;
    }
  }
  return null;
}

/** #149: mark PR/branch rows that already have a review (open, not start). */
function markMockChanges(changes: RepoChange[], repoId: string): RepoChange[] {
  return changes.map((c) => {
    if (c.kind === "pr" && c.prNumber !== undefined) {
      const m = findMockReview(repoId, c.prNumber, undefined);
      if (m) return { ...c, reviewId: m.id, ...(m.stale ? { stale: true } : {}) };
    } else if (c.kind === "branch" && c.branch) {
      const m = findMockReview(repoId, undefined, c.branch);
      if (m) return { ...c, reviewId: m.id, ...(m.stale ? { stale: true } : {}) };
    }
    return c;
  });
}

function buildMockDiagnostics(): import("@unvibe/shared").DiagnosticsResponse {
  return {
    generatedAt: Date.now(),
    path: {
      shell: "/bin/zsh",
      probedPath: "/mock/bin:/usr/bin:/bin",
      inheritedPath: "/usr/bin:/bin",
      effectivePath: "/mock/bin:/usr/bin:/bin",
      onlyInProbed: ["/mock/bin"],
      onlyInInherited: [],
    },
    tools: [
      {
        tool: "claude",
        minVersion: "2.1.293",
        candidates: [
          {
            path: "/mock/bin/claude",
            source: "login-shell PATH",
            kind: "file",
            runs: true,
            exitCode: 0,
            stdout: "2.1.296",
            stderr: "",
            version: "2.1.296",
            meetsMin: true,
          },
        ],
        chosen: "/mock/bin/claude",
        chosenReason: "first on PATH runs (version 2.1.296)",
        warnings: [],
      },
      {
        tool: "codex",
        minVersion: "0.160.1",
        candidates: [
          {
            path: "/mock/bin/codex",
            source: "login-shell PATH",
            kind: "file",
            runs: true,
            exitCode: 0,
            stdout: "0.162.1",
            stderr: "",
            version: "0.162.1",
            meetsMin: true,
          },
        ],
        chosen: "/mock/bin/codex",
        chosenReason: "first on PATH runs (version 0.162.1)",
        warnings: [],
      },
    ],
    service: {
      pid: 1234,
      startedAt: new Date().toISOString(),
      cwd: "/mock",
      dataDir: "/mock/data",
      port: 4517,
      startMode: "mock",
      nodeVersion: "v24.0.0",
      serviceVersion: "0.0.1",
    },
    warnings: [],
    models: STATIC_DEMO
      ? DEMO_MODEL_CATALOG
      : {
          claude: [{ id: "mock-main", name: "Mock Main", description: "Mock main model for tests" }],
          codex: [{ id: "mock-second", name: "Mock Second", description: "Mock Codex model for tests" }],
        },
  };
}

/**
 * Version picker (issue #36, step 2) in mock mode: the installed ref and
 * the last outcome persist in localStorage (so a post-switch page reload
 * keeps them, like the real helper's data-dir files); the pending switch
 * and the mid-switch outage are transient module state. The failure mode
 * comes from localStorage `unvibe.mock.update.fail` (`install` |
 * `health` | `fatal`), read when the switch starts.
 */
const UPDATE_KEY = "unvibe.mock.update";
const UPDATE_FAIL_KEY = "unvibe.mock.update.fail";
/** Opt-in running-jobs refusal for the switch-anyway flow (`"1"` refuses). */
const UPDATE_BLOCK_JOBS_KEY = "unvibe.mock.update.blockJobs";
/** Test hook: pretend the running build is this older commit, so the picker shows an update. */
const UPDATE_INSTALLED_COMMIT_KEY = "unvibe.mock.update.installedCommit";

// Distinct build times (issue #73): the picker sorts newest first, so the
// list order is preview/feat-x, preview/fix-y, release.
const MOCK_UPDATE_CHANNELS: UpdateChannel[] = [
  {
    ref: "release",
    kind: "release",
    version: "0.0.1",
    commit: "b535a30ccccccc",
    sourceBranch: null,
    sourceCommit: null,
    baseBranch: null,
    baseCommit: null,
    builtAt: new Date(NOW - 3 * 86400_000).toISOString(),
    dataFormat: 1,
    current: false,
  },
  {
    ref: "preview/feat-x",
    kind: "preview",
    version: "0.0.1-preview.feat-x.abc1234",
    commit: "abc1234def5678",
    sourceBranch: "feat/x",
    sourceCommit: "abc1234def5678",
    baseBranch: "main",
    baseCommit: "0011223344556677",
    builtAt: new Date(NOW - 3600_000).toISOString(),
    dataFormat: 1,
    current: false,
  },
  {
    ref: "preview/fix-y",
    kind: "preview",
    version: "0.0.1-preview.fix-y.9f8e7d6",
    commit: "9f8e7d6c5b4a3",
    sourceBranch: "fix/y",
    sourceCommit: null,
    baseBranch: null,
    baseCommit: null,
    builtAt: new Date(NOW - 7200_000).toISOString(),
    dataFormat: 1,
    current: false,
  },
];

function readUpdatePersisted(): { current: string; outcome: SwitchOutcome | null } {
  const fallback = { current: "release", outcome: null as SwitchOutcome | null };
  try {
    const raw = localStorage.getItem(UPDATE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<typeof fallback>;
    if (typeof parsed.current !== "string" || !MOCK_UPDATE_CHANNELS.some((c) => c.ref === parsed.current)) {
      return fallback;
    }
    return { current: parsed.current, outcome: parsed.outcome ?? null };
  } catch {
    return fallback;
  }
}

function writeUpdatePersisted(next: { current: string; outcome: SwitchOutcome | null }): void {
  try {
    localStorage.setItem(UPDATE_KEY, JSON.stringify(next));
  } catch {
    // Non-fatal.
  }
}

let mockUpdatePending: UpdatePendingSwitch | null = null;
/** True while the mock "service" is down mid-switch (health throws). */
let mockUpdateDown = false;

const MOCK_RELEASE_NOTES: Record<string, ReleaseNotes> = {
  release: {
    channel: "release",
    version: "0.0.1",
    previousVersion: null,
    commit: "b535a30ccccccc",
    previousCommit: null,
    dataFormat: 1,
    previousDataFormat: null,
    dataResetNeeded: false,
    generatedAt: new Date(NOW - 3 * 86400_000).toISOString(),
    items: [
      {
        number: 36,
        title: "Version picker",
        summary: "Version picker",
        url: "https://github.com/indigoviolet/unvibe/issues/36",
        whatChanged: "You can switch builds from Settings.",
        whatToTry: "Open Settings → Version and switch channels.",
      },
    ],
  },
  "preview/feat-x": {
    channel: "preview/feat-x",
    version: "0.0.1-preview.feat-x.abc1234",
    previousVersion: "0.0.1",
    commit: "abc1234def5678",
    previousCommit: "b535a30ccccccc",
    dataFormat: 1,
    previousDataFormat: 1,
    dataResetNeeded: false,
    generatedAt: new Date(NOW - 3600_000).toISOString(),
    items: [
      {
        number: 330,
        title: "Release notes inside every build",
        summary: "Release notes inside every build",
        url: "https://github.com/indigoviolet/unvibe/issues/330",
        whatChanged: "Every build now ships its release notes.",
        whatToTry: "Open Settings → Version and read the notes.",
        caveats: "Full gates not yet run.",
      },
    ],
  },
};

function mockUpdateChannels(): UpdateChannel[] {
  const { current } = readUpdatePersisted();
  // Test hook (#346 follow-up): `unvibe.mock.update.dataFormat` (an
  // integer) pretends the preview channels were built with that format,
  // so the Version picker can show the reset warn line.
  let override: number | null = null;
  try {
    const raw = localStorage.getItem("unvibe.mock.update.dataFormat");
    const n = raw === null ? NaN : Number(raw);
    if (Number.isInteger(n)) override = n;
  } catch {
    // Non-fatal.
  }
  return MOCK_UPDATE_CHANNELS.map((c) => ({
    ...c,
    ...(override !== null && c.kind === "preview" ? { dataFormat: override } : {}),
    current: c.ref === current,
  }));
}

function mockUpdateBuild(): UpdateBuildInfo | null {
  const { current } = readUpdatePersisted();
  const found = MOCK_UPDATE_CHANNELS.find((c) => c.ref === current);
  if (!found?.version) return null;
  let staleCommit: string | null = null;
  try {
    staleCommit = localStorage.getItem(UPDATE_INSTALLED_COMMIT_KEY);
  } catch {
    staleCommit = null;
  }
  return {
    version: found.version,
    channel: found.ref,
    sourceBranch: found.sourceBranch,
    sourceCommit: staleCommit ?? found.sourceCommit,
    baseBranch: found.baseBranch,
    baseCommit: found.baseCommit,
    commit: staleCommit ?? found.commit,
    builtAt: staleCommit ? new Date(NOW - 3 * 86400_000).toISOString() : found.builtAt,
    dataFormat: found.dataFormat ?? 1,
  };
}

/** #92: loading snapshot for a mock loading list entry. */
/** Issue #393: guide persona recorded by mock redo-with, by new review id. */
const mockRedoPersonaById = new Map<string, string>();

function mockLoadingSnapshot(entry: ReviewSummary): ReviewSnapshot {
  const now = Date.now();
  return {
    review: {
      id: entry.id,
      repoId: entry.repoId,
      branch: entry.branch,
      ...(entry.prNumber !== undefined ? { prNumber: entry.prNumber } : {}),
      versions: [],
      currentVersion: 0,
      guidePersonaId: mockRedoPersonaById.get(entry.id) ?? "guide",
      createdAt: entry.createdAt,
    },
    version: { n: 0, headSha: "", mergeBaseSha: "", baseRef: "", fetchedAt: now, idMapping: {} },
    files: [],
    pages: [],
    annotations: [],
    hunkStates: [],
    fileStates: [],
    viewPrefs: { showExistingComments: true, existingCommentsCollapsed: false, hideLevel: "uninteresting" },
    jobs: [],
    contributions: [],
    logTail: [],
    rev: 1,
    // Issue #421: no guide yet (placeholder version 0).
    guideHead: { version: 0, sha: "" },
    ingest: { status: "loading", step: entry.ingestStep ?? "fetching" },
    identity: mockIdentity(entry),
  };
}

/** #92: failed snapshot for a mock failed list entry. */
function mockFailedSnapshot(entry: ReviewSummary, error: string): ReviewSnapshot {
  const now = Date.now();
  return {
    review: {
      id: entry.id,
      repoId: entry.repoId,
      branch: entry.branch,
      ...(entry.prNumber !== undefined ? { prNumber: entry.prNumber } : {}),
      versions: [],
      currentVersion: 0,
      guidePersonaId: "guide",
      createdAt: entry.createdAt,
    },
    version: { n: 0, headSha: "", mergeBaseSha: "", baseRef: "", fetchedAt: now, idMapping: {} },
    files: [],
    pages: [],
    annotations: [],
    hunkStates: [],
    fileStates: [],
    viewPrefs: { showExistingComments: true, existingCommentsCollapsed: false, hideLevel: "uninteresting" },
    jobs: [],
    contributions: [],
    logTail: [],
    rev: 1,
    // Issue #421: no guide (failed open).
    guideHead: { version: 0, sha: "" },
    ingest: { status: "failed", error },
    identity: mockIdentity(entry),
  };
}

export const mockApi = {
  health: async () => {
    if (mockUpdateDown) throw new Error("mock service restarting");
    return { ok: true as const, version: "mock", build: mockUpdateBuild() };
  },

  repos: async (): Promise<ReposResponse> => ({ repos: getRepos() }),

  addRepo: async (body: AddRepoRequest): Promise<AddRepoResponse> => {
    // #27: mirror the service contract — path adds a local checkout, url
    // clones a managed repo. Test hooks: `unvibe.mock.addRepoHold` holds
    // the clone so specs can observe the busy state,
    // `unvibe.mock.addRepoDelayMs` sets extra latency (default 150 ms),
    // `unvibe.mock.addRepoFail` fails with that error text. Invalid URLs
    // 400 like the service (the UI validates first with the same parser).
    const raw = body.url ?? body.path ?? "";
    if (body.url) {
      let parsed: { owner: string; name: string; prNumber?: number };
      try {
        parsed = parseGitHubRepoInput(raw);
      } catch (err) {
        throw new Error(`POST /api/repos: 400 ${JSON.stringify({ error: (err as Error).message })}`);
      }
      await awaitAddRelease();
      await wait(addRepoDelayMs());
      const forced = addRepoFailure();
      if (forced) {
        throw new Error(`POST /api/repos: 404 ${JSON.stringify({ error: forced })}`);
      }
      const { owner, name, prNumber } = parsed;
      const repo: Repo = {
        id: `managed-${owner.toLowerCase()}-${name.toLowerCase()}`,
        owner,
        name,
        localPath: `/mock/data/repos/${owner.toLowerCase()}/${name.toLowerCase()}`,
        lastOpened: Date.now(),
        managed: true,
      };
      try {
        const added = readJson<Repo[]>(ADDED_KEY, []);
        if (!added.some((r) => r.id === repo.id)) {
          localStorage.setItem(ADDED_KEY, JSON.stringify([repo, ...added]));
        }
      } catch {
        // Non-fatal.
      }
      const out: AddRepoResponse = { repos: getRepos() };
      if (prNumber !== undefined) out.prNumber = prNumber;
      return out;
    }
    const name = raw.split("/").filter(Boolean).pop() ?? raw;
    const repo: Repo = {
      id: `local-${name}`,
      owner: "local",
      name,
      localPath: raw,
      lastOpened: Date.now(),
    };
    try {
      const added = readJson<Repo[]>(ADDED_KEY, []);
      localStorage.setItem(ADDED_KEY, JSON.stringify([repo, ...added]));
    } catch {
      // Non-fatal.
    }
    return { repos: getRepos() };
  },

  repoRemoval: async (id: string): Promise<RepoRemovalPreview> => {
    // #428: mirror the service — the repo's reviews go with it.
    return { reviews: mockSummaries().filter((r) => r.repoId === id).length, unsentDrafts: 0 };
  },

  removeRepo: async (id: string): Promise<RemoveRepoResponse> => {
    // #428: mirror the service — the repo's reviews are removed with it.
    let reviewsRemoved = 0;
    for (let i = mockReviewList.length - 1; i >= 0; i -= 1) {
      if (mockReviewList[i].repoId === id) {
        mockReviewList.splice(i, 1);
        reviewsRemoved += 1;
      }
    }
    try {
      const added = readJson<Repo[]>(ADDED_KEY, []);
      const found = added.find((r) => r.id === id);
      localStorage.setItem(ADDED_KEY, JSON.stringify(added.filter((r) => r.id !== id)));
      return { ok: true as const, reviewsRemoved, removedClone: found?.managed === true };
    } catch {
      return { ok: true as const, reviewsRemoved, removedClone: false };
    }
  },

  /** Mock folder dialog (#26): pretends the user picked a checkout. */
  pickFolder: async (): Promise<PickFolderResponse> => {
    await wait(50);
    return { status: "picked", path: "/mock/picked/checkout" };
  },

  refreshReviewStatuses: async (): Promise<RepoReviewStatusesResponse> => ({ statuses: [] }),
  repoStacks: async (): Promise<import("@unvibe/shared").RepoStacksResponse> => ({ stacks: {} }),
  /** Issue #475: briefs need the real service (stack detection + clone + pipeline). */
  briefsExpand: async (): Promise<import("@unvibe/shared").BriefExpandResponse> => {
    throw new Error("Design briefs need the real service (mock mode has no git)");
  },
  createBrief: async (): Promise<import("@unvibe/shared").CreateBriefResponse> => {
    throw new Error("Design briefs need the real service (mock mode has no git)");
  },
  refreshManagedClone: async (): Promise<import("@unvibe/shared").RepoRefreshResponse> => ({ fetched: false }),

  repoChanges: async (
    id: string,
    filter?: ChangesFilter,
    opts?: { limit?: number; author?: string; cursor?: string | null },
  ): Promise<RepoChangesResponse> => {
    // Test-only hooks for the start page (all no-ops unless set):
    // - `unvibe.mock.repoChangesHold`: when present, hold every repo-lists
    //   response until the key is removed, so specs can observe the loading
    //   state (the repo-less demo entry is never held);
    // - `unvibe.mock.repoChangesFail`: JSON array of filters to reject
    //   (e.g. ["authoring","review-requested","recent"]), each with a
    //   service-shaped 500 carrying a mock gh error.
    // - `unvibe.mock.repoChangesFetchError`: when present, every response
    //   carries it as `fetchError` (stale managed clone, like the service).
    if (id !== "demo") await awaitChangesRelease();
    const failing = readChangesFailures();
    const key = filter ?? "all";
    if (failing.includes(key)) {
      throw new Error(`GET /api/repos/${id}/changes?filter=${key}: 500 {"error":"mock gh is down"}`);
    }
    const authoring: RepoChange[] = [
      {
        kind: "pr",
        title: "Unfold obsolete folded response headers",
        prNumber: 5020,
        branch: "fix-obs-fold",
        author: "you",
        updatedAt: NOW - 3600000,
        url: "https://github.com/urllib3/urllib3/pull/5020",
        additions: 42,
        deletions: 18,
        changedFiles: 4,
      },
      {
        // #91: keep one branch-less row (as when `gh` omits the head
        // branch) so the row text (no "undefined", no dangling separator)
        // stays exercised.
        kind: "pr",
        title: "Fix retry backoff on 429s",
        prNumber: 5011,
        author: "you",
        updatedAt: NOW - 86400000 * 2,
        url: "https://github.com/urllib3/urllib3/pull/5011",
        additions: 120,
        deletions: 34,
        changedFiles: 6,
      },
    ];
    // #95: review requests split by scope (newest first, like the
    // service): asked of you (#5019 both + #5018 direct) and of your team
    // (#5017 recent, #5016 older than every filter window).
    const requested: RepoChange[] = [
      {
        kind: "pr",
        title: "Docs: clarify retry wording",
        prNumber: 5019,
        branch: "docs-retry-words",
        author: "teammate",
        updatedAt: NOW - 1800000,
        url: "https://github.com/urllib3/urllib3/pull/5019",
        additions: 9,
        deletions: 2,
        changedFiles: 1,
        reviewScope: "direct",
        requestedTeams: ["docs"],
      },
      {
        kind: "pr",
        title: "Pool: reuse connections across redirects",
        prNumber: 5018,
        branch: "pool-redirect-reuse",
        author: "teammate",
        updatedAt: NOW - 7200000,
        url: "https://github.com/urllib3/urllib3/pull/5018",
        additions: 545,
        deletions: 280,
        changedFiles: 30,
        reviewScope: "direct",
      },
      {
        kind: "pr",
        title: "CI: pin the lint action",
        prNumber: 5017,
        branch: "ci-pin-lint",
        author: "teammate",
        updatedAt: NOW - 86400000 * 2,
        url: "https://github.com/urllib3/urllib3/pull/5017",
        additions: 3,
        deletions: 3,
        changedFiles: 1,
        reviewScope: "team",
        requestedTeams: ["core"],
      },
      {
        kind: "pr",
        title: "Changelog: backfill old entries",
        prNumber: 5016,
        branch: "changelog-backfill",
        author: "teammate",
        updatedAt: NOW - 86400000 * 20,
        url: "https://github.com/urllib3/urllib3/pull/5016",
        reviewScope: "team",
        requestedTeams: ["core"],
      },
    ];
    const branches: RepoChange[] = [
      { kind: "branch", title: "fix-obs-fold", branch: "fix-obs-fold", updatedAt: NOW - 3600000 },
      { kind: "branch", title: "main", branch: "main", updatedAt: NOW - 86400000 },
      {
        kind: "branch",
        title: "experiment/lazy-headers",
        branch: "experiment/lazy-headers",
        updatedAt: NOW - 86400000 * 3,
      },
    ];
    // Previous reviews with stale state, like the service's `repoChanges`.
    const previous: RepoChange[] = [
      {
        kind: "review",
        title: "#5020 · fix-obs-fold",
        prNumber: 5020,
        branch: "fix-obs-fold",
        reviewId: "demo",
        stale: false,
      },
      {
        kind: "review",
        title: "#5011 · fix-retry-backoff",
        prNumber: 5011,
        branch: "fix-retry-backoff",
        reviewId: "r-old",
        stale: true,
      },
    ];
    void id;
    // Demo entry point: the start page fetches `repoChanges("demo")` and
    // renders `kind: "demo"` changes as a row inside the Reviews list (no
    // tokens, same pipeline path). Like the service, the demo answers no
    // filtered section.
    if (id === "demo") {
      return {
        changes: [
          {
            kind: "demo",
            title: "Demo: urllib3#5020 — Unfold obsolete folded response headers",
            demo: "urllib3-5020",
          },
        ],
        hasMore: false,
        cursor: null,
      };
    }
    // #297/#310: honour the paging/author options like the service. The
    // mock pages by offset (`cursor` is the next offset, as a string):
    // each page returns at most `limit` rows with `hasMore` while rows
    // remain, so Load more walks forward instead of re-fetching.
    const limit =
      typeof opts?.limit === "number" && Number.isFinite(opts.limit) ? Math.max(1, Math.floor(opts.limit)) : 30;
    const author = typeof opts?.author === "string" && opts.author.trim() !== "" ? opts.author.trim() : null;
    const offset = typeof opts?.cursor === "string" && /^\d+$/.test(opts.cursor) ? Number(opts.cursor) : 0;
    const scopedRequested =
      author !== null ? requested.filter((c) => c.author === author) : requested;
    const take = (rows: RepoChange[]): { rows: RepoChange[]; hasMore: boolean; cursor: string | null } => {
      const page = rows.slice(offset, offset + limit);
      const more = offset + limit < rows.length;
      return { rows: page, hasMore: more, cursor: more ? String(offset + limit) : null };
    };
    switch (filter) {
      case "authoring": {
        const { rows, hasMore, cursor } = take(markMockChanges(authoring, id));
        return withFetchNote({ changes: rows, hasMore, cursor });
      }
      case "review-requested": {
        const { rows, hasMore, cursor } = take(markMockChanges(scopedRequested, id));
        return withFetchNote({ changes: rows, hasMore, cursor });
      }
      case "branches":
        return withFetchNote({ changes: markMockChanges(branches, id), hasMore: false, cursor: null });
      case "recent":
        return withFetchNote({ changes: [...markMockChanges(branches, id), ...previous], hasMore: false, cursor: null });
      default: {
        const a = take(markMockChanges(authoring, id));
        const r = take(markMockChanges(scopedRequested, id));
        return withFetchNote({
          changes: [
            ...a.rows,
            ...r.rows,
            ...markMockChanges(branches, id),
            ...previous,
          ],
          hasMore: a.hasMore || r.hasMore,
          cursor: a.cursor ?? r.cursor,
        });
      }
    }

    /** Attach the stale-clone note when the `repoChangesFetchError` hook is set. */
    function withFetchNote(res: RepoChangesResponse): RepoChangesResponse {
      const note = changesFetchError();
      return note ? { ...res, fetchError: note } : res;
    }
  },

  repoWorktrees: async (id: string) => {
    const repo = getRepos().find((r) => r.id === id);
    return { worktrees: repo ? [{ path: repo.localPath, branch: "main" }] : [] };
  },

  createDocument: async (body: CreateDocumentRequest): Promise<ReviewSnapshot> => {
    const document = parseDocumentMarkdown(body.markdown);
    if (typeof body.title === "string" && body.title.trim() !== "") document.title = body.title.trim();
    const first = body.contextRepos[0];
    const now = Date.now();
    const id = `mock-doc-${now.toString(36)}`;
    const version: Version = { n: 1, headSha: "mockdoc", mergeBaseSha: "mockdoc", baseRef: "document", fetchedAt: now, idMapping: {} };
    return {
      review: { id, repoId: first?.repoId ?? "demo", branch: "document", versions: [version], currentVersion: 1, guidePersonaId: "guide", createdAt: now },
      document,
      contextRepos: body.contextRepos.map((pick) => {
        const r = getRepos().find((x) => x.id === pick.repoId);
        return {
          repoId: pick.repoId,
          owner: r?.owner ?? "local",
          name: r?.name ?? pick.repoId,
          source: pick.source,
          repoPath: r?.localPath ?? "",
          path: pick.worktreePath ?? r?.localPath ?? "",
          label: `${r?.owner ?? "local"}/${r?.name ?? pick.repoId}`,
        };
      }),
      version,
      // Issue #421: the mock document guide describes this head.
      guideHead: { version: 1, sha: "mockdoc" },
      files: [],
      pages: [],
      annotations: [],
      hunkStates: [],
      fileStates: [],
      viewPrefs: { showExistingComments: true, existingCommentsCollapsed: false, hideLevel: "uninteresting" },
      jobs: [],
      contributions: [],
      logTail: [],
      rev: 1,
      ingest: { status: "ready" },
    };
  },

  createReview: async (body: CreateReviewRequest): Promise<CreateReviewResponse> => {
    // #92 hooks for Playwright (mock mode):
    // - `unvibe.mock.createReviewHold`: return a loading snapshot that stays
    //   loading until the key is removed (then `review()` serves ready).
    // - `unvibe.mock.createReviewFail`: return a failed snapshot with that
    //   error text (retry succeeds once the key is removed).
    let hold = false;
    let fail: string | null = null;
    try {
      hold = localStorage.getItem("unvibe.mock.createReviewHold") !== null;
      fail = localStorage.getItem("unvibe.mock.createReviewFail");
      if (fail === "") fail = null;
    } catch {
      // Ignore.
    }
    // #149: reuse the existing review for the same source, like the service.
    const existing = findMockReview(body.repoId, body.pr, body.branch);
    if (existing) {
      if (existing.ingestStatus === "loading") return { ...mockLoadingSnapshot(existing), reused: true };
      if (existing.ingestStatus === "failed") {
        return { ...mockFailedSnapshot(existing, existing.ingestError ?? "the review couldn't be opened"), reused: true };
      }
      existing.lastOpened = Date.now();
      return { ...currentSnapshot(existing.id), reused: true };
    }
    if (fail) {
      const id = `mock-failed-${Date.now().toString(36)}`;
      const title =
        typeof body.title === "string" && body.title.trim() !== ""
          ? body.title
          : body.pr !== undefined
            ? `PR #${body.pr}`
            : (body.branch ?? "review");
      const branch = body.branch ?? (body.pr !== undefined ? `pr-${body.pr}` : "branch");
      mockReviewList.unshift({
        id,
        repoId: body.repoId,
        repoOwner: "mock",
        repoName: "mock",
        title,
        branch,
        ...(body.pr !== undefined ? { prNumber: body.pr } : {}),
        guidePersonaId: "guide",
        createdAt: Date.now(),
        lastOpened: Date.now(),
        versionCount: 0,
        currentVersion: 0,
        stale: false,
        totalHunks: 0,
        reviewedHunks: 0,
        pendingComments: 0,
        guideStatus: "idle",
        jobs: { running: 0, queued: 0 },
        ingestStatus: "failed",
        ingestError: fail,
      });
      const now = Date.now();
      return withMockIdentity({
        review: {
          id,
          repoId: body.repoId,
          branch,
          ...(body.pr !== undefined ? { prNumber: body.pr } : {}),
          versions: [],
          currentVersion: 0,
          guidePersonaId: "guide",
          createdAt: now,
        },
        version: { n: 0, headSha: "", mergeBaseSha: "", baseRef: "", fetchedAt: now, idMapping: {} },
        files: [],
        pages: [],
        annotations: [],
        hunkStates: [],
    fileStates: [],
    viewPrefs: { showExistingComments: true, existingCommentsCollapsed: false, hideLevel: "uninteresting" },
        jobs: [],
        contributions: [],
        logTail: [],
        rev: 1,
        // Issue #421: no guide yet (failed/loading placeholder).
        guideHead: { version: 0, sha: "" },
        ingest: { status: "failed", error: fail },
      });
    }
    if (hold) {
      const id = `mock-loading-${Date.now().toString(36)}`;
      const title =
        typeof body.title === "string" && body.title.trim() !== ""
          ? body.title
          : body.pr !== undefined
            ? `PR #${body.pr}`
            : (body.branch ?? "review");
      const branch = body.branch ?? (body.pr !== undefined ? `pr-${body.pr}` : "branch");
      const step = "fetching";
      mockReviewList.unshift({
        id,
        repoId: body.repoId,
        repoOwner: "mock",
        repoName: "mock",
        title,
        branch,
        ...(body.pr !== undefined ? { prNumber: body.pr } : {}),
        guidePersonaId: "guide",
        createdAt: Date.now(),
        lastOpened: Date.now(),
        versionCount: 0,
        currentVersion: 0,
        stale: false,
        totalHunks: 0,
        reviewedHunks: 0,
        pendingComments: 0,
        guideStatus: "idle",
        jobs: { running: 0, queued: 0 },
        ingestStatus: "loading",
        ingestStep: step,
      });
      const now = Date.now();
      return withMockIdentity({
        review: {
          id,
          repoId: body.repoId,
          branch,
          ...(body.pr !== undefined ? { prNumber: body.pr } : {}),
          versions: [],
          currentVersion: 0,
          guidePersonaId: "guide",
          createdAt: now,
        },
        version: { n: 0, headSha: "", mergeBaseSha: "", baseRef: "", fetchedAt: now, idMapping: {} },
        files: [],
        pages: [],
        annotations: [],
        hunkStates: [],
    fileStates: [],
    viewPrefs: { showExistingComments: true, existingCommentsCollapsed: false, hideLevel: "uninteresting" },
        jobs: [],
        contributions: [],
        logTail: [],
        rev: 1,
        // Issue #421: no guide yet (failed/loading placeholder).
        guideHead: { version: 0, sha: "" },
        ingest: { status: "loading", step },
      });
    }
    await wait(150);
    return currentSnapshot("demo");
  },

  retryReview: async (id: string): Promise<ReviewSnapshot> => {
    await wait(100);
    let fail: string | null = null;
    try {
      fail = localStorage.getItem("unvibe.mock.createReviewFail");
      if (fail === "") fail = null;
    } catch {
      // Ignore.
    }
    const entry = mockReviewList.find((r) => r.id === id);
    if (!entry) throw new Error(`POST /api/reviews/${id}/retry: 404 {"error":"unknown review"}`);
    if (entry.ingestStatus === "loading") {
      // Already running — return the loading snapshot.
      return mockLoadingSnapshot(entry);
    }
    if (fail) {
      entry.ingestStatus = "failed";
      entry.ingestError = fail;
      delete entry.ingestStep;
      return mockFailedSnapshot(entry, fail);
    }
    delete entry.ingestStep;
    delete entry.ingestError;
    entry.ingestStatus = "ready";
    entry.versionCount = 1;
    entry.currentVersion = 1;
    entry.guideStatus = "ready";
    return currentSnapshot(id);
  },

  reviews: async (): Promise<ReviewsListResponse> => {
    await wait(50);
    return { reviews: mockSummaries() };
  },

  deleteReview: async (id: string): Promise<{ ok: boolean }> => {
    await wait(50);
    const i = mockReviewList.findIndex((r) => r.id === id);
    if (i < 0) throw new Error(`DELETE /api/reviews/${id}: 404 {"error":"unknown review"}`);
    mockReviewList.splice(i, 1);
    return { ok: true };
  },

  redoReview: async (id: string, personaId?: string): Promise<ReviewSnapshot> => {
    await wait(50);
    if (id === "demo")
      throw new Error(`POST /api/reviews/${id}/redo: 409 {"error":"the demo guide can't be re-done"}`);
    const i = mockReviewList.findIndex((r) => r.id === id);
    if (i < 0) throw new Error(`POST /api/reviews/${id}/redo: 404 {"error":"unknown review"}`);
    const old = mockReviewList[i];
    if (old.ingestStatus === "loading")
      throw new Error(`POST /api/reviews/${id}/redo: 409 {"error":"the review is still opening"}`);
    if (old.ingestStatus === "failed")
      throw new Error(
        `POST /api/reviews/${id}/redo: 409 {"error":"${old.ingestError ?? "the review couldn't be opened"}"}`,
      );
    // Same as delete + create: the old row goes, a new loading review
    // takes its source (repo, PR/branch, title). Issue #468: plain
    // redo keeps the review's own persona; Re-do with X records X and
    // replaces X's existing review for the source (at most one per
    // persona per source).
    const newId = `mock-loading-${Date.now().toString(36)}`;
    const requested = personaId ?? old.guidePersonaId ?? "guide";
    mockRedoPersonaById.set(newId, requested);
    mockReviewList.splice(i, 1);
    if (requested !== (old.guidePersonaId ?? "guide")) {
      const prior = mockReviewList.findIndex(
        (r) => r.repoId === old.repoId && (r.prNumber ?? null) === (old.prNumber ?? null) && r.branch === old.branch && r.guidePersonaId === requested,
      );
      if (prior >= 0) mockReviewList.splice(prior, 1);
    }
    const entry = {
      ...old,
      id: newId,
      lastOpened: Date.now(),
      versionCount: 0,
      currentVersion: 0,
      stale: false,
      guideStatus: "idle" as const,
      jobs: { running: 0, queued: 0 },
      ingestStatus: "loading" as const,
      ingestStep: "fetching" as const,
    };
    delete (entry as { ingestError?: string }).ingestError;
    mockReviewList.unshift(entry);
    return mockLoadingSnapshot(entry);
  },

  /**
   * Issue #393: a fresh install ships no prompt folders, so no fork is
   * guide-capable and nothing drifts. Tests opt into a forked setup
   * with the `unvibe.mock.forks` localStorage hook (a serialized
   * `PromptForksResponse`).
   */
  promptForks: async () => {
    try {
      const raw = localStorage.getItem("unvibe.mock.forks");
      if (raw) return JSON.parse(raw) as import("@unvibe/shared").PromptForksResponse;
    } catch {
      // Non-fatal: fall through to the fresh-install default.
    }
    return {
      forks: [
        { personaId: "guide", name: "Guide", enabled: true, guideCapable: false, drifted: [] },
        { personaId: "second-opinion", name: "Second opinion", enabled: true, guideCapable: false, drifted: [] },
      ],
    };
  },

  resetData: async (): Promise<ResetDataResponse> => {
    await wait(50);
    const reviewsRemoved = mockReviewList.length;
    mockReviewList.length = 0;
    return { ok: true, reviewsRemoved };
  },

  // #311: mock data always matches this build's format.
  // Test hooks: `unvibe.mock.update.dataFormat` (an integer) pretends
  // the preview channels were built with that format, so the Version
  // picker can show the reset warn line; `unvibe.mock.update.outboxCount`
  // seeds the Outbox counts for the warn line's Export drafts action.
  dataFormat: async () => {
    let outboxCount = 0;
    try {
      const raw = localStorage.getItem("unvibe.mock.update.outboxCount");
      const n = raw === null ? NaN : Number(raw);
      if (Number.isInteger(n) && n >= 0) outboxCount = n;
    } catch {
      // Non-fatal.
    }
    return { state: "match" as const, expected: 1, stored: 1, hasData: true, outboxCount, previousRef: null, previousVersion: null, goBackCommand: "unvibe update release" };
  },
  dataFormatOutbox: async () => {
    let count = 0;
    try {
      const raw = localStorage.getItem("unvibe.mock.update.outboxCount");
      const n = raw === null ? NaN : Number(raw);
      if (Number.isInteger(n) && n >= 0) count = n;
    } catch {
      // Non-fatal.
    }
    return { markdown: "# Comments on your reviews\n\nNothing in the Outbox.\n", count };
  },
  resetDataFormat: async () => ({ ok: true as const, movedTo: "(mock) data moved aside" }),
  goBackDataFormat: async () => ({ from: "release", to: "release" }),

  readiness: async (): Promise<ReadinessResponse> => {
    await wait(50);
    return readMockReadiness();
  },

  diagramSvg: async (
    _reviewId: string,
    hash: string,
    theme: "light" | "dark",
  ): Promise<string> => {
    await wait(30);
    return mockDiagramSvg(hash, theme);
  },

  review: async (id: string): Promise<ReviewSnapshot> => {
    await wait(50);
    // #92: mock loading/failed reviews — stateless by id prefix + hooks so
    // the status survives SPA navigation even if the list entry is gone.
    try {
      if (id.startsWith("mock-loading-")) {
        const hold = localStorage.getItem("unvibe.mock.createReviewHold") !== null;
        const entry = mockReviewList.find((r) => r.id === id);
        if (hold) {
          if (entry) return mockLoadingSnapshot(entry);
          const now = Date.now();
          return {
            review: { id, repoId: "urllib3", branch: "feature", versions: [], currentVersion: 0, guidePersonaId: "guide", createdAt: now },
            version: { n: 0, headSha: "", mergeBaseSha: "", baseRef: "", fetchedAt: now, idMapping: {} },
            files: [],
            pages: [],
            annotations: [],
            hunkStates: [],
    fileStates: [],
    viewPrefs: { showExistingComments: true, existingCommentsCollapsed: false, hideLevel: "uninteresting" },
            jobs: [],
            contributions: [],
            logTail: [],
            rev: 1,
            // Issue #421: no guide yet (failed/loading placeholder).
            guideHead: { version: 0, sha: "" },
            ingest: { status: "loading", step: "fetching" },
          };
        }
        if (entry) {
          entry.ingestStatus = "ready";
          delete entry.ingestStep;
          entry.versionCount = 1;
          entry.currentVersion = 1;
          entry.guideStatus = "ready";
        }
        return currentSnapshot(id);
      }
      if (id.startsWith("mock-failed-")) {
        const fail = localStorage.getItem("unvibe.mock.createReviewFail");
        const entry = mockReviewList.find((r) => r.id === id);
        if (fail) {
          if (entry) return mockFailedSnapshot(entry, fail);
          const now = Date.now();
          return {
            review: { id, repoId: "urllib3", branch: "feature", versions: [], currentVersion: 0, guidePersonaId: "guide", createdAt: now },
            version: { n: 0, headSha: "", mergeBaseSha: "", baseRef: "", fetchedAt: now, idMapping: {} },
            files: [],
            pages: [],
            annotations: [],
            hunkStates: [],
    fileStates: [],
    viewPrefs: { showExistingComments: true, existingCommentsCollapsed: false, hideLevel: "uninteresting" },
            jobs: [],
            contributions: [],
            logTail: [],
            rev: 1,
            // Issue #421: no guide yet (failed/loading placeholder).
            guideHead: { version: 0, sha: "" },
            ingest: { status: "failed", error: fail },
          };
        }
        if (entry) {
          entry.ingestStatus = "ready";
          delete entry.ingestError;
          entry.versionCount = 1;
          entry.currentVersion = 1;
          entry.guideStatus = "ready";
        }
        return currentSnapshot(id);
      }
    } catch {
      // Fall through to the list lookup below.
    }
    // #92: mock loading/failed reviews (created via the hold/fail hooks).
    const entry = mockReviewList.find((r) => r.id === id);
    if (entry?.ingestStatus === "loading") {
      let hold = false;
      try {
        hold = localStorage.getItem("unvibe.mock.createReviewHold") !== null;
      } catch {
        // Ignore.
      }
      if (hold) return mockLoadingSnapshot(entry);
      // Hold released: the ingest lands — flip to ready like the service.
      entry.ingestStatus = "ready";
      delete entry.ingestStep;
      entry.versionCount = 1;
      entry.currentVersion = 1;
      entry.guideStatus = "ready";
      return currentSnapshot(id);
    }
    if (entry?.ingestStatus === "failed") {
      let fail: string | null = null;
      try {
        fail = localStorage.getItem("unvibe.mock.createReviewFail");
        if (fail === "") fail = null;
      } catch {
        // Ignore.
      }
      const error = fail ?? entry.ingestError ?? "mock ingest failed";
      return mockFailedSnapshot(entry, error);
    }
    return currentSnapshot(id);
  },

  refresh: async (id: string): Promise<RefreshResponse> => {
    await wait(100);
    if (isStaleReview(id)) {
      const status = staleVersionStatus();
      return {
        review: { ...MOCK_REVIEW, id, currentVersion: 2 },
        newVersion: true,
        comparison: {
          oldVersion: status.fromVersion,
          newVersion: status.toVersion,
          oldHeadSha: MOCK_VERSION.headSha,
          newHeadSha: "e4f5a6b7c8",
          renames: [],
          unchangedHunks: status.unchangedHunks,
          changedHunks: status.changedHunks,
          newHunks: status.newHunks,
          removedHunks: status.removedHunks,
          changedOldIds: status.changedOldIds,
          changedNewIds: status.changedNewIds,
        },
        version: { ...MOCK_VERSION, n: 2 },
      };
    }
    return { review: MOCK_REVIEW, newVersion: false };
  },

  explain: async (id: string): Promise<ExplainReviewResponse> => {
    await wait(100);
    const jobId = `mock-explain-${id}`;
    trackMockJob(jobId, "explain-pass");
    window.setTimeout(() => settleMockJob(jobId), 800);
    return { jobId, toVersion: isStaleReview(id) ? 2 : 1 };
  },

  // Issue #351: the mock keeps no version history, so any earlier
  // version number is accepted and reported back unchanged; step 2
  // accepts commit shas the same way, and clearing answers ok.
  setSinceBaseline: async (_id: string, body: SetSinceBaselineRequest): Promise<SetSinceBaselineResponse> => {
    await wait(50);
    if ("version" in body) {
      if (!Number.isSafeInteger(body.version) || body.version < 1) {
        throw new Error("version must be an earlier version");
      }
      return { ok: true, baseline: { kind: "version", version: body.version }, changedHunks: 0, newHunks: 0 };
    }
    if (!/^[0-9a-f]{4,64}$/i.test(body.sha)) {
      throw new Error("sha must be a commit sha (4-64 hex chars)");
    }
    return { ok: true, baseline: { kind: "commit", sha: body.sha.toLowerCase() }, changedHunks: 0, newHunks: 0 };
  },
  clearSinceBaseline: async (): Promise<{ ok: boolean }> => {
    await wait(50);
    return { ok: true };
  },
  priorGithubReview: async (): Promise<import("@unvibe/shared").GetPriorGithubReviewResponse> => {
    await wait(50);
    return { review: null };
  },

  resume: async (): Promise<ResumeReviewResponse> => {
    await wait(50);
    return { resumed: false, jobIds: [], pendingStages: [] };
  },

  action: async (_id: string, a: ReviewAction): Promise<ActionResponse> => {
    // Fill one conversation turn after a delay, like the service seam.
    // Held while `unvibe.mock.turnFillHold` is set (issue #152), and
    // mirrored onto the promoted page card when the turn moved (issue
    // #152: Open as page mid-fill keeps filling the page).
    const answerTurnLater = (tid: string, replyId: string, text: string, jobId: string, kind: "explain" | "ask" = "ask", match?: string): void => {
      window.setTimeout(() => {
        void (async () => {
          await awaitTurnFillRelease();
          settleMockJob(jobId);
          const live = annotations.find((x) => x.id === tid);
          const turn = live && (live.type === "thread" || live.type === "link") ? (live.replies ?? []).find((t) => t.id === replyId) : undefined;
          if (!live || !turn) return;
          // Static demo (#334): answer from the replay recordings through
          // the shared matcher (or the honest install message), streamed
          // as a first half then the rest — like the app's own fills.
          if (STATIC_DEMO) {
            const { blocks } = demoAnswer(kind, match ?? (text || live.anchor.quotedText));
            const half = blocks.length > 1 ? Math.ceil(blocks.length / 2) : blocks.length;
            turn.blocks = blocks.slice(0, half) as never;
            turn.revision += 1;
            emitAnnotations();
            await new Promise((r) => setTimeout(r, 350));
            const live2 = annotations.find((x) => x.id === tid);
            const turn2 =
              live2 && (live2.type === "thread" || live2.type === "link")
                ? (live2.replies ?? []).find((t) => t.id === replyId)
                : undefined;
            if (!live2 || !turn2) return;
            turn2.blocks = blocks as never;
            turn2.revision += 1;
            turn2.working = null;
            turn2.error = null;
            turn2.jobId = undefined;
            live2.working = null;
            live2.error = null;
            live2.jobId = undefined;
            mirrorMockPromotedTurn(tid, replyId);
            dropSettledMockPromotedTurns(tid);
            emitAnnotations();
            return;
          }
          turn.blocks = mockExplainBlocks(text || live.anchor.quotedText) as never;
          turn.revision += 1;
          turn.working = null;
          turn.error = null;
          turn.jobId = undefined;
          live.working = null;
          live.error = null;
          live.jobId = undefined;
          mirrorMockPromotedTurn(tid, replyId);
          dropSettledMockPromotedTurns(tid);
          emitAnnotations();
        })();
      }, 700);
    };
    if (a.kind === "delete") {
      const target = (a as { targetId?: string }).targetId ?? "";
      // Thread deletion (expansions + threads via the actions route).
      const annIdx = annotations.findIndex((x) => x.id === target);
      if (annIdx >= 0) {
        const [removed] = annotations.splice(annIdx, 1);
        emitAnnotations();
        // Deleting a hunk card removes its stored summary too (#161).
        if (removed.anchor.host.kind === "hunk") {
          const st = hunkStates.get(removed.anchor.host.contentHash);
          if (st?.summary !== undefined) {
            hunkStates.set(removed.anchor.host.contentHash, { ...st, summary: undefined });
            emitHunkStates();
          }
        }
        return { accepted: true, annotationId: target };
      }
      throw new Error(`DELETE actions ${target}: 404 {"error":"unknown annotation"}`);
    }
    // Conversation turns (mock): create/answer through the patch path
    // like the service (working flag, delayed canned answer, patch
    // delivery). Ask creates the card; reply adds a turn; retry refills
    // the last turn in place.
    const newTurnId = (): string =>
      `ans_mock${Math.floor(Math.random() * 1e9).toString(36)}${Date.now().toString(36)}`;
    if (a.kind === "ask" || a.kind === "reply" || a.kind === "retry") {
      if (a.kind === "ask") {
        // Issue #138: a hunk anchor activates the summary into its
        // thread (no agent call), then this same Ask appends inside
        // that thread — like the service.
        let inThreadId = (a as { threadId?: string }).threadId;
        let hunkSource: string | undefined;
        const rawAnchor = (a as { anchor?: import("@unvibe/shared").ActionAnchor }).anchor;
        if (!inThreadId && rawAnchor?.where === "hunk") {
          const ensured = ensureMockHunkCard(rawAnchor.fileKey, rawAnchor.contentHash);
          inThreadId = ensured.id;
          hunkSource = ensured.replyId;
        }
        // Issue #273: Ask inside a thread appends there (the toolbar's
        // Ask on a selection inside a thread; #301 removed Ask about this).
        if (inThreadId) {
          const target = annotations.find((x) => x.id === inThreadId);
          if (!target || target.type !== "thread") throw new Error(`unknown thread ${inThreadId}`);
          const replyId = newTurnId();
          (target.replies ?? []).push({
            id: replyId,
            kind: "ask",
            who: "agent",
            question: (a as { message: string }).message,
            blocks: [],
            revision: 1,
            undoStack: [],
            working: "Writing answer",
            jobId: `mock-ask-${target.id}-${replyId}`,
          } as never);
          // In-thread link from the source reply, like the service.
          const srcId = (a as { sourceReplyId?: string }).sourceReplyId ?? hunkSource;
          const quote = (a as { quote?: string }).quote ?? "";
          const src = srcId ? (target.replies ?? []).find((r) => r.id === srcId) : undefined;
          if (src && quote) {
            (src as { linkTo?: string; linkText?: string }).linkTo = replyId;
            (src as { linkTo?: string; linkText?: string }).linkText = quote.slice(0, 200);
          }
          target.working = "Writing answer";
          target.error = null;
          target.open = true;
          target.jobId = `mock-ask-${target.id}-${replyId}`;
          emitAnnotations();
          const askJobId = `mock-ask-${target.id}-${replyId}`;
          trackMockJob(askJobId, "ask", { annotationId: target.id });
          answerTurnLater(target.id, replyId, (a as { message: string }).message, askJobId, "ask", demoMatchText(quote, (a as { message: string }).message, target.anchor.host as never));
          return { accepted: true, annotationId: target.id, replyId, jobId: askJobId };
        }
        // Issue #138: a non-hunk anchor starts a fresh thread.
        const _anchor = rawAnchor;
        if (!_anchor) throw new Error("quote and anchor are required");
        if (_anchor.where === "hunk") throw new Error("unreachable: hunk anchors recurse in-thread");
        const anchor: import("@unvibe/shared").ActionAnchor = _anchor;
        const host =
          anchor.where === "block"
            ? { kind: "block", blockId: qualifyMockBlock(anchor.blockId) }
            : anchor.where === "description"
              ? { kind: "description", paragraphId: anchor.paragraphId }
              : anchor.where === "comment"
                ? { kind: "comment", commentId: anchor.commentId }
                : anchor.where === "code"
                  ? { kind: "code", path: anchor.path, commit: anchor.commit, line: anchor.line, ...(anchor.endLine !== undefined ? { endLine: anchor.endLine } : {}) }
                  : { kind: "diff-line", fileKey: anchor.fileKey, line: anchor.line };
        const id = `ann_mock${Math.floor(Math.random() * 1e9).toString(36)}${Date.now().toString(36)}`;
        const replyId = newTurnId();
        const askJobId = `mock-ask-${id}`;
        // Issue #349 step 2 (mock): threads opened on a persona's version
        // carry the persona, like the service.
        const mockPersonaId = (a as { personaId?: string }).personaId;
        const mockHostCard =
          host.kind === "block" && typeof host.blockId === "string" && host.blockId.includes("#")
            ? host.blockId.split("#")[0]
            : null;
        annotations.push({
          id,
          type: "thread",
          ...(typeof mockPersonaId === "string" && mockPersonaId !== "" && mockHostCard
            ? { personaId: mockPersonaId, personaCardId: mockHostCard }
            : {}),
          anchor: {
            host: host as import("@unvibe/shared").Thread["anchor"]["host"],
            quotedText: a.quote,
            prefix: "",
            suffix: "",
            position: 0,
            version: 1,
            // Issue #166: keep the client's recorded selection offsets so
            // mock-placed marks use them, like the service.
            ...(a.kind === "ask" && a.offsets !== undefined
              ? { startOffset: a.offsets.start, endOffset: a.offsets.end }
              : {}),
          },
          // Ask cards open in place everywhere, like Explain (no
          // closed-thread legacy).
          open: true,
          pinned: true,
          post: false,
          working: "Thinking",
          jobId: askJobId,
          replies: [
            {
              id: replyId,
              seq: 1,
              kind: "ask",
              who: "agent",
              question: a.message,
              blocks: [],
              revision: 1,
              undoStack: [],
              working: "Thinking",
              jobId: askJobId,
            },
          ],
        } as unknown as import("@unvibe/shared").Thread);
        emitAnnotations();
        trackMockJob(askJobId, "ask", { annotationId: id });
        answerTurnLater(id, replyId, a.message, askJobId, "ask", demoMatchText(a.quote, a.message, host as never));
        return { accepted: true, annotationId: id, replyId, jobId: askJobId };
      }
      const annotationId = (a as { annotationId: string }).annotationId;
      const found = annotations.find((x) => x.id === annotationId);
      // Retry also runs on promoted links still holding turns (issue #152);
      // reply stays conversation-only (pages have no reply box).
      const fillable = found && (found.type === "thread" || (found.type === "link" && (found.replies?.length ?? 0) > 0));
      if (!fillable || !found) throw new Error(`unknown conversation ${annotationId}`);
      if (a.kind === "reply") {
        if (found.type !== "thread") throw new Error(`unknown conversation ${annotationId}`);
        const lastTurn = (found.replies ?? [])[(found.replies ?? []).length - 1];
        // Mirrors the service: a failed turn must be retried explicitly.
        if (lastTurn?.error) throw new Error(`this conversation has a failed turn; retry it first`);
        const replyId = newTurnId();
        (found.replies ?? []).push({
          id: replyId,
          kind: "ask",
          who: "agent",
          question: (a as { message: string }).message,
          blocks: [],
          revision: 1,
          undoStack: [],
          working: "Writing answer",
          jobId: `mock-reply-${found.id}-${replyId}`,
        } as never);
        found.working = "Writing answer";
        found.error = null;
        found.open = true;
        found.jobId = `mock-reply-${found.id}-${replyId}`;
        emitAnnotations();
        const replyJobId = `mock-reply-${found.id}-${replyId}`;
        trackMockJob(replyJobId, "ask", { annotationId: found.id });
        answerTurnLater(found.id, replyId, (a as { message: string }).message, replyJobId, "ask", demoMatchText(found.anchor.quotedText, (a as { message: string }).message, found.anchor.host as never));
        return { accepted: true, annotationId: found.id, replyId, jobId: replyJobId };
      }
      const turns = found.replies ?? [];
      if (turns.length === 0) {
        throw new Error(`nothing to retry: this conversation has no turn to retry`);
      }
      // Mirrors the service (#270): refill the last failed turn, not
      // just the last one, and never leak the internal id.
      const last = [...turns].reverse().find((t) => t.error) ?? turns[turns.length - 1];
      if (!last || (!last.error && !found.error)) {
        throw new Error(`nothing to retry: this conversation has no failed turn`);
      }
      last.error = null;
      found.error = null;
      last.working = "Thinking";
      found.working = "Thinking";
      // Mirrors the service: a retry starts from empty blocks, never the
      // failed attempt's partials (#270).
      last.blocks = [];
      if (found.type === "thread") found.open = true;
      const retryJobId = `mock-retry-${found.id}`;
      last.jobId = retryJobId;
      found.jobId = retryJobId;
      emitAnnotations();
      trackMockJob(retryJobId, "ask", { annotationId: found.id });
      // A retry on a promoted link refills the page (issue #152).
      if (found.type === "link") {
        const cardId = ((found as { promotedReplies?: { replyId: string; cardId: string }[] }).promotedReplies ?? []).find(
          (m) => m.replyId === last.id,
        )?.cardId;
        if (cardId) retargetMockJob(retryJobId, cardId);
      }
      answerTurnLater(found.id, last.id, last.question ?? found.anchor.quotedText, retryJobId, "ask", demoMatchText(found.anchor.quotedText, last.question ?? undefined, found.anchor.host as never));
      return { accepted: true, annotationId: found.id, replyId: last.id, jobId: retryJobId };
    }
    // M4 interaction (mock): explain, slower, examples, diagram, undo,
    // generate, followup, concept, promote, close + instant card state.
    // Canned content derives from the fixture snapshot so the UI exercises
    // the real shapes (working → streamed text → blocks, error + retry via
    // `retry`, anchor-stale fallback, dotted-link close).
    if (a.kind === "explain") {
      // Issue #138: a hunk anchor activates the summary into its thread
      // (no agent call), then this same Explain appends inside that
      // thread on the selected summary text — like the service.
      // Issue #273: inside a thread, Explain appends a reply there.
      let inThreadId = (a as { threadId?: string }).threadId;
      let hunkSource: string | undefined;
      if (!inThreadId && a.anchor.where === "hunk") {
        const ensured = ensureMockHunkCard(a.anchor.fileKey, a.anchor.contentHash);
        inThreadId = ensured.id;
        hunkSource = ensured.replyId;
      }
      if (inThreadId) {
        const target = annotations.find((x) => x.id === inThreadId);
        if (!target || target.type !== "thread") throw new Error(`unknown thread ${inThreadId}`);
        const replyId = newTurnId();
        (target.replies ?? []).push({
          id: replyId,
          kind: "explain",
          who: "agent",
          question: a.quote,
          blocks: [],
          revision: 1,
          undoStack: [],
          working: "Thinking",
          jobId: `mock-explain-${target.id}-${replyId}`,
        } as never);
        const srcId = (a as { sourceReplyId?: string }).sourceReplyId ?? hunkSource;
        const src = srcId ? (target.replies ?? []).find((r) => r.id === srcId) : undefined;
        if (src && a.quote) {
          (src as { linkTo?: string; linkText?: string }).linkTo = replyId;
          (src as { linkTo?: string; linkText?: string }).linkText = a.quote.slice(0, 200);
        }
        target.working = "Thinking";
        target.error = null;
        target.open = true;
        target.jobId = `mock-explain-${target.id}-${replyId}`;
        emitAnnotations();
        const explainJobId = `mock-explain-${target.id}-${replyId}`;
        trackMockJob(explainJobId, "ask", { annotationId: target.id });
        answerTurnLater(target.id, replyId, a.quote, explainJobId, "explain", demoMatchText(a.quote, undefined, target.anchor.host as never));
        return { accepted: true, annotationId: target.id, replyId, jobId: explainJobId };
      }
      const anchor: import("@unvibe/shared").ActionAnchor = a.anchor;
      if (anchor.where === "hunk") throw new Error("unreachable: hunk anchors recurse in-thread");
      const host =
        anchor.where === "block"
          ? { kind: "block", blockId: qualifyMockBlock(anchor.blockId) }
          : anchor.where === "description"
            ? { kind: "description", paragraphId: anchor.paragraphId }
            : anchor.where === "comment"
              ? { kind: "comment", commentId: anchor.commentId }
              : anchor.where === "code"
                ? { kind: "code", path: anchor.path, commit: anchor.commit, line: anchor.line, ...(anchor.endLine !== undefined ? { endLine: anchor.endLine } : {}) }
                : { kind: "diff-line", fileKey: anchor.fileKey, line: anchor.line };
      const id = `ann_mock${Math.floor(Math.random() * 1e9).toString(36)}${Date.now().toString(36)}`;
      const replyId = `ans_mock${Date.now().toString(36)}`;
      const jobId = `mock-explain-${id}`;
      // Issue #349 step 2 (mock): threads opened on a persona's version
      // carry the persona, like the service.
      const mockExplainPersonaId = (a as { personaId?: string }).personaId;
      const mockExplainHostCard =
        host.kind === "block" && typeof host.blockId === "string" && host.blockId.includes("#")
          ? host.blockId.split("#")[0]
          : null;
      annotations.push({
        id,
        type: "thread",
        ...(typeof mockExplainPersonaId === "string" && mockExplainPersonaId !== "" && mockExplainHostCard
          ? { personaId: mockExplainPersonaId, personaCardId: mockExplainHostCard }
          : {}),
        anchor: {
          host: host as import("@unvibe/shared").Thread["anchor"]["host"],
          quotedText: a.quote,
          prefix: "",
          suffix: "",
          position: 0,
          version: 1,
          // Issue #166: keep the client's recorded selection offsets so
          // mock-placed marks use them, like the service.
          ...(a.kind === "explain" && a.offsets !== undefined
            ? { startOffset: a.offsets.start, endOffset: a.offsets.end }
            : {}),
        },
        open: true,
        pinned: true,
        post: false,
        working: "Thinking",
        jobId,
        replies: [
          {
            id: replyId,
            seq: 1,
            kind: "explain",
            who: "agent",
            question: null,
            blocks: [],
            revision: 1,
            undoStack: [],
            working: "Thinking",
            jobId,
          },
        ],
      } as unknown as import("@unvibe/shared").Thread);
      emitAnnotations();
      trackMockJob(jobId, "ask", { annotationId: id });
      answerTurnLater(id, replyId, a.quote, jobId, "explain", demoMatchText(a.quote, undefined, host as never));
      return { accepted: true, annotationId: id, replyId, jobId };
    }
    if (a.kind === "slower" || a.kind === "examples" || a.kind === "diagram" || a.kind === "undo") {
      const personaId = (a as { personaId?: string }).personaId;
      if (typeof personaId === "string" && personaId !== "") {
        const res = mockVariantControl(a as never, personaId);
        return res as ActionResponse;
      }
      const res = mockCardControl(a as never);
      return res as ActionResponse;
    }
    if (a.kind === "persona") {
      const cardId = (a as { cardId?: string }).cardId ?? "";
      const personaId = (a as { personaId?: string }).personaId ?? "";
      const ref = findMockCard(cardId);
      if (!ref || ref.kind !== "page") throw new Error(`unknown card ${cardId}`);
      if (personaId === "") throw new Error("personaId is required");
      const variant = ensureMockVariant(ref.card as never, personaId);
      (variant as { revision: number }).revision += 1;
      emitPages();
      emitAnnotations();
      return { accepted: true, cardId } as ActionResponse;
    }
    if (a.kind === "generate") {
      const card = mockPages.flatMap((p) => p.cards).find((c) => c.id === a.cardId);
      if (!card) throw new Error(`unknown card ${a.cardId}`);
      if (!card.pending) return { accepted: true, jobId: `mock-generate-${card.id}` };
      const jobId = `mock-generate-${card.id}`;
      trackMockJob(jobId, "go-deeper", { cardId: card.id });
      window.setTimeout(() => {
        settleMockJob(jobId);
        const target = mockPages.flatMap((p) => p.cards).find((c) => c.id === card.id);
        if (!target || !target.pending) return;
        delete target.pending;
        // Static demo (#334): go-deeper cards fill from their recordings.
        const demoBlocks = STATIC_DEMO ? demoCardBlocks("go-deeper", card.id.replace(/^g-/, ""), card.id) : null;
        target.blocks = (demoBlocks ?? [
          {
            type: "paragraph",
            id: `${card.id}-b1`,
            text: `Mock generated card for <em>${card.id}</em>: the live agent would fill this from the repo.`,
            citations: [{ target: "diff:src-urllib3-connection.py:80-82" }],
          },
          { type: "follow-up", id: `${card.id}-f1`, items: [{ label: "What happens to a fold that ends in a bare LF?", ask: "bare lf" }], citations: [] },
        ]) as never;
        target.revision += 1;
        emitPages();
      }, 700);
      return { accepted: true, jobId };
    }
    if (a.kind === "followup") {
      const { cardId, blockId, index } = a as { cardId: string; blockId: string; index: number };
      // Page cards and conversation answers alike (mirrors the service's findFollowUp).
      const ref = findMockCard(cardId);
      // A suggestion on a conversation card is the next turn in the same
      // conversation (the item stays, like reply-box text).
      if (ref?.kind === "answer") {
        const lastAnswerTurn = (ref.annotation.replies ?? [])[(ref.annotation.replies ?? []).length - 1];
        if (lastAnswerTurn?.error) throw new Error(`conversation ${ref.annotation.id} has a failed turn; retry it first`);
        const holderBlocks = mockCardBlocks(ref);
        const fblock = holderBlocks.find((b) => b.id === blockId && b.type === "follow-up") as
          | { id: string; items: { label: string; ask?: string }[] }
          | undefined;
        if (!fblock || !fblock.items[index]) throw new Error(`unknown follow-up ${index} on block ${blockId}`);
        const item = fblock.items[index];
        const message = item.ask ?? item.label;
        const replyId = `ans_mock${Math.floor(Math.random() * 1e9).toString(36)}${Date.now().toString(36)}`;
        (ref.annotation.replies ?? []).push({
          id: replyId,
          question: message,
          blocks: [],
          revision: 1,
          undoStack: [],
          working: "Writing answer",
        } as never);
        ref.annotation.working = "Writing answer";
        ref.annotation.error = null;
        ref.annotation.open = true;
        emitAnnotations();
        const answerJobId = `mock-followup-${ref.annotation.id}-${replyId}`;
        trackMockJob(answerJobId, "ask", { annotationId: ref.annotation.id });
        const annId = ref.annotation.id;
        window.setTimeout(() => {
          settleMockJob(answerJobId);
          const live = annotations.find((x) => x.id === annId);
          const turn = live?.type === "thread" ? (live.replies ?? []).find((t) => t.id === replyId) : undefined;
          if (!live || !turn) return;
          turn.blocks = (STATIC_DEMO ? demoAnswer("ask", demoMatchText(message, message, ref.annotation.anchor.host as never)).blocks : mockExplainBlocks(message)) as never;
          turn.revision += 1;
          turn.working = null;
          live.working = null;
          emitAnnotations();
        }, 700);
        return { accepted: true, annotationId: annId, replyId, cardId, jobId: answerJobId };
      }
      const holderBlocks = ref ? mockCardBlocks(ref) : [];
      const block = holderBlocks.find((b) => b.id === blockId && b.type === "follow-up") as
        | { id: string; items: { label: string; ask?: string }[] }
        | undefined;
      if (!block || !block.items[index]) throw new Error(`unknown follow-up ${index} on block ${blockId}`);
      const item = block.items[index];
      block.items.splice(index, 1);
      emitPages();
      const id = `ann_mock${Math.floor(Math.random() * 1e9).toString(36)}${Date.now().toString(36)}`;
      const replyId = `ans_mock${Date.now().toString(36)}`;
      const jobId = `mock-followup-${id}`;
      annotations.push({
        id,
        type: "thread",
        anchor: {
          // Qualified like the service stores it (#116): a bare block ID
          // would match the same-numbered block of every card.
          host: { kind: "block", blockId: `${cardId}#${block.id}` },
          quotedText: item.label,
          prefix: "",
          suffix: "",
          position: 0,
          version: 1,
        },
        open: true,
        pinned: true,
        post: false,
        working: "Writing answer",
        replies: [
          { id: replyId, seq: 1, kind: "ask", who: "agent", question: item.ask ?? item.label, blocks: [], revision: 1, undoStack: [], working: "Writing answer" },
        ],
      } as unknown as import("@unvibe/shared").Thread);
      emitAnnotations();
      trackMockJob(jobId, "ask", { cardId, annotationId: id });
      window.setTimeout(() => {
        settleMockJob(jobId);
        const found = annotations.find((x) => x.id === id);
        const turn = found?.type === "thread" ? (found.replies ?? []).find((t) => t.id === replyId) : undefined;
        if (!found || !turn) return;
        turn.blocks = (STATIC_DEMO ? demoAnswer("ask", demoMatchText(item.label, item.ask ?? item.label, { kind: "block", blockId: `${cardId}#${block.id}` })).blocks : mockExplainBlocks(item.label)) as never;
        turn.revision += 1;
        turn.working = null;
        found.working = null;
        emitAnnotations();
      }, 700);
      return { accepted: true, annotationId: id, replyId, cardId, jobId };
    }
    if (a.kind === "concept") {
      const slug = (a as { slug: string }).slug;
      const pageId = `c-${slug}`;
      let page = mockPages.find((p) => p.id === pageId);
      if (page && (page.cards[0]?.blocks.length ?? 0) > 1) return { accepted: true, pageId };
      if (!page) {
        mockPages.push({
          id: pageId,
          kind: "concept",
          title: slug,
          parent: "root",
          cards: [{ id: `cc-${slug}`, pageId, title: null, collapsed: false, revision: 1, blocks: [], undoStack: [] }],
        });
        emitPages();
        page = mockPages.find((p) => p.id === pageId)!;
      }
      const jobId = `mock-concept-${slug}`;
      trackMockJob(jobId, "concept", { cardId: `cc-${slug}`, dedupeKey: `concept:${slug}|concept-page||v1` });
      window.setTimeout(() => {
        settleMockJob(jobId);
        const live = mockPages.find((p) => p.id === pageId);
        if (!live) return;
        // Static demo (#334): concept pages fill from their recordings.
        const demoBlocks = STATIC_DEMO ? demoCardBlocks("concept-page", slug, `concept-page: ${slug}`) : null;
        if (demoBlocks) {
          live.title = slug === "obs-fold" ? "Obsolete line folding (obs-fold)" : `${slug} (demo concept)`;
          live.cards = [
            {
              id: `cc-${slug}`,
              pageId,
              title: null,
              collapsed: false,
              revision: 2,
              blocks: demoBlocks,
              undoStack: [],
            },
          ] as never;
          emitPages();
          return;
        }
        // The demo's obs-fold page is the one the specs read closely:
        // give it its recorded title, its OWS/RWS link and an example
        // aside, like the replayed recording (#216 on-demand fill).
        const known = slug === "obs-fold";
        live.title = known ? "Obsolete line folding (obs-fold)" : `${slug} (mock concept)`;
        live.cards = [
          {
            id: `cc-${slug}`,
            pageId,
            title: null,
            collapsed: false,
            revision: 2,
            blocks: [
              { type: "paragraph", id: `cc-${slug}-b1`, text: `Mock concept page for <em>${slug}</em>: written on first open.`, citations: [{ target: "diff:src-urllib3-connection.py:80-82" }] },
              ...(known
                ? [
                    { type: "paragraph", id: `cc-${slug}-b2`, text: 'Whitespace is one of the <a class="cx" data-link="concept:ows-rws">OWS and RWS</a> rules.', citations: [] },
                    mockExampleAside(),
                  ]
                : []),
            ] as never,
            undoStack: [],
          },
        ];
        emitPages();
      }, 700);
      return { accepted: true, pageId, jobId };
    }
    if (a.kind === "hunk_card") {
      // Issue #138: the explicit hunk control. Activates (or reopens)
      // the summary card with no job.
      const ensured = ensureMockHunkCard(a.fileKey, a.contentHash);
      return { accepted: true, annotationId: ensured.id, replyId: ensured.replyId };
    }
    if (a.kind === "promote") {
      const annId = (a as { annotationId: string }).annotationId;
      const found = annotations.find((x) => x.id === annId);
      if (!found || found.type !== "thread" || !found.replies) {
        throw new Error(`annotation ${annId} is not a conversation`);
      }
      // Like the service (issue #152): no cancel — an unsettled turn
      // keeps filling and mirrors onto its page card; second opinions
      // move with the content.
      const quote = found.anchor.quotedText;
      const title = quote.length > 60 ? `${quote.slice(0, 58)}…` : quote || "(untitled)";
      const pageId = `p-mock-${Date.now().toString(36)}`;
      const stamp = Date.now().toString(36);
      const cardIds = (found.replies as unknown[]).map((_, i) => `c-mock-${stamp}-${i}`);
      mockPages.push({
        id: pageId,
        kind: "opened-expansion",
        title,
        parent: "root",
        cards: (found.replies as never[]).map((t, i) => {
          const turn = t as unknown as import("@unvibe/shared").Reply;
          return {
            id: cardIds[i],
            pageId,
            title: i === 0 ? quote || null : (turn.question ?? null),
            collapsed: false,
            revision: turn.revision,
            blocks: JSON.parse(JSON.stringify(turn.blocks)),
            undoStack: JSON.parse(JSON.stringify(turn.undoStack)),
          };
        }),
      });
      const unsettled = (found.replies as unknown as import("@unvibe/shared").Reply[]).some(
        (t) => ((t.working ?? "") !== "" && t.working !== null) || ((t.error ?? "") !== "" && t.error !== null) || t.jobId !== undefined,
      );
      const fillingIndex = (found.replies as unknown as import("@unvibe/shared").Reply[]).findIndex((t) => t.jobId !== undefined);
      const fillingJob = fillingIndex >= 0 ? (found.replies as unknown as import("@unvibe/shared").Reply[])[fillingIndex].jobId : undefined;
      found.type = "link" as never;
      found.open = false;
      if (unsettled) {
        (found as { promotedReplies?: { replyId: string; cardId: string }[] }).promotedReplies = (
          found.replies as unknown as import("@unvibe/shared").Reply[]
        ).map((turn, i) => ({ replyId: turn.id, cardId: cardIds[i] }));
      } else {
        found.working = null;
        found.error = null;
        found.jobId = undefined;
        delete (found as { replies?: unknown }).replies;
      }
      (found as { promotedToPage?: string }).promotedToPage = pageId;
      if (fillingJob && fillingIndex >= 0) retargetMockJob(fillingJob, cardIds[fillingIndex]);
      emitPages();
      emitAnnotations();
      return { accepted: true, annotationId: annId, pageId };
    }
    if (a.kind === "close") {
      const annId = (a as { annotationId: string }).annotationId;
      const found = annotations.find((x) => x.id === annId);
      if (!found) throw new Error(`unknown annotation ${annId}`);
      found.open = false;
      found.working = null;
      if (found.type === "thread" || (found.type === "link" && (found.replies?.length ?? 0) > 0)) {
        for (const t of found.replies ?? []) t.working = null;
      }
      emitAnnotations();
      return { accepted: true, annotationId: annId };
    }
    // Guide instant state (PRD §4.4) applies locally through the patch
    // path — page cards and conversation cards alike.
    // (Conversation retries are handled in the ask/reply/retry branch above.)
    if (a.kind !== "collapse") {
      return { accepted: false };
    }
    // Collapse on page cards…
    if (a.kind === "collapse") {
      for (const p of mockPages) {
        for (const c of p.cards) {
          if (c.id !== (a as { cardId: string }).cardId) continue;
          c.collapsed = (a as { collapsed: boolean }).collapsed;
          emitPages();
          return { accepted: true };
        }
      }
      // …and on conversation cards (an answer id collapses its card).
      const ann = annotations.find((x) => x.id === (a as { cardId: string }).cardId);
      if (ann?.type === "thread") {
        ann.collapsed = (a as { collapsed: boolean }).collapsed;
        emitAnnotations();
        return { accepted: true };
      }
      for (const other of annotations) {
        if ((other.replies ?? []).some((t) => t.id === (a as { cardId: string }).cardId)) {
          other.collapsed = (a as { collapsed: boolean }).collapsed;
          emitAnnotations();
          return { accepted: true };
        }
      }
    }
    return { accepted: false };
  },

  // Mirrors the service PATCH semantics: null clears the summary.
  updateHunk: async (_id: string, hash: string, body: UpdateHunkRequest): Promise<{ ok: boolean }> => {
    const prev = hunkStates.get(hash) ?? { contentHash: hash, folded: false, reviewed: false };
    const next: HunkState = { ...prev };
    if (body.folded !== undefined) next.folded = body.folded;
    if (body.reviewed !== undefined) next.reviewed = body.reviewed;
    if (body.summary === null) delete next.summary;
    else if (body.summary !== undefined) next.summary = body.summary;
    hunkStates.set(hash, next);
    emitHunkStates();
    return { ok: true };
  },

  // Mirrors the service file-fold PATCH (issue #162): fold state lives on
  // the snapshot, so it survives tab switches and reloads.
  updateFile: async (
    _id: string,
    fileKey: string,
    body: import("@unvibe/shared").UpdateFileRequest,
  ): Promise<{ ok: boolean }> => {
    const prev = fileStates.get(fileKey) ?? { fileKey, folded: false };
    fileStates.set(fileKey, { ...prev, ...(body.folded !== undefined ? { folded: body.folded } : {}) });
    emitFileStates();
    return { ok: true };
  },

  // Mirrors the service view PATCH (issue #168).
  updateView: async (
    _id: string,
    body: import("@unvibe/shared").UpdateViewRequest,
  ): Promise<{ ok: boolean }> => {
    if (body.showExistingComments !== undefined || body.existingCommentsCollapsed !== undefined || body.hideLevel !== undefined) {
      mockViewPrefs = {
        ...mockViewPrefs,
        ...(body.showExistingComments !== undefined ? { showExistingComments: body.showExistingComments } : {}),
        ...(body.existingCommentsCollapsed !== undefined
          ? { existingCommentsCollapsed: body.existingCommentsCollapsed }
          : {}),
        ...(body.hideLevel !== undefined ? { hideLevel: body.hideLevel } : {}),
      };
      const baseRev = rev;
      rev += 1;
      useReview.getState().applyEvent({
        type: "patch",
        baseRev,
        headRev: rev,
        ops: [{ op: "replace", path: "/viewPrefs", value: { ...mockViewPrefs } }],
      });
    }
    return { ok: true };
  },

  summarizeHunk: async (_id: string, hash: string): Promise<{ jobId: string }> => {
    await wait(600);
    const key = findHunkKey(hash);
    // Static demo (#334): summaries come from the hunk recordings, never
    // the canned map.
    if (STATIC_DEMO && key) {
      const [fileKey, index] = key.split(/:(?=\d+$)/);
      const summary = (index !== undefined ? demoHunkSummary(fileKey, Number(index)) : null) ?? "No recorded summary for this hunk.";
      const prev = hunkStates.get(hash) ?? { contentHash: hash, folded: false, reviewed: false };
      hunkStates.set(hash, { ...prev, summary });
      emitHunkStates();
      return { jobId: `mock-${hash}` };
    }
    const summary =
      (key && HUNK_SUMMARIES[key]) || "Mock summary: this hunk normalizes folded header values.";
    const prev = hunkStates.get(hash) ?? { contentHash: hash, folded: false, reviewed: false };
    hunkStates.set(hash, { ...prev, summary });
    emitHunkStates();
    return { jobId: `mock-${hash}` };
  },

  // Issue #376: the mock mirrors summarize-more loosely — the next hunks
  // lacking summaries in diff order (capped like the service default),
  // each resolved with the same canned text as `summarizeHunk`.
  summarizeMore: async (_id: string): Promise<{ jobIds: string[] }> => {
    const missing: string[] = [];
    for (const f of MOCK_FILES) {
      for (const h of f.hunks) {
        if (hunkStates.get(h.contentHash)?.summary === undefined) missing.push(h.contentHash);
      }
    }
    const batch = missing.slice(0, 50);
    const jobIds: string[] = [];
    for (const hash of batch) {
      jobIds.push((await mockApi.summarizeHunk(_id, hash)).jobId ?? `mock-${hash}`);
    }
    return { jobIds };
  },

  // Issue #169: mirrors the service PATCH semantics (null clears the
  // plotline; unknown plotlines are refused).
  updateDiffFilter: async (_id: string, body: UpdateDiffFilterRequest): Promise<{ ok: boolean }> => {
    const { plotline } = body;
    if (plotline !== undefined && plotline !== null) {
      const ids = new Set([...MOCK_PLOTLINES.map((p) => p.id), "other"]);
      if (!ids.has(plotline)) throw new Error(`unknown plotline ${plotline}`);
    }
    const next: DiffFilter = typeof plotline === "string" ? { plotline } : {};
    mockDiffFilter = Object.keys(next).length === 0 ? undefined : next;
    emitDiffFilter();
    return { ok: true };
  },

  fileSlice: async (
    id: string,
    params: { path: string; commit: string; start: number; end: number },
  ): Promise<import("@unvibe/shared").FileSliceResponse> => {
    await wait(60);
    return mockFileSlice(id, params);
  },

  outline: async (
    id: string,
    params: { path: string; commit: string; start: number; end: number },
  ): Promise<import("@unvibe/shared").FileOutlineResponse> => {
    await wait(60);
    return mockOutline(id, params);
  },

  createComment: async (
    _id: string,
    body: import("@unvibe/shared").CreateCommentRequest,
  ): Promise<{ id: string }> => {
    const anchor = body.anchor;
    // Issue #138: comments never anchor hunks (the client maps summary
    // Comments to the hunk's first changed line), mirroring the service.
    if (anchor.where === "hunk") {
      throw new Error("a comment on a hunk summary goes to the hunk's first changed line, not the hunk");
    }
    const host =
      anchor.where === "block"
        ? { kind: "block", blockId: qualifyMockBlock(anchor.blockId) }
        : anchor.where === "description"
          ? { kind: "description", paragraphId: anchor.paragraphId }
          : anchor.where === "comment"
            ? { kind: "comment", commentId: anchor.commentId }
            : anchor.where === "code"
              ? { kind: "code", path: anchor.path, commit: anchor.commit, line: anchor.line, ...(anchor.endLine !== undefined ? { endLine: anchor.endLine } : {}) }
              : { kind: "diff-line", fileKey: anchor.fileKey, line: anchor.line };
    const thread: import("@unvibe/shared").Thread = {
      id: `ann_mock${Math.floor(Math.random() * 1e9).toString(36)}${Date.now().toString(36)}`,
      type: "thread",
      anchor: {
        host: host as import("@unvibe/shared").Thread["anchor"]["host"],
        quotedText: body.quote ?? "",
        prefix: body.prefix ?? "",
        suffix: body.suffix ?? "",
        position: body.position ?? 0,
        version: 1,
        // Issue #166: keep the client's recorded selection offsets, like
        // the service.
        ...(body.offsets !== undefined
          ? { startOffset: body.offsets.start, endOffset: body.offsets.end }
          : {}),
      },
      open: host.kind === "block" ? false : true,
      pinned: false,
      replies: body.text ? [mockCommentReply("you", body.text)] : [],
      // Mirrors the service: a Comment is for the PR by default; an Ask
      // is a conversation card, never a thread.
      post: true,
    };
    if (body.suggested && body.suggestionText) {
      thread.replies = [mockCommentReply("agent", body.suggestionText, true)];
      thread.post = false;
    }
    annotations.push(thread);
    emitAnnotations();
    return { id: thread.id };
  },

  replyComment: async (_id: string, commentId: string, body: { text: string }) => {
    const thread = annotations.find((a) => a.id === commentId);
    if (!thread) throw new Error("unknown comment");
    thread.replies.push(mockCommentReply("you", body.text, false, thread.replies.length + 1));
    thread.open = true;
    emitAnnotations();
    return { ok: true };
  },

  updateComment: async (_id: string, commentId: string, body: import("@unvibe/shared").UpdateCommentRequest) => {
    const thread = annotations.find((a) => a.id === commentId);
    if (!thread) throw new Error("unknown comment");
    // Issue #273/#339: one thread kind. Post/draft (Outbox), open, and
    // pin all apply to threads, whatever kind of reply started them —
    // mirroring the service PATCH. Submit and the Outbox only ever
    // carry `kind === "comment"` replies (never agent text), so the
    // toggle works on any thread with comment replies and is simply
    // inert without them. Issue #444: no reply/followupDraft (browser
    // localStorage now).
    if (thread.type !== "thread" && thread.type !== "link") throw new Error("unknown comment");
    if (body.open !== undefined) thread.open = body.open;
    if (body.pinned !== undefined) thread.pinned = body.pinned;
    if (body.post !== undefined) thread.post = body.post;
    if (body.draft === null) delete thread.draft;
    else if (body.draft !== undefined) thread.draft = body.draft;
    emitAnnotations();
    return { ok: true };
  },

  deleteComment: async (_id: string, commentId: string) => {
    const idx = annotations.findIndex((a) => a.id === commentId);
    if (idx < 0) throw new Error("unknown comment");
    const [removed] = annotations.splice(idx, 1);
    // Owner decision (#161), mirrored from the service: the idle hunk
    // summary is the collapsed state of the hunk thread, so deleting a
    // hunk thread removes the hunk's stored summary too.
    const host = removed.anchor.host as { kind?: string; contentHash?: string };
    if (host.kind === "hunk" && host.contentHash) {
      const state = hunkStates.get(host.contentHash);
      if (state && "summary" in state) {
        delete state.summary;
        emitHunkStates();
      }
    }
    emitAnnotations();
    return { ok: true };
  },

  // Issue #364: soft delete — the reply stays as a tombstone (or the
  // thread goes, when its last live turn is deleted).
  deleteReply: async (_id: string, commentId: string, replyId: string) => {
    const thread = annotations.find((a) => a.id === commentId);
    if (!thread) throw new Error("unknown comment");
    if (thread.postedAt !== undefined) throw new Error("posted content can't be deleted");
    const target = thread.replies.find((r) => r.id === replyId);
    if (!target) throw new Error(`unknown reply ${replyId}`);
    if (target.jobId !== undefined || (target.working ?? null) !== null) {
      throw new Error("that reply is still filling — wait for the answer");
    }
    target.deletedAt = Date.now();
    if (!thread.replies.some((r) => r.deletedAt === undefined)) {
      const tIdx = annotations.findIndex((a) => a.id === commentId);
      if (tIdx >= 0) annotations.splice(tIdx, 1);
    }
    emitAnnotations();
    return { ok: true };
  },

  // Issue #364: restore a tombstoned reply exactly as it was.
  undeleteReply: async (_id: string, commentId: string, replyId: string) => {
    const thread = annotations.find((a) => a.id === commentId);
    if (!thread) throw new Error("unknown comment");
    const target = thread.replies.find((r) => r.id === replyId);
    if (!target) throw new Error(`unknown reply ${replyId}`);
    if (target.deletedAt === undefined) throw new Error(`reply ${replyId} is not deleted`);
    delete target.deletedAt;
    emitAnnotations();
    return { ok: true };
  },

  updateDescription: async (_id: string, body: { html: string }) => {
    description = {
      ...description,
      pendingHtml: body.html,
      pendingMarkdown: stripMockHtml(body.html),
    };
    emitDescription();
    return { ok: true, changed: true };
  },

  revertDescription: async () => {
    const { pendingHtml: _ph, pendingMarkdown: _pm, ...rest } = description as Record<string, unknown>;
    void _ph;
    void _pm;
    description = rest as typeof description;
    emitDescription();
    return { ok: true };
  },

  submit: async (_id: string, body?: { dryRun?: boolean }) => {
    // Static demo (#334): nothing reaches GitHub. The button is visibly
    // disabled with the reason in its tooltip; this stays as a backstop.
    if (STATIC_DEMO) {
      if (body?.dryRun) {
        return {
          posted: false,
          commentCount: 0,
          descriptionUpdated: false,
          reason: DEMO_SUBMIT_DISABLED_REASON,
        };
      }
      throw new Error(DEMO_SUBMIT_DISABLED_REASON);
    }
    const preview = buildMockPreview();
    if (body?.dryRun) {
      return { posted: false, commentCount: 0, descriptionUpdated: false, preview };
    }
    const at = Date.now();
    for (const c of preview.comments) {
      const thread = annotations.find((a) => a.id === c.threadId);
      if (thread && thread.replies.some((r) => r.kind === "comment")) {
        thread.postedAt = at;
        thread.postedUrl = "https://github.com/urllib3/urllib3/pull/5020#discussion_r-mock";
      }
    }
    const descriptionUpdated = description.pendingHtml !== undefined;
    if (descriptionUpdated) {
      description = {
        ...description,
        html: description.pendingHtml ?? description.html,
        baseMarkdown: description.pendingMarkdown,
      };
      const { pendingHtml: _h, pendingMarkdown: _m, ...rest } = description as Record<string, unknown>;
      void _h;
      void _m;
      description = rest as typeof description;
    }
    emitAnnotations();
    emitDescription();
    return {
      posted: true,
      commentCount: preview.comments.length,
      descriptionUpdated,
      reviewUrl: "https://github.com/urllib3/urllib3/pull/5020#pullrequestreview-mock",
    };
  },

  updateSubmitBody: async () => ({ ok: true }),

  submitPreview: async () => ({ preview: buildMockPreview() }),

  prComments: async () => {
    emitExisting();
    return { comments: existingComments };
  },

  outbox: async (id: string) => {
    const snap = currentSnapshot(id);
    return {
      markdown: buildOutboxExportMarkdown(snap, { title: snap.review.branch || id }),
      count: outboxThreads(snap).length,
    };
  },

  extensionStatus: async () => ({ extensionPath: "/mock/unvibe/extension", lastWorkerCallAt: null, connected: false }),
  extensionOpenFolder: async () => ({ ok: true }),

  viewer: async () => ({ login: "you" }),

  settings: async (): Promise<Settings> => getMockSettings(),

  saveSettings: async (body: Partial<Settings>): Promise<Settings> => {
    // Static demo (#334): settings are read-only; the page says why.
    if (STATIC_DEMO) {
      throw new Error("Settings are read-only in the static demo — install Unvibe to change them.");
    }
    // Mirror the service rule (issue #160): enabling full access needs the
    // acknowledgement in the same update; turning it off clears it.
    if (body.fullAccess === true && body.fullAccessAcknowledgedAt == null) {
      throw new Error(
        'PUT /api/settings: 400 {"errors":["fullAccess needs the warning acknowledgement: send fullAccessAcknowledgedAt with the update"]}',
      );
    }
    const merged: Partial<Settings> = { ...body };
    if (body.fullAccess === false) merged.fullAccessAcknowledgedAt = null;
    const next = { ...getMockSettings(), ...merged };
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(merged));
    } catch {
      // Non-fatal.
    }
    return next;
  },

  models: async (provider: string): Promise<ModelsResponse> => {
    const catalog: Record<string, import("@unvibe/shared").ModelInfo[]> = STATIC_DEMO
      ? DEMO_MODEL_CATALOG
      : {
          claude: [
            { id: "mock-main", name: "Mock Main", description: "Mock main model for tests" },
            { id: "mock-small", name: "Mock Small", description: "Mock small model for tests" },
            { id: "mock-opus", name: "Mock Opus", description: "Mock opus-class model for tests" },
          ],
          codex: [
            { id: "mock-second", name: "Mock Second", description: "Mock Codex model for tests" },
            { id: "mock-mini", name: "Mock Mini", description: "Mock mini model" },
          ],
          pi: [{ id: "muse-spark-1.3-contributor", name: "Muse Spark", description: "Panel default" }],
        };
    const models = catalog[provider];
    if (!models) {
      throw new Error(
        `GET /api/models?provider=${provider}: 404 {"error":"couldn't list ${provider} models — check that its CLI is installed and logged in"}`,
      );
    }
    return { provider, models };
  },

  thinking: async (provider: string): Promise<import("@unvibe/shared").ThinkingResponse> => ({    provider,
    label: "Effort",
    options: [
      { value: "low", name: "Low" },
      { value: "medium", name: "Medium" },
      { value: "high", name: "High" },
    ],
    current: "medium",
  }),

  providers: async (): Promise<{ providers: string[] }> => ({ providers: ["claude", "codex"] }),

  // Issue #404: mock provenance mirrors the service rule — only patched
  // keys count as saved (the static demo stays fully unsaved).
  savedSettingsKeys: async (): Promise<import("@unvibe/shared").SavedKeysResponse> => {
    if (STATIC_DEMO) return { savedKeys: [] };
    return { savedKeys: Object.keys(readJson<Partial<Settings>>(SETTINGS_KEY, {})) };
  },

  prompts: async (reviewId?: string): Promise<PromptsResponse> => {
    const templates: PromptTemplate[] = MOCK_TEMPLATES;
    if (!reviewId) return { templates };
    return { templates, expanded: MOCK_TEMPLATES.map((t) => mockExpanded(t.name)) };
  },

  jobs: async (reviewId?: string): Promise<{ jobs: Job[] }> => ({
    jobs: reviewId ? mockJobs.filter((j) => j.reviewId === reviewId) : [...mockJobs],
  }),

  job: async (id: string) => {
    const job = mockJobs.find((j) => j.id === id);
    if (!job) throw new Error(`GET /api/jobs/${id}: 404 {"error":"unknown job"}`);
    return { job };
  },

  jobOutput: async (id: string) => {
    const job = mockJobs.find((j) => j.id === id);
    if (!job) throw new Error(`GET /api/jobs/${id}/output: 404 {"error":"unknown job"}`);
    if (job.turnRecords === undefined) {
      throw new Error(`GET /api/jobs/${id}/output: 404 {"error":"no output recorded for job"}`);
    }
    return { jobId: job.id, turnRecords: job.turnRecords };
  },

  jobReply: async (id: string) => {
    const job = mockJobs.find((j) => j.id === id);
    if (!job) throw new Error(`GET /api/jobs/${id}/reply: 404 {"error":"unknown job"}`);
    if (job.replySnapshot === undefined) {
      throw new Error(`GET /api/jobs/${id}/reply: 404 {"error":"no reply snapshot for job"}`);
    }
    return { jobId: job.id, replySnapshot: job.replySnapshot };
  },

  cancelJob: async (id: string) => {
    const job = mockJobs.find((j) => j.id === id);
    if (!job) throw new Error(`POST /api/jobs/${id}/cancel: 404 {"error":"unknown job"}`);
    const next = { ...job, state: "cancelled" as const };
    mockJobs = mockJobs.map((j) => (j.id === id ? next : j));
    return { job: next };
  },

  setJobPriority: async (id: string, priority: number) => {
    const job = mockJobs.find((j) => j.id === id);
    if (!job) throw new Error(`PATCH /api/jobs/${id}: 404 {"error":"unknown job"}`);
    const next = { ...job, priority };
    mockJobs = mockJobs.map((j) => (j.id === id ? next : j));
    return { job: next };
  },

  contributions: async (reviewId: string) => ({
    contributions: reviewId === "demo" ? [...mockContributions] : [],
  }),

  // Issue #453: mock perf readout (the mock service has no event loop
  // to measure — zeros with an empty slow list).
  perf: async () => ({
    eventLoop: { maxMs: 0, p99Ms: 0 },
    slowOps: [],
    rssBytes: 0,
  }),

  sharedContext: async (reviewId: string) => mockSharedContext(reviewId),

  deleteContribution: async (reviewId: string, contributionId: string) => {
    void reviewId;
    if (!mockContributions.some((c) => c.id === contributionId)) {
      throw new Error(`DELETE /api/reviews/demo/contributions/${contributionId}: 404`);
    }
    mockContributions = mockContributions.filter((c) => c.id !== contributionId);
    emitContributions();
    return { ok: true as const, deletedId: contributionId };
  },

  acceptContribution: async (reviewId: string, contributionId: string) => {
    void reviewId;
    const found = mockContributions.find((c) => c.id === contributionId);
    if (!found) throw new Error(`POST /api/reviews/demo/contributions/${contributionId}/accept: 404`);
    const correction = found.items.find((i) => i.kind === "correction");
    if (found.status !== "pending" || !correction?.target) {
      throw new Error(`POST /api/reviews/demo/contributions/${contributionId}/accept: 409 {"error":"not a pending correction"}`);
    }
    // Accept creates a new card revision (undoable): push the current blocks
    // and bump the revision on the target card when it exists in mock.
    const target = correction.target ?? "";
    const cardId = target.startsWith("card:") ? target.slice("card:".length).split("#")[0] : "central";
    const ref = findMockCard(cardId);
    let revision = 2;
    if (ref?.kind === "page") {
      ref.card.undoStack.push({ blocks: JSON.parse(JSON.stringify(ref.card.blocks)) });
      ref.card.revision += 1;
      revision = ref.card.revision;
      emitPages();
    }
    mockContributions = mockContributions.map((c) =>
      c.id === contributionId ? { ...c, status: "accepted" as const } : c,
    );
    emitContributions();
    return { ok: true as const, acceptedId: contributionId, cardId, revision };
  },

  dismissContribution: async (reviewId: string, contributionId: string) => {
    void reviewId;
    const found = mockContributions.find((c) => c.id === contributionId);
    if (!found) throw new Error(`POST /api/reviews/demo/contributions/${contributionId}/dismiss: 404`);
    if (found.status !== "pending") {
      throw new Error(`POST /api/reviews/demo/contributions/${contributionId}/dismiss: 409 {"error":"not a pending correction"}`);
    }
    mockContributions = mockContributions.map((c) =>
      c.id === contributionId ? { ...c, status: "dismissed" as const } : c,
    );
    emitContributions();
    return { ok: true as const, dismissedId: contributionId };
  },

  updateNotes: async (ref: string) => {
    await wait(20);
    return { notes: MOCK_RELEASE_NOTES[ref] ?? null };
  },

  updateStatus: async (): Promise<UpdateStatusResponse> => {
    await wait(30);
    return {
      enabled: getMockSettings().versionPickerEnabled === true,
      build: mockUpdateBuild(),
      pending: mockUpdatePending,
      outcome: readUpdatePersisted().outcome,
    };
  },

  updateChannels: async (): Promise<{ channels: UpdateChannel[] }> => {
    await wait(80);
    // Issue #231: releases are always listed; previews only with the toggle on.
    const all = mockUpdateChannels();
    const visible =
      getMockSettings().versionPickerEnabled === true ? all : all.filter((c) => c.kind !== "preview");
    return { channels: visible };
  },

  updateSwitch: async (ref: string, force?: boolean): Promise<UpdateSwitchResponse> => {
    await wait(80);
    const target = MOCK_UPDATE_CHANNELS.find((c) => c.ref === ref);
    if (!target) {
      throw new Error(`POST /api/update/switch: 404 {"error":"unknown update channel \\"${ref}\\""}`);
    }
    // Issue #231: releases always switch; previews need the toggle on.
    if (target.kind === "preview" && getMockSettings().versionPickerEnabled !== true) {
      throw new Error('POST /api/update/switch: 404 {"error":"previews are hidden (show them in Settings → Version)"}');
    }
    if (mockUpdatePending) {
      throw new Error(
        `POST /api/update/switch: 409 {"error":"a switch to \\"${mockUpdatePending.to}\\" is already in progress"}`,
      );
    }
    // Running-jobs refusal (#36 follow-up): opt-in via localStorage
    // `unvibe.mock.update.blockJobs` ("1"), refused from the live mock job
    // list unless forced — so mock-mode specs exercise the refused →
    // switch-anyway flow without breaking the plain switch specs.
    const blockJobs = (() => {
      try {
        return localStorage.getItem(UPDATE_BLOCK_JOBS_KEY) === "1";
      } catch {
        return false;
      }
    })();
    const active = mockJobs.filter((j) => j.state === "queued" || j.state === "running" || j.state === "backing-off");
    if (blockJobs && active.length > 0 && force !== true) {
      const jobs = active.slice(0, 5).map((j) => ({
        id: j.id,
        kind: j.kind,
        ...(j.reviewId !== undefined ? { reviewId: j.reviewId } : {}),
        state: j.state,
        ...((j.progress ?? j.cardId ?? j.annotationId) ? { label: (j.progress ?? j.cardId ?? j.annotationId) as string } : {}),
      }));
      throw new UpdateJobsBlockedError(
        active.length,
        jobs,
        `cannot switch while ${active.length} job${active.length === 1 ? " is" : "s are"} running; wait for them to finish, then retry`,
      );
    }
    const { current: from } = readUpdatePersisted();
    if (from === ref) {
      // Same channel, same published commit in mock: nothing to do.
      return { from, to: ref, unchanged: true };
    }
    mockUpdatePending = { from, to: ref, startedAt: new Date().toISOString() };
    mockUpdateDown = true;
    // Forced with jobs running: the shutdown path stops them; the count
    // rides the outcome so the UI names it after the reload.
    const interruptedJobs = force === true && active.length > 0 ? active.length : undefined;
    const fail = (() => {
      try {
        return localStorage.getItem(UPDATE_FAIL_KEY);
      } catch {
        return null;
      }
    })();
    window.setTimeout(() => {
      const at = new Date().toISOString();
      if (!fail) {
        writeUpdatePersisted({
          current: ref,
          outcome: {
            status: "ok",
            from,
            to: ref,
            finishedAt: at,
            ...(interruptedJobs !== undefined ? { interruptedJobs } : {}),
          },
        });
      } else if (fail === "fatal") {
        writeUpdatePersisted({
          current: from,
          outcome: {
            status: "failed",
            from,
            to: ref,
            reason: `Mock install of ${ref} failed and the rollback did not come up (simulated)`,
            finishedAt: at,
          },
        });
      } else {
        writeUpdatePersisted({
          current: from,
          outcome: {
            status: "rolled-back",
            from,
            to: ref,
            reason:
              fail === "install"
                ? `Mock install of ${ref} failed (simulated); restored the pre-switch backup`
                : `Mock build of ${ref} never reported ${target.version ?? "a version"} (simulated); restored the pre-switch backup`,
            finishedAt: at,
          },
        });
      }
      mockUpdatePending = null;
      mockUpdateDown = false;
    }, 900);
    return { from, to: ref };
  },

  diagnostics: async () => {
    await wait(50);
    return buildMockDiagnostics();
  },

  traceStatus: async () => {
    await wait(50);
    return { recording: getMockSettings().recordTraces === true, spans: 0, bytes: 0, capped: false };
  },

  traceExport: async () => {
    await wait(50);
    return { resourceSpans: [] };
  },

  traceClear: async () => {
    await wait(50);
    return { recording: getMockSettings().recordTraces === true, spans: 0, bytes: 0, capped: false };
  },

  reload: async () => {
    await wait(100);
    const diagnostics = buildMockDiagnostics();
    return { ok: true as const, generatedAt: Date.now(), changed: ["no changes"], detail: ["Mock reload: nothing changed."], diagnostics };
  },
} satisfies ApiClient;

const MOCK_TEMPLATES: PromptTemplate[] = [
  {
    name: "instructions",
    role: "system",
    tier: "main",
    variables: [],
    template: "You are helping a person read and review a code change.\nLink code as [[diff:file:line]] tokens.",
  },
  {
    name: "reader",
    role: "user",
    tier: "main",
    variables: ["source", "diff_inline", "repo_path"],
    template:
      "You are the reader: explore the change.\n\n## Source under review\n\n{{source}}\n\n## Diff\n\n{{diff_inline}}\n\nThe branch is checked out at `{{repo_path}}`.",
  },
  {
    name: "base_pack",
    role: "user",
    tier: "main",
    variables: ["source", "diff_inline", "pinned_code", "guide", "concepts", "hunk_summaries"],
    template:
      "Base context pack.\n\n{{source}}\n\n{{diff_inline}}\n\n{{pinned_code}}\n\n{{guide}}\n\n{{concepts}}\n\n{{hunk_summaries}}",
  },
  {
    name: "ask",
    role: "user",
    tier: "main",
    variables: ["anchor", "card", "thread", "change_list", "message"],
    template:
      "Answer the question about the selected text.\n\nQuote: {{anchor.quote}}\n\nCard:\n{{card}}\n\nConversation so far:\n{{thread}}\n\nChanges:\n{{change_list}}\n\nQuestion: {{message}}",
  },
  {
    name: "ask_turn",
    role: "user",
    tier: "main",
    variables: ["change_list", "message"],
    template: "Answer only what is new.\n\nChanges:\n{{change_list}}\n\nQuestion: {{message}}",
  },
];

function mockExpanded(name: string): PromptExpanded {
  const spans: { layer: "L0" | "L1" | "L1b" | "L2" | "L3" | "L4"; label: string; text: string; cached: boolean }[] =
    name === "instructions"
      ? [{ layer: "L0", label: "instructions", text: "You are helping a person read and review a code change.", cached: false }]
      : [
          { layer: "L0", label: "instructions", text: "You are helping a person read and review a code change.", cached: true },
          { layer: "L1", label: "source", text: "PR #5020 on urllib3/urllib3\nDiff: 8 hunks, +42 −18", cached: true },
          { layer: "L1b", label: "pinned", text: "(no pinned excerpts)", cached: true },
          { layer: "L2", label: "guide", text: "### The central change [[card:central]]\n\nUnfold obsolete folded values.", cached: true },
          { layer: "L3", label: "log", text: "(log is empty)", cached: true },
          {
            layer: "L4",
            label: name,
            text: name === "ask" || name === "ask_turn" ? "(no text selected — open this template from Explain/Ask)" : `Task for ${name}.`,
            cached: false,
          },
        ];
  const parts: string[] = [];
  let cachedTokens = 0;
  const layers = spans.map((s) => {
    const tokens = Math.max(1, Math.ceil(s.text.length / 4));
    if (s.cached) cachedTokens += tokens;
    const flag = s.cached ? "cached:yes" : "cached:no";
    parts.push(
      `<!-- layer:${s.layer} label:${s.label} tokens:${tokens} ${flag} -->\n${s.text}\n<!-- /layer:${s.layer} -->\n`,
    );
    return { layer: s.layer, tokens };
  });
  return { name, expanded: parts.join("\n"), layers, cachedTokens };
}
