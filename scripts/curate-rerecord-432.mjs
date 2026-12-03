/*global console process */
// Curate a #432 live re-record capture into `fixtures/urllib3-5020/`.
// Usage: node scripts/curate-rerecord-432.mjs <captureDir> <reportJson> <questionsJson>
//
// Reads the harness report (plan + fired[] statuses) + capture index.jsonl,
// copies each capture to its fixture recording name, and rebuilds
// manifest.json: entries for every recorded slot are replaced, everything
// the run did NOT record is kept byte-identical (the scratch-app reader,
// the #417 hunk recordings, the #430 shape-repair recordings, the #413
// hand-made explain-pass). explain-pass cannot be captured on the demo at
// all (POST /explain refuses a single-version review), so it always stays.
// Stamps recordedWith (pi / muse-spark-1.3-contributor) and the prompt hash.
// Dry run first; refuses on any count mismatch instead of guessing.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIX = path.join(ROOT, "fixtures", "urllib3-5020");
const REC = path.join(FIX, "recordings");

const [captureDir, reportPath, questionsPath] = process.argv.slice(2);
if (!captureDir || !reportPath || !questionsPath) {
  console.error("usage: node scripts/curate-rerecord-432.mjs <captureDir> <reportJson> <questionsJson>");
  process.exit(2);
}
const old = JSON.parse(fs.readFileSync(path.join(FIX, "manifest.json"), "utf8"));
const oldByKindKey = new Map(old.recordings.map((e) => [`${e.kind}:${e.key ?? ""}`, e]));
const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
JSON.parse(fs.readFileSync(questionsPath, "utf8")); // validated, plan comes from the report
const plan = report.plan;
if (!plan || !Array.isArray(plan.slowerExpected)) {
  console.error("curate: refusing: report has no plan (need a #432 live-record-demo report)");
  process.exit(2);
}
const index = fs.readFileSync(path.join(captureDir, "index.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

const byKind = {};
for (const e of index) (byKind[e.kind] ??= []).push(e);

const fail = (m) => { console.error(`curate: refusing: ${m}`); process.exit(2); };

const KNOWN = new Set(["reader", "critic", "hunk", "go-deeper", "concept-page", "examples", "diagram", "explain", "ask", "persona", "slower"]);
for (const k of Object.keys(byKind)) {
  if (!KNOWN.has(k)) fail(`unknown capture kind ${k} (no manifest slot; investigate before curating)`);
}

const firedStatus = (entry) => (report.fired ?? []).find((f) => f.entry === entry)?.status ?? "(missing)";

// Keyed kinds: marker key → capture file. One fired job normally means
// one capture — but a repaired action fires its repair turn under the same
// marker (#417), so two captures for one key is a repair, not an error:
// last wins (the repair supersedes the first reply) and is logged.
// Zero captures (never recorded) or three-plus (real duplication) refuse.
const keyed = (kind, key) => {
  const hits = (byKind[kind] ?? []).filter((e) => e.key === key);
  if (hits.length === 1) return { hit: hits[0], repair: null };
  if (hits.length === 2) return { hit: hits[hits.length - 1], repair: hits[0] };
  fail(`${kind} key ${key === null ? "(kind-only)" : key}: ${hits.length} captures`);
};

const out = {}; // fixture filename → capture source path
const take = (kind, key, dest) => {
  const { hit, repair } = keyed(kind, key);
  out[dest] = path.join(captureDir, hit.file);
  console.log(`  take ${kind}:${key === null ? "(kind-only)" : key} → ${dest} (${repair ? `repair overwrite, seq ${repair.seq} → ${hit.seq}` : "1 capture"})`);
};

// Kind-only kinds: fire order, skipping reused/deduplicated. A single
// entry with two captures is the same repair shape as above: last wins.
const ordered = (kind, entries, destFn) => {
  const caps = byKind[kind] ?? [];
  const files = caps.map((e) => e.file);
  const want = entries.filter((en) => !["reused", "deduplicated"].includes(firedStatus(en.entry)));
  if (files.length < want.length) fail(`${kind}: ${files.length} captures for ${want.length} live entries`);
  if (files.length > want.length) {
    if (!(want.length === 1 && files.length === 2)) {
      fail(`${kind}: ${files.length} captures exceed ${want.length} live entries (unexpected extra turn?)`);
    }
    const dest = destFn(want[0]);
    out[dest] = path.join(captureDir, files[files.length - 1]);
    console.log(`  take ${kind} (kind-only) → ${dest} (repair overwrite, seq ${caps[0].seq} → ${caps[caps.length - 1].seq})`);
    return;
  }
  want.forEach((en, i) => {
    const dest = destFn(en);
    out[dest] = path.join(captureDir, files[i]);
    console.log(`  take ${kind}:${en.key ?? en.cardId ?? "(kind-only)"} → ${dest} (fire order)`);
  });
};

// --- reader / critic (single kind-only entries) ---
take("reader", null, "reader.md");
take("critic", null, "critic.md");

// Demo diff hunk keys (listed here; the takes run last so a coverage gap
// never hides the rest of the mapping).
const HUNKS = ["conn:0", "conn:1", "tconn:0", "tconn:1", "tconn:2", "tsock:0", "tsock:1", "log:0"];

// --- go-deeper (pending-card ids minus g-, from the resolved plan) ---
for (const cardId of plan.pendingIds) {
  const key = cardId.replace(/^g-/, "").toLowerCase();
  take("go-deeper", key, `go-deeper-${key}.md`);
}

// --- concept pages (live glossary slugs, lowercased marker keys) ---
const slugFile = (s) => s.toLowerCase().replace(/^_+|-+$/g, "").replace(/[_\s]+/g, "-").replace(/[^a-z0-9-]+/g, "");
for (const slug of plan.slugs) take("concept-page", slug.toLowerCase(), `concept-${slugFile(slug)}.md`);

// --- examples (card ids) ---
for (const cardId of plan.examples) take("examples", cardId, `examples-${cardId}.md`);

// --- persona (card:persona keys) ---
for (const p of plan.persona) take("persona", `${p.card}:${p.personaId}`, `persona-${p.card}-${p.personaId}.md`);

// --- slower (press ordinals from the resolved plan) ---
const slowerFile = (key) => {
  const parts = key.split(":");
  if (parts[0] === "persona") return `slower-persona-${parts[1]}-${parts[2]}.md`;
  if (parts[1] === "terms") return `slower-${parts[0]}-terms${parts[2]}.md`;
  return `slower-${parts[0]}-press${parts[1]}.md`;
};
// Fixture finding cards follow the critic's own cardIds (f1-*/f2-*),
// not the live review's fallback ids (f-critic-N): terms presses on
// live-only finding cards have no fixture card to replay on, so they
// are skipped (logged) instead of curated.
const criticText = fs.readFileSync(path.join(captureDir, keyed("critic", null).hit.file), "utf8");
const criticJson = criticText.match(/```json\s*([\s\S]*?)\s*```\s*$/);
const fixtureFindingCards = new Set(
  ((criticJson && JSON.parse(criticJson[1]).findings) ?? []).flatMap((f) => f.cardIds ?? []),
);
const keepSlower = (key) => {
  const [card] = key.split(":");
  if (!key.includes(":terms:") || !plan.findingIds.includes(card)) return true;
  if (fixtureFindingCards.has(card)) return true;
  console.log(`  skip slower:${key} → card ${card} has no fixture id (live-only finding card)`);
  return false;
};
const keptSlowerKeys = [];
const skippedSlowerKeys = [];
for (const key of plan.slowerExpected) (keepSlower(key) ? keptSlowerKeys : skippedSlowerKeys).push(key);
for (const key of keptSlowerKeys) take("slower", key, slowerFile(key));
// Every slower capture must belong to a kept entry (dupes are repairs)
// or a logged skip — anything else is an unexpected extra turn.
const keptSlowerSet = new Set(keptSlowerKeys);
const skippedSlowerSet = new Set(skippedSlowerKeys);
const orphanSlower = (byKind.slower ?? []).map((e) => e.key).filter((k) => !keptSlowerSet.has(k) && !skippedSlowerSet.has(k));
if (orphanSlower.length > 0) fail(`slower: captures with no kept entry: ${JSON.stringify(orphanSlower)}`);

// --- diagram (kind-only, fire order) ---
ordered("diagram", plan.diagram.map((cardId) => ({ entry: `diagram:${cardId}`, cardId })), (en) => `diagram-${en.cardId}.md`);

// --- explain / ask (kind-only, fire order; patterns decide at runtime) ---
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
ordered("explain", plan.explain.map((e) => ({ entry: `explain:${e.key}`, ...e })), (en) => `explain-${en.key}.md`);
ordered("ask", plan.explainAsk.map((a) => ({ entry: `ask:${a.key}`, ...a })), (en) => `ask-${en.key}.md`);

// --- hunks last: keys the run never fanned out (tconn:0, tconn:1, log:0)
// KEEP their existing manifest entries + files instead of refusing — the
// demo keeps 5 fresh summaries and 3 carried-over ones. Unknown hunk keys
// still refuse. The scratch-* hunk recordings are kept, never recorded.
const keptHunks = new Map(); // key → existing manifest entry
for (const key of HUNKS) {
  const [short, n] = key.split(":");
  const hits = (byKind.hunk ?? []).filter((e) => e.key === key);
  if (hits.length === 0) {
    const existing = oldByKindKey.get(`hunk:${key}`);
    if (!existing) fail(`hunk key ${key}: no capture and no existing manifest entry`);
    if (!fs.existsSync(path.join(REC, existing.file))) fail(`hunk key ${key}: existing ${existing.file} missing from recordings/`);
    keptHunks.set(key, existing);
    console.log(`  keep hunk:${key} → ${existing.file} (not recorded this run)`);
    continue;
  }
  take("hunk", key, `hunk-${short}-${n}.md`);
}
const extraHunks = (byKind.hunk ?? []).map((e) => e.key).filter((k) => !HUNKS.includes(k) && !(k ?? "").startsWith("scratch-"));
if (extraHunks.length > 0) fail(`hunk: captures for unknown keys: ${JSON.stringify(extraHunks)}`);

// --- manifest: keep what the run did not record, replace every demo slot ---
const keepEntry = (e) =>
  (e.kind === "reader" && e.key !== undefined) || // scratch-app + shape-repair readers (#417, #430)
  (e.kind === "hunk" && (e.key ?? "").startsWith("scratch-")) || // scratch hunk summaries (#417)
  e.kind === "explain-pass"; // hand-made for scratch repos (#413); uncapturable on the demo
const kept = old.recordings.filter(keepEntry);
for (const e of kept) {
  if (!fs.existsSync(path.join(REC, e.file))) fail(`kept entry ${e.kind}:${e.key ?? ""} missing recordings/${e.file}`);
}

// The kind-only fallback (`entries.find(e => e.kind === kind)` in
// replay-match.ts) resolves to the FIRST entry of that kind, so the
// keyless demo reader/critic must stay first: a kept keyed reader
// (scratch-app, #417) ahead of them would hijack every demo reader
// prompt via the kind-only marker. Journey-only entries follow.
const manifest = { recordings: [] };
const push = (entry) => manifest.recordings.push(entry);
push({ kind: "reader", file: "reader.md" });
push({ kind: "critic", file: "critic.md" });
for (const e of kept) push(e);
for (const slug of plan.slugs) push({ kind: "concept-page", key: slug.toLowerCase(), file: `concept-${slugFile(slug)}.md` });
for (const key of HUNKS) {
  if (keptHunks.has(key)) {
    push(keptHunks.get(key));
    continue;
  }
  const [short, n] = key.split(":");
  push({ kind: "hunk", key, file: `hunk-${short}-${n}.md` });
}
for (const cardId of plan.pendingIds) {
  const key = cardId.replace(/^g-/, "").toLowerCase();
  push({ kind: "go-deeper", key, file: `go-deeper-${key}.md` });
}
for (const cardId of plan.examples) push({ kind: "examples", key: cardId, file: `examples-${cardId}.md` });
for (const cardId of plan.diagram) push({ kind: "diagram", key: cardId, file: `diagram-${cardId}.md` });
for (const p of plan.persona) push({ kind: "persona", key: `${p.card}:${p.personaId}`, file: `persona-${p.card}-${p.personaId}.md` });
for (const key of keptSlowerKeys) push({ kind: "slower", key, file: slowerFile(key) });
for (const e of plan.explain) {
  if (["reused", "deduplicated"].includes(firedStatus(`explain:${e.key}`))) continue;
  push({ kind: "explain", key: e.key, pattern: esc(e.quote.slice(0, 48)), file: `explain-${e.key}.md` });
}
const askPat = (a) => [a.quote, a.message].map((s) => esc(String(s).slice(0, 40))).join("|");
for (const a of plan.explainAsk) {
  if (["reused", "deduplicated"].includes(firedStatus(`ask:${a.key}`))) continue;
  push({ kind: "ask", key: a.key, pattern: askPat(a), file: `ask-${a.key}.md` });
}

// Sanity: no kept file collides with a new recording, and every kept file
// that is NOT in the new manifest's file set... kept files are in it by
// construction. New files must not shadow kept ones.
const keptFiles = new Set(kept.map((e) => e.file));
for (const dest of Object.keys(out)) {
  if (keptFiles.has(dest)) fail(`new recording ${dest} would shadow a kept journey-only recording`);
}

console.log(`curate: ${Object.keys(out).length} recordings, ${manifest.recordings.length} manifest entries (${kept.length} kept)`);
console.log(`curate: kept: ${kept.map((e) => `${e.kind}:${e.key ?? ""}`).join(", ")}`);
console.log(`curate: DRY RUN (no writes). Pass --write to copy files and rewrite manifest.json.`);
if (process.argv.includes("--write")) {
  for (const [dest, src] of Object.entries(out)) {
    fs.copyFileSync(src, path.join(REC, dest));
    console.log(`  wrote recordings/${dest}`);
  }
  const { createHash } = await import("node:crypto");
  const PROMPTS = path.join(ROOT, "prompts");
  const files = [];
  const collect = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name.startsWith(".")) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) collect(full);
      else if (e.isFile()) files.push(full);
    }
  };
  collect(PROMPTS);
  files.sort();
  const hash = createHash("sha256");
  for (const full of files) {
    hash.update(path.relative(PROMPTS, full));
    hash.update("\0");
    hash.update(fs.readFileSync(full));
    hash.update("\0");
  }
  const doc = {
    recordedWith: { provider: report.provider ?? "pi", model: report.model ?? "muse-spark-1.3-contributor" },
    promptHash: `sha256:${hash.digest("hex")}`,
    recordings: manifest.recordings,
  };
  fs.writeFileSync(path.join(FIX, "manifest.json"), `${JSON.stringify(doc, null, 2)}\n`);
  console.log(`  wrote manifest.json (${manifest.recordings.length} entries, promptHash ${doc.promptHash.slice(0, 19)}…})`);
  // Orphans: recordings no entry references anymore (replaced demo files
  // under new names). Guarded: never delete a referenced file.
  const referenced = new Set(manifest.recordings.map((e) => e.file));
  for (const f of fs.readdirSync(REC)) {
    if (f === ".gitkeep") continue;
    if (!referenced.has(f) && !keptFiles.has(f)) {
      fs.rmSync(path.join(REC, f));
      console.log(`  removed orphan recordings/${f}`);
    }
  }
}
