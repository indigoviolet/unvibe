/**
 * Debug Performance tab (issue #453): event-loop delay plus the worst
 * operations past the slow threshold (`[slow-op]` server log). Polls
 * `GET /api/debug/perf` while visible.
 */
import { useCallback, useEffect, useState } from "react";
import type { DebugPerfResponse } from "@unvibe/shared";
import { api, friendlyError } from "../api/client.js";
import { Card } from "../ui/index.js";

/** Table cells: room between columns; numbers right-aligned. */
const cell: React.CSSProperties = { padding: "4px 16px 4px 0", textAlign: "left", verticalAlign: "baseline" };
const num: React.CSSProperties = { ...cell, textAlign: "right", fontVariantNumeric: "tabular-nums" };

function formatMs(ms: number): string {
  return ms < 10 ? `${ms.toFixed(1)} ms` : `${Math.round(ms)} ms`;
}

function formatMb(bytes: number): string {
  return `${(bytes / 1048576).toFixed(0)} MB`;
}

function formatTime(at: number): string {
  try {
    return new Date(at).toLocaleTimeString();
  } catch {
    return "";
  }
}

export function PerformanceTab(): React.JSX.Element {
  const [data, setData] = useState<DebugPerfResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api.perf());
      setError(null);
    } catch (err) {
      setError(friendlyError(err));
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 2000);
    return () => clearInterval(timer);
  }, [load]);

  // Same framing as the Jobs tab: one plain card, the tab names the section.
  return (
    <section aria-label="Performance">
      <Card variant="plain" style={{ padding: "10px 14px" }}>
        {error ? (
          <p className="err" role="alert">
            Couldn&apos;t load performance data: {error}
          </p>
        ) : null}
        {!data && !error ? <p className="hint">Loading performance data…</p> : null}
        {data ? (
          <>
            <p data-testid="perf-summary">
              Event-loop delay: max {formatMs(data.eventLoop.maxMs)}, p99 {formatMs(data.eventLoop.p99Ms)} · RSS{" "}
              {formatMb(data.rssBytes)}
            </p>
            <p style={{ marginTop: 12, fontWeight: 600 }}>
              Slow operations (over 50 ms)
            </p>
            {data.slowOps.length === 0 ? (
              <p className="hint">None recorded.</p>
            ) : (
              <table style={{ borderCollapse: "collapse", marginTop: 4 }}>
                <thead>
                  <tr className="hint">
                    <th style={cell}>Operation</th>
                    <th style={num}>Worst</th>
                    <th style={num}>Times</th>
                    <th style={cell}>Last</th>
                  </tr>
                </thead>
                <tbody>
                  {data.slowOps.map((op) => (
                    <tr key={op.label}>
                      <td style={cell}>
                        <code>{op.label}</code>
                      </td>
                      <td style={num}>{formatMs(op.ms)}</td>
                      <td style={num}>{op.count}</td>
                      <td style={cell}>{formatTime(op.at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        ) : null}
      </Card>
    </section>
  );
}
