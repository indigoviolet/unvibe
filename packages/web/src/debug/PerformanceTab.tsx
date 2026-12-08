/**
 * Debug Performance tab (issue #453): event-loop delay plus the worst
 * operations past the slow threshold (`[slow-op]` server log). Polls
 * `GET /api/debug/perf` while visible.
 */
import { useCallback, useEffect, useState } from "react";
import type { DebugPerfResponse } from "@unvibe/shared";
import { api, friendlyError } from "../api/client.js";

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

  return (
    <section aria-label="Performance">
      <h3>Performance</h3>
      {error ? (
        <p className="err" role="alert">
          Couldn&apos;t load performance data: {error}
        </p>
      ) : null}
      {!data && !error ? <p className="hint">Loading performance data…</p> : null}
      {data ? (
        <>
          <p>
            Event-loop delay: max {formatMs(data.eventLoop.maxMs)}, p99 {formatMs(data.eventLoop.p99Ms)} · RSS{" "}
            {formatMb(data.rssBytes)}
          </p>
          <h4>Slow operations (over 50 ms)</h4>
          {data.slowOps.length === 0 ? (
            <p className="hint">None recorded.</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Operation</th>
                  <th>Worst</th>
                  <th>Times</th>
                  <th>Last</th>
                </tr>
              </thead>
              <tbody>
                {data.slowOps.map((op) => (
                  <tr key={op.label}>
                    <td>
                      <code>{op.label}</code>
                    </td>
                    <td>{formatMs(op.ms)}</td>
                    <td>{op.count}</td>
                    <td>{formatTime(op.at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      ) : null}
    </section>
  );
}
