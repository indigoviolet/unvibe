/**
 * Guide Focus (issue #468): the Focus section rides the guide session
 * system prompt (and the hunk turn prompt, which has no system prompt)
 * for every guide stage — reader, critic/findings, hunk pass, go
 * deeper, slower, ask and explain. An empty Focus leaves every prompt
 * byte-identical (the same output main-rc produces); a set Focus
 * appends one section below the hard rules with no tone disclaimer.
 */
import { describe, expect, it } from "vitest";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadTemplatesDirSync, renderTemplate } from "../src/prompts/index.js";
import {
  GUIDE_FORK_STYLE_TEMPLATES,
  GUIDE_STYLE_TEMPLATES,
  withGuideFocus,
  withGuideStyleForReview,
  withGuideWritingStyle,
} from "../src/prompts/personas.js";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_PROMPTS = path.resolve(TEST_DIR, "..", "..", "..", "prompts");

const FOCUS = "Concurrency and thread safety: shared state, locks, ordering";

function stageTemplates(): { template: string; prompt: string }[] {
  const lib = loadTemplatesDirSync(REPO_PROMPTS);
  const names = new Set([...GUIDE_STYLE_TEMPLATES, ...GUIDE_FORK_STYLE_TEMPLATES]);
  return [...names].map((template) => {
    const tpl = lib.get(template);
    if (!tpl) throw new Error(`missing base template ${template}`);
    const vars: Record<string, string> = {};
    for (const v of tpl.variables) vars[v] = `{{${v}}}`;
    return { template, prompt: renderTemplate(tpl, vars) };
  });
}

describe("withGuideFocus", () => {
  it("returns the prompt unchanged for an empty focus", () => {
    expect(withGuideFocus("base instructions", "")).toBe("base instructions");
    expect(withGuideFocus("base instructions", "   ")).toBe("base instructions");
  });

  it("appends the Focus section below the hard rules", () => {
    const out = withGuideFocus("base instructions", FOCUS);
    expect(out).toBe(`base instructions\n\n# Focus — what this review prioritises\n\n${FOCUS}`);
  });

  it("leaves every guide stage prompt byte-identical when Focus is empty", () => {
    for (const { template, prompt } of stageTemplates()) {
      // The writing-style path (unchanged behaviour) plus Focus, on both
      // the built-in and fork placements.
      for (const forkGuide of [false, true]) {
        const styled = withGuideStyleForReview(template, prompt, "", forkGuide);
        expect(styled).toBe(prompt);
        expect(withGuideFocus(styled, "")).toBe(prompt);
        expect(withGuideFocus(styled, "  \n ")).toBe(prompt);
      }
    }
  });

  it("carries style and Focus together without touching the template body", () => {
    for (const { template, prompt } of stageTemplates()) {
      // Fork-guide placement covers every listed stage template.
      const styled = withGuideStyleForReview(template, prompt, "Short sentences.", true);
      expect(styled).toContain("# Writing style");
      const out = withGuideFocus(styled, FOCUS);
      expect(out).toContain(`# Focus — what this review prioritises\n\n${FOCUS}`);
      // Style first, template body verbatim, Focus last.
      expect(out.indexOf("# Writing style")).toBeLessThan(out.indexOf(prompt));
      expect(out.endsWith(`# Focus — what this review prioritises\n\n${FOCUS}`)).toBe(true);
    }
  });

  it("writing style alone stays byte-identical when the lens is empty", () => {
    expect(withGuideWritingStyle("prompt", "")).toBe("prompt");
  });
});
