/**
 * Design-brief confirm screen (issue #475): `GET /brief/confirm?repo=<id>&pr=<n>`.
 *
 * Expands the starting PR to its full stack (via `POST /api/briefs/expand`),
 * grouped by repo in stack order, each PR removable. A companion PR URL
 * expands to its own stack the same way; an unregistered repo is cloned
 * first through the normal add-repo path. Limits (3 repos, 15 PRs) show as
 * a red live count only once a limit is reached, with Build disabled past
 * them. The page is gated on
 * Settings → Experimental → Design brief.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { parseOpenPrUrl, stackColorIndex } from "@unvibe/shared";
import type { BriefExpandPr, PrStackInfo } from "@unvibe/shared";
import { api, friendlyError } from "../api/client.js";
import { ScreenTopBar } from "../shell/ScreenTopBar.js";
import { Button, Card } from "../ui/index.js";
import { StackBadge } from "../start/StackBadge.js";

interface ConfirmPr extends BriefExpandPr {
  /** The entry PR the confirm screen started from. */
  startedHere?: boolean;
}

interface ConfirmGroup {
  repo: { id: string; owner: string; name: string };
  prs: ConfirmPr[];
}

/** Stack info for the confirm rows' badge pill (stack order, base first). */
function stackInfoFor(group: ConfirmGroup, pr: number): PrStackInfo {
  const root = group.prs[0]?.pr ?? pr;
  return {
    position: group.prs.findIndex((p) => p.pr === pr) + 1,
    size: group.prs.length,
    rootNumber: root,
    colorIndex: stackColorIndex(`${group.repo.owner}/${group.repo.name}#${root}`),
    source: group.prs[0]?.stackSource ?? "inferred",
    members: group.prs.map((p) => ({
      number: p.pr,
      title: p.title || `PR #${p.pr}`,
      headRefName: p.headRef ?? "",
      baseRefName: p.baseRef ?? "",
    })),
    baseRefName: group.prs[0]?.baseRef ?? "",
  };
}

const MAX_PRS = 15;
const MAX_REPOS = 3;

function countPrs(groups: ConfirmGroup[]): number {
  return groups.reduce((n, g) => n + g.prs.length, 0);
}

export function BriefConfirmPage(): React.JSX.Element {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const repoId = params.get("repo") ?? "";
  const prNumber = Number(params.get("pr") ?? "");
  const [gate, setGate] = useState<boolean | null>(null);
  const [groups, setGroups] = useState<ConfirmGroup[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [companion, setCompanion] = useState("");
  const [adding, setAdding] = useState(false);
  const [building, setBuilding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    let cancelled = false;
    (async () => {
      try {
        const settings = await api.settings();
        if (cancelled) return;
        if (settings.experimental?.designBrief !== true) {
          setGate(false);
          setLoading(false);
          return;
        }
        setGate(true);
        if (!repoId || !Number.isInteger(prNumber)) {
          setLoadError("Missing repo or PR: open a brief from a PR row.");
          setLoading(false);
          return;
        }
        const expanded = await api.briefsExpand({ repoId, pr: prNumber });
        if (cancelled) return;
        setGroups([
          {
            repo: expanded.repo,
            prs: expanded.prs.map((p) => ({ ...p, startedHere: p.pr === prNumber })),
          },
        ]);
      } catch (err) {
        if (!cancelled) setLoadError(`Couldn't load the PR set: ${friendlyError(err)}`);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [repoId, prNumber]);

  const removePr = useCallback((repoIdToRemove: string, prToRemove: number) => {
    setGroups((prev) => {
      if (!prev) return prev;
      return prev
        .map((g) =>
          g.repo.id === repoIdToRemove ? { ...g, prs: g.prs.filter((p) => p.pr !== prToRemove) } : g,
        )
        .filter((g) => g.prs.length > 0);
    });
  }, []);

  const addCompanion = useCallback(async () => {
    const raw = companion.trim();
    if (!raw || adding) return;
    let parsed: { owner: string; name: string; prNumber?: number };
    try {
      parsed = parseOpenPrUrl(raw);
    } catch (err) {
      setError(`Couldn't read that URL: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    if (parsed.prNumber === undefined) {
      setError("That URL names no pull request: paste a PR URL like https://github.com/owner/name/pull/123.");
      return;
    }
    setAdding(true);
    setError(null);
    try {
      const repos = await api.repos();
      const known = repos.repos.find((r) => r.owner === parsed.owner && r.name === parsed.name);
      let targetRepoId = known?.id;
      if (!targetRepoId) {
        const added = await api.addRepo({ url: `${parsed.owner}/${parsed.name}` });
        const created = added.repos.find((r) => r.owner === parsed.owner && r.name === parsed.name);
        targetRepoId = created?.id;
        if (!targetRepoId) throw new Error(`couldn't add ${parsed.owner}/${parsed.name}`);
      }
      const expanded = await api.briefsExpand({ repoId: targetRepoId, pr: parsed.prNumber });
      setGroups((prev) => {
        const next = [...(prev ?? [])];
        const at = next.findIndex((g) => g.repo.id === expanded.repo.id);
        const prs = expanded.prs.map((p) => ({ ...p }));
        if (at >= 0) {
          const have = new Set(next[at].prs.map((p) => p.pr));
          next[at] = { ...next[at], prs: [...next[at].prs, ...prs.filter((p) => !have.has(p.pr))] };
        } else {
          next.push({ repo: expanded.repo, prs });
        }
        return next;
      });
      setCompanion("");
    } catch (err) {
      setError(`Couldn't add that stack: ${friendlyError(err)}`);
    } finally {
      setAdding(false);
    }
  }, [companion, adding]);

  const build = useCallback(async () => {
    if (!groups || building) return;
    setBuilding(true);
    setError(null);
    try {
      const snap = await api.createBrief({
        prs: groups.flatMap((g) => g.prs.map((p) => ({ repoId: g.repo.id, pr: p.pr }))),
      });
      navigate(`/review/${snap.review.id}`);
    } catch (err) {
      setBuilding(false);
      setError(`Couldn't build the brief: ${friendlyError(err)}`);
    }
  }, [groups, building, navigate]);

  const totalPrs = groups ? countPrs(groups) : 0;
  const totalRepos = groups ? groups.length : 0;
  const overLimit = totalPrs > MAX_PRS || totalRepos > MAX_REPOS;
  const atLimit = totalPrs >= MAX_PRS || totalRepos >= MAX_REPOS;

  return (
    <div className="app start">
      <ScreenTopBar showBadge />
      {/* Start-page disco-ball art (#281): static, pointer-transparent. */}
      <div className="start-watermark" aria-hidden="true">
        <img src={`${import.meta.env.BASE_URL}disco-ball.svg`} alt="" />
      </div>
      <main className="col" style={{ padding: 24 }}>
        <div className="doc" style={{ maxWidth: 720 }} data-testid="brief-confirm">
          <Card variant="plain" style={{ padding: "12px 16px" }}>
            <h1 style={{ marginTop: 0 }}>Build design brief</h1>
            {gate === false ? (
              <>
                <p>
                  Design brief is experimental and currently off. Turn it on in Settings → Experimental to
                  build a brief.
                </p>
                <div className="frow" style={{ gap: 8, alignItems: "center" }}>
                  <Button variant="secondary" type="button" onClick={() => navigate("/settings?tab=experimental")}>
                    Open settings
                  </Button>
                  <Button variant="secondary" type="button" onClick={() => navigate("/")}>
                    Back to the start page
                  </Button>
                </div>
              </>
            ) : loading || groups === null ? (
              <p className="hint" role="status">
                {loadError ?? "Loading the PR set…"}
              </p>
            ) : (
              <>
                <p>Confirm the PRs to include. Each is pinned at its current head.</p>
                {groups.map((g) => (
                  <div key={g.repo.id}>
                    <h2
                      style={{
                        fontSize: 14,
                        fontWeight: 600,
                        margin: "18px 0 2px",
                      }}
                    >
                      {g.repo.owner}/{g.repo.name}
                    </h2>
                    <p className="hint" style={{ margin: "0 0 6px" }}>
                      {g.prs.length > 1 ? (
                        <>Stack expanded{groups[0] === g ? ` from #${prNumber}` : " from the pasted PR"} · in stack
                        order, base first.</>
                      ) : (
                        // Lone PR: just the origin. The row itself keeps
                        // its own "started here" marker.
                        <>From #{g.prs[0].pr}.</>
                      )}
                    </p>
                    <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                      {g.prs.map((p) => (
                        <div className="ci" key={p.pr}>
                          <div className="cj" style={{ minWidth: 0 }}>
                            <span className="cw">
                              <a
                                href={`https://github.com/${g.repo.owner}/${g.repo.name}/pull/${p.pr}`}
                                target="_blank"
                                rel="noreferrer"
                              >
                                #{p.pr}
                              </a>
                              {/* #483: start-page row rules — no repeated
                                  owner/name prefix under the group heading,
                                  and the stack badge sits inline on this
                                  meta line in `.rowbadges` after the #N
                                  link (as in ChangeRow/SessionRow); the
                                  right side below holds only Remove. The
                                  wrapper collapses for a lone PR. */}
                              <span className="rowbadges">
                                {g.prs.length > 1 ? (
                                  <StackBadge info={stackInfoFor(g, p.pr)} currentNumber={p.pr} />
                                ) : null}
                              </span>
                              {` · ${p.author || "unknown"} · ${(p.state || "unknown").toLowerCase()}`}
                              {p.startedHere ? (
                                <>
                                  {" · "}<span className="hint">started here</span>
                                </>
                              ) : null}
                            </span>
                            <button className="cj-open" type="button" title={p.title}>
                              <span className="cx2">{p.title || `PR #${p.pr}`}</span>
                            </button>
                          </div>
                          <div className="frow" style={{ gap: 6, alignItems: "center", flex: "none" }}>
                            <Button
                              variant="quiet"
                              size="sm"
                              type="button"
                              aria-label={`Remove ${g.repo.owner}/${g.repo.name}#${p.pr} from the set`}
                              onClick={() => removePr(g.repo.id, p.pr)}
                            >
                              Remove
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
                <h2 style={{ fontSize: 14, fontWeight: 600, margin: "18px 0 2px" }}>Paste a companion PR URL</h2>
                <p className="hint" style={{ margin: "0 0 6px" }}>
                  One companion repo at a time; each pasted PR expands to its own stack. A repo that
                  isn&apos;t cloned is cloned when it&apos;s added.
                </p>
                <div className="frow" style={{ display: "flex", gap: 6, flexWrap: "nowrap", width: "100%" }}>
                  <input
                    type="text"
                    aria-label="Paste a companion PR URL"
                    placeholder="https://github.com/owner/name/pull/123"
                    className="ui-input"
                    value={companion}
                    onChange={(e) => setCompanion(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void addCompanion();
                    }}
                    style={{ flex: "1 1 auto", minWidth: 0, maxWidth: "none" }}
                  />
                  <Button
                    variant="secondary"
                    type="button"
                    onClick={() => void addCompanion()}
                    disabled={adding || companion.trim() === ""}
                  >
                    {adding ? "Adding…" : "Add stack"}
                  </Button>
                </div>
                <div className="frow" style={{ gap: 8, alignItems: "center", marginTop: 16 }}>
                  <Button
                    variant="primary"
                    type="button"
                    onClick={() => void build()}
                    disabled={building || totalPrs === 0 || overLimit}
                    data-testid="brief-confirm-build"
                  >
                    {building ? "Building…" : "Build brief"}
                  </Button>
                  <Button variant="secondary" type="button" onClick={() => navigate("/")} disabled={building}>
                    Cancel
                  </Button>
                  {atLimit ? (
                    <span
                      className="hint"
                      aria-live="polite"
                      data-testid="brief-confirm-count"
                      style={{ color: "var(--warn)" }}
                    >
                      {totalPrs} of {MAX_PRS} PRs · {totalRepos} of {MAX_REPOS} repos
                    </span>
                  ) : null}
                </div>
                {overLimit ? (
                  <p
                    className="hint"
                    role="alert"
                    style={{ marginTop: 8, marginBottom: 0, color: "var(--warn)" }}
                  >
                    Too many for one brief: remove PRs until the set fits (at most {MAX_PRS} PRs across{" "}
                    {MAX_REPOS} repos).
                  </p>
                ) : null}
                {error ?? loadError ? (
                  <p className="hint" role="alert" style={{ marginTop: 12, marginBottom: 0 }}>
                    {error ?? loadError}
                  </p>
                ) : null}
              </>
            )}
          </Card>
        </div>
      </main>
    </div>
  );
}
