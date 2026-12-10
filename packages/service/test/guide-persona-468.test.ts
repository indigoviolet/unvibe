/**
 * Guide personas end to end at the service level (issue #468): a real
 * in-process app (service routes, pipeline, session manager) with the
 * fake AgentRunner recording every session start.
 *
 * - ensureBase builds the default Guide's base without any Focus
 *   section and keys it with the Guide persona; the duplicate's base
 *   carries the Focus section and its own persona key.
 * - A card-persona base keeps the lens-layered instructions with no
 *   Focus section (Focus applies to guide stages only).
 */
import { describe, expect, it } from "vitest";
import type { Persona } from "@unvibe/shared";
import { FakeAgentRunner } from "../src/agent/fake.js";
import { FakeCommandRunner } from "../src/exec/index.js";
import { writeReviewRows } from "../src/ingest/index.js";
import { descriptionFor, repoRow, setupReview, sourceFile, versionRow } from "./m6-helpers.js";

const FOCUS = "Concurrency and thread safety: shared state, locks, ordering";

const CAREFUL: Persona = {
  id: "careful",
  name: "Guide (careful)",
  followMain: false,
  provider: "claude",
  model: "claude-opus-5-5",
  lens: "",
  cardInstruction: "",
  enabled: true,
  color: "#C2410C",
  guideCapable: true,
  focus: FOCUS,
  emoji: "🦉",
  effort: "",
};

describe("guide persona sessions (issue #468, fake runner)", () => {
  it("keys the shared base by persona and carries Focus only on the alternate", async () => {
    const commands = new FakeCommandRunner();
    const fake = new FakeAgentRunner();
    fake.addScript({ match: "ready", events: [{ type: "text", delta: "ready " }] });
    const built = await setupReview(commands, { agents: fake });
    const { app, ctx } = built;
    try {
      // A duplicate guide persona with a Focus (as Settings → Duplicate
      // plus an edited Focus would store it).
      const seeded = ctx.settings.get();
      const updated = ctx.settings.update({ personas: [...seeded.personas, CAREFUL] });
      expect(updated.errors ?? []).toEqual([]);

      // An alternate review of the same PR, recorded with the duplicate.
      const version = versionRow();
      const files = [sourceFile()];
      writeReviewRows(ctx.db, repoRow().id, {
        review: {
          id: "rv_alt",
          repoId: repoRow().id,
          branch: "feature",
          prNumber: 7,
          versions: [version],
          currentVersion: 1,
          guidePersonaId: "careful",
          createdAt: 2,
        },
        version,
        files,
        description: descriptionFor("First para.\n\nSecond para.\n"),
        commits: [],
        title: "feature",
        worktreePath: "wt",
      });
      const altSnap = ctx.reviews.getSnapshot(built.reviewId);
      if (!altSnap) throw new Error("no default snapshot");
      ctx.reviews.putSnapshot("rv_alt", {
        ...structuredClone(altSnap),
        review: { ...altSnap.review, id: "rv_alt", guidePersonaId: "careful", createdAt: 2 },
      });

      const pipeline = ctx.pipeline as unknown as {
        ensureBase: (reviewId: string) => Promise<{ sessionId: string; key: string }>;
      };
      const defBase = await pipeline.ensureBase(built.reviewId);
      expect(defBase.key.endsWith("|guide")).toBe(true);
      const altBase = await pipeline.ensureBase("rv_alt");
      expect(altBase.key.endsWith("|careful")).toBe(true);
      expect(altBase.key).not.toBe(defBase.key);

      const starts = fake.starts;
      expect(starts).toHaveLength(2);
      const [defStart, altStart] = starts;
      expect(defStart.systemPrompt).not.toContain("# Focus");
      expect(altStart.systemPrompt).toContain(`# Focus — what this review prioritises\n\n${FOCUS}`);
      // The Focus section sits below the base instructions.
      expect(altStart.systemPrompt.indexOf("# Focus")).toBeGreaterThan(0);
    } finally {
      await app.close();
    }
  });
});
