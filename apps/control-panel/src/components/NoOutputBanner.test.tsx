// The panel-wide "not broadcasting" warning (v0.7.0): shown while no output runs, with a link only for users who may
// change the stream settings. Server-rendered like PresenceIndicator.test.tsx.
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { AuthUserDTO } from "@spectado/shared-types";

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

let noOutput = false;
vi.mock("../lib/useEncoderStatus", () => ({ useNoOutputRunning: () => noOutput }));

const { useAuthStore } = await import("../lib/authStore");
const { NoOutputBanner } = await import("./NoOutputBanner");

const render = () =>
  renderToStaticMarkup(
    <MemoryRouter>
      <NoOutputBanner />
    </MemoryRouter>,
  );
const userWith = (permissions: string[]) => ({ id: "u1", username: "pat", displayName: null, role: "MANAGER", permissions }) as unknown as AuthUserDTO;

describe("NoOutputBanner", () => {
  it("renders nothing while an output runs", () => {
    noOutput = false;
    useAuthStore.setState({ user: userWith(["settings.stream"]) });
    expect(render()).toBe("");
  });

  it("warns and links to Stream Settings for a user who may change it", () => {
    noOutput = true;
    useAuthStore.setState({ user: userWith(["settings.stream"]) });
    const html = render();
    expect(html).toContain("The station is not broadcasting.");
    expect(html).toContain('href="/settings/stream"');
  });

  it("warns without the link for a user who may not", () => {
    noOutput = true;
    useAuthStore.setState({ user: userWith([]) });
    const html = render();
    expect(html).toContain("The station is not broadcasting.");
    expect(html).not.toContain("href=");
  });
});
