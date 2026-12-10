/**
 * Personas section (issue #349, step 1): the persona list behind
 * Settings → Personas. Add, edit, delete (delete through the shared
 * #346 inline confirm); the colour shows as the row's left border,
 * auto-assigned in creation order.
 *
 * The built-in Second opinion arrives seeded in fresh settings and is an
 * ordinary entry afterwards — editable and deletable like any other.
 * Any persona may follow the Guide's model (`followMain`); the form
 * shows that with the option to pin a specific one. The built-in
 * Guide (issue #379) is the main
 * agent itself — fixed (no delete, no disable), owning the main provider
 * + model and a writing-style lens (empty by default).
 * Every change PUTs the whole list through `saveSettings`, like every
 * other settings section.
 */
import { useEffect, useState } from "react";
import type { ModelInfo, Persona, PromptForkStatus, Settings, ThinkingResponse } from "@unvibe/shared";
import { getGuidePersona, nextPersonaColor, nextPersonaEmoji, slugifyPersonaName, GUIDE_PERSONA_ID } from "@unvibe/shared";
import { api, friendlyError } from "../api/client.js";
import { Button, Card, Checkbox, Field, InlineConfirm, Input, Select } from "../ui/index.js";
import { modelLabel } from "./ModelsSection.js";

const FALLBACK_PROVIDERS = ["claude", "codex"];

function nextDuplicateName(personas: Persona[], name: string): string {
  const taken = new Set(personas.map((p) => p.name));
  for (let n = 2; ; n++) {
    const candidate = `${name} ${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

function uniquePersonaId(personas: Persona[], name: string): string {
  const base = slugifyPersonaName(name);
  if (!personas.some((p) => p.id === base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (!personas.some((p) => p.id === candidate)) return candidate;
  }
}

export function PersonasSection({
  settings,
  onSaved,
}: {
  settings: Settings;
  onSaved: (next: Settings) => void;
}): React.JSX.Element {
  const personas = settings.personas ?? [];
  // Issue #379: the Guide owns the main provider + model — the "main
  // model" followers run on and the new-form starting point.
  const guide = getGuidePersona(personas);
  const guidePick = guide
    ? { provider: guide.provider, model: guide.model }
    : { provider: "", model: "" };
  const [providers, setProviders] = useState<string[]>(FALLBACK_PROVIDERS);
  const [forks, setForks] = useState<PromptForkStatus[] | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .providers()
      .then((r) => {
        if (!cancelled && Array.isArray(r.providers) && r.providers.length > 0) setProviders(r.providers);
      })
      .catch(() => {
        // Provider list stays at the static fallback.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Issue #393: prompt-fork drift per persona (a base template changed
  // since the fork manifest recorded it). Failure hides the warnings,
  // never the list.
  useEffect(() => {
    let cancelled = false;
    api
      .promptForks()
      .then((r) => {
        if (!cancelled) setForks(r.forks);
      })
      .catch(() => {
        if (!cancelled) setForks([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const driftById = new Map((forks ?? []).map((f) => [f.personaId, f.drifted] as const));

  // Issue #468 ghost reviews: deleting a guide persona leaves its
  // alternate reviews in place (they run as the Guide from then on).
  // The delete confirm names how many stay. Null until the list lands
  // (or when it fails): the confirm keeps its existing text.
  const [reviewCounts, setReviewCounts] = useState<Map<string, number> | null>(null);
  useEffect(() => {
    let cancelled = false;
    api
      .reviews()
      .then((r) => {
        if (cancelled) return;
        const counts = new Map<string, number>();
        for (const s of r.reviews ?? []) {
          counts.set(s.guidePersonaId, (counts.get(s.guidePersonaId) ?? 0) + 1);
        }
        setReviewCounts(counts);
      })
      .catch(() => {
        if (!cancelled) setReviewCounts(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const saveList = async (next: Persona[]): Promise<Settings> => {
    const saved = await api.saveSettings({ personas: next });
    onSaved(saved);
    return saved;
  };

  const remove = async (persona: Persona): Promise<void> => {
    setRemoving(persona.id);
    try {
      await saveList(personas.filter((p) => p.id !== persona.id));
    } catch (err) {
      setRemoving(null);
      throw err;
    }
  };

  const personaRemoved = (persona: Persona): void => {
    setConfirmRemove((open) => (open === persona.id ? null : open));
    setRemoving(null);
  };

  // Issue #468: the delete confirm for a persona that still owns
  // alternate reviews says they stay and run as the Guide from now on.
  const deleteDetail = (persona: Persona): string => {
    const base = `Delete the “${persona.name}” persona? This can't be undone.`;
    const n = reviewCounts?.get(persona.id) ?? 0;
    if (n <= 0) return base;
    const stay =
      n === 1
        ? "Its 1 review stays; it'll use the Guide from now on."
        : `Its ${n} reviews stay; they'll use the Guide from now on.`;
    return `${base} ${stay}`;
  };

  /**
   * Issue #468: duplicate a guide persona — same provider, model,
   * thinking level, writing style and focus, followMain off (its own
   * fields), under a new name with the next colour and a fresh emoji.
   * The new row's editor opens at once, name ready to rename.
   */
  const duplicate = async (persona: Persona): Promise<void> => {
    const name = nextDuplicateName(personas, persona.name);
    const id = uniquePersonaId(personas, name);
    try {
      await saveList([
        ...personas,
        {
          ...structuredClone(persona),
          id,
          name,
          followMain: false,
          color: nextPersonaColor(personas),
          emoji: nextPersonaEmoji(personas),
          guideCapable: true,
          enabled: true,
        },
      ]);
    } catch (err) {
      setError(friendlyError(err));
      return;
    }
    setEditingId(id);
  };

  return (
    <section aria-label="Personas" id="personas" style={{ scrollMarginTop: 12 }} data-testid="personas-section">
      <p className="hint">
        The Guide is the main agent: it writes the guide, explanations and answers on its model,
        in its writing style (empty means no extra style). Reviewer voices can take on a card.
        Each runs on its model — or on the Guide&apos;s model — with its lens; the colour is
        assigned automatically. Second opinion is built in — edit or delete
        it like any other persona. A persona marked Writes guides can also
        write a whole guide: use Duplicate to copy one under a new name.
      </p>
      {error ? (
        <p className="err" role="alert">
          {error}
        </p>
      ) : null}
      {personas.length === 0 ? <p className="hint">No personas yet. Add one below.</p> : null}
      <div className="ui-list" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {/* Issue #468: guide-capable personas (the Guide, then its
            duplicates) list before card personas. Display order only:
            the stored array is untouched (stable sort). */}
        {[...personas]
          .sort((a, b) => Number(b.id === GUIDE_PERSONA_ID) - Number(a.id === GUIDE_PERSONA_ID) || Number(b.guideCapable) - Number(a.guideCapable))
          .map((p) => (
          <Card
            key={p.id}
            variant="raised"
            data-testid={`persona-${p.id}`}
            // Issue #379: the Guide row is neutral — a transparent
            // border holding the same 3px its coloured rows paint, so
            // every row's emoji starts at the same x (its colour stays
            // data-only, never rendered). Other rows carry their colour
            // as the left border; no dots anywhere.
            style={p.id === GUIDE_PERSONA_ID ? { borderLeft: "3px solid transparent" } : { borderLeft: `3px solid ${p.color}` }}
          >
            <div className="frow" style={{ gap: 8, alignItems: "center" }}>
              <div style={{ minWidth: 0, flex: "1 1 auto" }}>
                <div style={{ fontSize: 13 }}>
                  <span aria-hidden="true" style={{ marginRight: 6 }}>{p.emoji}</span>
                  <b>{p.name}</b>
                  {p.guideCapable ? (
                    <span className="hint" style={{ marginLeft: 8 }}>
                      Writes guides
                    </span>
                  ) : null}
                  {p.enabled ? null : (
                    <span className="hint" style={{ marginLeft: 8 }}>
                      Off
                    </span>
                  )}
                </div>
                <div className="hint">
                  {p.id === GUIDE_PERSONA_ID
                    ? `${p.provider}/${p.model}`
                    : p.followMain
                      ? `Guide's model (${getGuidePersona(personas)?.provider ?? ""}/${getGuidePersona(personas)?.model ?? ""})`
                      : `${p.provider}/${p.model}`}
                </div>
              </div>
              {confirmRemove === p.id ? (
                <InlineConfirm
                  action="Delete"
                  confirmAction={`delete the “${p.name}” persona`}
                  runningLabel="Deleting…"
                  variant="quiet"
                  size="sm"
                  danger
                  placement="stack"
                  disabled={removing !== null}
                  open
                  onOpenChange={(v) => setConfirmRemove(v ? p.id : null)}
                  onConfirm={() => remove(p)}
                  onDone={() => personaRemoved(p)}
                  formatError={(err) => `Couldn't delete ${p.name}: ${friendlyError(err)}`}
                  detail={deleteDetail(p)}
                  idleAriaLabel={`Delete ${p.name}`}
                  title={`Delete ${p.name}`}
                />
              ) : (
                /* Fixed action slots (Edit | Duplicate | Delete): one
                   shared width per slot, empty where the action doesn't
                   apply, so each action sits in the same column on
                   every row. Buttons fill their slot (Edit reads Close
                   on the open row — same slot, same width). */
                <div
                  data-testid={`persona-${p.id}-actions`}
                  style={{
                    display: "grid",
                    gridTemplateColumns: "72px 100px 80px",
                    gap: 4,
                    alignItems: "center",
                    flex: "none",
                  }}
                >
                  <Button
                    type="button"
                    size="sm"
                    variant="quiet"
                    data-testid={`persona-${p.id}-edit`}
                    style={{ width: "100%" }}
                    onClick={() => {
                      setEditingId((open) => (open === p.id ? null : p.id));
                      setError(null);
                    }}
                  >
                    {editingId === p.id ? "Close" : "Edit"}
                  </Button>
                  {/* Issue #468: Duplicate on every guide persona —
                      copies provider, model, thinking level, writing
                      style and focus under a new name with the next
                      colour and a fresh emoji. Card personas stay
                      card-only: no Duplicate. */}
                  {p.guideCapable ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="quiet"
                      data-testid={`persona-${p.id}-duplicate`}
                      style={{ width: "100%" }}
                      disabled={removing !== null}
                      onClick={() => void duplicate(p)}
                    >
                      Duplicate
                    </Button>
                  ) : (
                    <span aria-hidden="true" />
                  )}
                  {p.id === GUIDE_PERSONA_ID ? (
                    <span aria-hidden="true" />
                  ) : (
                    <InlineConfirm
                      action="Delete"
                      confirmAction={`delete the “${p.name}” persona`}
                      runningLabel="Deleting…"
                      variant="quiet"
                      size="sm"
                      danger
                      placement="stack"
                      disabled={removing !== null}
                      open={false}
                      onOpenChange={(v) => setConfirmRemove(v ? p.id : null)}
                      onConfirm={() => remove(p)}
                      onDone={() => personaRemoved(p)}
                      formatError={(err) => `Couldn't delete ${p.name}: ${friendlyError(err)}`}
                      detail={deleteDetail(p)}
                      idleAriaLabel={`Delete ${p.name}`}
                      title={`Delete ${p.name}`}
                      idleRender={({ ref, expanded, disabled, onOpen }) => (
                        <Button
                          ref={ref}
                          type="button"
                          size="sm"
                          variant="quiet"
                          aria-label={`Delete ${p.name}`}
                          aria-expanded={expanded}
                          title={`Delete ${p.name}`}
                          style={{ width: "100%" }}
                          disabled={disabled}
                          onClick={onOpen}
                        >
                          Delete
                        </Button>
                      )}
                    />
                  )}
                </div>
              )}
            </div>
            {(driftById.get(p.id) ?? []).length > 0 ? (
              <div
                className="hint"
                data-testid={`persona-${p.id}-drift`}
                style={{ marginTop: 4 }}
              >
                <span className="warnline" role="status">
                  {`Prompt fork behind base: ${(driftById.get(p.id) ?? []).join(", ")}. Re-run: mise run persona:fork -- ${p.id} ${(driftById.get(p.id) ?? []).join(" ")}`}
                </span>
              </div>
            ) : null}
            {editingId === p.id ? (
              <PersonaForm
                key={p.id}
                initial={p}
                providers={providers}
                mainPick={guidePick}
                fixed={p.id === GUIDE_PERSONA_ID}
                submitLabel="Save"
                testIdPrefix={`persona-${p.id}`}
                onCancel={() => setEditingId(null)}
                onSave={async (draft) => {
                  try {
                    await saveList(personas.map((q) => (q.id === p.id ? draft : q)));
                  } catch (err) {
                    setError(friendlyError(err));
                    throw err;
                  }
                  setEditingId(null);
                }}
              />
            ) : null}
          </Card>
        ))}
      </div>
      {editingId === "new" ? (
        <Card variant="raised" data-testid="persona-new-form" style={{ marginTop: 8 }}>
          <PersonaForm
            initial={null}
            providers={providers}
            mainPick={guidePick}
            fixed={false}
            submitLabel="Add persona"
            testIdPrefix="persona-new"
            onCancel={() => setEditingId(null)}
            onSave={async (draft) => {
              const id = uniquePersonaId(personas, draft.name);
              const color = nextPersonaColor(personas);
              // Issue #468: a fresh emoji when the field was left empty.
              const emoji = draft.emoji.trim() === "" ? nextPersonaEmoji(personas) : draft.emoji;
              try {
                await saveList([...personas, { ...draft, id, color, emoji }]);
              } catch (err) {
                setError(friendlyError(err));
                throw err;
              }
              setEditingId(null);
            }}
          />
        </Card>
      ) : (
        <div style={{ marginTop: 8 }}>
          <Button
            type="button"
            variant="secondary"
            data-testid="persona-add"
            onClick={() => {
              setEditingId("new");
              setError(null);
            }}
          >
            Add persona
          </Button>
        </div>
      )}
    </section>
  );
}


function PersonaForm({
  initial,
  providers,
  mainPick,
  submitLabel,
  testIdPrefix,
  onCancel,
  onSave,
  fixed,
}: {
  /** Edited persona, or null for a new one (id + colour assigned on save). */
  initial: Persona | null;
  providers: string[];
  /** Current Guide pick: what a main-following persona runs on. */
  mainPick: { provider: string; model: string };
  /** Fixed Guide entry (issue #379): model + style only, no source choice. */
  fixed: boolean;
  submitLabel: string;
  testIdPrefix: string;
  onCancel: () => void;
  onSave: (draft: Persona) => Promise<void>;
}): React.JSX.Element {
  const [name, setName] = useState(initial?.name ?? "");
  const [emoji, setEmoji] = useState(initial?.emoji ?? "");
  const [followMain, setFollowMain] = useState(initial?.followMain ?? false);
  const [provider, setProvider] = useState(initial?.provider ?? providers[0] ?? "claude");
  const [model, setModel] = useState(initial?.model ?? "");
  const [lens, setLens] = useState(initial?.lens ?? "");
  // Issue #468: what this guide looks for and prioritises (guide
  // personas only — the field shows only for them).
  const [focus, setFocus] = useState(initial?.focus ?? "");
  const [cardInstruction, setCardInstruction] = useState(initial?.cardInstruction ?? "");
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  // A guide persona's editor (issue #468): the fixed Guide plus its
  // duplicates (marker set at creation). Card personas get no Focus,
  // no effort picker and no Duplicate action. Local state until Save,
  // like the rest.
  const guide = fixed || (initial?.guideCapable ?? false);
  const [effort, setEffort] = useState(initial?.effort ?? "");
  const [thinking, setThinking] = useState<ThinkingResponse | null>(null);
  const [thinkingError, setThinkingError] = useState<string | null>(null);
  const [effortReset, setEffortReset] = useState<string | null>(null);
  const [models, setModels] = useState<ModelInfo[] | null>(null);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Keep a late-arriving provider list: a new form started before the
  // list loaded keeps its fallback until the user picks otherwise.
  const providerOptions = providers.includes(provider) ? providers : [provider, ...providers];

  useEffect(() => {
    let cancelled = false;
    setModels(null);
    setModelsError(null);
    api
      .models(provider)
      .then((r) => {
        if (!cancelled) setModels(r.models);
      })
      .catch((err: unknown) => {
        if (!cancelled) setModelsError(friendlyError(err));
      });
    // Thinking levels come from the same provider's adapter (#172).
    setThinking(null);
    setThinkingError(null);
    api
      .thinking(provider)
      .then((r) => {
        if (!cancelled) setThinking(r);
      })
      .catch((err: unknown) => {
        if (!cancelled) setThinkingError(friendlyError(err));
      });
    return () => {
      cancelled = true;
    };
  }, [provider]);

  // Keep the saved effort when the new provider offers it, else fall
  // back to Default with a notice (same rule as Settings → Models).
  // Unknown offerings (still loading, fetch failed) keep the value;
  // the service skips validation then.
  useEffect(() => {
    if (!guide || effort === "" || thinkingError !== null || thinking === null) return;
    if (!thinking.options.some((o) => o.value === effort)) {
      setEffort("");
      setEffortReset(`"${effort}" isn't available for ${provider} — reset to Default.`);
    }
  }, [guide, effort, thinking, thinkingError, provider]);

  const submit = async (): Promise<void> => {
    if (name.trim() === "") {
      setFormError("Name is required.");
      return;
    }
    if (!followMain && model.trim() === "") {
      setFormError("Pick a model for this persona.");
      return;
    }
    if (!guide && lens.trim() === "") {
      setFormError("Lens is required — who the persona is and what it looks for.");
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      await onSave({
        id: initial?.id ?? "",
        name: name.trim(),
        emoji: emoji.trim(),
        // Guide personas own their model outright (issue #468: no
        // follower) and the fixed Guide takes no card instruction and
        // is never disabled. Duplicates keep their own copied fields.
        followMain: guide ? false : followMain,
        // A main-following persona stores the Guide pick as its
        // last explicit one (the starting point if a model is pinned
        // later); it is not what runs.
        provider: guide ? provider : followMain ? mainPick.provider : provider,
        model: guide ? model : followMain ? mainPick.model : model,
        lens,
        focus: guide ? focus : "",
        cardInstruction: fixed ? "" : cardInstruction,
        enabled: fixed ? true : enabled,
        color: initial?.color ?? "",
        guideCapable: fixed ? true : (initial?.guideCapable ?? false),
        ...(guide ? { effort } : {}),
      });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : friendlyError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 8 }}>
      <Field label="Name" htmlFor={`${testIdPrefix}-name`}>
        <Input
          id={`${testIdPrefix}-name`}
          data-testid={`${testIdPrefix}-name`}
          value={name}
          maxLength={80}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Performance sceptic"
          style={{ width: 360, maxWidth: "100%" }}
        />
      </Field>
      <Field label="Emoji" htmlFor={`${testIdPrefix}-emoji`}>
        <Input
          id={`${testIdPrefix}-emoji`}
          data-testid={`${testIdPrefix}-emoji`}
          value={emoji}
          maxLength={24}
          onChange={(e) => setEmoji(e.target.value)}
          placeholder="🧭"
          style={{ width: 90 }}
          aria-label="Persona emoji"
        />
      </Field>
      {guide ? null : (
      <Field label="Model source" htmlFor={`${testIdPrefix}-follow-main`}>
        <div className="frow" style={{ gap: 6, alignItems: "center" }}>
          <Checkbox
            id={`${testIdPrefix}-follow-main`}
            testId={`${testIdPrefix}-follow-main`}
            ariaLabel="Use Guide model"
            checked={followMain}
            onChange={setFollowMain}
          />
          <span className="hint">
            Use the Guide&apos;s model (currently {mainPick.provider}/{mainPick.model})
          </span>
        </div>
      </Field>
      )}
      {followMain && !guide ? (
        <p className="hint" style={{ margin: 0 }}>
          Runs on the Guide&apos;s model at run time; pin a specific model below by turning this off.
        </p>
      ) : (
        <>
      <Field label="Provider" htmlFor={`${testIdPrefix}-provider`}>
        <Select
          id={`${testIdPrefix}-provider`}
          data-testid={`${testIdPrefix}-provider`}
          value={provider}
          onValueChange={(v) => {
            setProvider(v);
            setModel("");
            setEffortReset(null);
          }}
          options={providerOptions.map((p) => ({ value: p, label: p }))}
        />
      </Field>
      <Field label="Model" htmlFor={`${testIdPrefix}-model`}>
        {modelsError ? (
          <span className="err" role="alert">
            {modelsError}
          </span>
        ) : models === null ? (
          <span className="hint">Loading models…</span>
        ) : (
          <Select
            id={`${testIdPrefix}-model`}
            data-testid={`${testIdPrefix}-model`}
            value={model}
            onValueChange={setModel}
            options={[
              ...(model === "" ? [{ value: "", label: `Pick a ${provider} model…`, disabled: true }] : []),
              ...models.map((m) => ({ value: m.id, label: modelLabel(m) })),
            ]}
          />
        )}
      </Field>
        </>
      )}
      {guide ? (
      <Field label="Effort" htmlFor={`${testIdPrefix}-effort`}>
        <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
          {thinkingError ? (
            <span className="hint" role="status">
              Couldn&apos;t load thinking levels ({thinkingError}) — Default stands.
            </span>
          ) : thinking === null ? (
            <span className="hint settings-thinking">Loading thinking levels…</span>
          ) : (
            <>
              <Select
                id={`${testIdPrefix}-effort`}
                data-testid={`${testIdPrefix}-effort`}
                value={effort}
                onValueChange={(v) => {
                  setEffort(v);
                  setEffortReset(null);
                }}
                title="How hard the model thinks. Default leaves the provider's own setting alone."
                options={[
                  { value: "", label: "Default" },
                  ...thinking.options.map((o) => ({ value: o.value, label: o.name ?? o.value })),
                ]}
              />
              {(() => {
                const current = thinking.options.find((o) => o.value === effort);
                if (current?.description) {
                  return (
                    <span className="hint" data-testid={`${testIdPrefix}-effort-desc`}>
                      {current.description}
                    </span>
                  );
                }
                return null;
              })()}
            </>
          )}
          {effortReset ? (
            <span className="warnline" role="status" data-testid={`${testIdPrefix}-effort-reset`}>
              {effortReset}
            </span>
          ) : null}
        </div>
      </Field>
      ) : null}
      <Field
        label={guide ? "Writing style (optional)" : "Lens"}
        htmlFor={`${testIdPrefix}-lens`}
        help={
          guide
            ? "Tone and wording for everything the Guide writes (guide, cards, slower rewrites, Explain, Ask). Empty means no extra style. The task's own rules stay authoritative."
            : "Who the persona is and what it looks for — applied to every task it performs."
        }
        layout="stacked"
      >
        <textarea
          id={`${testIdPrefix}-lens`}
          data-testid={`${testIdPrefix}-lens`}
          className="ui-input"
          style={{ padding: "8px 12px" }}
          rows={4}
          value={lens}
          onChange={(e) => setLens(e.target.value)}
          placeholder={guide ? "e.g. Short sentences. No jargon…" : "e.g. You are a performance sceptic…"}
        />
      </Field>
      {guide ? (
      <Field
        label="Focus"
        htmlFor={`${testIdPrefix}-focus`}
        help="What this guide looks for and prioritises."
        layout="stacked"
      >
        <textarea
          id={`${testIdPrefix}-focus`}
          data-testid={`${testIdPrefix}-focus`}
          className="ui-input"
          style={{ padding: "8px 12px" }}
          rows={3}
          value={focus}
          onChange={(e) => setFocus(e.target.value)}
          placeholder="e.g. Error paths and retries…"
        />
      </Field>
      ) : null}
      {fixed ? null : (
      <Field
        label="Card instruction (optional)"
        htmlFor={`${testIdPrefix}-card-instruction`}
        help="Overrides the card task's default for this persona. Empty means “write your version”."
        layout="stacked"
      >
        <textarea
          id={`${testIdPrefix}-card-instruction`}
          data-testid={`${testIdPrefix}-card-instruction`}
          className="ui-input"
          style={{ padding: "8px 12px" }}
          rows={3}
          value={cardInstruction}
          onChange={(e) => setCardInstruction(e.target.value)}
          placeholder="e.g. Respond to the card: check its claims…"
        />
      </Field>
      )}
      {fixed ? null : (
      <Field label="Enabled" htmlFor={`${testIdPrefix}-enabled`}>
        <Checkbox
          id={`${testIdPrefix}-enabled`}
          testId={`${testIdPrefix}-enabled`}
          ariaLabel="Enabled"
          checked={enabled}
          onChange={setEnabled}
        />
      </Field>
      )}
      {formError ? (
        <p className="err" role="alert">
          {formError}
        </p>
      ) : null}
      <div className="frow" style={{ gap: 6 }}>
        <Button
          type="button"
          variant="primary"
          size="sm"
          data-testid={`${testIdPrefix}-save`}
          disabled={saving}
          onClick={() => void submit()}
        >
          {saving ? "Saving…" : submitLabel}
        </Button>
        <Button type="button" variant="secondary" size="sm" disabled={saving} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
