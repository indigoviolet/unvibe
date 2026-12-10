/**
 * Personas outside Settings (issue #468): the start-page review rows
 * and the review bar show an alternate review's emoji (looked up by
 * the review's guide persona id), and the Re-do menu lists the
 * guide-capable ones. One fetch per mount through `api.settings`;
 * failure reads as an empty list (marks hidden), never a broken page.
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
        if (!cancelled) setPersonas([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return personas;
}
