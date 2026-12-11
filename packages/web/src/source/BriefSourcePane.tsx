/**
 * Source pane for design-brief reviews (issue #475): `PRs` and `Files`
 * tabs instead of the PR description / diff / Submit tabs. The PRs tab
 * lists every pinned PR (link, title, state, author, pinned note); the
 * Files tab lists changed file paths grouped by repo. No diffs, no
 * Submit — the brief is read-only and nothing is ever posted.
 */
import { useState } from "react";
import type { BriefContent } from "@unvibe/shared";

export function BriefSourcePane({ brief }: { brief: BriefContent }): React.JSX.Element {
  const [tab, setTab] = useState<"prs" | "files">("prs");
  const repos: { key: string; files: string[] }[] = [];
  for (const p of brief.prs) {
    const key = `${p.owner}/${p.name}`;
    let group = repos.find((g) => g.key === key);
    if (!group) {
      group = { key, files: [] };
      repos.push(group);
    }
    for (const f of p.files ?? []) {
      if (!group.files.includes(f)) group.files.push(f);
    }
  }
  return (
    <>
      <div className="rstick">
        <div className="tabs" role="tablist">
          <button
            className="tab"
            role="tab"
            type="button"
            aria-selected={tab === "prs"}
            onClick={() => setTab("prs")}
          >
            PRs
          </button>
          <button
            className="tab"
            role="tab"
            type="button"
            aria-selected={tab === "files"}
            onClick={() => setTab("files")}
          >
            Files
          </button>
        </div>
      </div>
      {tab === "prs" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 13, padding: "0 var(--space-4) 40px" }}>
          {brief.prs.map((p) => (
            <div key={`${p.repoId}#${p.prNumber}`}>
              <a className="brief-ref" href={`https://github.com/${p.owner}/${p.name}/pull/${p.prNumber}`}>                {p.owner}/{p.name}#{p.prNumber}
              </a>
              <div className="hint">{p.title}</div>
              <div className="hint">
                {(p.state ?? "").toLowerCase()} · by {p.author} · pinned at current head
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 13, padding: "0 var(--space-4) 40px" }}>
          {repos.map((g) => (
            <div key={g.key}>
              <h3
                style={{
                  fontSize: 13,
                  textTransform: "uppercase",
                  letterSpacing: ".04em",
                  color: "var(--muted)",
                  margin: "12px 0 6px",
                }}
              >
                {g.key}
              </h3>
              {g.files.length > 0 ? (
                g.files.map((f) => (
                  <div key={f} style={{ fontFamily: "var(--mono)", fontSize: 12.5 }}>
                    {f}
                  </div>
                ))
              ) : (
                <div className="hint">No changed files recorded.</div>
              )}
            </div>
          ))}
        </div>
      )}
    </>
  );
}
