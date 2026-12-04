/**
 * Leading process-narration guard (issue #434): pure check over a reply
 * body, in both directions.
 */
import { describe, expect, it } from "vitest";
import { hasLeadingNarration, stripLeadingNarration, unfuseFirstHeading } from "../src/narration.js";

describe("hasLeadingNarration", () => {
  it("flags the #434 go-deeper openers", () => {
    expect(
      hasLeadingNarration(
        "Writing your message-rewrite safety card — pulling the code to judge…\n\nThe helper normalizes folds. [[diff:conn:80-88]]",
      ),
    ).toBe(true);
    expect(
      hasLeadingNarration(
        "Digging into the fold pattern — checking spec coverage…\n\nFolds that end in a bare LF survive. [[diff:conn:102-108]]",
      ),
    ).toBe(true);
    expect(hasLeadingNarration("Going deeper on cookie survival —…\n\nThe jar keeps host-only flags.")).toBe(true);
    expect(hasLeadingNarration("Building your scope boundary card —…\n\nThe boundary is the package root.")).toBe(true);
  });

  it("flags first-person openers with a status signal", () => {
    expect(hasLeadingNarration("Let me pull the code — checking who writes this header…\n\nBody.")).toBe(true);
    expect(hasLeadingNarration("I'll dig into the retry helper…\n\nBody.")).toBe(true);
    expect(hasLeadingNarration("I'm going to trace the header flow —…\n\nBody.")).toBe(true);
  });

  it("leaves clean card openings alone", () => {
    expect(hasLeadingNarration("The retry helper normalizes folds before parsing. [[diff:conn:80-88]]")).toBe(false);
    expect(hasLeadingNarration("")).toBe(false);
    // A work verb with no status signal is just a sentence.
    expect(hasLeadingNarration("Building on this idea, the parser also unfolds trailers.\n\nMore.")).toBe(false);
    expect(hasLeadingNarration("Checking the caller's contract requires the full file.\n\nMore.")).toBe(false);
    // A dash mid-card is fine — only the first paragraph is checked.
    expect(hasLeadingNarration("The helper normalizes folds.\n\nWriting it took — care, and tests cover it…")).toBe(false);
    // A narration verb later in the paragraph does not count.
    expect(hasLeadingNarration("The parser is fast. Writing the card took care — really…\n\nMore.")).toBe(false);
  });
});

describe("stripLeadingNarration", () => {
  it("drops the first paragraph and keeps the rest", () => {
    const body =
      "Writing your safety card — pulling the code to judge…\n\nThe helper normalizes folds. [[diff:conn:80-88]]\n\nSecond paragraph.";
    const stripped = stripLeadingNarration(body);
    expect(hasLeadingNarration(stripped)).toBe(false);
    expect(stripped).toBe(
      "The helper normalizes folds. [[diff:conn:80-88]]\n\nSecond paragraph.",
    );
  });

  it("leaves a clean body untouched", () => {
    const body = "The helper normalizes folds.\n\nSecond paragraph.";
    expect(stripLeadingNarration(body)).toBe(body);
  });
});

describe("status-line openers (#441)", () => {
  it("flags the openers seen in the spark re-record", () => {
    expect(hasLeadingNarration("Ready to output the finished card — first re-fetching the cited hunks.\n\nBody.")).toBe(true);
    expect(hasLeadingNarration("Critic pass — probing the fold handling for gaps.\n\nBody.")).toBe(true);
    expect(hasLeadingNarration("Now checking the callers — one moment…\n\nBody.")).toBe(true);
  });
  it("leaves real sentences alone", () => {
    expect(hasLeadingNarration("Ready-made helpers already exist for this, so the change adds none.")).toBe(false);
    expect(hasLeadingNarration("Now the parser keeps the value — so both views carry the break.")).toBe(false);
    expect(hasLeadingNarration("Ready to merge once the tests pass; nothing else blocks it.")).toBe(false);
  });
});
describe("unfuseFirstHeading", () => {
  it("starts a fused first heading on its own line, keeping the narration separate", () => {
    expect(unfuseFirstHeading("Rooting the fix — mapping the path.## The problem\n\nBody.")).toBe(
      "Rooting the fix — mapping the path.\n\n## The problem\n\nBody.",
    );
    expect(unfuseFirstHeading("Critic pass — probing gaps.Confirmed.## Evidence {#x}\n\nBody.")).toBe(
      "Critic pass — probing gaps.Confirmed.\n\n## Evidence {#x}\n\nBody.",
    );
  });
  it("leaves clean bodies alone", () => {
    expect(unfuseFirstHeading("## The problem\n\nBody.")).toBe("## The problem\n\nBody.");
    expect(unfuseFirstHeading("The helper normalizes folds.\n\n## Next\n\nBody.")).toBe(
      "The helper normalizes folds.\n\n## Next\n\nBody.",
    );
    expect(unfuseFirstHeading("No headings here at all.")).toBe("No headings here at all.");
  });
});
describe("fused status sentences (#441)", () => {
  const fused =
    "Answering which consumer re-emits the fold — pulling the code to ground the fix.That listing missed — trying the worktree root to locate the context.Found the layout — now fetching the fix hunks to answer precisely.Got the unfolding pattern — now checking where it's wired into the response.I have the fix details — now drafting the answer on the re-emitting consumer.A cookie jar such as Requests reading HTTPMessage directly, rather than HTTPHeaderDict.\n\nSecond paragraph.";
  it("detects and strips every leading status sentence, keeping the content", () => {
    expect(hasLeadingNarration(fused)).toBe(true);
    expect(stripLeadingNarration(fused)).toBe(
      "A cookie jar such as Requests reading HTTPMessage directly, rather than HTTPHeaderDict.\n\nSecond paragraph.",
    );
  });
  it("strips a short fused opener", () => {
    expect(stripLeadingNarration("Answering your bare-LF question — checking the code to ground it.Leaving it is correct.")).toBe("Leaving it is correct.");
  });
  it("leaves content sentences with a dash alone", () => {
    const real = "HTTPMessage keeps the value — each fold stays verbatim. Then the dict copies it.";
    expect(hasLeadingNarration(real)).toBe(false);
    expect(stripLeadingNarration(real)).toBe(real);
    expect(hasLeadingNarration("The fix does unfolding once — then rewrites HTTPMessage in place.")).toBe(false);
  });
});
