/**
 * DATA_FORMAT bump for batch B (issue #454): the stored shape changes
 * (files out of the snapshot, summary columns, job blobs, idMapping in
 * the versions table, sharedctx_cursors review_id, five tables dropped),
 * so old data needs a reset. A v12-stamped DB reports mismatch and the
 * doctor warns; the current format is pinned here.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DATA_FORMAT } from "@unvibe/shared";
import {
  checkDataFormat,
  dataFormatDoctorCheck,
  stampDataFormat,
} from "../src/data-format.js";
import { migrate, openDatabase } from "../src/store/index.js";

describe("DATA_FORMAT bump (#454)", () => {
  it("pins the batch B format", () => {
    expect(DATA_FORMAT).toBe(13);
  });

  it("a v12 DB reports mismatch and the doctor warns", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-df454-"));
    const db = openDatabase(path.join(dir, "unvibe.db"));
    migrate(db);
    db.exec("PRAGMA user_version = 12");
    db.close();
    const s = checkDataFormat(dir);
    expect(s.state).toBe("mismatch");
    expect(s.expected).toBe(DATA_FORMAT);
    expect(s.stored).toBe(12);
    expect(s.hasData).toBe(true);
    const line = dataFormatDoctorCheck(s);
    expect(line.status).toBe("warn");
    expect(line.detail).toContain("unvibe reset-data");
  });

  it("a fresh batch B DB stamps and matches", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-df454-"));
    const db = openDatabase(path.join(dir, "unvibe.db"));
    migrate(db);
    stampDataFormat(db);
    db.close();
    expect(checkDataFormat(dir).state).toBe("match");
  });
});
