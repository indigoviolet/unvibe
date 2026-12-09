/**
 * Kept start-page data (issues #90, #383, #447).
 *
 * Web-only cache: the last successful start-page payloads live in
 * `localStorage` (so a reload and a return to the start page both show
 * them) with an in-memory copy in front. The service is untouched; the
 * client stamps the fetch time itself.
 *
 * Storage key, shape and limits:
 * - key `unvibe.start.keptChanges.v3` (versioned; a version mismatch or a
 *   malformed entry is dropped, never thrown on). v2 (and the older
 *   `unvibe.start.keptReviews.v1` key) is never read: there is no
 *   backward compatibility in this repo.
 * - shape `{ version: 3, viewer, repos, reviews, readiness, demo,
 *   perRepo }` (see `StoredDoc` below);
 * - at most the last 10 repos' per-repo entries (oldest `fetchedAt`
 *   evicted first);
 * - `localStorage` unavailable or full: carry on with the in-memory copy.
 */
import type { PrStackInfo, ReadinessCheck, Repo, RepoChange, ReviewSummary } from "@unvibe/shared";

/** Versioned key: bump to drop every kept entry at once. */
export const KEPT_CHANGES_KEY = "unvibe.start.keptChanges.v3";

/** How many repos are kept at most (oldest `fetchedAt` evicted first). */
export const MAX_KEPT_REPOS = 10;

export interface KeptLists {
  authoring: RepoChange[];
  requested: RepoChange[];
  branches: RepoChange[];
  fetchNote: string | null;
  fetchedAt: number;
}

export interface KeptStacks {
  stacks: Record<number, PrStackInfo>;
  fetchedAt: number;
}

export interface KeptRepos {
  repos: Repo[];
  fetchedAt: number;
}

export interface KeptReviews {
  reviews: ReviewSummary[];
  fetchedAt: number;
}

export interface KeptReadiness {
  checks: ReadinessCheck[];
  fetchedAt: number;
}

export interface KeptDemo {
  changes: RepoChange[];
  fetchedAt: number;
}

type KeptListsInput = Omit<KeptLists, "fetchedAt">;

interface StoredLists {
  authoring: unknown;
  requested: unknown;
  branches: unknown;
  fetchNote: unknown;
  fetchedAt: unknown;
}

interface StoredStacks {
  stacks: unknown;
  fetchedAt: unknown;
}

interface StoredRepoEntry {
  lists: unknown;
  stacks: unknown;
}

interface StoredRepos {
  repos: unknown;
  fetchedAt: unknown;
}

interface StoredReviews {
  reviews: unknown;
  fetchedAt: unknown;
}

interface StoredReadiness {
  checks: unknown;
  fetchedAt: unknown;
}

interface StoredDemo {
  changes: unknown;
  fetchedAt: unknown;
}

interface StoredDoc {
  version: unknown;
  viewer: unknown;
  repos: unknown;
  reviews: unknown;
  readiness: unknown;
  demo: unknown;
  perRepo: unknown;
}

const KINDS = new Set(["pr", "branch", "review", "demo"]);

function isRepoChange(v: unknown): v is RepoChange {
  if (typeof v !== "object" || v === null) return false;
  const c = v as Record<string, unknown>;
  if (!KINDS.has(c.kind as string)) return false;
  if (typeof c.title !== "string") return false;
  if (c.prNumber !== undefined && typeof c.prNumber !== "number") return false;
  if (c.branch !== undefined && typeof c.branch !== "string") return false;
  if (c.author !== undefined && typeof c.author !== "string") return false;
  if (c.updatedAt !== undefined && typeof c.updatedAt !== "number") return false;
  if (c.reviewId !== undefined && typeof c.reviewId !== "string") return false;
  if (c.stale !== undefined && typeof c.stale !== "boolean") return false;
  if (c.demo !== undefined && typeof c.demo !== "string") return false;
  // #94/#95/#100 row fields: optional, so rows stored before them still
  // read (they render without the link, scope or size — upgraded, never
  // thrown on). Unknown shapes still drop the entry via isChangeList.
  if (c.url !== undefined && typeof c.url !== "string") return false;
  if (c.additions !== undefined && typeof c.additions !== "number") return false;
  if (c.deletions !== undefined && typeof c.deletions !== "number") return false;
  if (c.changedFiles !== undefined && typeof c.changedFiles !== "number") return false;
  if (c.reviewScope !== undefined && c.reviewScope !== "direct" && c.reviewScope !== "team") return false;
  if (
    c.requestedTeams !== undefined &&
    (!Array.isArray(c.requestedTeams) || !c.requestedTeams.every((t) => typeof t === "string"))
  ) {
    return false;
  }
  return true;
}

function isChangeList(v: unknown): v is RepoChange[] {
  return Array.isArray(v) && v.every(isRepoChange);
}

function isFetchedAt(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v > 0;
}

function toKeptLists(e: StoredLists): KeptLists | null {
  if (!isChangeList(e.authoring)) return null;
  if (!isChangeList(e.requested)) return null;
  if (!isChangeList(e.branches)) return null;
  if (e.fetchNote !== null && e.fetchNote !== undefined && typeof e.fetchNote !== "string") return null;
  if (!isFetchedAt(e.fetchedAt)) return null;
  return {
    authoring: e.authoring,
    requested: e.requested,
    branches: e.branches,
    fetchNote: typeof e.fetchNote === "string" ? e.fetchNote : null,
    fetchedAt: e.fetchedAt,
  };
}

function isStackMember(v: unknown): boolean {
  if (typeof v !== "object" || v === null) return false;
  const m = v as Record<string, unknown>;
  return (
    typeof m.number === "number" &&
    typeof m.title === "string" &&
    typeof m.headRefName === "string" &&
    typeof m.baseRefName === "string"
  );
}

function isPrStackInfo(v: unknown): v is PrStackInfo {
  if (typeof v !== "object" || v === null) return false;
  const s = v as Record<string, unknown>;
  if (typeof s.position !== "number" || typeof s.size !== "number") return false;
  if (typeof s.rootNumber !== "number" || typeof s.colorIndex !== "number") return false;
  if (s.source !== "native" && s.source !== "inferred") return false;
  if (!Array.isArray(s.members) || !s.members.every(isStackMember)) return false;
  if (s.siblings !== undefined && (!Array.isArray(s.siblings) || !s.siblings.every((n) => typeof n === "number")))
    return false;
  if (typeof s.baseRefName !== "string") return false;
  return true;
}

function toKeptStacks(e: StoredStacks): KeptStacks | null {
  if (typeof e !== "object" || e === null) return null;
  const { stacks, fetchedAt } = e as { stacks: unknown; fetchedAt: unknown };
  if (typeof stacks !== "object" || stacks === null || Array.isArray(stacks)) return null;
  for (const [k, v] of Object.entries(stacks as Record<string, unknown>)) {
    if (!/^\d+$/.test(k) || !isPrStackInfo(v)) return null;
  }
  if (!isFetchedAt(fetchedAt)) return null;
  return { stacks: stacks as Record<number, PrStackInfo>, fetchedAt };
}

function isRepo(v: unknown): v is Repo {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.id === "string" &&
    typeof r.owner === "string" &&
    typeof r.name === "string" &&
    typeof r.localPath === "string" &&
    typeof r.lastOpened === "number" &&
    (r.detected === undefined || typeof r.detected === "boolean") &&
    (r.managed === undefined || typeof r.managed === "boolean")
  );
}

function toKeptRepos(e: StoredRepos): KeptRepos | null {
  if (typeof e !== "object" || e === null) return null;
  const { repos, fetchedAt } = e;
  if (!Array.isArray(repos) || !repos.every(isRepo)) return null;
  if (!isFetchedAt(fetchedAt)) return null;
  return { repos, fetchedAt };
}

function isReviewSummary(v: unknown): v is ReviewSummary {
  if (typeof v !== "object" || v === null) return false;
  const s = v as Record<string, unknown>;
  return typeof s.id === "string" && typeof s.repoId === "string" && typeof s.title === "string";
}

function toKeptReviews(e: StoredReviews): KeptReviews | null {
  if (typeof e !== "object" || e === null) return null;
  const { reviews, fetchedAt } = e;
  if (!Array.isArray(reviews) || !reviews.every(isReviewSummary)) return null;
  if (!isFetchedAt(fetchedAt)) return null;
  return { reviews, fetchedAt };
}

function isReadinessCheck(v: unknown): v is ReadinessCheck {
  if (typeof v !== "object" || v === null) return false;
  const c = v as Record<string, unknown>;
  return (
    typeof c.id === "string" &&
    typeof c.label === "string" &&
    (c.status === "ok" || c.status === "warning" || c.status === "error") &&
    typeof c.summary === "string" &&
    typeof c.fix === "string" &&
    (c.settingsAnchor === undefined || typeof c.settingsAnchor === "string")
  );
}

function toKeptReadiness(e: StoredReadiness): KeptReadiness | null {
  if (typeof e !== "object" || e === null) return null;
  const { checks, fetchedAt } = e;
  if (!Array.isArray(checks) || !checks.every(isReadinessCheck)) return null;
  if (!isFetchedAt(fetchedAt)) return null;
  return { checks, fetchedAt };
}

function toKeptDemo(e: StoredDemo): KeptDemo | null {
  if (typeof e !== "object" || e === null) return null;
  const { changes, fetchedAt } = e;
  if (!isChangeList(changes)) return null;
  if (!isFetchedAt(fetchedAt)) return null;
  return { changes, fetchedAt };
}

interface KeptDoc {
  viewer: string | null;
  repos: KeptRepos | null;
  reviews: KeptReviews | null;
  /** Viewer login the kept reviews were stored for (never re-stamped by
      a later viewer change: a changed login drops them). */
  reviewsViewer: string | null;
  readiness: KeptReadiness | null;
  demo: KeptDemo | null;
  perRepo: Map<string, { lists: KeptLists | null; stacks: KeptStacks | null }>;
}

function emptyDoc(): KeptDoc {
  return { viewer: null, repos: null, reviews: null, reviewsViewer: null, readiness: null, demo: null, perRepo: new Map() };
}

function readStorage(): KeptDoc {
  const doc = emptyDoc();
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(KEPT_CHANGES_KEY);
  } catch {
    return doc;
  }
  if (!raw) return doc;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return doc;
  }
  const d = parsed as StoredDoc;
  if (typeof d !== "object" || d === null || d.version !== 3) return doc;
  if (typeof d.viewer === "string") doc.viewer = d.viewer;
  if (typeof d.repos === "object" && d.repos !== null) {
    doc.repos = toKeptRepos(d.repos as StoredRepos);
  }
  if (typeof d.reviews === "object" && d.reviews !== null) {
    // A changed login must not keep showing the previous user's sessions:
    // the entry is only valid for the viewer stored alongside it (stamped
    // when the reviews were kept, never re-stamped by a later viewer change).
    const stamp = typeof (d.reviews as { viewer?: unknown }).viewer === "string"
      ? ((d.reviews as { viewer?: unknown }).viewer as string)
      : null;
    if (stamp === doc.viewer) {
      doc.reviews = toKeptReviews(d.reviews as StoredReviews);
      doc.reviewsViewer = stamp;
    }
  }
  if (typeof d.readiness === "object" && d.readiness !== null) {
    doc.readiness = toKeptReadiness(d.readiness as StoredReadiness);
  }
  if (typeof d.demo === "object" && d.demo !== null) {
    doc.demo = toKeptDemo(d.demo as StoredDemo);
  }
  if (typeof d.perRepo === "object" && d.perRepo !== null) {
    for (const [id, entry] of Object.entries(d.perRepo as Record<string, unknown>)) {
      if (typeof id !== "string" || id === "" || id === "demo") continue;
      if (typeof entry !== "object" || entry === null) continue;
      const e = entry as StoredRepoEntry;
      const lists = typeof e.lists === "object" && e.lists !== null ? toKeptLists(e.lists as StoredLists) : null;
      const stacks = typeof e.stacks === "object" && e.stacks !== null ? toKeptStacks(e.stacks as StoredStacks) : null;
      if (lists !== null || stacks !== null) doc.perRepo.set(id, { lists, stacks });
    }
  }
  return doc;
}

function writeStorage(doc: KeptDoc): void {
  try {
    const stored = {
      version: 3,
      viewer: doc.viewer,
      repos: doc.repos,
      reviews: doc.reviews === null ? null : { ...doc.reviews, viewer: doc.reviewsViewer },
      readiness: doc.readiness,
      demo: doc.demo,
      perRepo: Object.fromEntries(doc.perRepo),
    };
    localStorage.setItem(KEPT_CHANGES_KEY, JSON.stringify(stored));
  } catch {
    // Unavailable or full (quota): the in-memory copy keeps serving this
    // page load; the next load simply starts without kept data.
  }
}

// In-memory copy in front of localStorage. `null` = not loaded yet.
let mem: KeptDoc | null = null;

function memDoc(): KeptDoc {
  if (mem === null) mem = readStorage();
  return mem;
}

/**
 * Which section a store call is writing. `saveExcept` refreshes every
 * other section from storage before writing, so a store that lands after
 * the storage was cleared (a slow response from the previous page load
 * completing after a test or a login change wiped it) can never resurrect
 * the stale in-memory sections alongside its own.
 */
type Section =
  | { kind: "repoLists"; repoId: string }
  | { kind: "repoStacks"; repoId: string }
  | { kind: "repos" }
  | { kind: "reviews" }
  | { kind: "readiness" }
  | { kind: "demo" }
  | { kind: "viewer" };

function sameSection(a: Section, b: Section): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "repoLists" && b.kind === "repoLists") return a.repoId === b.repoId;
  if (a.kind === "repoStacks" && b.kind === "repoStacks") return a.repoId === b.repoId;
  return true;
}

function sectionOf(kind: Section["kind"], repoId?: string): Section {
  if (kind === "repoLists") return { kind, repoId: repoId ?? "" };
  if (kind === "repoStacks") return { kind, repoId: repoId ?? "" };
  return { kind } as Section;
}

function saveExcept(except: Section): void {
  if (mem === null) return;
  try {
    const stored = readStorage();
    const m = mem;
    // Every section except the one being written comes from storage.
    if (!sameSection(except, sectionOf("viewer"))) m.viewer = stored.viewer;
    if (!sameSection(except, sectionOf("repos"))) m.repos = stored.repos;
    if (!sameSection(except, sectionOf("reviews"))) {
      m.reviews = stored.reviews;
      m.reviewsViewer = stored.reviewsViewer;
    }
    if (!sameSection(except, sectionOf("readiness"))) m.readiness = stored.readiness;
    if (!sameSection(except, sectionOf("demo"))) m.demo = stored.demo;
    for (const [id, entry] of stored.perRepo) {
      const cur = m.perRepo.get(id) ?? { lists: null, stacks: null };
      m.perRepo.set(id, {
        lists: sameSection(except, sectionOf("repoLists", id)) ? cur.lists : entry.lists,
        stacks: sameSection(except, sectionOf("repoStacks", id)) ? cur.stacks : entry.stacks,
      });
    }
    for (const id of [...m.perRepo.keys()]) {
      if (!stored.perRepo.has(id)) {
        const cur = m.perRepo.get(id)!;
        const keepLists = sameSection(except, sectionOf("repoLists", id)) && cur.lists !== null;
        const keepStacks = sameSection(except, sectionOf("repoStacks", id)) && cur.stacks !== null;
        if (keepLists || keepStacks) {
          m.perRepo.set(id, { lists: keepLists ? cur.lists : null, stacks: keepStacks ? cur.stacks : null });
        } else {
          m.perRepo.delete(id);
        }
      }
    }
    // Cap: evict the oldest repo entries beyond the limit (on the merged
    // map, so a store can never resurrect an entry evicted before it).
    if (m.perRepo.size > MAX_KEPT_REPOS) {
      const ageOf = (v: { lists: KeptLists | null; stacks: KeptStacks | null }): number =>
        Math.min(v.lists?.fetchedAt ?? Infinity, v.stacks?.fetchedAt ?? Infinity);
      const ordered = [...m.perRepo.entries()].sort((a, b) => ageOf(a[1]) - ageOf(b[1]));
      for (let i = 0; i < m.perRepo.size - MAX_KEPT_REPOS; i++) {
        m.perRepo.delete(ordered[i][0]);
      }
    }
    writeStorage(m);
  } catch {
    // Unavailable or cleared mid-write: the in-memory copy keeps serving
    // this page load; the next load simply starts without kept data.
  }
}

function refreshAll(): void {
  // Re-read storage wholesale (used before deletions, so a delete can
  // never resurrect a stale in-memory section alongside it).
  try {
    mem = readStorage();
  } catch {
    // Keep the in-memory copy when storage is unreadable.
  }
}

function writeMem(): void {
  if (mem === null) return;
  try {
    writeStorage(mem);
  } catch {
    // Unavailable or cleared mid-write: the in-memory copy keeps serving
    // this page load; the next load simply starts without kept data.
  }
}

function repoEntry(repoId: string): { lists: KeptLists | null; stacks: KeptStacks | null } {
  const m = memDoc();
  let e = m.perRepo.get(repoId);
  if (!e) {
    e = { lists: null, stacks: null };
    m.perRepo.set(repoId, e);
  }
  return e;
}

/** Last successful lists for a repo, or null when nothing usable is kept. */
export function getKeptLists(repoId: string): KeptLists | null {
  if (!repoId || repoId === "demo") return null;
  try {
    return memDoc().perRepo.get(repoId)?.lists ?? null;
  } catch {
    return null;
  }
}

/**
 * Kept entry for the initially selected repo, read once. Never throws:
 * `localStorage` may be unavailable and the entry may be missing or
 * malformed. `repoKey` is the storage key holding the selected repo id
 * (the demo pseudo-repo never has a kept entry).
 */
export function initialKept(repoKey: string): { repoId: string | null; kept: KeptLists | null } {
  try {
    const saved = localStorage.getItem(repoKey);
    if (!saved || saved === "demo") return { repoId: null, kept: null };
    return { repoId: saved, kept: getKeptLists(saved) };
  } catch {
    return { repoId: null, kept: null };
  }
}

/**
 * Remember a fetch result, stamped with the client-side fetch time.
 * Only call with at least one successful filter (callers keep the old rows
 * for failed filters before calling). Preserves the kept stacks for the repo.
 */
export function setKeptLists(repoId: string, input: KeptListsInput): KeptLists {
  const kept: KeptLists = { ...input, fetchedAt: Date.now() };
  if (!repoId || repoId === "demo") return kept;
  try {
    const e = repoEntry(repoId);
    e.lists = kept;
    saveExcept(sectionOf("repoLists", repoId));
  } catch {
    // Carry on with the in-memory copy (or without any cache at all).
  }
  return kept;
}

/**
 * #447: append Load-more rows to the kept lists without moving the fetch
 * time (the page, not the refresh, is what is old). No-op when the repo
 * has no kept entry: without a first page there is nothing to extend.
 */
export function appendKeptPage(repoId: string, authoring: RepoChange[], requested: RepoChange[]): void {
  if (!repoId || repoId === "demo") return;
  try {
    const e = memDoc().perRepo.get(repoId);
    if (!e?.lists) return;
    e.lists = {
      ...e.lists,
      authoring: appendChanges(e.lists.authoring, authoring),
      requested: appendChanges(e.lists.requested, requested),
    };
    saveExcept(sectionOf("repoLists", repoId));
  } catch {
    // Carry on: the rendered rows are already updated.
  }
}

/**
 * Deduped append used by `appendKeptPage` (same key as the page's
 * `appendChanges`: PRs by number, branches by name, reviews by id).
 */
export function appendChanges(existing: RepoChange[], fresh: RepoChange[]): RepoChange[] {
  if (fresh.length === 0) return existing;
  const keyOf = (c: RepoChange): string => {
    if (c.kind === "pr" && c.prNumber !== undefined) return `pr:${c.prNumber}`;
    if (c.kind === "branch" && c.branch) return `branch:${c.branch}`;
    if (c.kind === "review" && c.reviewId) return `review:${c.reviewId}`;
    if (c.kind === "demo" && c.demo) return `demo:${c.demo}`;
    return `title:${c.title}`;
  };
  const seen = new Set(existing.map(keyOf));
  const out = [...existing];
  for (const c of fresh) {
    const k = keyOf(c);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(c);
    }
  }
  return out;
}

/** Forget one repo (removed repo, or test teardown). */
export function clearKeptLists(repoId: string): void {
  try {
    refreshAll();
    const m = memDoc();
    if (!m.perRepo.delete(repoId)) return;
    writeMem();
  } catch {
    // Ignore: caching is best effort.
  }
}

/** Drop kept entries for repos no longer in the repo list. */
export function pruneKeptLists(validIds: Iterable<string>): void {
  try {
    refreshAll();
    const valid = new Set(validIds);
    const m = memDoc();
    let changed = false;
    for (const id of [...m.perRepo.keys()]) {
      if (!valid.has(id)) {
        m.perRepo.delete(id);
        changed = true;
      }
    }
    if (changed) writeMem();
  } catch {
    // Ignore.
  }
}

/** Last successful stack info for a repo, or null when nothing usable is kept. */
export function getKeptStacks(repoId: string): KeptStacks | null {
  if (!repoId || repoId === "demo") return null;
  try {
    return memDoc().perRepo.get(repoId)?.stacks ?? null;
  } catch {
    return null;
  }
}

/** Remember a stacks fetch result (#447), stamped with the client-side fetch time. */
export function setKeptStacks(repoId: string, stacks: Record<number, PrStackInfo>): KeptStacks {
  const kept: KeptStacks = { stacks, fetchedAt: Date.now() };
  if (!repoId || repoId === "demo") return kept;
  try {
    repoEntry(repoId).stacks = kept;
    saveExcept(sectionOf("repoStacks", repoId));
  } catch {
    // Carry on with the in-memory copy (or without any cache at all).
  }
  return kept;
}

/** Last successful repos list, or null when nothing usable is kept. */
export function getKeptRepos(): KeptRepos | null {
  try {
    return memDoc().repos;
  } catch {
    return null;
  }
}

/** Remember a repos fetch result (#447), stamped with the client-side fetch time. */
export function setKeptRepos(repos: Repo[]): KeptRepos {
  const kept: KeptRepos = { repos, fetchedAt: Date.now() };
  try {
    memDoc().repos = kept;
    saveExcept(sectionOf("repos"));
  } catch {
    // Carry on with the in-memory copy (or without any cache at all).
  }
  return kept;
}

/** Last successful Reviews list, or null when nothing usable is kept. */
export function getKeptReviews(): KeptReviews | null {
  try {
    return memDoc().reviews;
  } catch {
    return null;
  }
}

/** Remember a Reviews fetch result, stamped with the client-side fetch time. */
export function setKeptReviews(reviews: ReviewSummary[]): KeptReviews {
  const kept: KeptReviews = { reviews, fetchedAt: Date.now() };
  try {
    const m = memDoc();
    m.reviews = kept;
    m.reviewsViewer = m.viewer;
    saveExcept(sectionOf("reviews"));
  } catch {
    // Unavailable or full (quota): the in-memory copy keeps serving this
    // page load; the next load simply starts without kept reviews.
  }
  return kept;
}

/** Forget the kept Reviews list (login changed, or test teardown). */
export function clearKeptReviews(): void {
  try {
    refreshAll();
    memDoc().reviews = null;
    writeMem();
  } catch {
    // Ignore: caching is best effort.
  }
}

/** Last successful readiness checks, or null when nothing usable is kept. */
export function getKeptReadiness(): KeptReadiness | null {
  try {
    return memDoc().readiness;
  } catch {
    return null;
  }
}

/** Remember a readiness fetch result (#447), stamped with the client-side fetch time. */
export function setKeptReadiness(checks: ReadinessCheck[]): KeptReadiness {
  const kept: KeptReadiness = { checks, fetchedAt: Date.now() };
  try {
    memDoc().readiness = kept;
    saveExcept(sectionOf("readiness"));
  } catch {
    // Carry on with the in-memory copy (or without any cache at all).
  }
  return kept;
}

/** Last successful demo entry, or null when nothing usable is kept. */
export function getKeptDemo(): KeptDemo | null {
  try {
    return memDoc().demo;
  } catch {
    return null;
  }
}

/** Remember a demo-entry fetch result (#447), stamped with the client-side fetch time. */
export function setKeptDemo(changes: RepoChange[]): KeptDemo {
  const kept: KeptDemo = { changes, fetchedAt: Date.now() };
  try {
    memDoc().demo = kept;
    saveExcept(sectionOf("demo"));
  } catch {
    // Carry on with the in-memory copy (or without any cache at all).
  }
  return kept;
}

/** Forget everything (login changed, or test teardown). */
export function clearAllKeptLists(): void {
  try {
    mem = emptyDoc();
    writeMem();
  } catch {
    // Ignore.
  }
}

/** Viewer login stored alongside the kept data (`gh api user`). */
export function getKeptViewer(): string | null {
  try {
    return memDoc().viewer;
  } catch {
    return null;
  }
}

export function setKeptViewer(login: string | null): void {
  try {
    const m = memDoc();
    // #464: reviews fetched before the viewer was known are stamped
    // with a null viewer (the same session, the same credentials) — on
    // the first learn they belong to this viewer, so adopt the stamp.
    // Without this the stamp/viewer mismatch drops them on the next
    // load and the start page flashes "Loading reviews…" instead of
    // painting the kept rows on the first frame. A real login change
    // (previous viewer known) never adopts — the start page wipes the
    // kept data first via `clearAllKeptLists`.
    const firstLearn = m.viewer === null && login !== null;
    m.viewer = login;
    saveExcept(sectionOf("viewer"));
    if (firstLearn && m.reviews !== null && m.reviewsViewer === null) {
      // mem was just refreshed from storage above, so a direct write
      // cannot resurrect anything saveExcept dropped.
      m.reviewsViewer = login;
      writeStorage(m);
    }
  } catch {
    // Ignore.
  }
}

/** Reset the in-memory copy (tests only: forces a re-read from storage). */
export function __resetKeptForTests(): void {
  mem = null;
}

function ageWord(ms: number): string {
  // Same relative style as the start page's own ages ("2m ago", #45).
  if (ms < 60_000) return "just now";
  if (ms < 3600_000) return `${Math.floor(ms / 60_000)}m ago`;
  if (ms < 86400_000) return `${Math.floor(ms / 3600_000)}h ago`;
  if (ms < 86400_000 * 30) return `${Math.floor(ms / 86400_000)}d ago`;
  return "a while ago";
}

/**
 * Short plain status line for the kept lists ("Updated 3m ago ·
 * refreshing…"). Sentence case, no jargon. Null when there is nothing kept
 * to describe.
 */
export function keptStatusText(fetchedAt: number | null, refreshing: boolean, now = Date.now()): string | null {
  if (typeof fetchedAt !== "number" || !Number.isFinite(fetchedAt) || fetchedAt <= 0) return null;
  const age = ageWord(Math.max(0, now - fetchedAt));
  return refreshing ? `Updated ${age} · refreshing…` : `Updated ${age}`;
}
