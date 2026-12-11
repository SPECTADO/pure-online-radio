// Settings -> Web Player (v0.9.0), rendered with react-dom/server; the station settings are pre-seeded, nothing is
// fetched, and the player script is not loaded (no custom element registry here).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DEFAULT_PLAYER_THEME, type AuthUserDTO, type Permission } from "@spectado/shared-types";
import { useAuthStore } from "../lib/authStore";
import { visibleNav } from "../components/NavSidebar";
import { WebPlayerSettingsPage } from "./WebPlayerSettingsPage";

function signIn(permissions: Permission[]) {
  useAuthStore.setState({
    user: { id: "u1", username: "pat", displayName: null, role: "MANAGER", permissions } as AuthUserDTO,
    hasHydrated: true,
  });
}

beforeEach(() => {
  vi.stubGlobal("window", { location: { origin: "https://radio.example.com" } });
});
afterEach(() => {
  useAuthStore.setState({ user: null });
  vi.unstubAllGlobals();
});

function render(playerDefined: boolean): string {
  vi.stubGlobal("customElements", { get: () => (playerDefined ? class {} : undefined) });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(["settings", "station"], { name: "Radio", links: [], playerTheme: DEFAULT_PLAYER_THEME });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <WebPlayerSettingsPage />
    </QueryClientProvider>,
  );
}

describe("WebPlayerSettingsPage", () => {
  it("shows both colour schemes with the default colours and the two generators", () => {
    signIn(["settings.station"]);
    const html = render(true);
    expect(html).toContain("Window colours");
    expect(html).toContain("Embed bar colours");
    expect(html).toContain(`value="${DEFAULT_PLAYER_THEME.window.accent}"`);
    expect(html).toContain(`value="${DEFAULT_PLAYER_THEME.embed.surface}"`);
    expect(html).toContain("<spectado-player");
    expect(html).not.toContain("Read only");
  });

  it("builds the snippets from the address the panel is open on", () => {
    signIn(["settings.station"]);
    const html = render(true);
    expect(html).toContain("https://radio.example.com/embed/player.js");
    expect(html).toContain("popup,width=400,height=760");
    expect(html).toContain("Tall (400 × 760)");
  });

  it("is read only without settings.station, and says so while the player script is loading", () => {
    signIn(["library.read"]);
    const html = render(false);
    expect(html).toContain("Read only");
    expect(html).toMatch(/<fieldset[^>]*disabled/);
    expect(html).toContain("Loading the player…");
  });

  it("has a Settings entry for users with settings.station only", () => {
    const has = (permissions: Permission[]) =>
      JSON.stringify(visibleNav({ permissions } as AuthUserDTO)).includes("/settings/web-player");
    expect(has(["settings.station"])).toBe(true);
  });
});
