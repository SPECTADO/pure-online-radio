// TopBar listener chip (v0.5.0, v0.7.0): the number is the total of the running outputs, the tooltip names the split. Server-rendered like PresenceIndicator.test.tsx.
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { AuthUserDTO } from "@spectado/shared-types";

// react-dom/server reads zustand stores from their *initial* state; read the live state instead.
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

const { useListenerStore } = await import("../lib/listenerStore");
const { useAuthStore } = await import("../lib/authStore");
const { ListenerCountChip, listenerChipAriaLabel, listenerChipTooltip } = await import("./ListenerCountChip");

const AT = "2026-12-08T12:00:00.000Z";

describe("listener chip wording", () => {
  it("the tooltip shows the split of the total", () => {
    expect(listenerChipTooltip({ hls: 3, icecast: 4 })).toBe("Listeners (HLS 3 + Icecast 4, all players)");
  });

  it("the aria-label carries the total, singular and plural", () => {
    expect(listenerChipAriaLabel({ listeners: 1, hls: 0, icecast: 1 })).toBe("1 listener (HLS 0 + Icecast 1, all players)");
    expect(listenerChipAriaLabel({ listeners: 12, hls: 12, icecast: 0 })).toBe("12 listeners (HLS 12 + Icecast 0, all players)");
  });
});

describe("ListenerCountChip", () => {
  it("renders nothing before the first reading", () => {
    useListenerStore.setState({ count: null });
    expect(renderToStaticMarkup(<ListenerCountChip />)).toBe("");
  });

  it("shows the total with the split in the tooltip", () => {
    useListenerStore.setState({ count: { listeners: 7, hls: 5, icecast: 2, at: AT } });
    const html = renderToStaticMarkup(<ListenerCountChip />);
    expect(html).toContain(">7</span>");
    expect(html).toContain('title="Listeners (HLS 5 + Icecast 2, all players)"');
  });
});

describe("ListenerCountChip link", () => {
  const userWith = (permissions: string[]) =>
    ({ id: "u1", username: "pat", displayName: null, role: "MANAGER", permissions }) as unknown as AuthUserDTO;
  const render = () =>
    renderToStaticMarkup(
      <MemoryRouter>
        <ListenerCountChip />
      </MemoryRouter>,
    );

  it("links to the Listeners page for a user with system.view", () => {
    useListenerStore.setState({ count: { listeners: 3, hls: 3, icecast: 0, at: AT } });
    useAuthStore.setState({ user: userWith(["system.view"]) });
    expect(render()).toContain('href="/listeners"');
  });

  it("is plain text for a user without it", () => {
    useListenerStore.setState({ count: { listeners: 3, hls: 3, icecast: 0, at: AT } });
    useAuthStore.setState({ user: userWith([]) });
    expect(render()).not.toContain("href=");
  });
});
