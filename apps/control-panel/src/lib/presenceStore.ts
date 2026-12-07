import { create } from "zustand";
import {
  NATS_SUBJECTS,
  PRESENCE_HEARTBEAT_MS,
  PresenceControlBroadcastSchema,
  type LiveSessionInfo,
  type PresenceMicReady,
  type PresenceSnapshotDTO,
  type PresenceUserDTO,
} from "@spectado/shared-types";
import { apiClient, apiUrl } from "./apiClient";
import { natsClient } from "./natsClient";
import { newId } from "./id";

/**
 * Presence (v0.4.0, brief §3): this tab heartbeats `POST /presence/heartbeat` every PRESENCE_HEARTBEAT_MS and at
 * once when its Mic ready state changes (reported by liveMicStore via reportMicReady), and says goodbye with a
 * keepalive `DELETE /presence/:tabId` on pagehide / logout. The snapshot of who is online comes from
 * `GET /presence` (on start and after a NATS reconnect) and the api's `radio.control.presence` broadcasts.
 * Display only: nothing here is used for authorization.
 */

/** One id per page load: a reload (or a duplicated tab) is a new tab; the old one leaves or expires. */
export const presenceTabId = newId().replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);

interface PresenceState {
  snapshot: PresenceSnapshotDTO | null;
  /** Starts heartbeating and listening; returns the cleanup (AppShell unmount = logout). */
  init: () => () => void;
}

let active = false;
let micReady: PresenceMicReady = "off";
/**
 * Set from pagehide until a bfcache restore. Without it, liveMicStore's own pagehide handler (registered earlier
 * in AppShell) ends Mic ready, reportMicReady("off") beats, and that POST can reach the api after the keepalive
 * DELETE and re-create the closed tab (a ghost for up to the TTL; "2 tabs" after a reload). The listeners are
 * registered at module load in the capture phase, so they run before any handler a store adds later.
 */
let leaving = false;
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    leaving = true;
  }, { capture: true });
  window.addEventListener("pageshow", (event: PageTransitionEvent) => {
    if (event.persisted) leaving = false;
  }, { capture: true });
}

function sendHeartbeat(): void {
  if (!active || leaving) return;
  void apiClient.post("/presence/heartbeat", { tabId: presenceTabId, micReady }).catch(() => {
    // Best effort: a 401 ends the session through apiClient's own path; anything else retries next beat.
  });
}

/** Fire-and-forget DELETE that survives the page going away. */
function sendLeave(): void {
  void fetch(apiUrl(`/presence/${presenceTabId}`), { method: "DELETE", credentials: "include", keepalive: true }).catch(
    () => {},
  );
}

/**
 * The heartbeat clock. A main-thread setInterval in a tab hidden for over 5 minutes runs only about once a minute
 * under Chrome's intensive throttling -- longer than the 45 s TTL, so the user would drop out and rejoin every
 * minute. Timers in a dedicated worker are not intensively throttled, so the tick comes from a tiny inline worker
 * and the main thread only sends the request (message events aren't timer-throttled). Falls back to setInterval
 * where Worker / blob URLs are unavailable (tests, locked-down browsers). Returns the stop function.
 */
const TICKER_SOURCE = "let t=null;onmessage=(e)=>{clearInterval(t);t=e.data>0?setInterval(()=>postMessage(0),e.data):null};";
export function startHeartbeatTicker(onTick: () => void, intervalMs: number): () => void {
  if (typeof Worker !== "undefined" && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    let url: string | null = null;
    try {
      url = URL.createObjectURL(new Blob([TICKER_SOURCE], { type: "text/javascript" }));
      const worker = new Worker(url);
      const workerUrl = url;
      let fallback: ReturnType<typeof setInterval> | null = null;
      worker.onmessage = () => onTick();
      // A worker that fails to load (e.g. a CSP without blob: in worker-src) reports it asynchronously, not by
      // throwing: switch to the main-thread timer rather than stop beating.
      worker.onerror = () => {
        worker.terminate();
        if (fallback === null) fallback = setInterval(onTick, intervalMs);
      };
      worker.postMessage(intervalMs);
      // The URL is revoked only on stop: revoking it before the worker script has loaded can fail the load.
      return () => {
        worker.terminate();
        if (fallback !== null) clearInterval(fallback);
        URL.revokeObjectURL(workerUrl);
      };
    } catch {
      if (url) URL.revokeObjectURL(url);
      // Fall through to the main-thread timer.
    }
  }
  const timer = setInterval(onTick, intervalMs);
  return () => clearInterval(timer);
}

/** Keeps the newest snapshot (NATS and GET /presence can arrive out of order). */
export function applyPresenceSnapshot(snapshot: PresenceSnapshotDTO): void {
  const current = usePresenceStore.getState().snapshot;
  if (current && Date.parse(snapshot.ts) < Date.parse(current.ts)) return;
  usePresenceStore.setState({ snapshot });
}

function loadSnapshot(): void {
  void apiClient
    .get<PresenceSnapshotDTO>("/presence")
    .then(applyPresenceSnapshot)
    .catch(() => {});
}

/**
 * Called by liveMicStore whenever this tab's Mic ready state may have changed; sends a heartbeat at once when it
 * actually did, so other users see "mic ready" without waiting for the next beat.
 */
export function reportMicReady(state: PresenceMicReady): void {
  if (state === micReady) return;
  micReady = state;
  sendHeartbeat();
}

/** Logout: leave now (while the session cookie is still valid) and stop heartbeating. */
export async function leavePresence(): Promise<void> {
  if (!active) return;
  active = false;
  try {
    await apiClient.delete(`/presence/${presenceTabId}`);
  } catch {
    // The entry expires on its own.
  }
}

export const usePresenceStore = create<PresenceState>(() => ({
  snapshot: null,

  init: () => {
    active = true;
    sendHeartbeat();
    loadSnapshot();
    const stopTicker = startHeartbeatTicker(sendHeartbeat, PRESENCE_HEARTBEAT_MS);

    const unsubSnapshot = natsClient.onMessage(NATS_SUBJECTS.control.presence, (data) => {
      const parsed = PresenceControlBroadcastSchema.safeParse(data);
      if (parsed.success) applyPresenceSnapshot(parsed.data);
    });
    // Broadcasts may have been missed while NATS was down.
    const unsubStatus = natsClient.onStatusChange((status) => {
      if (status === "connected") loadSnapshot();
    });

    const onPageHide = () => {
      if (active) sendLeave();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      // Back from the back/forward cache: we said goodbye on pagehide.
      if (event.persisted) {
        sendHeartbeat();
        loadSnapshot();
      }
    };
    // Belt and braces for browsers that freeze or throttle even the worker: beat as soon as the tab is visible.
    const onVisible = () => {
      if (document.visibilityState === "visible") sendHeartbeat();
    };
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      stopTicker();
      unsubSnapshot();
      unsubStatus();
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      document.removeEventListener("visibilitychange", onVisible);
      if (active) sendLeave();
      active = false;
      usePresenceStore.setState({ snapshot: null });
    };
  },
}));

// --- derived view (brief §4.4) ---

/** Chip states; "offline" users are simply not in the list. */
export type PresenceChipState = "online" | "warming" | "ready" | "onAir" | "reconnecting";

export interface PresenceEntry extends PresenceUserDTO {
  name: string;
  chip: PresenceChipState;
  /** ON AIR and audibly talking right now (`live.levels`; display only). */
  talking: boolean;
  /** Can control the broadcast in any way (playout, queue or live mic). */
  canControlBroadcast: boolean;
}

/**
 * Joins the presence snapshot with the encoder's live sessions (several presenters can be on air) on `userId`. The
 * encoder always wins: a user with a `connecting`/`live` session is ON AIR (`reconnecting` keeps its own state)
 * whatever their Mic ready says; an `ending` tail falls back to presence. `talking` (sessionId -> flag, from
 * `live.levels`) marks an ON AIR chip as talking.
 */
export function presenceEntries(
  snapshot: PresenceSnapshotDTO | null,
  liveSessions: readonly Pick<LiveSessionInfo, "sessionId" | "userId" | "state">[],
  talking: Readonly<Record<string, boolean>> = {},
): PresenceEntry[] {
  if (!snapshot) return [];
  return snapshot.users.map((user) => {
    let chip: PresenceChipState =
      user.micReady === "ready" ? "ready" : user.micReady === "warming" ? "warming" : "online";
    let isTalking = false;
    for (const session of liveSessions) {
      if (session.userId === null || session.userId !== user.userId) continue;
      if (session.state === "connecting" || session.state === "live") {
        chip = "onAir";
        if (talking[session.sessionId]) isTalking = true;
      } else if (session.state === "reconnecting" && chip !== "onAir") {
        chip = "reconnecting";
      }
    }
    return {
      ...user,
      name: user.displayName ?? user.username,
      chip,
      talking: chip === "onAir" && isTalking,
      canControlBroadcast: user.canControl.playout || user.canControl.queue || user.canControl.live,
    };
  });
}

/** Test hook. */
export function resetPresenceClient(): void {
  active = false;
  leaving = false;
  micReady = "off";
  usePresenceStore.setState({ snapshot: null });
}
