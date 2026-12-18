import { useCallback, useEffect, useRef, useState } from "react";
import { describeSecurityError, type DescribedError } from "./twoFactor";

/**
 * Runs one async call with a pending flag and a described error. Used instead of react-query's `useMutation` for the
 * calls whose answer holds a secret (OTP secret, recovery codes): a mutation's data would sit in the shared mutation
 * cache after the dialog is gone.
 */
export function useAsyncAction() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<DescribedError | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** Resolves with the call's result, or `undefined` after it failed (the error is then in `error`). */
  const run = useCallback(async <T,>(call: () => Promise<T>, fallback?: string): Promise<T | undefined> => {
    setPending(true);
    setError(null);
    try {
      return await call();
    } catch (err) {
      if (mounted.current) setError(describeSecurityError(err, fallback));
      return undefined;
    } finally {
      if (mounted.current) setPending(false);
    }
  }, []);

  return { run, pending, error, clearError: useCallback(() => setError(null), []) };
}
