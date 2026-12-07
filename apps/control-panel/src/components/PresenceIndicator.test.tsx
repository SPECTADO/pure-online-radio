// TopBar presence indicator (v0.4.0, brief §3 / §4.4), server-rendered like the permission-gating tests.
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { AuthUserDTO, PresenceSnapshotDTO } from "@spectado/shared-types";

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

const { useAuthStore } = await import("../lib/authStore");
const { useLiveMicStore } = await import("../lib/liveMicStore");
const { usePresenceStore } = await import("../lib/presenceStore");
const { PresenceIndicator } = await import("./PresenceIndicator");

const TS = "2026-12-07T12:00:00.000Z";
const none = { playout: false, queue: false, live: false };
const snapshot: PresenceSnapshotDTO = {
  ts: TS,
  users: [
    { userId: "u1", username: "pat", displayName: "Pat Presenter", role: "MANAGER", canControl: { ...none, live: true }, tabs: 2, micReady: "ready" },
    { userId: "u2", username: "rita", displayName: null, role: "MANAGER", canControl: none, tabs: 1, micReady: "off" },
  ],
};

describe("PresenceIndicator", () => {
  it("renders nothing without a snapshot", () => {
    usePresenceStore.setState({ snapshot: null });
    expect(renderToStaticMarkup(<PresenceIndicator />)).toBe("");
  });

  it("shows the online count, one chip per user, mic states and the can-control badge", () => {
    useAuthStore.setState({ user: { id: "u2", username: "rita", displayName: null, role: "MANAGER", permissions: [] } as AuthUserDTO });
    useLiveMicStore.setState({ server: null });
    usePresenceStore.setState({ snapshot });
    const html = renderToStaticMarkup(<PresenceIndicator />);
    expect(html).toContain(">2</span> online");
    expect(html).toContain('aria-label="2 online, 1 can control the broadcast"');
    expect(html).toContain('data-chip="ready"');
    expect(html).toContain('data-chip="online"');
    expect(html.match(/data-controls="true"/g)).toHaveLength(1);
    expect(html).toContain("Pat Presenter: Mic ready · can control: Live mic");
    expect(html).toContain("rita (you): Online");
  });

  it("an on-air session of a present user turns their chip red", () => {
    usePresenceStore.setState({ snapshot });
    useLiveMicStore.setState({
      server: {
        sessions: [{ sessionId: "s1", userId: "u1", userName: "pat", startedAt: TS, expiresAt: TS, state: "live" }],
        musicVolume: 0.3,
      },
      talking: {},
    });
    const html = renderToStaticMarkup(<PresenceIndicator />);
    expect(html).toContain('data-chip="onAir"');
    expect(html).not.toContain('data-chip="ready"');
    expect(html).not.toContain("data-talking");
  });

  it("several presenters: each on-air user is red, the one talking is marked", () => {
    usePresenceStore.setState({ snapshot });
    useLiveMicStore.setState({
      server: {
        sessions: [
          { sessionId: "s1", userId: "u1", userName: "pat", startedAt: TS, expiresAt: TS, state: "live" },
          { sessionId: "s2", userId: "u2", userName: "rita", startedAt: TS, expiresAt: TS, state: "live" },
        ],
        musicVolume: 0.3,
      },
      talking: { s2: true },
    });
    const html = renderToStaticMarkup(<PresenceIndicator />);
    expect(html.match(/data-chip="onAir"/g)).toHaveLength(2);
    expect(html.match(/data-talking="true"/g)).toHaveLength(1);
    expect(html).toContain("rita (you): ON AIR (talking)");
  });
});
