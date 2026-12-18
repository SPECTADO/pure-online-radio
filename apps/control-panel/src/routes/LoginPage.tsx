import { FormEvent, useState } from "react";
import { Link, Navigate, useLocation, useNavigate, type Location } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { AuthUserDTO, SecondFactorMethod } from "@spectado/shared-types";
import { LoginSetup } from "../components/LoginSetup";
import { SecondStepForm } from "../components/SecondStepForm";
import { useAuthStore } from "../lib/authStore";
import { describeSecurityError, passkeyStepUsable, passkeysUsableHere } from "../lib/twoFactor";
import { AUTH_CONFIG_KEY, twoFactorApi } from "../lib/twoFactorApi";
import { webAuthnSupported } from "../lib/webauthn";

/** Deep link ProtectedRoute bounced us from, including its query string and hash. */
function returnTo(state: unknown): string {
  const from = (state as { from?: Location } | null)?.from;
  return from ? `${from.pathname}${from.search ?? ""}${from.hash ?? ""}` : "/";
}

/** Where the login is: the password form, the second step the api asked for, or a required setup. */
type Step =
  | { name: "password" }
  | { name: "second"; methods: SecondFactorMethod[] }
  | { name: "setup"; username: string };

const inputClass =
  "w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500";

export function LoginPage() {
  const login = useAuthStore((s) => s.login);
  const finishLogin = useAuthStore((s) => s.finishLogin);
  const user = useAuthStore((s) => s.user);
  const navigate = useNavigate();
  const location = useLocation();

  const [step, setStep] = useState<Step>({ name: "password" });
  // A login that is waiting for the user to save recovery codes already holds session cookies, but the store has no
  // user yet: the redirect below must not run before the codes were shown.
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Public answer: what the login page may offer (passkeys only where they can work). A failure just hides passkeys.
  const config = useQuery({
    queryKey: AUTH_CONFIG_KEY,
    queryFn: twoFactorApi.authConfig,
    retry: false,
    staleTime: 5 * 60_000,
  });
  const passkeyUsable = passkeysUsableHere(config.data, window.location.hostname, webAuthnSupported());

  if (user) {
    const from = returnTo(location.state);
    return <Navigate to={from} replace />;
  }

  function done(loggedIn: AuthUserDTO) {
    finishLogin(loggedIn);
    // Back to the deep link ProtectedRoute bounced us from, not always the Dashboard.
    void navigate(returnTo(location.state), { replace: true });
  }

  function backToPassword(message: string | null = null) {
    setStep({ name: "password" });
    setPassword("");
    setError(null);
    setNotice(message);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const response = await login(username, password);
      if (response.status === "ok") {
        done(response.user);
      } else if (response.status === "secondFactor") {
        setStep({ name: "second", methods: response.methods });
        setPassword("");
      } else {
        setStep({ name: "setup", username: response.username });
        setPassword("");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Login failed");
    } finally {
      setSubmitting(false);
    }
  }

  async function handlePasskeyLogin() {
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const result = await twoFactorApi.loginWithPasskeyOnly();
      done(result.user);
    } catch (err) {
      const described = describeSecurityError(err, "Login failed");
      if (described.kind === "cancelled") setNotice(described.message);
      else setError(described.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex h-screen w-screen items-center justify-center bg-slate-100">
      <div className="max-h-screen w-full max-w-sm overflow-y-auto rounded-lg border border-slate-200 bg-white p-8 shadow-sm">
        {step.name === "second" && (
          <SecondStepForm
            methods={step.methods}
            passkeyUsable={passkeyStepUsable(config.data, window.location.hostname, webAuthnSupported())}
            onDone={done}
            onBack={() => backToPassword()}
            onExpired={(message) => backToPassword(message)}
          />
        )}

        {step.name === "setup" && (
          <LoginSetup
            username={step.username}
            passkeyUsable={passkeyUsable}
            onDone={done}
            onBack={() => backToPassword()}
            onExpired={(message) => backToPassword(message)}
          />
        )}

        {step.name === "password" && (
          <form onSubmit={handleSubmit}>
            <h1 className="mb-1 text-xl font-semibold text-slate-900">Spectado Control Panel</h1>
            <p className="mb-6 text-sm text-slate-500">Sign in to manage the station.</p>

            {notice && (
              <div role="status" className="mb-4 rounded-md bg-slate-100 px-3 py-2 text-sm text-slate-700">
                {notice}
              </div>
            )}

            <label className="mb-3 block">
              <span className="mb-1 block text-sm font-medium text-slate-700">Username</span>
              <input
                type="text"
                required
                autoFocus
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className={inputClass}
              />
            </label>

            <label className="mb-4 block">
              <span className="mb-1 block text-sm font-medium text-slate-700">Password</span>
              <input
                type="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className={inputClass}
              />
            </label>

            {error && (
              <div role="alert" className="mb-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {submitting ? "Signing in…" : "Sign in"}
            </button>

            {passkeyUsable && (
              <>
                <div className="my-4 flex items-center gap-3 text-xs text-slate-400">
                  <span className="h-px flex-1 bg-slate-200" />
                  or
                  <span className="h-px flex-1 bg-slate-200" />
                </div>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handlePasskeyLogin()}
                  className="w-full rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  Sign in with a passkey
                </button>
              </>
            )}

            <p className="mt-4 text-center text-sm">
              <Link to="/help" target="_blank" rel="noopener" className="text-slate-500 underline hover:text-slate-700">
                Help
                <span className="sr-only"> (opens in a new tab)</span>
              </Link>
            </p>
          </form>
        )}
      </div>
    </div>
  );
}
