/**
 * Limits and budgets (PRD §4.14): concurrent sessions per provider, inline
 * size budget, base-rebuild thresholds, cache lifetime, idle-exit minutes.
 * Validation errors from `PUT /api/settings` (400 `{ errors }`) are shown
 * inline under the field they name.
 */
import { useState } from "react";
import type { Settings } from "@unvibe/shared";
import { api, friendlyError } from "../api/client.js";
import { Button, Card, Checkbox, Field as UiField, Input } from "../ui/index.js";

export interface Field {
  key: keyof Settings;
  label: string;
  hint: string;
  step?: string;
  /** Stored as ms, edited in minutes (#201). */
  minutes?: boolean;
  /** Unit shown beside the number field (#328); width is shared. */
  unit?: string;
}
/** ms -> minutes for the control; minutes -> ms on save. */
export const msToMinutes = (ms: number): number => ms / 60000;
export const minutesToMs = (minutes: number): number => Math.round(minutes * 60000);

const FIELDS: Field[] = [
  { key: "sessionsPerProvider", label: "Agent sessions at once, per provider", hint: "Up to this many main-model sessions and up to this many small-model sessions at once, for each provider. 1 to 32. Default 16." },
  { key: "hunkSummaryLimit", label: "Hunk summaries written automatically", hint: "At most this many hunk summaries are written automatically per review version, real code first. 0 means none — every summary is on demand. Default 50.", unit: "hunks" },
  { key: "promptSizeLimitTokens", label: "Prompt size limit", hint: "Sized for 1M-window models; lower it for 272K-window models such as GPT. Default 400,000.", unit: "tokens" },
  { key: "inlineBudgetTokens", label: "Include full diff up to", hint: "Above this, the agent fetches code with its tools instead of getting it all up front. Default 200,000.", unit: "tokens" },
  { key: "rebuildSupersededRatio", label: "Rebuild the agent's context when this share of it is out of date", hint: "Above 0, up to 1. Default 0.2.", step: "0.01" },
  { key: "rebuildAppendedTokens", label: "Rebuild the agent's context after this many added tokens", hint: "Default 10,000.", unit: "tokens" },
  { key: "cacheLifetimeMs", label: "Close idle agent sessions after", hint: "Default 5 min.", minutes: true, unit: "minutes" },
  { key: "idleExitMinutes", label: "Stop the service when idle for", hint: "0 means never. Default 10.", unit: "minutes" },
];

export function LimitsSection({
  settings,
  onSaved,
}: {
  settings: Settings;
  onSaved: (next: Settings) => void;
}): React.JSX.Element {
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [toggling, setToggling] = useState(false);

  const value = (f: Field): string => {
    if (draft[f.key] !== undefined) return draft[f.key];
    const raw = settings[f.key] as number;
    return String(f.minutes ? msToMinutes(raw) : raw);
  };

  const save = async (): Promise<void> => {
    setSaving(true);
    setErrors([]);
    setSavedAt(null);
    const patch: Record<string, number> = {};
    for (const f of FIELDS) {
      const raw = (draft[f.key] ?? "").trim();
      if (raw === "") continue;
      const n = Number(raw);
      if (!Number.isFinite(n)) {
        setErrors([`${f.label}: enter a number`]);
        setSaving(false);
        return;
      }
      patch[f.key] = f.minutes ? minutesToMs(n) : n;
    }
    try {
      const next = await api.saveSettings(patch);
      onSaved(next);
      setDraft({});
      setSavedAt("Saved");
    } catch (err) {
      setErrors(putErrors(err));
    } finally {
      setSaving(false);
    }
  };

  const toggleAutoGoDeeper = async (): Promise<void> => {
    setToggling(true);
    setErrors([]);
    try {
      const next = await api.saveSettings({ autoGoDeeper: !settings.autoGoDeeper });
      onSaved(next);
    } catch (err) {
      setErrors(putErrors(err));
    } finally {
      setToggling(false);
    }
  };

  return (
    <section aria-label="Limits">
      <Card variant="raised">
        <div className="ui-fields">
          <UiField
            label="Write go-deeper cards automatically"
            htmlFor="auto-go-deeper-toggle"
            help="When on, each go-deeper card is written in the background once the guide is ready. When off, a card is written only when you click Generate."
          >
            <Checkbox
              id="auto-go-deeper-toggle"
              testId="auto-go-deeper-toggle"
              ariaLabel="Write go-deeper cards automatically"
              checked={settings.autoGoDeeper === true}
              disabled={toggling}
              onChange={() => void toggleAutoGoDeeper()}
            />
          </UiField>
        {FIELDS.map((f) => (
          <UiField
            key={f.key}
            label={f.label}
            htmlFor={`limit-${f.key}`}
            help={f.hint}
            status={errors
              .filter((m) => m.startsWith(String(f.key)) || m.startsWith(f.label))
              .map((m) => (
                <span className="err" role="alert" key={m}>
                  {labelError(f, m)}
                </span>
              ))}
          >
            <span className="ui-numunit">
              <Input
                id={`limit-${f.key}`}
                type="number"
                step={f.step ?? "1"}
                value={value(f)}
                onChange={(e) => setDraft((d) => ({ ...d, [f.key]: e.target.value }))}
              />
              <span className="ui-unit">{f.unit ?? ""}</span>
            </span>
          </UiField>
        ))}
        {errors
          .filter((m) => !FIELDS.some((f) => m.startsWith(String(f.key)) || m.startsWith(f.label)))
          .map((m) => (
            <p className="err" role="alert" key={m}>
              {m}
            </p>
          ))}
        </div>
        <div className="frow" style={{ gap: 8, marginTop: "var(--space-5)" }}>
          <Button variant="primary" type="button" disabled={saving} onClick={() => void save()}>
            {saving ? "Saving…" : "Save limits"}
          </Button>
          {savedAt ? <span className="hint">{savedAt}</span> : null}
        </div>
      </Card>
    </section>
  );
}

/**
 * Validation errors from the service start with the internal key
 * ("sessionsPerProvider must be …", issue #86 finding 11): show the
 * field's label instead, keeping the rest of the message. Messages that
 * already start with the label (client-side checks) pass through.
 */
export function labelError(f: Field, message: string): string {
  const key = String(f.key);
  if (message.startsWith(key)) {
    return `${f.label}: ${message.slice(key.length).replace(/^[\s:]+/, "")}`;
  }
  return message;
}

/** `PUT /api/settings` 400s carry `{ errors: string[] }` inside the message. */
export function putErrors(err: unknown): string[] {
  const msg = err instanceof Error ? err.message : String(err);
  const body = msg.match(/\{.*\}$/)?.[0];
  if (body) {
    try {
      const parsed = JSON.parse(body) as { errors?: string[]; error?: string };
      if (Array.isArray(parsed.errors)) return parsed.errors.map(String);
      if (parsed.error) return [parsed.error];
    } catch {
      // Fall through.
    }
  }
  return [friendlyError(err)];
}
