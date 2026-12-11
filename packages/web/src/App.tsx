import { useEffect, useState } from "react";
import type { DataFormatStatusResponse } from "@unvibe/shared";
import { DataFormatNotice } from "./data-format/DataFormatNotice.js";
import { BrowserRouter, HashRouter, Navigate, Route, Routes, useNavigate } from "react-router";
import { STATIC_DEMO } from "./demo.js";
import { api } from "./api/client.js";
import { syncUiThemeFromSettings } from "./theme/theme.js";
import { RouteShellBoundary } from "./components/ErrorBoundary.js";
import { DebugPageRoute, DemoDebugRedirect } from "./debug/DebugPage.js";
import { OpenConfirmPage } from "./open/OpenConfirmPage.js";
import { BriefConfirmPage } from "./brief/BriefConfirmPage.js";
import { ReviewRoute } from "./ReviewRoute.js";
import { SettingsPage } from "./settings/SettingsPage.js";
import { StartPage } from "./start/StartPage.js";
import { DocumentsPage } from "./start/DocumentsPage.js";
import { DoctorPage } from "./doctor/DoctorPage.js";

/** Issue #475 phase 2: the start page with the real brief entry. */
function StartWithBrief(): React.JSX.Element {
  const navigate = useNavigate();
  return (
    <StartPage
      onBuildDesignBrief={(repoId, c) => {
        if (c.prNumber === undefined) return;
        navigate(`/brief/confirm?repo=${encodeURIComponent(repoId)}&pr=${c.prNumber}`);
      }}
    />
  );
}

export function App() {
  // #311: a stored-format mismatch gates the whole app on the reset
  // notice — the normal UI never renders against unreadable data.
  const [format, setFormat] = useState<DataFormatStatusResponse | null>(null);
  useEffect(() => {
    let cancelled = false;
    api
      .dataFormat()
      .then((s) => {
        if (!cancelled) setFormat(s);
      })
      .catch(() => {
        // Unreachable service: the normal UI's own errors stand.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // UI theme (issue #196): the boot script applied the mirrored theme
  // before first paint; reconcile with the persisted setting once known
  // (a theme saved in another browser, or a cleared mirror, wins here).
  useEffect(() => {
    let cancelled = false;
    api
      .settings()
      .then((s) => {
        if (!cancelled) syncUiThemeFromSettings(s.uiTheme);
      })
      .catch(() => {
        // Settings unreachable: the boot theme stands.
      });
    return () => {
      cancelled = true;
    };
  }, []);
  if (format?.state === "mismatch")
    return (
      <BrowserRouter>
        <DataFormatNotice status={format} />
      </BrowserRouter>
    );
  // Static demo (#334): hash routing works from any static subpath
  // (`/demo`), and `/` opens the demo review straight away.
  if (STATIC_DEMO)
    return (
      <HashRouter>
        <RouteShellBoundary>
          <Routes>
            <Route path="/" element={<Navigate to="/review/demo" replace />} />
            <Route path="/documents" element={<DocumentsPage />} />
            {/* Splat: the guide keeps its page in the URL (`/review/:id/page/:pageId`). */}
            {/* Static `debug` outranks the splat: hidden in the static demo
                (#334, fixture internals) — back to the review. */}
            <Route
              path="/review/:id/debug"
              element={STATIC_DEMO ? <DemoDebugRedirect /> : <DebugPageRoute />}
            />
            <Route path="/review/:id/*" element={<ReviewRoute />} />
            <Route path="/settings" element={<SettingsPage />} />
            {/* No doctor on the static demo (#334, local-machine
                internals) — back to Settings. */}
            <Route path="/doctor" element={<Navigate replace to="/settings" />} />
          </Routes>
        </RouteShellBoundary>
      </HashRouter>
    );
  return (
    <BrowserRouter>
      <RouteShellBoundary>
        <Routes>
        <Route path="/" element={<StartWithBrief />} />
        <Route path="/documents" element={<DocumentsPage />} />
        {/* #335: the confirm step for plain `/open?pr=…` links (the service redirects here when no review exists yet). */}
        <Route path="/open/confirm" element={<OpenConfirmPage />} />
        {/* #475: the confirm step before building a design brief. */}
        <Route path="/brief/confirm" element={<BriefConfirmPage />} />
        {/* Splat: the guide keeps its page in the URL (`/review/:id/page/:pageId`). */}
        {/* Static `debug` outranks the splat: the per-review debug page. */}
        <Route path="/review/:id/debug" element={<DebugPageRoute />} />
        <Route path="/review/:id/*" element={<ReviewRoute />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/doctor" element={<DoctorPage />} />
        </Routes>
      </RouteShellBoundary>
    </BrowserRouter>
  );
}
