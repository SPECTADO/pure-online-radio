import { MutationCache, QueryClient } from "@tanstack/react-query";
import { ApiError } from "./apiClient";
import { showToast } from "./toastStore";

/**
 * A mutation answered 403 and its caller has no `onError` of its own (callers with one already put
 * ApiError.message -- which for a 403 reads "You don't have permission to do that." -- in their own
 * toast): show the generic "no permission" toast so the click never fails silently.
 */
export function notifyForbiddenMutation(error: unknown, hasOwnErrorHandler: boolean): boolean {
  if (!(error instanceof ApiError) || !error.isForbidden || hasOwnErrorHandler) return false;
  showToast("error", error.message);
  return true;
}

/**
 * Extracted from main.tsx so non-component code (the upload queue store)
 * can invalidate queries after a background upload finishes, without
 * needing React context/hook access.
 */
export const queryClient = new QueryClient({
  mutationCache: new MutationCache({
    onError: (error, _variables, _context, mutation) => {
      notifyForbiddenMutation(error, !!mutation.options.onError);
    },
  }),
  defaultOptions: {
    queries: {
      retry: (failureCount, error) =>
        // A 403 won't change by retrying (the permission check is deterministic).
        !(error instanceof ApiError && error.isForbidden) && failureCount < 1,
      refetchOnWindowFocus: false,
    },
  },
});
