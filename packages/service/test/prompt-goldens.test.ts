/**
 * Golden files for every template rendered against the fixed fixture
 * snapshot. Re-render with UPDATE_GOLDENS=1 after intentional changes:
 * review the diff before committing.
 */
import { describe, expect, it } from "vitest";
import { PROMPT_TEMPLATE_NAMES } from "@unvibe/shared";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildConceptsSection,
  buildDiffSection,
  buildGuideSection,
  buildHunkSummaries,
  buildL1bPinned,
  buildSourceBlurb,
  formatHunk,
} from "../src/context/index.js";
import {
  loadTemplatesDirSync,
  renderTemplate,
  type RenderValues,
} from "../src/prompts/index.js";
import { accessPolicyText } from "../src/prompts/access.js";
import { fixtureSnapshot } from "./fixtures.js";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_PROMPTS = path.resolve(TEST_DIR, "..", "..", "..", "prompts");
const GOLDENS = path.join(TEST_DIR, "goldens");

function goldenValues(): Record<string, RenderValues> {
  const snap = fixtureSnapshot();
  const source = buildSourceBlurb(snap);
  const diff = buildDiffSection(snap).text;
  const pinned = buildL1bPinned(snap.pinnedCode);
  const guide = buildGuideSection(snap);
  const concepts = buildConceptsSection(snap);
  const hunkSummaries = buildHunkSummaries(snap);
  const firstHunk = snap.files[0].hunks[0];
  const card = `### ${snap.cards[0].title} [[card:${snap.cards[0].id}]]\n\n${snap.cards[0].markdown}\n`;
  const glossary = "## Glossary\n\nUse these exact terms for the things they name: call each thing by this exact term everywhere, never a synonym, abbreviation or paraphrase.\n\n- `HTTPHeaderDict` — Headers view.\n";
  return {
    instructions: {},
    reader: { source, diff_inline: diff, repo_path: "/tmp/unvibe-wt/branch", reviewed_context: "(No prior-review baseline: explain the whole change; write no Changes-since-X section.)", related_prs: "" },
    base_pack: { source, diff_inline: diff, pinned_code: pinned, guide, concepts, hunk_summaries: hunkSummaries },
    critic: {},
    hunk_pass: {
      hunk: formatHunk(firstHunk),
      path: snap.files[0].path,
      plotline: "Unfold folded values — normalize folded values before the headers are read",
      glossary,
    },
    plotline_assign: {
      plotlines: "- retry-logic: Retry failed uploads — retries with backoff",
      hunks: "- h:conn:h111 src/conn.py: Adds a fast path that skips values without CRLF.",
      commits: "- `aaa1114` Unfold obsolete folded header values — hunks: h:conn:h111, h:conn:h222",
    },
    concept_page: {
      concept: "obs-fold — Obsolete line folding: a header value continued on the next line.",
      mentions: "- problem card [[card:c-problem]]\n- diff [[diff:conn:650-651]]",
      glossary,
    },
    ask: {
      quote: "obsolete line folding",
      item_id: "card:c-problem#pb1",
      offsets: "12–18",
      thread: "(none)",
      changed_hunks: "(no changes)",
      message: "Does Requests see the raw value?",
    },
    ask_turn: {
      followup: "New selection in reply [[ann:ann_x1#r1]]:\n\n> obsolete line folding\n\nItem: ann:ann_x1#r1\nSelection offsets: (no offsets recorded)\n\nAnswer as turn [[ann:ann_x1#r2]] in thread [[ann:ann_x1]].",
      changed_hunks: "h:conn:h111",
      message: "What about ordering?",
    },
    slower: { card, terms: "", guide: "" },
    examples: { card },
    diagram: { card },
    go_deeper: { direction: "Data flow: from the socket to HTTPHeaderDict — follows a folded header to both views.", glossary },
    explain_pass: {
      x_hunks: "### [[h:conn:h111]] reflowed: +1 −1",
      x_context:
        "## Baseline\n\nB is v1 · aaa1111 · 3 Nov; head is v2 · bbb2222 · 4 Nov. Explain only the 1 changed + 0 new hunks since X.",
    },
    consolidate: {
      contributions: '- c1 [fact] "Requests reads the original message" [[diff:tsock:139-146]]\n- c2 [fact] duplicate',
    },
    persona_card: {
      card: `### The central change [[card:c-central]]\n\nFolds that end in a bare LF are not unfolded.`,
      card_instruction: "Respond to the card: check its claims against the code.",
    },
  };
}

describe("template goldens", () => {
  const lib = loadTemplatesDirSync(REPO_PROMPTS);
  const values = goldenValues();
  // Issue #160: the instructions golden renders the lock-down variant —
  // the golden file itself is unchanged, proving the default is
  // byte-for-byte the pre-#160 wording.
  values["instructions"] = { access_policy: accessPolicyText(lib, "lockdown") };
  const update = process.env.UPDATE_GOLDENS === "1";

  // Issue #475: the brief template carries no golden file — its prose is
  // intentionally free, so only the section contract is pinned (below).
  for (const name of PROMPT_TEMPLATE_NAMES.filter((n) => n !== "brief")) {
    it(`${name} renders the golden bytes`, () => {
      const t = lib.get(name);
      if (!t) throw new Error(`missing template ${name}`);
      const rendered = renderTemplate(t, values[name]);
      const file = path.join(GOLDENS, `${name}.md`);
      if (update) {
        fs.mkdirSync(GOLDENS, { recursive: true });
        fs.writeFileSync(file, rendered);
      }
      expect(rendered, `${name}: run UPDATE_GOLDENS=1 to refresh, then review the diff`).toBe(
        fs.readFileSync(file, "utf8"),
      );
    });
  }

  it("brief defines the five section headings", () => {
    const lib = loadTemplatesDirSync(REPO_PROMPTS);
    const t = lib.get("brief");
    if (!t) throw new Error("missing template brief");
    for (const heading of [
      "The problem",
      "The proposed solution",
      "Decisions made along the way",
      "User-facing consequences",
      "The arc of the PRs",
    ]) {
      expect(t.body).toContain(`## ${heading}`);
    }
  });
});
