/**
 * Database schema (issue #137: collapsed, no backward compatibility;
 * issue #142: dead tables removed).
 *
 * A single migration creates every table at its current shape (what the
 * 001–005 series produced, with 005's `repos.managed` column defined
 * inline instead of altered in). Fresh databases record version 5 in
 * `schema_migrations` — the number the series ended at, so
 * `currentVersion` keeps meaning "current" and databases already at 5
 * are left alone. There is intentionally no upgrade path for older
 * databases: stored data can be reset, so a stale data directory is
 * deleted, never migrated.
 *
 * A review is one JSON snapshot (`review_snapshots`, without `files`) +
 * one summary row (`reviews` columns, derived on every write, read by the
 * list without parsing) + per-version diffs (`review_version_files`);
 * heavy job payloads live in `job_blobs`, written once per turn. Nested
 * shapes (annotations, cards, blocks, anchors, messages, items, payloads)
 * live inside the snapshot JSON; owners parse them with the shared types.
 */
import type { DatabaseSync } from "node:sqlite";
import { JOB_BLOBS_DDL } from "../jobs/store.js";

export interface Migration {
  version: number;
  name: string;
  up: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 5,
    name: "001-schema",
    up: `
      CREATE TABLE IF NOT EXISTS repos (
        id TEXT PRIMARY KEY,
        owner TEXT NOT NULL,
        name TEXT NOT NULL,
        local_path TEXT NOT NULL,
        last_opened INTEGER NOT NULL DEFAULT 0,
        managed INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS reviews (
        id TEXT PRIMARY KEY,
        repo_id TEXT NOT NULL REFERENCES repos(id),
        branch TEXT NOT NULL,
        pr_number INTEGER,
        current_version INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        data JSON NOT NULL DEFAULT '{}',
        -- Issue #454: summary columns, derived from the snapshot on
        -- every write. The list and other readers use these, never the
        -- snapshot JSON.
        kind TEXT NOT NULL DEFAULT 'change',
        title TEXT NOT NULL DEFAULT '',
        last_opened INTEGER NOT NULL DEFAULT 0,
        ingest_status TEXT NOT NULL DEFAULT 'ready',
        ingest_step TEXT,
        ingest_error TEXT,
        stale INTEGER NOT NULL DEFAULT 0,
        total_hunks INTEGER NOT NULL DEFAULT 0,
        reviewed_hunks INTEGER NOT NULL DEFAULT 0,
        pending_comments INTEGER NOT NULL DEFAULT 0,
        guide_ready INTEGER NOT NULL DEFAULT 0,
        pipeline_error TEXT,
        has_cards INTEGER NOT NULL DEFAULT 0,
        pr_state TEXT,
        pr_review_decision TEXT,
        -- Issue #468: which Guide persona wrote the review ('guide'
        -- for the default review). The start page shows an alternate
        -- review's emoji and nothing for the default review.
        guide_persona_id TEXT NOT NULL DEFAULT 'guide',
        web_page_key TEXT,
        web_host TEXT,
        web_questions INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS versions (
        review_id TEXT NOT NULL REFERENCES reviews(id),
        n INTEGER NOT NULL,
        head_sha TEXT NOT NULL,
        merge_base_sha TEXT NOT NULL,
        base_ref TEXT NOT NULL,
        fetched_at INTEGER NOT NULL,
        id_mapping JSON NOT NULL DEFAULT '{}',
        PRIMARY KEY (review_id, n)
      );
      -- Issue #454: the files/hunks/pages/contributions/log_entries
      -- scaffold tables were never read or written (only DELETE loops
      -- referenced them), so they are gone.
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY,
        review_id TEXT REFERENCES reviews(id),
        kind TEXT NOT NULL,
        model TEXT NOT NULL DEFAULT '',
        priority INTEGER NOT NULL DEFAULT 0,
        state TEXT NOT NULL DEFAULT 'queued',
        session_id TEXT,
        data JSON NOT NULL DEFAULT '{}'
      );
      -- Issue #454: heavy job payloads (prompt snapshots, turn records,
      -- reply snapshots) live here, written once per turn. The per-tick
      -- jobs.data row carries only the small fields. Never deleted:
      -- the Debug jobs history survives restarts (batch A contract).
      ${JOB_BLOBS_DDL};
      -- Durable ReviewStore snapshots (M1 service): one row per review holding
      -- the full ReviewSnapshot JSON plus its monotonic rev. The row is the
      -- source of truth across restarts; WS patches carry baseRev/headRev.
      -- Deliberately no REFERENCES clause: ReviewStore is standalone (other
      -- agents call putSnapshot without touching the reviews table), so the
      -- id link is by convention, not by foreign key.
      CREATE TABLE IF NOT EXISTS review_snapshots (
        review_id TEXT PRIMARY KEY,
        rev INTEGER NOT NULL,
        snapshot JSON NOT NULL,
        updated_at INTEGER NOT NULL
      );
      -- Per-version diff files (M5): older versions stay viewable via
      -- GET /api/reviews/:id?version=n. One row per (review, version)
      -- holding the ReviewFile[] JSON for that version's diff. The live
      -- snapshot keeps the current version's files; this table keeps every
      -- version ever fetched.
      CREATE TABLE IF NOT EXISTS review_version_files (
        review_id TEXT NOT NULL,
        n INTEGER NOT NULL,
        files_json JSON NOT NULL DEFAULT '[]',
        PRIMARY KEY (review_id, n)
      );
      -- Submit in-flight leases (hardening): one row per review while a
      -- GitHub review POST is in flight. A crash between the POST and the
      -- local posted-mark would otherwise double-post on retry; the next
      -- submit reconciles the lease against GitHub before posting again.
      -- Payload JSON: { commitId, body, comments: [{threadId,path,line,body}] }.
      CREATE TABLE IF NOT EXISTS submit_leases (
        review_id TEXT PRIMARY KEY,
        started_at INTEGER NOT NULL,
        commit_id TEXT NOT NULL,
        payload JSON NOT NULL DEFAULT '{}'
      );
    `,
  },
];

export function currentVersion(db: DatabaseSync): number {
  db.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL)",
  );
  const row = db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as {
    v: number | null;
  };
  return row.v ?? 0;
}

/** Apply pending migrations in order. Returns the versions applied. */
export function migrate(db: DatabaseSync): number[] {
  const at = currentVersion(db);
  const applied: number[] = [];
  for (const m of MIGRATIONS) {
    if (m.version <= at) continue;
    db.exec(m.up);
    db.prepare("INSERT INTO schema_migrations (version, name) VALUES (?, ?)").run(
      m.version,
      m.name,
    );
    applied.push(m.version);
  }
  return applied;
}
