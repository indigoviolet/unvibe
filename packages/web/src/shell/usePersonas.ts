/**
 * Personas outside Settings (issue #468): the start-page review rows
 * and the review bar show an alternate review's emoji (looked up by
 * the review's guide persona id), and the Re-do menu lists the
 * guide-capable ones. One fetch per mount through `api.settings`.
 * Null while loading AND on failure: a review whose persona is absent
 * from loaded settings shows the deleted-persona ghost (issue #468),
 * so failure must never read as an empty list (every alternate row
 * would ghost). Failure hides the marks instead, never a broken page.
 */
import { useEffect, useState } from "react";
import type { Persona } from "@unvibe/shared";
import { api } from "../api/client.js";

export function usePersonas(): Persona[] | null {
  const [personas, setPersonas] = useState<Persona[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    api
      .settings()
      .then((r) => {
        if (!cancelled) setPersonas(r.personas ?? []);
      })
      .catch(() => {
        // Stay null: loaded-but-absent means a deleted persona (ghost),
        // so an empty list here would ghost every alternate row.
        if (!cancelled) setPersonas(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return personas;
}
