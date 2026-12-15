/**
 * Documents screen (`/documents`, issue #222): the pasted-Markdown
 * document form (any number of context repos) plus the list of existing
 * document reviews. Document reviews live here, never on the PR start
 * page; the top bar's home link returns there.
 */
import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import type { Repo, ReviewSummary } from "@unvibe/shared";
import { api } from "../api/client.js";
import { Button } from "../ui/index.js";
import { Toast } from "../floating/Toast.js";
import { ScreenTopBar } from "../shell/ScreenTopBar.js";
import { clearKeptSnapshot } from "../review/keptSnapshot.js";
import { DocumentForm, SessionRow, timeAgo } from "./StartPage.js";

export function DocumentsPage(): React.JSX.Element {
  const navigate = useNavigate();
  const [repos, setRepos] = useState<Repo[]>([]);
  const [sessions, setSessions] = useState<ReviewSummary[] | null>(null);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [docOpen, setDocOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  // Issue #484: per-row in-flight removals, mirroring the start page —
  // one row's DELETE never blocks another row here either.
  const [deleting, setDeleting] = useState<ReadonlySet<string>>(new Set());
  // Issue #422: Markdown docs is experimental. While off, the document
  // form and the Documents list show the notice instead; the Web pages
  // group (#322 panel threads) stays. Read on mount — a remount (any
  // navigation) picks up a flipped toggle without a reload.
  const [docsOn, setDocsOn] = useState(false);
  useEffect(() => {
    let cancelled = false;
    api
      .settings()
      .then((s) => {
        if (!cancelled) setDocsOn(s.experimental?.markdownDocs === true);
      })
      .catch(() => {
        if (!cancelled) setDocsOn(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    api
      .repos()
      .then((r) => {
        if (!cancelled) setRepos(r.repos);
      })
      .catch(() => {
        // Repos stay empty; the form surfaces the failure on create.
      });
    api
      .reviews()
      .then((r) => {
        if (cancelled) return;
        setSessions(r.reviews);
        setSessionsError(null);
      })
      .catch(() => {
        if (!cancelled) setSessionsError("Couldn't load your documents.");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // #346: shared inline confirm — the work runs on ✓, the row
  // disappears after the "✓ Confirmed" flash; a rejection stays
  // inline in the pill (retry or cancel), so no toast here.
  const removeSession = useCallback(async (id: string) => {
    setDeleting((prev) => new Set(prev).add(id));
    try {
      await api.deleteReview(id);
      // Issue #450: the review is gone server-side — its kept snapshot
      // must not paint on a reopened URL.
      void clearKeptSnapshot(id);
    } catch (err) {
      setDeleting((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      setConfirmDelete(id);
      throw err;
    }
  }, []);

  const handleConfirmDeleteChange = useCallback((id: string, open: boolean) => {
    setConfirmDelete((prev) => (open ? id : prev === id ? null : prev));
  }, []);

  const sessionRemoved = useCallback((id: string) => {
    setDeleting((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    setSessions((prev) => (prev ? prev.filter((s) => s.id !== id) : prev));
    setConfirmDelete((prev) => (prev === id ? null : prev));
  }, []);

  const docs = (sessions ?? []).filter((s) => s.kind === "document");
  const webs = (sessions ?? []).filter((s) => s.kind === "web");

  return (
    <div className="app">
      <Toast />
      <ScreenTopBar crumbs={[{ label: "Documents" }]} showBadge />
      <main className="col" style={{ padding: 24 }}>
        <div className="doc" style={{ maxWidth: 760 }}>
          {docsOn ? (
            <>
              <h1 className="divider">Document</h1>
              {docOpen ? (
                <DocumentForm repos={repos} onCreated={(id) => navigate(`/review/${id}`)} />
              ) : (
                <p className="hint">
                  Review a pasted Markdown document with repos as context.{" "}
                  <Button variant="quiet" size="sm" type="button" onClick={() => setDocOpen(true)}>
                    New document review
                  </Button>
                </p>
              )}

              <h1 className="divider">Documents</h1>
              {sessions === null && !sessionsError ? (
                <p className="hint">Loading documents…</p>
              ) : sessionsError ? (
                <p className="hint" role="alert">
                  {sessionsError}
                </p>
              ) : (
                <div aria-label="Documents" style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  {docs.map((s) => (
                    <SessionRow
                      key={s.id}
                      s={s}
                      opening={null}
                      deleting={deleting.has(s.id)}
                      confirmDelete={confirmDelete}
                      onConfirmDeleteChange={handleConfirmDeleteChange}
                      removeSession={removeSession}
                      sessionRemoved={sessionRemoved}
                      onOpen={() => navigate(`/review/${s.id}`)}
                    />
                  ))}
                  {docs.length === 0 ? (
                    <p className="hint" data-testid="documents-empty">
                      No documents yet. Paste one above to start a review.
                    </p>
                  ) : null}
                </div>
              )}
            </>
          ) : (
            <p className="hint" role="note" data-testid="documents-experimental-notice">
              Markdown docs is an experimental feature; turn it on in{" "}
              <Link to="/settings?tab=experimental">Settings → Experimental</Link>.
            </p>
          )}

          <h1 className="divider">Web pages</h1>
          {sessions === null ? (
            <p className="hint">Loading web pages…</p>
          ) : (
            <div aria-label="Web pages" data-testid="documents-web-group" style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              {webs.map((s) => (
                <div key={s.id} className="ci" data-testid="web-thread-row">
                  <button className="cj" type="button" onClick={() => navigate(`/review/${s.id}`)}>
                    <span className="cw">
                      {s.webHost ?? ""} · {s.webQuestions ?? 0} question{(s.webQuestions ?? 0) === 1 ? "" : "s"} · {timeAgo(s.lastOpened)}
                    </span>
                    <span className="cx2">{s.title || s.webHost || "Web page"}</span>
                  </button>
                </div>
              ))}
              {webs.length === 0 ? (
                <p className="hint" data-testid="documents-web-empty">
                  No web-page threads yet. Ask from the side panel on any page.
                </p>
              ) : null}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
