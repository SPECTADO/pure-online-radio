import { useEffect } from "react";
import { Outlet } from "react-router-dom";
import { NavSidebar } from "./NavSidebar";
import { TopBar } from "./TopBar";
import { NoOutputBanner } from "./NoOutputBanner";
import { ToastContainer } from "./ToastContainer";
import { UploadQueueTray } from "./UploadQueueTray";
import { natsClient } from "../lib/natsClient";
import { refreshAccessToken } from "../lib/apiClient";
import { useLiveMicStore } from "../lib/liveMicStore";
import { usePresenceStore } from "../lib/presenceStore";
import { useListenerStore } from "../lib/listenerStore";
import { useAuthStore } from "../lib/authStore";
import { watchBroadcastPermission } from "../lib/liveMicPermissionGuard";

/** Comfortably inside the default 15m JWT_ACCESS_TTL. */
const PROACTIVE_REFRESH_MS = 10 * 60 * 1000;

export function AppShell() {
  useEffect(() => {
    // Best-effort: a failed NATS connection just leaves the status badge
    // showing "error"/"offline" (and retries in the background) — it must
    // never block the rest of the UI.
    natsClient.connect().catch(() => {});
  }, []);

  // Live-mic server state + page-lifecycle handling for the whole signed-in session (see liveMicStore.ts).
  useEffect(() => useLiveMicStore.getState().init(), []);
  // Presence: heartbeat this tab, and keep the "who is online" snapshot for the TopBar (see presenceStore.ts).
  useEffect(() => usePresenceStore.getState().init(), []);
  // Live listener count (HLS or Icecast, by the active output) for the TopBar chip (see listenerStore.ts).
  useEffect(() => useListenerStore.getState().init(), []);
  // live.broadcast removed by an admin while this tab holds Mic ready or a mic test: close the microphone.
  useEffect(() => watchBroadcastPermission(), []);

  useEffect(() => {
    // Plain <img>/<audio>/download links to the API (cover art, previews, the
    // waveform fetch) can't do apiClient's 401-refresh-retry themselves -- keep
    // the access cookie fresh instead, so they don't break after 15 idle minutes.
    // The same tick re-reads /auth/me, so permission changes an admin made show up in the UI.
    const timer = setInterval(() => {
      void refreshAccessToken().then((result) => {
        if (result === "ok") void useAuthStore.getState().refreshUser();
      });
    }, PROACTIVE_REFRESH_MS);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    // Coming back to the tab: pick up permission changes (refreshUser is throttled, so focus +
    // visibilitychange firing together cost one request).
    const onFocus = () => void useAuthStore.getState().refreshUser();
    const onVisible = () => {
      if (document.visibilityState === "visible") onFocus();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-slate-100">
      <NavSidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar />
        <NoOutputBanner />
        <main className="flex-1 overflow-auto p-6">
          <Outlet />
        </main>
      </div>
      <ToastContainer />
      <UploadQueueTray />
    </div>
  );
}
