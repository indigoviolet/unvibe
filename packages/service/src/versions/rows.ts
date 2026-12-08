/**
 * Versions-table reads (issue #454): `idMapping` lives only in the
 * `versions` table — the stored snapshot carries none. Loads join the
 * table rows back onto the snapshot, so in-memory snapshots (and every
 * reader) keep working unchanged.
 */
import type { Version } from "@unvibe/shared";
import type { DatabaseSync } from "../store/index.js";

interface VersionRow {
  n: number;
  head_sha: string;
  merge_base_sha: string;
  base_ref: string;
  fetched_at: number;
  id_mapping: string;
}

export function listVersions(db: DatabaseSync, reviewId: string): Version[] {
  let rows: VersionRow[];
  try {
    rows = db
      .prepare(
        "SELECT n, head_sha, merge_base_sha, base_ref, fetched_at, id_mapping FROM versions WHERE review_id = ? ORDER BY n",
      )
      .all(reviewId) as unknown as VersionRow[];
  } catch {
    return [];
  }
  const out: Version[] = [];
  for (const r of rows) {
    let idMapping: Record<string, string> = {};
    try {
      const parsed = JSON.parse(r.id_mapping) as unknown;
      if (parsed !== null && typeof parsed === "object") idMapping = parsed as Record<string, string>;
    } catch {
      idMapping = {};
    }
    out.push({
      n: r.n,
      headSha: r.head_sha,
      mergeBaseSha: r.merge_base_sha,
      baseRef: r.base_ref,
      fetchedAt: r.fetched_at,
      idMapping,
    });
  }
  return out;
}
