// Two-step login screens (v0.10.0), rendered with react-dom/server like the other component tests: the login page's
// passkey gating, the second step, the recovery codes view, the Account security page and the Users page additions.
// Query data is pre-seeded, nothing is fetched. The interactive parts (focus, clipboard) are not covered here.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("zustand", async () => {
  const { createStore } = await vi.importActual<typeof import("zustand/vanilla")>("zustand/vanilla");
  return {
    create: (initializer: import("zustand/vanilla").StateCreator<unknown>) => {
      const api = createStore(initializer);
      const hook = (selector: (state: unknown) => unknown = (s) => s) => selector(api.getState());
      return Object.assign(hook, api);
    },
  };
});
let browserHasWebAuthn = true;
vi.mock("../lib/webauthn", () => ({
  webAuthnSupported: () => browserHasWebAuthn,
  signChallenge: vi.fn(),
  createCredential: vi.fn(),
}));
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AccountSecurityDTO, AuthConfigDTO, AuthUserDTO, SecuritySettingsDTO, UserDTO } from "@spectado/shared-types";
import { useAuthStore } from "../lib/authStore";
import { ACCOUNT_SECURITY_KEY, AUTH_CONFIG_KEY, SECURITY_SETTINGS_KEY } from "../lib/twoFactorApi";
import { LoginSetup } from "../components/LoginSetup";
import { PasswordPromptModal } from "../components/PasswordPromptModal";
import { QrCode } from "../components/QrCode";
import { RecoveryCodesView } from "../components/RecoveryCodesView";
import { SecondStepForm } from "../components/SecondStepForm";
import { TotpEnroll } from "../components/TotpEnroll";
import { USERS_KEY } from "../components/UserModal";
import { AccountSecurityPage } from "./AccountSecurityPage";
import { LoginPage } from "./LoginPage";
import { UsersPage } from "./UsersPage";

const HOST = "radio.example.com";
const originalWindow = (globalThis as { window?: unknown }).window;
beforeAll(() => {
  vi.stubGlobal("window", { location: { hostname: HOST }, isSecureContext: true });
});
afterAll(() => {
  vi.unstubAllGlobals();
  (globalThis as { window?: unknown }).window = originalWindow;
});

function page(element: React.ReactElement, seed: (client: QueryClient) => void = () => undefined): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  seed(client);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter>{element}</MemoryRouter>
    </QueryClientProvider>,
  );
}

const config = (over: Partial<AuthConfigDTO["passkeys"]> = {}): AuthConfigDTO => ({
  passkeys: { available: true, rpId: HOST, reason: null, ...over },
});

describe("LoginPage", () => {
  const loginHtml = (cfg?: AuthConfigDTO) => {
    useAuthStore.setState({ user: null });
    return page(<LoginPage />, (c) => cfg && c.setQueryData(AUTH_CONFIG_KEY, cfg));
  };

  it("offers the passkey button when the api, the browser and the host allow it", () => {
    browserHasWebAuthn = true;
    expect(loginHtml(config())).toContain("Sign in with a passkey");
    // The api accepts only its own address, so a subdomain of the passkeys' domain is another host.
    expect(loginHtml(config({ rpId: "example.com" }))).not.toContain("Sign in with a passkey");
  });

  it("hides it without config, without browser support, on another host or when the api says no", () => {
    browserHasWebAuthn = true;
    expect(loginHtml()).not.toContain("passkey");
    expect(loginHtml(config({ rpId: "other.example.org" }))).not.toContain("Sign in with a passkey");
    expect(loginHtml(config({ available: false, rpId: null, reason: "insecure" }))).not.toContain("Sign in with a passkey");
    browserHasWebAuthn = false;
    expect(loginHtml(config())).not.toContain("Sign in with a passkey");
    browserHasWebAuthn = true;
  });

  it("shows the password step first", () => {
    useAuthStore.setState({ user: null });
    const html = page(<LoginPage />);
    expect(html).toContain("Username");
    expect(html).toContain('autoComplete="current-password"');
    expect(html).toContain("Sign in");
  });
});

describe("SecondStepForm", () => {
  const render = (methods: Parameters<typeof SecondStepForm>[0]["methods"], passkeyUsable: boolean) =>
    renderToStaticMarkup(
      <SecondStepForm methods={methods} passkeyUsable={passkeyUsable} onDone={() => undefined} onBack={() => undefined} onExpired={() => undefined} />,
    );

  it("asks for the app code with the numeric one-time-code field and the 30-day checkbox", () => {
    const html = render(["totp", "recoveryCode"], false);
    expect(html).toContain('inputMode="numeric"');
    expect(html).toContain('autoComplete="one-time-code"');
    expect(html).toContain("Trust this browser for 30 days");
    expect(html).toContain("Use a recovery code instead");
    expect(html).toContain("Back to sign in");
    expect(html).not.toContain("Use a passkey");
  });

  it("offers the passkey button when it can work, and no code form for a passkey-only account", () => {
    const html = render(["passkey"], true);
    expect(html).toContain("Use a passkey");
    expect(html).not.toContain("Code from the app");
    expect(html).toContain("Trust this browser");
  });

  it("starts on the recovery code when that is the only code method", () => {
    const html = render(["recoveryCode"], false);
    expect(html).toContain("Recovery code");
    expect(html).not.toContain("Use a recovery code instead");
  });

  it("says what to do when nothing can work here", () => {
    const html = render(["passkey"], false);
    expect(html).toContain('role="alert"');
    expect(html).toContain("reset your");
    expect(html).toContain("two-step login");
  });
});

describe("setting a factor up", () => {
  const nothing = () => undefined;
  const setup = { secret: "ABCDEFGHIJKL", otpauthUrl: "otpauth://totp/Radio:alice?secret=ABCDEFGHIJKL" };

  it("a required setup offers the passkey only where it can work, and always a way back", () => {
    const html = (usable: boolean) =>
      page(<LoginSetup username="alice" passkeyUsable={usable} onDone={nothing} onBack={nothing} onExpired={nothing} />);
    expect(html(true)).toContain("Fingerprint, face or PIN");
    expect(html(false)).not.toContain("Fingerprint, face or PIN");
    expect(html(false)).toContain("Authenticator app (OTP)");
    expect(html(false)).toContain("Back to sign in");
  });

  it("the OTP step shows the QR code and the secret in groups, and waits for six digits", () => {
    const html = page(<TotpEnroll setup={setup} confirm={async () => undefined} onDone={nothing} />);
    expect(html).toContain("<svg");
    expect(html).toContain("ABCD EFGH IJKL");
    expect(html).toMatch(/<button type="submit" disabled=""[^>]*>Turn on/);
  });

  it("the password prompt names the action and cannot be sent empty", () => {
    const html = page(
      <PasswordPromptModal title="Turn off" description="Why" confirmLabel="Turn it off" danger onSubmit={async () => undefined} onClose={nothing} />,
    );
    expect(html).toContain('autoComplete="current-password"');
    expect(html).toMatch(/<button type="submit" disabled=""[^>]*bg-red-600[^>]*>Turn it off/);
  });
});

describe("RecoveryCodesView", () => {
  it("lists the codes and keeps Continue disabled until they are saved", () => {
    const html = renderToStaticMarkup(<RecoveryCodesView codes={["aaaa-bbbb", "cccc-dddd"]} onSaved={() => undefined} />);
    expect(html).toContain("aaaa-bbbb");
    expect(html).toContain("cccc-dddd");
    expect(html).toContain("Copy");
    expect(html).toContain("Download as text file");
    expect(html).toContain("I have saved these codes");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Continue<\/button>/);
  });
});

describe("QrCode", () => {
  it("draws SVG elements, labelled, with no injected markup", () => {
    const html = renderToStaticMarkup(<QrCode value="otpauth://totp/x?secret=ABC" label="QR code" />);
    expect(html).toMatch(/^<svg /);
    expect(html).toContain('aria-label="QR code"');
    expect(html).toContain("<path");
    expect(html).not.toContain("otpauth");
  });
});

const security = (over: Partial<AccountSecurityDTO> = {}): AccountSecurityDTO => ({
  totp: { enabled: false, enabledAt: null, usable: true },
  passkeys: [],
  recoveryCodesLeft: 0,
  trustedDevices: [],
  required: false,
  ...over,
});

describe("AccountSecurityPage", () => {
  const render = (data: AccountSecurityDTO, cfg: AuthConfigDTO = config()) =>
    page(<AccountSecurityPage />, (c) => {
      c.setQueryData(ACCOUNT_SECURITY_KEY, data);
      c.setQueryData(AUTH_CONFIG_KEY, cfg);
    });

  it("shows the four sections for an account with nothing set up", () => {
    const html = render(security());
    expect(html).toContain("Authenticator app (OTP)");
    expect(html).toContain("Set up an authenticator app");
    expect(html).toContain("Passkeys");
    expect(html).toContain("Recovery codes");
    expect(html).toContain("Trusted browsers");
    expect(html).toContain("No trusted browsers");
  });

  it("explains an unusable OTP setup and warns about few recovery codes", () => {
    const html = render(
      security({
        totp: { enabled: true, enabledAt: "2026-12-01T10:00:00.000Z", usable: false },
        recoveryCodesLeft: 2,
      }),
    );
    expect(html).toContain("can no longer be read");
    expect(html).toContain("Set up again");
    expect(html).toContain("Only 2 recovery codes are left");
  });

  it("lists passkeys, marks an unusable one and a trusted browser as current", () => {
    const html = render(
      security({
        passkeys: [
          { id: "p1", name: "Laptop", createdAt: "2026-12-01T10:00:00.000Z", lastUsedAt: null, usable: true },
          { id: "p2", name: "Old key", createdAt: "2026-12-01T10:00:00.000Z", lastUsedAt: null, usable: false },
        ],
        recoveryCodesLeft: 10,
        trustedDevices: [
          {
            id: "d1",
            label: "Firefox on Linux",
            createdAt: "2026-12-01T10:00:00.000Z",
            lastUsedAt: null,
            expiresAt: "2027-01-01T10:00:00.000Z",
            current: true,
          },
        ],
      }),
    );
    expect(html).toContain("Laptop");
    expect(html).toContain("Cannot be used");
    expect(html).toContain("This browser");
    expect(html).toContain("Remove all");
  });

  it("disables removing the last factor while the station requires one", () => {
    const html = render(
      security({ required: true, totp: { enabled: true, enabledAt: "2026-12-01T10:00:00.000Z", usable: true }, recoveryCodesLeft: 10 }),
    );
    expect(html).toContain("last way to confirm a login cannot be removed");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Turn off<\/button>/);
  });

  it("hides adding a passkey and says why on a plain HTTP install", () => {
    const html = render(security(), config({ available: false, rpId: null, reason: "insecure" }));
    expect(html).toContain("plain HTTP");
    expect(html).not.toContain("Add a passkey");
  });

  it("gives the same reason when only this tab is on plain HTTP, instead of blaming the browser", () => {
    browserHasWebAuthn = false;
    vi.stubGlobal("window", { location: { hostname: HOST }, isSecureContext: false });
    const html = render(security());
    vi.stubGlobal("window", { location: { hostname: HOST }, isSecureContext: true });
    browserHasWebAuthn = true;
    expect(html).toContain("plain HTTP");
    expect(html).not.toContain("does not support passkeys");
  });
});

const admin = { id: "a1", username: "root", displayName: null, role: "ADMIN", permissions: [] } as unknown as AuthUserDTO;
const manager = { id: "m1", username: "pat", displayName: null, role: "MANAGER", permissions: ["users.manage"] } as unknown as AuthUserDTO;
const userRow = (over: Partial<UserDTO>): UserDTO =>
  ({
    id: "u1",
    username: "sam",
    displayName: null,
    role: "MANAGER",
    permissions: [],
    isActive: true,
    lastLoginAt: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    twoFactor: { totp: false, passkeys: 0 },
    ...over,
  }) as UserDTO;

describe("UsersPage two-step login", () => {
  const render = (actor: AuthUserDTO, users: UserDTO[], requireTwoFactor = false) => {
    useAuthStore.setState({ user: actor, hasHydrated: true });
    return page(<UsersPage />, (c) => {
      c.setQueryData(USERS_KEY, users);
      c.setQueryData(SECURITY_SETTINGS_KEY, { requireTwoFactor } satisfies SecuritySettingsDTO);
    });
  };

  it("shows a column and enables the reset only for a user with a factor", () => {
    const html = render(admin, [
      userRow({ id: "u1", username: "sam", twoFactor: { totp: true, passkeys: 2 } }),
      userRow({ id: "u2", username: "kim", twoFactor: { totp: false, passkeys: 0 } }),
    ]);
    expect(html).toContain("Two-step login");
    expect(html).toContain("OTP + 2 passkeys");
    expect(html).toContain("None");
    const buttons = html.match(/<button[^>]*>Reset two-step login<\/button>/g) ?? [];
    expect(buttons).toHaveLength(2);
    expect(buttons[0]).not.toContain('disabled=""');
    expect(buttons[1]).toContain('disabled=""');
    expect(buttons[1]).toContain("This user has no OTP app or passkey");
  });

  it("disables the reset for yourself and for an admin when you are not one", () => {
    const own = render(admin, [userRow({ id: "a1", username: "root", role: "ADMIN", twoFactor: { totp: true, passkeys: 0 } })]);
    expect(own).toMatch(/<button[^>]*disabled=""[^>]*>Reset two-step login<\/button>/);
    const locked = render(manager, [userRow({ id: "a2", username: "boss", role: "ADMIN", twoFactor: { totp: true, passkeys: 0 } })]);
    expect(locked).toMatch(/<button[^>]*disabled=""[^>]*>Reset two-step login<\/button>/);
    expect(locked).toContain("Only an admin can reset an admin");
  });

  it("shows the requirement switch, usable by an admin only", () => {
    const asAdmin = render(admin, [userRow({})], true);
    expect(asAdmin).toContain("Require two-step login for everyone");
    expect(asAdmin).toContain('aria-checked="true"');
    expect(asAdmin).not.toMatch(/role="switch"[^>]*disabled=""/);
    const asManager = render(manager, [userRow({})]);
    expect(asManager).toMatch(/role="switch"[^>]*disabled=""/);
  });
});
