// TopBar listener chip (v0.5.0, v0.6.0): the wording follows the source that counted the number, and never says
// "HLS players" for an Icecast count. Server-rendered like PresenceIndicator.test.tsx.
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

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
const { ListenerCountChip, listenerChipAriaLabel, listenerChipTooltip } = await import("./ListenerCountChip");

const AT = "2026-12-08T12:00:00.000Z";

describe("listener chip wording", () => {
  it("names the definition of the source that counted", () => {
    expect(listenerChipTooltip("HLS")).toBe("Listeners in the last minute (all players)");
    expect(listenerChipTooltip("ICECAST")).toBe("Listeners connected now (both stream qualities, all players)");
    // A pre-0.6 api sends no source.
    expect(listenerChipTooltip(undefined)).toBe("Listeners (all players)");
  });

  it("the aria-label carries the count, singular and plural", () => {
    expect(listenerChipAriaLabel(1, "ICECAST")).toBe("1 listener connected now (both stream qualities, all players)");
    expect(listenerChipAriaLabel(0, "HLS")).toBe("0 listeners in the last minute (all players)");
    expect(listenerChipAriaLabel(12, undefined)).toBe("12 listeners (all players)");
  });
});

describe("ListenerCountChip", () => {
  it("renders nothing before the first reading", () => {
    useListenerStore.setState({ count: null });
    expect(renderToStaticMarkup(<ListenerCountChip />)).toBe("");
  });

  it("shows the count with the Icecast wording in Icecast mode and the HLS wording in HLS mode", () => {
    useListenerStore.setState({ count: { listeners: 7, at: AT, source: "ICECAST" } });
    const icecast = renderToStaticMarkup(<ListenerCountChip />);
    expect(icecast).toContain(">7</span>");
    expect(icecast).toContain('title="Listeners connected now (both stream qualities, all players)"');
    expect(icecast).not.toContain("HLS");

    useListenerStore.setState({ count: { listeners: 1, at: AT, source: "HLS" } });
    const hls = renderToStaticMarkup(<ListenerCountChip />);
    expect(hls).toContain('aria-label="1 listener in the last minute (all players)"');
  });
});
