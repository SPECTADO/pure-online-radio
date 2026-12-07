import { useAuthStore } from "./authStore";
import { useLiveMicStore } from "./liveMicStore";
import { can } from "./permissions";

/**
 * When a refreshed /auth/me no longer carries live.broadcast (an admin removed it while this tab was open), close
 * the microphone this tab holds only for that permission: Mic ready and a running mic test. A broadcast already on
 * air is left alone -- the api decides about it, and its ON AIR / Stop buttons stay usable (see
 * useMicSectionVisible). Logging out is handled by liveMicStore.init()'s cleanup, not here.
 * Returns the unsubscribe function (AppShell runs it for the signed-in session).
 */
export function watchBroadcastPermission(): () => void {
  return useAuthStore.subscribe((state, prev) => {
    if (!state.user || !prev.user || state.user.id !== prev.user.id) return;
    if (!can(prev.user, "live.broadcast") || can(state.user, "live.broadcast")) return;
    const mic = useLiveMicStore.getState();
    mic.releaseMicReady();
    if (mic.phase === "testing") mic.stopTest();
  });
}
