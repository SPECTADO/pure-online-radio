import { getConfig } from "./config";
import { FORBIDDEN_MESSAGE } from "./permissionMessages";

/**
 * Thrown for any non-2xx response. Callers that want to render a graceful
 * "coming soon" state for the not-yet-implemented backend routes should check
 * `error.isNotImplemented` (HTTP 501, the API's contract for "registered but
 * not built yet": `{ error, todo }`).
 */
export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, body: unknown, message?: string) {
    super(message ?? `Request failed with status ${status}`);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }

  get isNotImplemented(): boolean {
    return this.status === 501;
  }

  get isUnauthorized(): boolean {
    return this.status === 401;
  }

  /** 403: logged in, but missing a permission (v0.4.0). The api's body is
   * `{ error: "forbidden", required?: Permission[], mode? }` or, for the refined in-handler rules, a
   * specific `{ error: "<explanation>", keys? }`. */
  get isForbidden(): boolean {
    return this.status === 403;
  }
}

/** Message for a 403: the api's own explanation when it gave one, else a generic "no permission". */
export function forbiddenMessage(body: unknown): string {
  const error =
    body && typeof body === "object" && "error" in body ? String((body as { error: unknown }).error) : "";
  if (!error || error === "forbidden" || error === "Forbidden") return FORBIDDEN_MESSAGE;
  // The api's explanations are lowercase fragments ("only an admin can edit an admin user"): make them a sentence.
  const sentence = error.charAt(0).toUpperCase() + error.slice(1);
  return `${FORBIDDEN_MESSAGE} ${/[.!?]$/.test(sentence) ? sentence : `${sentence}.`}`;
}

// Registered by authStore (callback, like onSessionExpired): a 403 means the browser's idea of the
// user's permissions may be stale (an admin just changed them), so the store re-reads /auth/me and the
// UI re-gates itself; it also shows the "no permission" toast for callers that have no error UI.
let onForbidden: ((error: ApiError, method: string) => void) | null = null;

export function setOnForbidden(handler: (error: ApiError, method: string) => void): void {
  onForbidden = handler;
}

/** Resolves an API-relative path (e.g. a DTO field like song.coverArtUrl)
 * against the configured API base -- for use directly as an <img src>,
 * where fetch()'s automatic credentials/error handling doesn't apply. */
export function apiUrl(path: string): string {
  return `${getConfig().apiBaseUrl}${path}`;
}

// Paths that must never trigger a refresh-and-retry: /auth/login 401s mean
// "bad credentials", not "stale access token", and /auth/refresh is the
// refresh call itself -- retrying it on its own 401 would recurse forever.
// The same goes for every step of a two-step login (v0.10.0): they run before any session exists, so a 401 there is
// "wrong code" or "login expired", never an expired access token. /auth/passkeys* (own-account routes, with an s) is
// deliberately NOT exempt: those need a session like any other call.
const REFRESH_EXEMPT_PATHS = new Set(["/auth/login", "/auth/refresh", "/auth/passkey", "/auth/passkey/options"]);

/** Whether a 401 on `path` is an answer to show, not a stale access token to refresh. */
export function isRefreshExempt(path: string): boolean {
  const bare = path.split("?")[0] ?? path;
  return REFRESH_EXEMPT_PATHS.has(bare) || bare.startsWith("/auth/login/");
}

// Shared in-flight refresh so concurrent 401s (e.g. several queries firing
// at once after the access token expires) trigger a single /auth/refresh
// call instead of a stampede of them.
let refreshPromise: Promise<RefreshResult> | null = null;

/** "expired": the server rejected the refresh token (401/403) -- the session is really gone.
 * "transient": network failure or 5xx -- the session may still be valid, so don't log out. */
export type RefreshResult = "ok" | "expired" | "transient";

/** Also used outside `request()`: by the upload XHR (its own 401 retry) and by AppShell's
 * proactive refresh timer -- `<img>`/`<audio>`/download links pointed at apiUrl() (cover art,
 * previews, the waveform fetch) can't run a 401-refresh-retry of their own, so the access
 * cookie must simply never be allowed to lapse while the app is open. */
export function refreshAccessToken(): Promise<RefreshResult> {
  if (!refreshPromise) {
    refreshPromise = fetch(apiUrl("/auth/refresh"), { method: "POST", credentials: "include" })
      .then((res): RefreshResult => (res.ok ? "ok" : res.status === 401 || res.status === 403 ? "expired" : "transient"))
      .catch((): RefreshResult => "transient")
      .finally(() => {
        refreshPromise = null;
      });
  }
  return refreshPromise;
}

// Registered by authStore (a callback, not an import, to avoid an apiClient <-> authStore cycle):
// called when a 401 survives the refresh attempt, i.e. the session is really gone (refresh token
// expired, JWT_SECRET rotated, user deactivated) -- so the app drops to /login instead of showing
// "Couldn't load…" on every page with no way out.
let onSessionExpired: (() => void) | null = null;

export function setOnSessionExpired(handler: () => void): void {
  onSessionExpired = handler;
}

async function request<T>(path: string, init?: RequestInit, isRetry = false): Promise<T> {
  const url = apiUrl(path);

  const isFormData = init?.body instanceof FormData;

  const res = await fetch(url, {
    ...init,
    credentials: "include",
    headers: {
      Accept: "application/json",
      // FormData bodies must NOT get an explicit Content-Type -- the browser
      // sets one itself (multipart/form-data with the correct boundary).
      ...(init?.body && !isFormData ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });

  if (res.status === 204) {
    return undefined as T;
  }

  // The access token cookie is short-lived (15m default) but the refresh
  // token lasts days -- on a 401, silently mint a new access token and
  // retry once instead of surfacing a spurious "logged out".
  if (res.status === 401 && !isRetry && !isRefreshExempt(path)) {
    const refreshed = await refreshAccessToken();
    if (refreshed === "ok") {
      return request<T>(path, init, true);
    }
    // A transient refresh failure (network blip, 5xx) falls through to throw the original 401
    // ApiError without dropping the session; only a rejected refresh token logs the user out.
    if (refreshed === "expired") {
      onSessionExpired?.();
    }
  } else if (res.status === 401 && isRetry && !isRefreshExempt(path)) {
    // The retry after a successful refresh still 401'd: the session is really gone.
    onSessionExpired?.();
  }

  const contentType = res.headers.get("content-type") ?? "";
  const isJson = contentType.includes("application/json");
  const body = isJson ? await res.json().catch(() => null) : await res.text().catch(() => null);

  if (!res.ok) {
    const message =
      res.status === 403
        ? forbiddenMessage(body)
        : ((isJson && body && typeof body === "object" && "error" in body
            ? String((body as { error: unknown }).error)
            : undefined) ?? `Request to ${path} failed with status ${res.status}`);
    const error = new ApiError(res.status, body, message);
    if (error.isForbidden) onForbidden?.(error, init?.method ?? "GET");
    throw error;
  }

  return body as T;
}

function toBody(data: unknown): BodyInit | undefined {
  if (data === undefined) return undefined;
  if (data instanceof FormData) return data;
  return JSON.stringify(data);
}

export const apiClient = {
  /** `cache`: e.g. "no-cache" to revalidate past the browser's HTTP cache (a `Cache-Control: max-age` answer). */
  get: <T>(path: string, options: { cache?: RequestCache } = {}) =>
    request<T>(path, { method: "GET", ...(options.cache ? { cache: options.cache } : {}) }),

  post: <T>(path: string, data?: unknown) =>
    request<T>(path, {
      method: "POST",
      body: toBody(data),
    }),

  put: <T>(path: string, data?: unknown) =>
    request<T>(path, {
      method: "PUT",
      body: toBody(data),
    }),

  patch: <T>(path: string, data?: unknown) =>
    request<T>(path, {
      method: "PATCH",
      body: toBody(data),
    }),

  delete: <T>(path: string) => request<T>(path, { method: "DELETE" }),
};
