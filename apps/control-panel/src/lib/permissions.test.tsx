// Permission gating (v0.4.0, brief §2.5): the pure helpers and the <Can>/useCan hook, rendered with
// react-dom/server in plain Node (no DOM needed -- the gating is decided at render time).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// react-dom/server renders zustand hooks from each store's *initial* state (useSyncExternalStore's server
// snapshot), so a user signed in by the test would be invisible. For these one-shot renders the panel's
// stores get hooks that simply read the live state.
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
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { ALL_PERMISSIONS, type AuthUserDTO, type Permission } from "@spectado/shared-types";
import { useAuthStore, resetUserRefreshThrottle } from "./authStore";
import { apiClient, ApiError, forbiddenMessage } from "./apiClient";
import { notifyForbiddenMutation } from "./queryClient";
import { useToastStore } from "./toastStore";
import { Can, can, deniedTitle, gateProps, liveSessionActionKey, useCan } from "./permissions";
import { RequirePermission } from "../components/RequirePermission";
import { visibleNav } from "../components/NavSidebar";

function user(permissions: Permission[], overrides: Partial<AuthUserDTO> = {}): AuthUserDTO {
  return { id: "u1", username: "pat", displayName: null, role: "MANAGER", permissions, ...overrides } as AuthUserDTO;
}

function signIn(u: AuthUserDTO | null) {
  useAuthStore.setState({ user: u, hasHydrated: true });
}


function Probe({ perm, any }: { perm: Permission | Permission[]; any?: boolean }) {
  return <span>{useCan(perm, any ? "any" : "all") ? "yes" : "no"}</span>;
}

afterEach(() => {
  signIn(null);
  useToastStore.setState({ toasts: [] });
  vi.restoreAllMocks();
});

describe("can()", () => {
  it("single key, all-of and any-of", () => {
    const u = user(["queue.manage", "scratchpad.play"]);
    expect(can(u, "queue.manage")).toBe(true);
    expect(can(u, "playout.control")).toBe(false);
    expect(can(u, ["queue.manage", "scratchpad.play"])).toBe(true);
    expect(can(u, ["queue.manage", "playout.control"])).toBe(false);
    expect(can(u, ["queue.manage", "playout.control"], "any")).toBe(true);
    expect(can(u, ["live.broadcast", "playout.control"], "any")).toBe(false);
  });

  it("no user -> nothing; an empty requirement is always met by a user", () => {
    expect(can(null, "queue.manage")).toBe(false);
    expect(can(undefined, [])).toBe(false);
    expect(can(user([]), [])).toBe(true);
  });

  it("an ADMIN's expanded list allows everything", () => {
    const admin = user([...ALL_PERMISSIONS], { role: "ADMIN" });
    for (const key of ALL_PERMISSIONS) expect(can(admin, key)).toBe(true);
  });
});

describe("useCan / <Can>", () => {
  it("useCan follows the logged-in user's permissions", () => {
    signIn(user(["queue.manage"]));
    expect(renderToStaticMarkup(<Probe perm="queue.manage" />)).toBe("<span>yes</span>");
    expect(renderToStaticMarkup(<Probe perm="playout.control" />)).toBe("<span>no</span>");
    expect(renderToStaticMarkup(<Probe perm={["playout.control", "queue.manage"]} any />)).toBe("<span>yes</span>");
    signIn(null);
    expect(renderToStaticMarkup(<Probe perm="queue.manage" />)).toBe("<span>no</span>");
  });

  it("re-gates when the user's permissions change (e.g. after the /auth/me focus refetch)", () => {
    signIn(user([]));
    expect(renderToStaticMarkup(<Probe perm="live.broadcast" />)).toBe("<span>no</span>");
    useAuthStore.getState().setUser(user(["live.broadcast"]));
    expect(renderToStaticMarkup(<Probe perm="live.broadcast" />)).toBe("<span>yes</span>");
  });

  it("<Can> hides its children (or shows the fallback) without the key", () => {
    signIn(user(["library.music.upload"]));
    expect(renderToStaticMarkup(<Can perm="library.music.upload"><b>upload</b></Can>)).toBe("<b>upload</b>");
    expect(renderToStaticMarkup(<Can perm="library.music.delete"><b>delete</b></Can>)).toBe("");
    expect(
      renderToStaticMarkup(
        <Can perm="library.music.delete" fallback={<i>nope</i>}>
          <b>delete</b>
        </Can>,
      ),
    ).toBe("<i>nope</i>");
    expect(
      renderToStaticMarkup(
        <Can perm={["library.music.delete", "library.music.upload"]} any>
          <b>either</b>
        </Can>,
      ),
    ).toBe("<b>either</b>");
  });
});

describe("gateProps / deniedTitle", () => {
  it("disables with a tooltip naming the missing permission; otherwise passes the caller's own state", () => {
    expect(gateProps(false, "library.music.upload")).toEqual({
      disabled: true,
      title: 'You don\'t have permission to do this (needs "Music: Upload")',
    });
    expect(gateProps(false, "queue.manage", { disabled: false, title: "Own" }).disabled).toBe(true);
    expect(gateProps(true, "queue.manage", { disabled: true, title: "Own" })).toEqual({ disabled: true, title: "Own" });
    expect(gateProps(true, "queue.manage")).toEqual({ disabled: false, title: undefined });
  });

  it("names several keys with and/or", () => {
    expect(deniedTitle(["scratchpad.play", "queue.manage"], "any")).toMatch(/ or /);
    expect(deniedTitle(["live.manageOthers", "live.broadcast"])).toMatch(/ and /);
  });

  it("renders a gated button disabled with the tooltip", () => {
    signIn(user([]));
    function UploadButton() {
      return (
        <button type="button" {...gateProps(useCan("library.jingles.upload"), "library.jingles.upload")}>
          Upload
        </button>
      );
    }
    const html = renderToStaticMarkup(<UploadButton />);
    expect(html).toContain("disabled");
    expect(html).toContain("You don&#x27;t have permission to do this");
    signIn(user(["library.jingles.upload"]));
    expect(renderToStaticMarkup(<UploadButton />)).toBe('<button type="button">Upload</button>');
  });
});

describe("live session actions", () => {
  it("your own session needs live.broadcast, anyone else's live.manageOthers", () => {
    const me = user(["live.broadcast"]);
    expect(liveSessionActionKey(me, { userId: "u1" })).toBe("live.broadcast");
    expect(liveSessionActionKey(me, { userId: "u2" })).toBe("live.manageOthers");
    expect(liveSessionActionKey(me, { userId: null })).toBe("live.manageOthers");
    expect(liveSessionActionKey(null, { userId: "u1" })).toBe("live.manageOthers");
  });
});

describe("RequirePermission", () => {
  it("renders the page with the key, a 'No permission' panel without it", () => {
    const page = (
      <MemoryRouter>
        <RequirePermission perm="settings.stream">
          <h1>Stream Settings</h1>
        </RequirePermission>
      </MemoryRouter>
    );
    signIn(user(["settings.stream"]));
    expect(renderToStaticMarkup(page)).toContain("<h1>Stream Settings</h1>");
    signIn(user(["settings.station"]));
    const denied = renderToStaticMarkup(page);
    expect(denied).not.toContain("Stream Settings</h1>");
    expect(denied).toContain("No permission");
  });
});

describe("visibleNav", () => {
  const labels = (nav: ReturnType<typeof visibleNav>) => [
    ...nav.top.map((l) => l.label),
    ...nav.groups.flatMap((g) => [`[${g.label}]`, ...g.children.map((l) => l.label)]),
    ...nav.bottom.map((l) => l.label),
  ];

  it("a read-only user sees every page the api lets them read, not the guarded ones", () => {
    const shown = labels(visibleNav(user([])));
    expect(shown).toContain("Songs Library");
    expect(shown).toContain("Station Settings");
    expect(shown).not.toContain("Stream Settings");
    expect(shown).not.toContain("Users");
    expect(shown).not.toContain("Audit Log");
    expect(shown).not.toContain("System Status");
  });

  it("an ADMIN sees everything", () => {
    const shown = labels(visibleNav(user([...ALL_PERMISSIONS], { role: "ADMIN" })));
    for (const label of ["Stream Settings", "Users", "Audit Log", "System Status"]) expect(shown).toContain(label);
  });
});

describe("403 handling", () => {
  it("ApiError.isForbidden and the friendly message", () => {
    expect(new ApiError(403, { error: "forbidden" }).isForbidden).toBe(true);
    expect(new ApiError(401, null).isForbidden).toBe(false);
    expect(forbiddenMessage({ error: "forbidden", required: ["queue.manage"] })).toBe(
      "You don't have permission to do that.",
    );
    expect(forbiddenMessage({ error: "Replacing the audio file needs library.music.upload" })).toBe(
      "You don't have permission to do that. Replacing the audio file needs library.music.upload.",
    );
    // The api's lowercase fragments become a sentence.
    expect(forbiddenMessage({ error: "only an admin can edit an admin user" })).toBe(
      "You don't have permission to do that. Only an admin can edit an admin user.",
    );
    expect(forbiddenMessage(null)).toBe("You don't have permission to do that.");
  });

  it("a forbidden mutation without its own onError shows one toast; with one, none (it toasts itself)", () => {
    const err = new ApiError(403, { error: "forbidden" }, forbiddenMessage({ error: "forbidden" }));
    expect(notifyForbiddenMutation(err, true)).toBe(false);
    expect(useToastStore.getState().toasts).toHaveLength(0);
    expect(notifyForbiddenMutation(err, false)).toBe(true);
    expect(notifyForbiddenMutation(err, false)).toBe(true);
    // Identical messages don't stack.
    expect(useToastStore.getState().toasts.map((t) => t.message)).toEqual(["You don't have permission to do that."]);
    expect(notifyForbiddenMutation(new ApiError(500, null), false)).toBe(false);
  });
});

describe("authStore.refreshUser", () => {
  beforeEach(() => resetUserRefreshThrottle());

  it("picks up changed permissions, throttled, and never resurrects a logged-out session", async () => {
    signIn(user([]));
    const get = vi.spyOn(apiClient, "get").mockResolvedValue(user(["queue.manage"]));
    await useAuthStore.getState().refreshUser();
    expect(get).toHaveBeenCalledWith("/auth/me");
    expect(useAuthStore.getState().user?.permissions).toEqual(["queue.manage"]);

    await useAuthStore.getState().refreshUser(); // inside the throttle window
    expect(get).toHaveBeenCalledTimes(1);

    resetUserRefreshThrottle();
    signIn(null);
    await useAuthStore.getState().refreshUser();
    expect(get).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState().user).toBeNull();
  });

  it("a 403 right after a focus refresh still re-reads /auth/me (force skips the throttle)", async () => {
    signIn(user(["queue.manage"]));
    const get = vi.spyOn(apiClient, "get").mockResolvedValue(user(["queue.manage"]));
    await useAuthStore.getState().refreshUser(); // the focus refresh
    expect(get).toHaveBeenCalledTimes(1);

    // An admin removes queue.manage; the next action answers 403 inside the 5 s throttle window.
    get.mockResolvedValue(user([]));
    vi.stubGlobal("window", { location: { protocol: "http:", host: "localhost" } }); // apiUrl's config
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "forbidden", required: ["queue.manage"] }), {
        status: 403,
        headers: { "content-type": "application/json" },
      }),
    );
    await expect(apiClient.post("/queue/skip")).rejects.toMatchObject({ status: 403 });
    fetchSpy.mockRestore();
    vi.unstubAllGlobals();
    await vi.waitFor(() => expect(useAuthStore.getState().user?.permissions).toEqual([]));
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("force still shares a request already in flight", async () => {
    signIn(user([]));
    let resolve!: (u: AuthUserDTO) => void;
    const get = vi.spyOn(apiClient, "get").mockReturnValue(new Promise((r) => (resolve = r)));
    const first = useAuthStore.getState().refreshUser();
    const second = useAuthStore.getState().refreshUser({ force: true });
    resolve(user(["queue.manage"]));
    await Promise.all([first, second]);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("keeps the current user when the refetch fails", async () => {
    const u = user(["live.broadcast"]);
    signIn(u);
    vi.spyOn(apiClient, "get").mockRejectedValue(new Error("network"));
    await useAuthStore.getState().refreshUser();
    expect(useAuthStore.getState().user).toBe(u);
  });
});
