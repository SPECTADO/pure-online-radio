import { beforeEach, describe, expect, it, vi } from "vitest";

const post = vi.fn();
vi.mock("./apiClient", () => ({
  apiClient: { post, get: vi.fn() },
  ApiError: class ApiError extends Error {},
  setOnForbidden: vi.fn(),
  setOnSessionExpired: vi.fn(),
}));
vi.mock("./natsClient", () => ({ natsClient: { disconnect: vi.fn() } }));
vi.mock("./presenceStore", () => ({ leavePresence: vi.fn() }));
vi.mock("./queryClient", () => ({ queryClient: { clear: vi.fn() } }));

const { useAuthStore } = await import("./authStore");

const user = { id: "u1", username: "pat", displayName: null, role: "MANAGER", permissions: [] };

describe("authStore.login (two-step)", () => {
  beforeEach(() => {
    post.mockReset();
    useAuthStore.setState({ user: null, hasHydrated: false, error: null });
  });

  it("sets the user only for status ok", async () => {
    post.mockResolvedValue({ status: "ok", user });
    const response = await useAuthStore.getState().login("pat", "pw");
    expect(response.status).toBe("ok");
    expect(useAuthStore.getState().user).toEqual(user);
  });

  it("leaves the user unset while a second step or a setup is pending", async () => {
    post.mockResolvedValueOnce({ status: "secondFactor", methods: ["totp"] });
    expect((await useAuthStore.getState().login("pat", "pw")).status).toBe("secondFactor");
    expect(useAuthStore.getState().user).toBeNull();
    post.mockResolvedValueOnce({ status: "setupRequired", username: "pat" });
    expect((await useAuthStore.getState().login("pat", "pw")).status).toBe("setupRequired");
    expect(useAuthStore.getState().user).toBeNull();
  });

  it("finishLogin ends a two-step login with the user", () => {
    useAuthStore.getState().finishLogin(user as never);
    expect(useAuthStore.getState().user).toEqual(user);
    expect(useAuthStore.getState().hasHydrated).toBe(true);
  });
});
