import { lazy, Suspense } from "react";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { ProtectedRoute } from "./components/ProtectedRoute";
import { LoginPage } from "./routes/LoginPage";
import { DashboardPage } from "./routes/DashboardPage";
import { SongsLibraryPage } from "./routes/SongsLibraryPage";
import { JinglesLibraryPage } from "./routes/JinglesLibraryPage";
import { AdsLibraryPage } from "./routes/AdsLibraryPage";
import { VoiceTrackPage } from "./routes/VoiceTrackPage";
import { PodcastsLibraryPage } from "./routes/PodcastsLibraryPage";
import { CategoriesPage } from "./routes/CategoriesPage";
import { QueuePage } from "./routes/QueuePage";
import { SchedulePage } from "./routes/SchedulePage";
import { ClockWheelsListPage } from "./routes/ClockWheelsListPage";
import { ClockWheelEditorPage } from "./routes/ClockWheelEditorPage";
import { ExternalStreamsPage } from "./routes/ExternalStreamsPage";
import { QueueRulesPage } from "./routes/QueueRulesPage";
import { StationSettingsPage } from "./routes/StationSettingsPage";
import { WebPlayerSettingsPage } from "./routes/WebPlayerSettingsPage";
import { StreamSettingsPage } from "./routes/StreamSettingsPage";
import { ScratchPadSettingsPage } from "./routes/ScratchPadSettingsPage";
import { SystemStatusPage } from "./routes/SystemStatusPage";
import { AccountSecurityPage } from "./routes/AccountSecurityPage";
import { UsersPage } from "./routes/UsersPage";
import { AuditPage } from "./routes/AuditPage";
import { ReportsPage } from "./routes/ReportsPage";
import { ListenersPage } from "./routes/ListenersPage";
import { NotFoundPage } from "./routes/NotFoundPage";
import { RequirePermission } from "./components/RequirePermission";

// The help pages (docs/help/*.md) are their own chunk: the main bundle does not grow with them.
const HelpView = lazy(() => import("./help/HelpView").then((m) => ({ default: m.HelpView })));

const helpElement = (
  <Suspense
    fallback={
      <div className="flex h-screen w-screen items-center justify-center bg-white text-sm text-slate-500">Loading…</div>
    }
  >
    <HelpView />
  </Suspense>
);

export function App() {
  return (
    <BrowserRouter basename="/manage">
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        {/* Outside ProtectedRoute: the help holds no secrets and is useful before the first login. */}
        <Route path="/help" element={helpElement} />
        <Route path="/help/:slug" element={helpElement} />

        <Route element={<ProtectedRoute />}>
          <Route index element={<DashboardPage />} />
          <Route path="library/songs" element={<SongsLibraryPage />} />
          <Route path="library/jingles" element={<JinglesLibraryPage />} />
          <Route path="library/ads" element={<AdsLibraryPage />} />
          <Route path="library/voice-tracks" element={<VoiceTrackPage />} />
          <Route path="library/podcasts" element={<PodcastsLibraryPage />} />
          <Route path="library/categories" element={<CategoriesPage />} />
          <Route path="queue" element={<QueuePage />} />
          <Route path="schedule" element={<SchedulePage />} />
          <Route path="clock-wheels" element={<ClockWheelsListPage />} />
          <Route path="clock-wheels/:id" element={<ClockWheelEditorPage />} />
          <Route path="external-streams" element={<ExternalStreamsPage />} />
          <Route path="settings/queue-rules" element={<QueueRulesPage />} />
          <Route path="settings/station" element={<StationSettingsPage />} />
          <Route path="settings/web-player" element={<WebPlayerSettingsPage />} />
          <Route
            path="settings/stream"
            element={
              <RequirePermission perm="settings.stream">
                <StreamSettingsPage />
              </RequirePermission>
            }
          />
          <Route path="account/security" element={<AccountSecurityPage />} />
          <Route path="settings/scratch-pad" element={<ScratchPadSettingsPage />} />
          <Route
            path="settings/users"
            element={
              <RequirePermission perm="users.manage">
                <UsersPage />
              </RequirePermission>
            }
          />
          <Route
            path="settings/audit"
            element={
              <RequirePermission perm="audit.view">
                <AuditPage />
              </RequirePermission>
            }
          />
          <Route
            path="reports"
            element={
              <RequirePermission perm="reports.view">
                <ReportsPage />
              </RequirePermission>
            }
          />
          <Route
            path="listeners"
            element={
              <RequirePermission perm="system.view">
                <ListenersPage />
              </RequirePermission>
            }
          />
          <Route
            path="system-status"
            element={
              <RequirePermission perm="system.view">
                <SystemStatusPage />
              </RequirePermission>
            }
          />
        </Route>

        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </BrowserRouter>
  );
}
