import { describe, expect, it } from "vitest";
import {
  trailingDegradedReason,
  trailingRepairPrompt,
  trailingShapeHint,
} from "../src/content/trailing-shapes.js";

describe("trailing shapes (#433)", () => {
  it("names an object shape per template, never an array", () => {
    for (const template of [
      "examples",
      "slower",
      "diagram",
      "go_deeper",
      "concept_page",
      "ask",
      "ask_turn",
      "persona_card",
      "unknown-template",
    ]) {
      const hint = trailingShapeHint(template);
      expect(hint.startsWith("{")).toBe(true);
      expect(hint).not.toContain("[");
    }
  });

  it("names the meaningful keys per template", () => {
    expect(trailingShapeHint("slower")).toContain('"slower"');
    expect(trailingShapeHint("go_deeper")).toContain('"title"');
    expect(trailingShapeHint("concept_page")).toContain('"title"');
    expect(trailingShapeHint("ask")).toContain('"anchor"');
    expect(trailingShapeHint("ask_turn")).toContain('"anchor"');
    expect(trailingShapeHint("persona_card")).toContain('"title"');
  });

  it("critic names the findings-array object (issue #440)", () => {
    const hint = trailingShapeHint("critic");
    expect(hint.startsWith("{")).toBe(true);
    expect(hint).toContain('"findings"');
    const prompt = trailingRepairPrompt("not-object: trailing JSON block must be an object", "critic");
    expect(prompt).toContain('"findings"');
    expect(prompt).toContain("not an array");
  });

  it("repair prompt names the failure and the object shape, not an array", () => {
    const prompt = trailingRepairPrompt("not-object: trailing JSON block must be an object", "examples");
    expect(prompt).toContain("not-object: trailing JSON block must be an object");
    expect(prompt).toContain("End with one trailing json OBJECT shaped");
    expect(prompt).toContain("not an array");
  });

  it("degraded reason is plain and names what was lost", () => {
    const reason = trailingDegradedReason("examples", "the card keeps its text without new examples");
    expect(reason).toContain("examples");
    expect(reason).toContain("repair reply did not parse either");
    expect(reason).toContain("the card keeps its text without new examples");
  });
});
