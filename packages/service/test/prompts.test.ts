import { describe, expect, it } from "vitest";
import { parseId, PROMPT_TEMPLATE_NAMES, tokenizeLinks } from "@unvibe/shared";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  loadTemplatesDirSync,
  parseTemplate,
  renderTemplate,
  resolvePromptsDir,
  TemplateLoadError,
  TemplateRenderError,
} from "../src/prompts/index.js";
import { accessPolicyText } from "../src/prompts/access.js";

const REPO_PROMPTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "prompts");

function tpl(body: string, variables: string[] = []): string {
  return `---\nrole: user\ntier: main\nvariables: [${variables.join(", ")}]\n---\n\n${body}`;
}

describe("parseTemplate front-matter validation", () => {
  it("parses a minimal template with no variables", () => {
    const t = parseTemplate("demo", tpl("Hello."));
    expect(t.name).toBe("demo");
    expect(t.role).toBe("user");
    expect(t.tier).toBe("main");
    expect(t.variables).toEqual([]);
    expect(t.body).toBe("Hello.");
  });

  it("rejects missing front matter", () => {
    expect(() => parseTemplate("x", "no fence here")).toThrow(TemplateLoadError);
  });

  it("rejects a bad tier, unknown keys and duplicate variables", () => {
    expect(() => parseTemplate("x", `---\nrole: user\ntier: huge\nvariables: []\n---\nbody`)).toThrow(
      /invalid tier/,
    );
    expect(() => parseTemplate("x", `---\nrole: user\ntier: main\nvariables: []\nmoel: x\n---\nbody`)).toThrow(
      /unknown front-matter key/,
    );
    expect(() => parseTemplate("x", tpl("hi", ["a", "a"]))).toThrow(/duplicate variable/);
  });

  it("rejects placeholders that are used but not declared", () => {
    expect(() => parseTemplate("x", tpl("See {{oops}}.", []))).toThrow(/not declared/);
  });

  it("rejects malformed placeholders", () => {
    expect(() => parseTemplate("x", tpl("See {{foo bar}}.", ["foo"]))).toThrow(/malformed placeholder/);
    expect(() => parseTemplate("x", tpl("See {{unclosed.", []))).toThrow(/malformed placeholder/);
  });

  it("supports block-list variables and dotted names", () => {
    const t = parseTemplate("x", `---\nrole: user\ntier: small\nvariables:\n  - anchor.quote\n  - card\n---\n\n{{anchor.quote}} {{card}}`);
    expect(t.variables).toEqual(["anchor.quote", "card"]);
    expect(t.usedVariables).toEqual(["anchor.quote", "card"]);
  });
});

describe("{{include:<name>}} expansion (issue #476)", () => {
  const includes = new Map([["writing", "## Shared\n\nShared guidance.\n"]]);

  it("expands a directive standing alone on its line", () => {
    const t = parseTemplate("x", tpl("Before.\n\n{{include:writing}}\n\nAfter."), includes);
    expect(t.body).toBe("Before.\n\n## Shared\n\nShared guidance.\n\nAfter.");
    expect(t.usedVariables).toEqual([]);
  });

  it("validates placeholders inside included text like the template's own", () => {
    const withVar = new Map([["frag", "Value: {{v}}"]]);
    const t = parseTemplate("x", tpl("{{include:frag}}", ["v"]), withVar);
    expect(t.usedVariables).toEqual(["v"]);
    expect(() => parseTemplate("x", tpl("{{include:frag}}", []), withVar)).toThrow(/not declared/);
  });

  it("fails loudly, naming the include, when it is missing", () => {
    expect(() => parseTemplate("x", tpl("{{include:nope}}"), includes)).toThrow(/missing include "nope"/);
    expect(() => parseTemplate("x", tpl("{{include:writing}}"))).toThrow(/missing include "writing"/);
    try {
      parseTemplate("x", tpl("{{include:nope}}"), includes);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(TemplateLoadError);
      expect((err as TemplateLoadError).issues[0].message).toContain("nope");
    }
  });

  it("refuses nested includes", () => {
    const nested = new Map([["outer", "Text.\n\n{{include:writing}}"]]);
    expect(() => parseTemplate("x", tpl("{{include:outer}}"), nested)).toThrow(/nested includes/);
  });

  it("loads includes/ from a prompts dir, and fails when the file is gone", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "unvibe-prompts-"));
    try {
      fs.mkdirSync(path.join(dir, "includes"));
      fs.writeFileSync(path.join(dir, "includes", "writing.md"), "Shared guidance.\n");
      fs.writeFileSync(path.join(dir, "demo.md"), tpl("A.\n\n{{include:writing}}\n\nB."));
      expect(loadTemplatesDirSync(dir).get("demo")?.body).toBe("A.\n\nShared guidance.\n\nB.");
      fs.rmSync(path.join(dir, "includes", "writing.md"));
      expect(() => loadTemplatesDirSync(dir)).toThrow(/missing include "writing"/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the repo instructions expand the shared writing guidance", () => {
    const lib = loadTemplatesDirSync(REPO_PROMPTS);
    const instructions = lib.get("instructions")?.body ?? "";
    expect(instructions).not.toContain("{{include:");
    expect(instructions).toContain("## Make it scan");
    expect(instructions).toContain("## How to write");
  });
});

describe("renderTemplate determinism", () => {
  const t = parseTemplate("x", tpl("Q: {{anchor.quote}}\nC: {{card}}\nQ again: {{anchor.quote}}", ["anchor.quote", "card"]));
  const values = { anchor: { quote: "fold?" }, card: "The problem" };

  it("renders twice to the same bytes", () => {
    expect(renderTemplate(t, values)).toBe(renderTemplate(t, values));
    expect(renderTemplate(t, values)).toBe("Q: fold?\nC: The problem\nQ again: fold?");
  });

  it("is independent of input object key order", () => {
    const shuffled = { card: "The problem", anchor: { quote: "fold?" } };
    const nestedShuffled = { anchor: { quote: "fold?" }, card: "The problem" };
    expect(renderTemplate(t, shuffled)).toBe(renderTemplate(t, values));
    expect(renderTemplate(t, nestedShuffled)).toBe(renderTemplate(t, values));
  });

  it("normalises CRLF in values and templates", () => {
    const crlf = parseTemplate("c", "---\nrole: user\ntier: main\nvariables: [v]\n---\r\na: {{v}}\r\nb: done\r\n");
    expect(renderTemplate(crlf, { v: "x\r\ny" })).toBe("a: x\ny\nb: done\n");
  });

  it("lists every missing variable and rejects non-strings; ignores extras", () => {
    expect(() => renderTemplate(t, {})).toThrow(TemplateRenderError);
    try {
      renderTemplate(t, {});
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(TemplateRenderError);
      expect((err as TemplateRenderError).missing).toHaveLength(2);
    }
    expect(() => renderTemplate(t, { anchor: { quote: 42 }, card: "x" })).toThrow(/must be a string/);
    expect(renderTemplate(t, { ...values, extra: "ignored" })).toBe(renderTemplate(t, values));
  });
});

describe("repo prompts/ directory", () => {
  it("loads all 17 PRD §13 templates with valid front matter", () => {
    const lib = loadTemplatesDirSync(REPO_PROMPTS);
    // Issue #160 adds two `{{access_policy}}` fragments (not §13 table
    // templates) that fill the instructions variant.
    expect([...lib.keys()].sort()).toEqual([...PROMPT_TEMPLATE_NAMES, "access-full", "access-lockdown"].sort());
    for (const name of [...PROMPT_TEMPLATE_NAMES, "access-full", "access-lockdown"]) {
      const t = lib.get(name);
      expect(t, name).toBeDefined();
      expect(t?.role.length).toBeGreaterThan(0);
      // Every used placeholder is declared (enforced by the loader).
      expect(t?.usedVariables.every((v) => t.variables.includes(v))).toBe(true);
    }
    expect(lib.get("access-full")?.variables).toEqual([]);
    expect(lib.get("access-lockdown")?.variables).toEqual([]);
  });

  it("reader prompts describe content, not how to read the guide (#175)", () => {
    const lib = loadTemplatesDirSync(REPO_PROMPTS);
    const reader = lib.get("reader")?.body ?? "";
    const instructions = lib.get("instructions")?.body ?? "";
    expect(reader).toContain("Open with the building blocks");
    expect(reader).not.toContain("need to read on");
    expect(instructions).toContain("Never address the reader about how to read the guide");
    expect(instructions).toContain('"TL;DR" framings');
  });

  it("every concrete diff: example in the prompts parses (#124)", () => {
    const lib = loadTemplatesDirSync(REPO_PROMPTS);
    const bodies = [...lib.values()].map((t) => t.body).join("\n");
    // Citation examples appear as [[diff:...]] tokens or D2 link: "diff:...".
    const fromTokens = tokenizeLinks(bodies)
      .map((t) => t.idText)
      .filter((id) => id.startsWith("diff:"));
    const fromLinks = [...bodies.matchAll(/link:\s*"(diff:[^"]+)"/g)].map((m) => m[1]);
    // Placeholders (<fileKey>, diff:...) are grammar templates, not examples.
    const concrete = [...fromTokens, ...fromLinks].filter((id) => !/[<>\u2026]/.test(id));
    expect(concrete.length).toBeGreaterThanOrEqual(4);
    expect(concrete).toContain("diff:conn:650-652");
    expect(concrete).toContain("diff:conn:651");
    for (const id of concrete) {
      expect(parseId(id), id).toMatchObject({ kind: "diff" });
    }
    // The malformed shapes the grammar warns against must not parse.
    const instructions = lib.get("instructions")?.body ?? "";
    for (const bad of ["diff:conn:h111", "diff:src/urllib3/connection.py"]) {
      expect(instructions).toContain(bad);
      expect(parseId(bad), bad).toBeNull();
    }
  });

  it("background blocks: encouraged where they fit, at most one per card (#408)", () => {
    const lib = loadTemplatesDirSync(REPO_PROMPTS);
    const instructions = lib.get("instructions")?.body ?? "";
    const reader = lib.get("reader")?.body ?? "";
    expect(instructions).toContain("Background blocks where they fit");
    expect(instructions).toContain("At most one per card");
    expect(instructions).not.toContain("most cards have none");
    expect(instructions).toContain("write it as normal text instead");
    expect(reader).toContain("a newcomer reads it");
    expect(reader).toContain("that part in one `::: background` block too");
  });

  it("teach-guide prompts: renamed card, Names, critic lens, tool preference (#212/#211/#405)", () => {
    const lib = loadTemplatesDirSync(REPO_PROMPTS);
    const instructions = lib.get("instructions")?.body ?? "";
    const reader = lib.get("reader")?.body ?? "";
    const critic = lib.get("critic")?.body ?? "";
    const accessFull = lib.get("access-full")?.body ?? "";
    const hunk = lib.get("hunk_pass")?.body ?? "";
    const ask = lib.get("ask")?.body ?? "";
    // Issue #405: Teach's text is the only guide prompt set — the old
    // regularizer wording is gone, replaced by the teaching brief.
    expect(instructions).toContain("Your first job is to teach");
    expect(instructions).toContain("## How to teach");
    expect(instructions).toContain("## How to write");
    expect(instructions).toContain("## Make it scan");
    expect(instructions).not.toContain("system's regularizer");
    expect(instructions).toContain("get_hunk");
    expect(instructions).toContain("never to re-derive the diff");
    expect(reader).toContain("Decisions and questions");
    expect(reader).not.toContain("Decisions and alternatives");
    expect(reader).toContain("Interfaces other code depends on");
    expect(reader).toContain("Known uncertainties");
    expect(reader).toContain("also stay in `open_questions`");
    expect(reader).toContain("**Names.**");
    expect(reader).toContain("Leave out private");
    expect(reader).toContain("unless the idea depends on them");
    expect(reader).toContain("follows its effects");
    expect(reader).toContain("what it costs the system");
    expect(reader).toContain("never to re-derive the diff");
    expect(critic).toContain("Overfitting");
    expect(critic).toContain("widened interface for one caller");
    expect(critic).toContain("uncertainty becomes a finding only with evidence of risk");
    expect(accessFull).toContain("read and cite the change itself through the");
    expect(accessFull).toContain("never re-derive the diff with `git diff`");
    expect(hunk).toContain('Judge "public API" by reach');
    expect(hunk).toContain("private");
    expect(ask).toContain("connect the local detail to it");
  });

  it("problem-only, always-one central card, Decisions order and second-way signal (#212/#217 follow-ups)", () => {
    const lib = loadTemplatesDirSync(REPO_PROMPTS);
    const instructions = lib.get("instructions")?.body ?? "";
    const reader = lib.get("reader")?.body ?? "";
    // Problem card states the problem only; no central idea in it, in
    // the reader prompt or in L0.
    expect(reader).not.toContain("problem and the central idea");
    expect(reader).not.toContain("carries the central idea");
    expect(reader).toContain("problem only: do not state the change's");
    expect(instructions).not.toContain("what idea the change is built around, which choices");
    // Always one central-idea (TL;DR) card right after the problem,
    // even with several plotlines; per-plotline cards follow it.
    expect(reader).toContain("**The central idea.** Always write one card");
    expect(reader).toContain("even when there are several plotlines");
    expect(reader).toContain("one card per plotline");
    // Decisions parts in owner order; "What it adds and removes" gone.
    expect(reader).not.toContain("What it adds and removes");
    const order = ["- **Decisions:**", "- **Invariants:**", "- **Known uncertainties:**", "- **Interfaces other code depends on:"].map((s) => reader.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // Second-way signal lives in Decisions, with no inventories.
    expect(reader).toContain("second way of doing something the system already does");
    expect(reader).toContain("No inventories");
  });

  it("brief citations copy the heading link, never the placeholder (#476, #482)", () => {
    const lib = loadTemplatesDirSync(REPO_PROMPTS);
    const brief = lib.get("brief")?.body ?? "";
    expect(brief).toContain("copying the exact link given for that PR in\nits heading");
    expect(brief).toContain("[acme/app#42](https://github.com/acme/app/pull/42)");
    expect(brief).toContain("never write the literal placeholder `owner/name`");
    expect(brief).not.toContain("[owner/name#N]");
    // Issue #482: one link form (the `## The set` heading link); the
    // separate `Cite as:` line is gone, and every PR mention — bold
    // lead-ins included — uses the Markdown link, never bare `#N`.
    expect(brief).not.toContain("Cite as:");
    expect(brief).toContain("Every PR mention uses that\nMarkdown link");
    expect(brief).toContain("`**[acme/app#42](https://github.com/acme/app/pull/42)**`");
    expect(brief).toContain("— never a bare `#42`");
  });

  it("brief shares the writing guidance, d2 and title rules (#476)", () => {
    const lib = loadTemplatesDirSync(REPO_PROMPTS);
    const brief = lib.get("brief")?.body ?? "";
    expect(brief).not.toContain("{{include:");
    expect(brief).toContain("## Make it scan");
    expect(brief).toContain("## How to write");
    expect(brief).toContain("a finished design document");
    expect(brief).toContain("fenced `d2` block");
    expect(brief).toContain("put no `link:` on any shape or connection");
    expect(brief).toContain('{"title": "Short plain title"}');
    expect(brief).toContain('never prefix\nit with "Design brief:"');
  });

  it("brief prompt carries the access policy for both modes (#476)", () => {
    const lib = loadTemplatesDirSync(REPO_PROMPTS);
    const brief = lib.get("brief");
    if (!brief) throw new Error("missing template brief");
    expect(brief.variables).toContain("access_policy");
    const values = { brief_title: "T", source_material: "M" };
    const lockdown = renderTemplate(brief, { ...values, access_policy: accessPolicyText(lib, "lockdown") });
    expect(lockdown).toContain(accessPolicyText(lib, "lockdown"));
    expect(lockdown).toContain("no shell, no `gh`, no network");
    const full = renderTemplate(brief, { ...values, access_policy: accessPolicyText(lib, "full") });
    expect(full).toContain(accessPolicyText(lib, "full"));
    expect(full).toContain("Never post, comment, approve, request changes, merge, close, label");
    expect(full).not.toContain("no shell, no `gh`, no network");
  });

  it("resolvePromptsDir finds the repo prompts from the service package", () => {
    const serviceDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    expect(resolvePromptsDir(serviceDir)).toBe(REPO_PROMPTS);
  });

  it("cards cite hunks, never commit positions (#267)", () => {
    const lib = loadTemplatesDirSync(REPO_PROMPTS);
    const instructions = lib.get("instructions")?.body ?? "";
    const reader = lib.get("reader")?.body ?? "";
    // Shared rule lives once in L0.
    expect(instructions).toContain('never a commit\n  by position ("commit 1", "commits 1–15")');
    expect(instructions).toContain("Name a commit by its subject");
    expect(instructions).toContain("only when the commit itself is the point");
    // Reader repeats a short line where the commit list is presented.
    expect(reader).toContain('never as "commit N" or');
    expect(reader).toContain('"commits N–M"');
  });

  it("ask turns are minimal: quote, item ID, offsets, question, changed hunks (#365)", () => {
    const lib = loadTemplatesDirSync(REPO_PROMPTS);
    const ask = lib.get("ask")!;
    const askTurn = lib.get("ask_turn")!;
    // Exact variable contracts. First turns carry the selection;
    // follow-ups carry only the follow-up context (own reply ID plus
    // thread ID, with a chip selection only when the reader made one).
    expect([...ask.variables].sort()).toEqual(["changed_hunks", "item_id", "message", "offsets", "quote", "thread"]);
    expect([...askTurn.variables].sort()).toEqual(["changed_hunks", "followup", "message"]);
    // No card, block, thread-transcript, change_list or glossary rides
    // along on either template anymore.
    for (const t of [ask, askTurn]) {
      for (const banned of ["anchor.quote", "anchor.block", "card", "change_list", "glossary"]) {
        expect(t.usedVariables, `${t.name} uses ${banned}`).not.toContain(banned);
      }
      if (t.name === "ask_turn") {
        expect(t.usedVariables).not.toContain("thread");
        expect(t.usedVariables).not.toContain("quote");
        expect(t.usedVariables).not.toContain("item_id");
        expect(t.usedVariables).not.toContain("offsets");
        expect(t.body).not.toContain("## Selected text");
      }
      // The model fetches the tree itself; citation rules stay.
      expect(t.body).toContain("get_item");
      expect(t.body).toContain("get_hunk");
      expect(t.body).toContain("get_code");
      expect(t.body).toContain("Every claim about the change gets a citation");
    }
    // Both render with the minimal variable set.
    expect(() =>
      renderTemplate(ask, {
        quote: "q",
        item_id: "card:problem#b1",
        offsets: "3–7",
        thread: "(none)",
        changed_hunks: "(no changes)",
        message: "Explain this.",
      }),
    ).not.toThrow();
    expect(() =>
      renderTemplate(askTurn, {
        followup: "This is turn [[ann:ann_x#r2]] in thread [[ann:ann_x]].",
        changed_hunks: "(no changes)",
        message: "Why?",
      }),
    ).not.toThrow();
    expect(() =>
      renderTemplate(askTurn, {
        followup: "New selection in reply [[ann:ann_x#r1]]:\n\n> chip\n\nItem: ann:ann_x#r1",
        changed_hunks: "h:conn:deadbeef",
        message: "Why?",
      }),
    ).not.toThrow();
  });
});
