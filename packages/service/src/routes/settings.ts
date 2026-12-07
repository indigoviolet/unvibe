/**
 * Settings routes (PRD §14.1, §4.14).
 *
 * - `GET /api/settings` — full settings. Roles never explicitly saved take
 *   live defaults computed from what each adapter offers (`listModels` via
 *   `selectDefaultModels`); with no live adapter the static defaults stand.
 * - `PUT /api/settings` — partial update; 400 with `{ errors }` when
 *   invalid (including a model id or effort value the adapter does not
 *   offer, or a persona model no adapter offers), otherwise the full
 *   updated settings.
 * - `GET /api/models?provider=:id` — models the provider offers (live, or
 *   the static fallback offline).
 * - `GET /api/providers` — providers the pickers offer (issue #279):
 *   `["claude", "codex"]`, plus `"pi"` only when its binary is detected.
 * - `GET /api/thinking?provider=:id` — thinking levels the provider's
 *   adapter offers (issue #172; empty options with no live adapter, so the
 *   UI offers Default only).
 *
 * Without wired stores the endpoints stay 501 stubs (scaffold behaviour).
 */
import type { FastifyInstance } from "fastify";
import type { Persona, Settings, ThinkingResponse } from "@unvibe/shared";
import { GUIDE_PERSONA_ID } from "@unvibe/shared";
import { resolvePromptsDir } from "../prompts/index.js";
import { isGuideCapable } from "../prompts/personas.js";
import { resolveEffectiveSettings, validateSettings } from "../settings/index.js";
import type { RouteDeps } from "./deps.js";

type Role = "small";

const ROLES: Role[] = ["small"];

/**
 * Effective settings: stored values, with live adapter defaults filled in
 * for roles the user never saved. Never throws (falls back to stored).
 * Single source lives in `settings/effective.ts`; every model consumer
 * (readiness, pipeline, shared context) resolves through it so they
 * agree with `GET /api/settings`.
 */
export async function effectiveSettings(deps: RouteDeps): Promise<Settings> {
  if (!deps.settings) throw new Error("settings are unavailable");
  return resolveEffectiveSettings({ settings: deps.settings, models: deps.models ?? null });
}

export async function registerSettings(app: FastifyInstance, deps: RouteDeps = {}): Promise<void> {
  const TODO = { error: "not available in this build" };

  app.get("/api/settings", async (_req, reply) => {
    if (!deps.settings) return reply.code(501).send(TODO);
    return effectiveSettings(deps);
  });

  // Issue #404: which keys the user explicitly saved (a role never saved
  // takes the live default). The Models section shows the "no longer
  // offered" error only for a saved pick — never for the static
  // fallback default on a fresh install.
  app.get("/api/settings/saved-keys", async (_req, reply) => {
    if (!deps.settings) return reply.code(501).send(TODO);
    try {
      const saved =
        typeof deps.settings.savedKeys === "function" ? deps.settings.savedKeys() : [];
      return { savedKeys: saved };
    } catch {
      return { savedKeys: [] as string[] };
    }
  });

  app.put("/api/settings", async (req, reply) => {
    if (!deps.settings) return reply.code(501).send(TODO);
    const patch = ((req.body ?? {}) as Partial<Settings>) ?? {};
    const syncErrors = validateSettings(patch as Record<string, unknown>, deps.settings.get());
    if (syncErrors.length > 0) return reply.code(400).send({ errors: syncErrors });
    // Issue #401: the default guide must name an enabled guide-capable
    // persona (its fork holds `reader.md`); the built-in Guide always
    // qualifies. Validated against the personas list this update leaves
    // behind (a same-update `personas` list wins). A prompts dir that
    // cannot be located skips the capability check — the read-time
    // fallback still guards every guide start.
    if (typeof patch.defaultGuidePersonaId === "string" && patch.defaultGuidePersonaId.trim() !== "") {
      const stored = patch.defaultGuidePersonaId;
      if (stored !== GUIDE_PERSONA_ID) {
        const list = Array.isArray(patch.personas)
          ? (patch.personas as Persona[])
          : (deps.settings.get().personas ?? []);
        const persona = list.find((p) => p?.id === stored);
        if (!persona) {
          return reply.code(400).send({ errors: [`defaultGuidePersonaId names unknown persona "${stored}"`] });
        }
        if (!persona.enabled) {
          return reply.code(400).send({ errors: [`defaultGuidePersonaId names disabled persona "${persona.name ?? stored}"`] });
        }
        const dir = deps.promptsDir ?? resolvePromptsDir();
        if (dir && !isGuideCapable(dir, stored)) {
          return reply.code(400).send({
            errors: [`persona "${persona.name ?? stored}" can't write a guide (its prompt folder holds no reader.md)`],
          });
        }
      }
    }
    // Never persist a model id the adapter does not offer. Unknown
    // offerings (adapter down) skip validation; readiness flags the pick
    // if it later disappears.
    const offered = deps.models?.offered;
    const thinking = deps.models?.thinking;
    if (typeof offered === "function" || typeof thinking === "function") {
      const problems: string[] = [];
      // Issue #349: every persona's model is validated like a role's —
      // never persist a model id no adapter offers. A persona following
      // the main model (issue #359: the Guide persona, #379) is exempt:
      // its stored pick is the last explicit one, not what runs. The
      // Guide itself always names its model, so it is validated.
      const personas = Array.isArray(patch.personas) ? (patch.personas as Persona[]) : [];
      const picks: { label: string; provider: string; model: string }[] = [
        ...ROLES.map((role) => ({ label: role, provider: patch[role]?.provider ?? "", model: patch[role]?.model ?? "" })),
        ...personas
          .filter((p) => !p.followMain)
          .map((p, i) => ({
            label: `personas[${i}] ("${p.name ?? p.id ?? "?"}")`,
            provider: p.provider ?? "",
            model: p.model ?? "",
          })),
      ];
      for (const { label, provider, model } of picks) {
        if (!provider || model === "") continue;
        if (typeof offered === "function") {
          try {
            const live = await offered.call(deps.models, provider);
            if (live) {
              const ids = live.models.map((m) => (typeof m === "string" ? m : m.id));
              if (!ids.includes(model)) {
                problems.push(
                  `${label} model "${model}" is not offered by ${provider} (offers: ${ids.join(", ") || "none"}) — pick one of the offered models`,
                );
              }
            }
          } catch {
            // Probe hiccup: stored value stands; readiness flags it later.
          }
        }
      }
      // Never persist an effort value the adapter does not offer.
      // Default ("") always passes: it leaves the adapter's own
      // setting alone. (The small role and the Guide persona, issue
      // #379: other personas name no effort.)
      const effortPicks: { label: string; provider: string; model: string; effort: string }[] = [
        ...ROLES.map((role) => ({
          label: role,
          provider: patch[role]?.provider ?? "",
          model: patch[role]?.model ?? "",
          effort: patch[role]?.effort ?? "",
        })),
      ];
      if (Array.isArray(patch.personas)) {
        const guide = (patch.personas as Persona[]).find((p) => p.id === GUIDE_PERSONA_ID);
        if (guide && guide.model !== "") {
          effortPicks.push({
            label: "guide",
            provider: guide.provider ?? "",
            model: guide.model,
            effort: guide.effort ?? "",
          });
        }
      }
      for (const { label, provider, model, effort } of effortPicks) {
        if (!provider || model === "") continue;
        if (effort !== "" && typeof thinking === "function") {
          try {
            const live = await thinking.call(deps.models, provider);
            if (live) {
              const values = live.options.map((o) => o.value);
              if (!values.includes(effort)) {
                problems.push(
                  `${label} effort "${effort}" is not offered by ${provider} (offers: ${values.join(", ") || "none"}) — pick one of the offered values or Default`,
                );
              }
            }
          } catch {
            // Probe hiccup: stored value stands; the job reports it later.
          }
        }
      }
      if (problems.length > 0) return reply.code(400).send({ errors: problems });
    }
    const res = deps.settings.update(patch);
    if (res.errors) return reply.code(400).send({ errors: res.errors });
    // Issue #356: the Debug recording switch takes effect at once.
    if (patch["recordTraces"] !== undefined && deps.traces && res.settings) {
      deps.traces.setEnabled(res.settings.recordTraces === true);
    }
    return res.settings;
  });

  app.get("/api/providers", async () => {
    if (!deps.models) return { providers: ["claude", "codex"] };
    const providers = deps.models.providers;
    if (typeof providers !== "function") return { providers: ["claude", "codex"] };
    try {
      const list = await providers.call(deps.models);
      if (Array.isArray(list) && list.length > 0) return { providers: list };
    } catch {
      // fall through to the static pair
    }
    return { providers: ["claude", "codex"] };
  });

  app.get("/api/models", async (req, reply) => {    if (!deps.models) return reply.code(501).send(TODO);
    const q = req.query as Record<string, string | undefined>;
    const provider = q["provider"];
    if (!provider) return reply.code(400).send({ error: "missing ?provider=" });
    const models = await deps.models.listModels(provider);
    if (models.length === 0) {
      // No silent empty list (PRD §4.14): the adapter is not installed or
      // the provider is not logged in — say so plainly.
      return reply.code(404).send({
        error: `couldn't list ${provider} models — check that its CLI is installed and logged in`,
        provider,
        models: [],
      });
    }
    return { provider, models };
  });

  app.get("/api/thinking", async (req, reply) => {
    if (!deps.models) return reply.code(501).send(TODO);
    const q = req.query as Record<string, string | undefined>;
    const provider = q["provider"];
    if (!provider) return reply.code(400).send({ error: "missing ?provider=" });
    const thinking = deps.models.thinking;
    // No live adapter (replay/test runners, offline): no options, so the
    // UI offers Default only — never an error.
    if (typeof thinking !== "function") {
      const body: ThinkingResponse = { provider, options: [] };
      return body;
    }
    const live = await thinking.call(deps.models, provider);
    const body: ThinkingResponse = {
      provider,
      options: live?.options ?? [],
      ...(live?.label ? { label: live.label } : {}),
      ...(live?.current ? { current: live.current } : {}),
    };
    return body;
  });
}
