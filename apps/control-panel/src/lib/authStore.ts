import { create } from "zustand";
import type { AuthUserDTO, LoginResponseDTO } from "@spectado/shared-types";
import { apiClient, ApiError, setOnForbidden, setOnSessionExpired } from "./apiClient";
import { natsClient } from "./natsClient";
import { leavePresence } from "./presenceStore";
import { queryClient } from "./queryClient";

interface AuthState {
  user: AuthUserDTO | null;
  /** True while the initial `/auth/me` hydration call is in flight. */
  isHydrating: boolean;
  /** Set once hydration has run at least once, so ProtectedRoute knows
   * whether "no user yet" means "still checking" or "definitely logged out". */
  hasHydrated: boolean;
  error: string | null;

  hydrate: () => Promise<void>;
  /** The first step. Only `status: "ok"` logs in; `secondFactor` / `setupRequired` leave the user unset (the api set
   * only a pending-login cookie) and the login page carries on with the answer. */
  login: (username: string, password: string) => Promise<LoginResponseDTO>;
  /** A two-step login ended with session cookies: remember the user (the login page then leaves). */
  finishLogin: (user: AuthUserDTO) => void;
  logout: () => Promise<void>;
  /** Bumps the server-side session version: every session of this user, on every device, ends. */
  logoutEverywhere: () => Promise<void>;
  /** After /auth/change-password: the api re-issued this browser's cookies and returned the user. */
  setUser: (user: AuthUserDTO) => void;
  /**
   * Re-reads /auth/me while logged in, so permission changes made by an admin show up in the UI (nav,
   * hidden/disabled buttons) without a re-login. Called on tab focus, by AppShell's 10-minute timer and
   * after any 403. Throttled (unless `force`, which only reuses a request already in flight -- the 403 path uses
   * it, so a 403 right after a focus refresh still re-gates the UI); a failure keeps the current user (a real
   * logout arrives via the 401 path).
   */
  refreshUser: (options?: { force?: boolean }) => Promise<void>;
}

/** Minimum gap between two refreshUser() calls that actually hit the api (focus events can burst). */
export const REFRESH_USER_MIN_INTERVAL_MS = 5_000;
let lastUserRefreshAt = 0;
let userRefreshInFlight: Promise<void> | null = null;

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  isHydrating: false,
  hasHydrated: false,
  error: null,

  hydrate: async () => {
    set({ isHydrating: true });
    try {
      const user = await apiClient.get<AuthUserDTO>("/auth/me");
      set({ user, isHydrating: false, hasHydrated: true, error: null });
    } catch {
      // Not logged in (401) or API unreachable — either way, no session.
      set({ user: null, isHydrating: false, hasHydrated: true });
    }
  },

  login: async (username: string, password: string) => {
    set({ error: null });
    try {
      const response = await apiClient.post<LoginResponseDTO>("/auth/login", { username, password });
      // No follow-up /auth/me call is needed: an `ok` answer carries the user next to the httpOnly cookies.
      if (response.status === "ok") set({ user: response.user, hasHydrated: true, error: null });
      return response;
    } catch (err) {
      const message =
        err instanceof ApiError ? err.message : "Unable to reach the server. Please try again.";
      set({ user: null, error: message });
      throw err;
    }
  },

  finishLogin: (user: AuthUserDTO) => set({ user, hasHydrated: true, error: null }),

  logout: async () => {
    // Leave the online list while the session cookie still works (afterwards the DELETE would 401).
    await leavePresence();
    try {
      await apiClient.post("/auth/logout");
    } catch {
      // Best-effort: even if the request fails (e.g. API unreachable), drop
      // the local session so the UI reflects "logged out".
    }
    endLocalSession();
  },

  logoutEverywhere: async () => {
    // Unlike logout, a failure must not pretend it worked: the other sessions would still be alive.
    await apiClient.post("/auth/logout-everywhere");
    endLocalSession();
  },

  setUser: (user: AuthUserDTO) => set({ user }),

  refreshUser: (options) => {
    if (!useAuthStore.getState().user) return Promise.resolve();
    if (userRefreshInFlight) return userRefreshInFlight;
    const now = Date.now();
    if (!options?.force && now - lastUserRefreshAt < REFRESH_USER_MIN_INTERVAL_MS) return Promise.resolve();
    lastUserRefreshAt = now;
    userRefreshInFlight = apiClient
      .get<AuthUserDTO>("/auth/me")
      .then((user) => {
        // Logged out meanwhile (or a different user logged in): don't resurrect/overwrite the session.
        const current = useAuthStore.getState().user;
        if (current && current.id === user.id) set({ user });
      })
      .catch(() => {
        // Transient failure: keep the current user. A dead session already ended via onSessionExpired.
      })
      .finally(() => {
        userRefreshInFlight = null;
      });
    return userRefreshInFlight;
  },
}));

/** Test hook: forget the refreshUser() throttle. */
export function resetUserRefreshThrottle(): void {
  lastUserRefreshAt = 0;
  userRefreshInFlight = null;
}

/** Drops everything tied to the current session: the realtime socket (it'd otherwise stay
 * subscribed after logout) and cached queries (a different user logging in next in the same
 * tab would otherwise see the previous session's data until refetch). ProtectedRoute then
 * redirects to /login. */
function endLocalSession() {
  void natsClient.disconnect();
  queryClient.clear();
  useAuthStore.setState({ user: null });
}

setOnSessionExpired(() => {
  if (useAuthStore.getState().user) endLocalSession();
});

// A 403 usually means the permissions this tab knows are stale: re-read them so the UI re-gates itself.
// (The "no permission" toast is shown by queryClient's MutationCache for mutations without their own
// error handling; mutations with one get the friendly message in ApiError.message.)
setOnForbidden(() => {
  void useAuthStore.getState().refreshUser({ force: true });
});
