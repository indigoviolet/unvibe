/**
 * Persona model (issue #349, step 1): validation and the automatic
 * colour sequence.
 */
import { describe, expect, it } from "vitest";
import {
  BUILT_IN_PERSONA_ID,
  GUIDE_PERSONA,
  GUIDE_PERSONA_ID,
  PERSONA_COLORS,
  PERSONA_EMOJIS,
  SECOND_OPINION_PERSONA,
  defaultPersonas,
  isPersonaColor,
  isPersonaEmoji,
  nextPersonaColor,
  nextPersonaEmoji,
  getGuidePersona,
  personaColorAt,
  slugifyPersonaName,
  validatePersona,
  type Persona,
} from "../src/personas.js";

function valid(over: Partial<Persona> = {}): Persona {
  return {
    id: "perf-sceptic",
    name: "Performance sceptic",
    followMain: false,
    provider: "codex",
    model: "gpt-6.1-sol",
    lens: "You are a performance sceptic.",
    cardInstruction: "",
    enabled: true,
    color: PERSONA_COLORS[1],
    guideCapable: false,
    focus: "",
    emoji: "🦉",
    ...over,
  };
}

describe("validatePersona", () => {
  it("accepts a complete persona", () => {
    expect(validatePersona(valid())).toEqual([]);
  });

  it("requires name, provider, model, lens, enabled and a sequence colour", () => {
    expect(validatePersona(valid({ name: "  " }))).toContain(
      "persona name must be a non-empty string",
    );
    expect(validatePersona(valid({ provider: "" }))).toContain(
      "persona provider must be a non-empty string",
    );
    expect(validatePersona(valid({ model: "" }))).toContain(
      "persona model must be a non-empty string",
    );
    expect(validatePersona(valid({ lens: "" }))).toContain(
      "persona lens must be a non-empty string",
    );
    expect(validatePersona(valid({ enabled: "yes" as unknown as boolean }))).toContain(
      "persona enabled must be a boolean",
    );
    expect(validatePersona(valid({ followMain: "yes" as unknown as boolean })))
      .toContain("persona followMain must be a boolean (true = run on the main model)");
    expect(validatePersona(valid({ followMain: undefined as unknown as boolean })))
      .toContain("persona followMain must be a boolean (true = run on the main model)");
    expect(validatePersona(valid({ color: "#ff0000" }))[0]).toMatch(/persona color must be one of/);
  });

  it("requires the guide-capable marker, a focus string and an emoji", () => {
    expect(validatePersona(valid({ guideCapable: "yes" as unknown as boolean })))
      .toContain("persona guideCapable must be a boolean (true = can write a whole guide)");
    expect(validatePersona(valid({ focus: 3 as unknown as string })))
      .toContain("persona focus must be a string (empty means no extra focus)");
    expect(validatePersona(valid({ focus: "concurrency", guideCapable: false })))
      .toContain("only guide-capable personas carry a focus");
    expect(validatePersona(valid({ focus: "concurrency", guideCapable: true })))
      .toEqual([]);
    expect(validatePersona(valid({ emoji: "  " })))
      .toContain("persona emoji must be a non-empty string");
    expect(validatePersona(valid({ emoji: "x".repeat(25) })))
      .toContain("persona emoji must be at most 24 characters");
  });

  it("allows an empty card instruction (the card default applies)", () => {
    expect(validatePersona(valid({ cardInstruction: "" }))).toEqual([]);
    expect(validatePersona(valid({ cardInstruction: "Check the claims." }))).toEqual([]);
  });

  it("requires the Guide to stay guide-capable and lets guide duplicates carry effort", () => {
    expect(validatePersona(valid({ id: GUIDE_PERSONA_ID, guideCapable: false, effort: "" })))
      .toContain("the Guide persona is always guide-capable");
    expect(validatePersona(valid({ guideCapable: true, effort: "high", focus: "x" })))
      .toEqual([]);
    expect(validatePersona(valid({ guideCapable: false, effort: "high" })))
      .toContain("only guide-capable personas carry an effort");
  });

  it("allows an empty card instruction (the card default applies)", () => {
    expect(validatePersona(valid({ cardInstruction: "" }))).toEqual([]);
    expect(validatePersona(valid({ cardInstruction: "Check the claims." }))).toEqual([]);
  });

  it("rejects non-objects and blank ids", () => {
    expect(validatePersona(null)).toEqual(["persona must be an object"]);
    expect(validatePersona(valid({ id: "" }))).toContain("persona id must be a non-empty string");
  });
});

describe("persona colours", () => {
  it("the sequence is fixed, non-empty and unique", () => {
    expect(PERSONA_COLORS.length).toBeGreaterThanOrEqual(4);
    expect(new Set(PERSONA_COLORS).size).toBe(PERSONA_COLORS.length);
  });

  it("personaColorAt walks the sequence in creation order and wraps", () => {
    expect(personaColorAt(0)).toBe(PERSONA_COLORS[0]);
    expect(personaColorAt(1)).toBe(PERSONA_COLORS[1]);
    expect(personaColorAt(PERSONA_COLORS.length)).toBe(PERSONA_COLORS[0]);
  });

  it("nextPersonaColor returns the first unused colour", () => {
    expect(nextPersonaColor([])).toBe(PERSONA_COLORS[0]);
    expect(nextPersonaColor([{ color: PERSONA_COLORS[0] }])).toBe(PERSONA_COLORS[1]);
    expect(
      nextPersonaColor([{ color: PERSONA_COLORS[1] }, { color: PERSONA_COLORS[0] }]),
    ).toBe(PERSONA_COLORS[2]);
  });

  it("isPersonaColor accepts only sequence colours", () => {
    expect(isPersonaColor(PERSONA_COLORS[0])).toBe(true);
    expect(isPersonaColor("#ff0000")).toBe(false);
    expect(isPersonaColor(undefined)).toBe(false);
  });
});

describe("persona emoji (issue #468)", () => {
  it("the sequence is fixed, non-empty and unique", () => {
    expect(PERSONA_EMOJIS.length).toBeGreaterThanOrEqual(4);
    expect(new Set(PERSONA_EMOJIS).size).toBe(PERSONA_EMOJIS.length);
  });

  it("nextPersonaEmoji returns the first unused emoji", () => {
    expect(nextPersonaEmoji([])).toBe(PERSONA_EMOJIS[0]);
    expect(nextPersonaEmoji([{ emoji: PERSONA_EMOJIS[0] }])).toBe(PERSONA_EMOJIS[1]);
    expect(
      nextPersonaEmoji([{ emoji: PERSONA_EMOJIS[1] }, { emoji: PERSONA_EMOJIS[0] }]),
    ).toBe(PERSONA_EMOJIS[2]);
  });

  it("isPersonaEmoji accepts only sequence emoji", () => {
    expect(isPersonaEmoji(PERSONA_EMOJIS[0])).toBe(true);
    expect(isPersonaEmoji("x")).toBe(false);
    expect(isPersonaEmoji(undefined)).toBe(false);
  });

  it("seeds Guide and Second opinion with their emoji and marker", () => {
    expect(GUIDE_PERSONA.emoji).toBe("🧭");
    expect(GUIDE_PERSONA.guideCapable).toBe(true);
    expect(GUIDE_PERSONA.focus).toBe("");
    expect(SECOND_OPINION_PERSONA.emoji).toBe("🔍");
    expect(SECOND_OPINION_PERSONA.guideCapable).toBe(false);
    expect(SECOND_OPINION_PERSONA.focus).toBe("");
  });
});

describe("slugifyPersonaName", () => {
  it("slugifies names", () => {
    expect(slugifyPersonaName("Second opinion")).toBe("second-opinion");
    expect(slugifyPersonaName("  Perf  Sceptic!! ")).toBe("perf-sceptic");
    expect(slugifyPersonaName("")).toBe("persona");
  });
});

describe("built-in Second opinion", () => {
  it("is seeded with an explicit model", () => {
    expect(SECOND_OPINION_PERSONA.id).toBe(BUILT_IN_PERSONA_ID);
    expect(SECOND_OPINION_PERSONA.followMain).toBe(false);
    expect(SECOND_OPINION_PERSONA.enabled).toBe(true);
    expect(SECOND_OPINION_PERSONA.lens).toContain("second reader");
    expect(SECOND_OPINION_PERSONA.lens).toContain("hypotheses, not conclusions");
    expect(SECOND_OPINION_PERSONA.cardInstruction).toContain("check its claims against the code");
    expect(SECOND_OPINION_PERSONA.color).toBe(PERSONA_COLORS[0]);
    expect(validatePersona(SECOND_OPINION_PERSONA)).toEqual([]);
  });

  it("defaultPersonas returns a fresh seed list", () => {
    const a = defaultPersonas();
    const b = defaultPersonas();
    expect(a).toEqual([GUIDE_PERSONA, SECOND_OPINION_PERSONA]);
    expect(a).not.toBe(b);
    expect(a[0]).not.toBe(GUIDE_PERSONA);
    expect(a[1]).not.toBe(SECOND_OPINION_PERSONA);
  });
});

describe("built-in Guide (issue #379)", () => {
  it("is the fixed main agent: owns its model, no card instruction, style empty by default", () => {
    expect(GUIDE_PERSONA.id).toBe(GUIDE_PERSONA_ID);
    expect(GUIDE_PERSONA.id).toBe("guide");
    expect(GUIDE_PERSONA.name).toBe("Guide");
    expect(GUIDE_PERSONA.enabled).toBe(true);
    // It IS the main model: never follows, always explicit.
    expect(GUIDE_PERSONA.followMain).toBe(false);
    expect(GUIDE_PERSONA.provider).toBe("claude");
    expect(GUIDE_PERSONA.model).toBe("claude-opus-5-5");
    // No card instruction (its card task is the guide's own); the
    // writing-style lens is empty by default (no behaviour change).
    expect(GUIDE_PERSONA.cardInstruction).toBe("");
    expect(GUIDE_PERSONA.lens).toBe("");
    // Effort picker (owner decision A): the Guide carries the
    // main-model effort, "" = Default.
    expect(GUIDE_PERSONA.effort).toBe("");
    expect(validatePersona(GUIDE_PERSONA)).toEqual([]);
  });

  it("seeds Guide first and Second opinion second, on their colours", () => {
    const seed = defaultPersonas();
    expect(seed.map((p) => p.id)).toEqual(["guide", "second-opinion"]);
    expect(seed[0]).toMatchObject({ id: GUIDE_PERSONA_ID });
    expect(seed[1]).toMatchObject({ id: "second-opinion", color: PERSONA_COLORS[0] });
    expect(getGuidePersona(seed)).toMatchObject({ id: GUIDE_PERSONA_ID });
    expect(getGuidePersona([])).toBeUndefined();
  });

  it("carries effort on guide-capable personas (issue #468)", () => {
    expect(validatePersona({ ...valid(), effort: "high" })).toEqual([
      "only guide-capable personas carry an effort",
    ]);
    expect(validatePersona({ ...valid({ guideCapable: true }), effort: "high" })).toEqual([]);
    expect(validatePersona({ ...valid({ id: GUIDE_PERSONA_ID, guideCapable: true }), effort: "" })).toEqual([]);
    expect(validatePersona({ ...valid({ id: GUIDE_PERSONA_ID, guideCapable: true }), effort: "high" })).toEqual([]);
    expect(validatePersona({ ...valid({ id: GUIDE_PERSONA_ID, guideCapable: true }), effort: 3 })).toEqual([
      'guide persona effort must be a string ("" = Default)',
    ]);
  });

  it("allows an empty lens only for the Guide", () => {
    expect(validatePersona(valid({ lens: "" }))).toContain(
      "persona lens must be a non-empty string",
    );
    expect(validatePersona(valid({ lens: "  " }))).toContain(
      "persona lens must be a non-empty string",
    );
    expect(validatePersona({ ...valid({ lens: "", id: GUIDE_PERSONA_ID, guideCapable: true }), effort: "" })).toEqual([]);
    expect(validatePersona({ ...valid({ lens: "  ", id: GUIDE_PERSONA_ID, guideCapable: true }), effort: "" })).toEqual([]);
  });
});
