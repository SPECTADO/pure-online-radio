// Page-level permission gating (v0.4.0, brief §2.5): real pages server-rendered (react-dom/server) for a
// user with and without the key, checking that whole sections are hidden and inline actions disabled
// with the "no permission" tooltip. Query data is pre-seeded in the QueryClient, so nothing is fetched.
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AuthUserDTO, Permission } from "@spectado/shared-types";
import { useAuthStore } from "../lib/authStore";
import { CategoriesPage } from "./CategoriesPage";
import { QueueRulesPage } from "./QueueRulesPage";
import { SchedulePage } from "./SchedulePage";
import { SongsLibraryPage } from "./SongsLibraryPage";
import { QuickAddSection } from "../components/QuickAddSection";
import { LiveMicControls, MicButtons } from "../components/LiveMicControls";
import { OnAirIndicator } from "../components/NavSidebar";
import { useLiveMicStore } from "../lib/liveMicStore";
import { watchBroadcastPermission } from "../lib/liveMicPermissionGuard";

// react-dom/server renders zustand hooks from each store's *initial* state (useSyncExternalStore's server
// snapshot); for these one-shot renders the stores get hooks that read the live state instead.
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

const NOW = "2026-12-07T12:00:00.000Z";

function signIn(permissions: Permission[]) {
  const user = { id: "u1", username: "pat", displayName: null, role: "MANAGER", permissions } as AuthUserDTO;
  useAuthStore.setState({ user, hasHydrated: true });
}

function render(node: ReactNode): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(["library", "categories"], [
    { id: "c-all", name: "ALL", songCount: 3 },
    { id: "c-rock", name: "Rock", songCount: 1 },
  ]);
  const station = { queuePlanningHorizonMinutes: 240, defaultMixInSeconds: 5, defaultMixOutSeconds: 5, updatedAt: NOW, timeFormat: "24h" };
  client.setQueryData(["settings", "station"], station);
  client.setQueryData(["public", "station"], station);
  client.setQueryData(["settings", "separation-rules"], {
    artistSeparationMinutes: 60,
    albumSeparationMinutes: 60,
    songSeparationMinutes: 120,
    updatedAt: NOW,
  });
  client.setQueryData(["schedule"], []);
  client.setQueryData(["library", "songs"], [
    {
      id: "s1",
      title: "Song One",
      artist: "Artist",
      album: null,
      durationMs: 180_000,
      coverArtUrl: null,
      categories: [],
      tags: [],
      isActive: true,
      lastPlayedAt: null,
      playCount: 0,
      createdAt: NOW,
      mixInPointMs: null,
      mixInDurationMs: null,
      mixOutPointMs: null,
      mixOutDurationMs: null,
    },
  ]);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  );
}

/** The opening tags of every <button> whose text is `label`. */
function buttons(html: string, label: string): string[] {
  return [...html.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)]
    .filter((m) => m[2]!.replace(/<[^>]+>/g, "").trim() === label)
    .map((m) => m[1]!);
}

/** The `disabled` attribute (not the `disabled:` Tailwind variants in class). */
const DISABLED = / disabled=""/;

const LIVE_MIC_INITIAL = useLiveMicStore.getState();

afterEach(() => {
  useAuthStore.setState({ user: null });
  useLiveMicStore.setState(LIVE_MIC_INITIAL, true);
});

describe("Categories page", () => {
  it("without library.categories.manage: no create form, Rename/Delete disabled with a tooltip", () => {
    signIn([]);
    const html = render(<CategoriesPage />);
    expect(html).toContain("Rock");
    expect(html).not.toContain("New category name");
    for (const label of ["Rename", "Delete"]) {
      const [attrs] = buttons(html, label);
      expect(attrs).toMatch(DISABLED);
      expect(attrs).toContain("Categories: Manage categories");
    }
  });

  it("with it: the form is there and the actions are enabled", () => {
    signIn(["library.categories.manage"]);
    const html = render(<CategoriesPage />);
    expect(html).toContain("New category name");
    for (const label of ["Rename", "Delete"]) expect(buttons(html, label)[0]).not.toMatch(DISABLED);
  });
});

describe("Quick Add", () => {
  it("is hidden entirely without queue.manage", () => {
    signIn(["library.music.upload"]);
    expect(render(<QuickAddSection />)).toBe("");
    signIn(["queue.manage"]);
    expect(render(<QuickAddSection />)).toContain("Quick Add");
  });
});

describe("Queue Rules page", () => {
  it("is read-only without rules.manage: notice, disabled fieldsets and Save buttons", () => {
    signIn(["settings.station"]);
    const html = render(<QueueRulesPage />);
    expect(html).toContain("Read only");
    expect(html.match(/<fieldset disabled=""/g)).toHaveLength(3);
    const saves = buttons(html, "Save changes");
    expect(saves).toHaveLength(3);
    for (const attrs of saves) expect(attrs).toMatch(DISABLED);
  });

  it("is editable with it", () => {
    signIn(["rules.manage"]);
    const html = render(<QueueRulesPage />);
    expect(html).not.toContain("Read only");
    expect(html).not.toContain("<fieldset disabled");
    for (const attrs of buttons(html, "Save changes")) expect(attrs).not.toMatch(DISABLED);
  });
});

describe("Schedule page", () => {
  it("New rule is disabled with a tooltip without rules.manage", () => {
    signIn(["queue.manage"]);
    const [attrs] = buttons(render(<SchedulePage />), "New rule");
    expect(attrs).toMatch(DISABLED);
    expect(attrs).toContain("You don&#x27;t have permission to do this");
    signIn(["rules.manage"]);
    expect(buttons(render(<SchedulePage />), "New rule")[0]).not.toMatch(DISABLED);
  });
});

describe("Songs library page", () => {
  it("without upload/edit/queue: Upload song, Add to queue and Edit are disabled with a tooltip", () => {
    signIn([]);
    const html = render(<SongsLibraryPage />);
    expect(html).toContain("Song One");
    for (const [label, perm] of [
      ["Upload song", "Music: Upload"],
      ["Add to queue", "Queue"],
      ["Edit", "Music: Edit"],
    ] as const) {
      const [attrs] = buttons(html, label);
      expect(attrs).toMatch(DISABLED);
      expect(attrs).toContain(perm);
    }
  });

  it("with them: all enabled", () => {
    signIn(["library.music.upload", "library.music.edit", "library.music.delete", "queue.manage"]);
    const html = render(<SongsLibraryPage />);
    for (const label of ["Upload song", "Add to queue", "Edit"]) expect(buttons(html, label)[0]).not.toMatch(DISABLED);
  });
});

function presenter(sessionId: string, userId: string | null, userName: string, state: "live" | "ending" = "live") {
  return { sessionId, userId, userName, startedAt: NOW, expiresAt: NOW, state } as const;
}

function onAir(userId: string | null, userName = "Someone") {
  onAirMany([presenter("sess-1", userId, userName)]);
}

function onAirMany(sessions: ReturnType<typeof presenter>[]) {
  useLiveMicStore.setState({ server: { sessions: [...sessions], musicVolume: 0.3 } });
}

describe("Live mic gating", () => {
  it("a read-only user sees no mic section at all", () => {
    signIn([]);
    expect(render(<MicButtons />)).toBe("");
    expect(render(<LiveMicControls />)).not.toContain("Input level");
  });

  it("losing live.broadcast while Mic ready is on keeps the mic closable", () => {
    signIn([]);
    useLiveMicStore.setState({ micReady: "on" });
    const [attrs] = [...render(<MicButtons />).matchAll(/<button([^>]*aria-pressed="true"[^>]*)>/g)].map((m) => m[1]);
    expect(attrs).toBeDefined();
    expect(attrs).not.toMatch(DISABLED);
    expect(render(<LiveMicControls />)).toContain("Input level");
  });

  it("losing live.broadcast during a mic test keeps the mic section (and its Stop test)", () => {
    signIn([]);
    useLiveMicStore.setState({ phase: "testing" });
    expect(render(<LiveMicControls />)).toContain("Input level");
  });

  it("losing live.broadcast during this tab's broadcast keeps the ON AIR stop button enabled", () => {
    signIn([]);
    useLiveMicStore.setState({ phase: "live", localSessionId: "sess-1", lastLocalSessionId: "sess-1" });
    onAir("u1", "pat");
    const [attrs] = buttons(render(<MicButtons />), "ON AIR");
    expect(attrs).toBeDefined();
    expect(attrs).not.toMatch(DISABLED);
    expect(buttons(render(<OnAirIndicator />), "Stop broadcast")[0]).not.toMatch(DISABLED);
  });

  it("the permission guard releases Mic ready and stops a test when live.broadcast is removed", () => {
    const releaseMicReady = vi.fn();
    const stopTest = vi.fn();
    signIn(["live.broadcast"]);
    useLiveMicStore.setState({ phase: "testing", micReady: "on", releaseMicReady, stopTest });
    const unsubscribe = watchBroadcastPermission();
    signIn(["live.broadcast", "queue.manage"]); // still allowed: nothing happens
    expect(releaseMicReady).not.toHaveBeenCalled();
    signIn(["queue.manage"]);
    expect(releaseMicReady).toHaveBeenCalledTimes(1);
    expect(stopTest).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("someone else on air: Stop needs live.manageOthers; ON AIR next to them needs only live.broadcast", () => {
    onAir("u2", "Alex");
    signIn(["live.broadcast"]);
    let html = render(<LiveMicControls />);
    expect(html).toContain("by Alex");
    const [stopAttrs] = buttons(html, "Stop");
    expect(stopAttrs).toMatch(DISABLED);
    expect(stopAttrs).toContain("Live");
    // Not at the cap: no Replace offered, and going on air next to Alex is allowed.
    expect(buttons(html, "Replace")).toEqual([]);
    expect(buttons(render(<MicButtons />), "off air")[0]).not.toMatch(DISABLED);
    expect(buttons(render(<OnAirIndicator />), "Stop Alex")[0]).toMatch(DISABLED);

    signIn(["live.broadcast", "live.manageOthers"]);
    html = render(<LiveMicControls />);
    expect(buttons(html, "Stop")[0]).not.toMatch(DISABLED);
    expect(buttons(render(<OnAirIndicator />), "Stop Alex")[0]).not.toMatch(DISABLED);
  });

  it("OnAirIndicator lists every presenter with its own stop button and the talking flag", () => {
    onAirMany([presenter("a", "u2", "Alex"), presenter("b", "u3", "Bea"), presenter("c", "u4", "Cy", "ending")]);
    useLiveMicStore.setState({ talking: { b: true } });
    signIn(["live.broadcast", "live.manageOthers"]);
    const html = render(<OnAirIndicator />);
    expect(html).toContain("2 presenters");
    expect(html).toContain('data-presenter="Alex"');
    expect(html).toContain('data-presenter="Bea"');
    expect(html).toContain("Cy · ENDING");
    expect(buttons(html, "Stop Alex")).toHaveLength(1);
    expect(buttons(html, "Stop Bea")).toHaveLength(1);
    expect(buttons(html, "Stop Cy")).toEqual([]); // draining: no stop
    expect(html.match(/data-talking="true"/g)).toHaveLength(1);
  });

  it("at the cap: ON AIR reads Mic full; Replace is offered per presenter and needs live.manageOthers", () => {
    onAirMany([1, 2, 3, 4].map((i) => presenter(`s${i}`, `x${i}`, `P${i}`)));
    signIn(["live.broadcast"]);
    const mic = buttons(render(<MicButtons />), "Mic full");
    expect(mic[0]).toMatch(DISABLED);
    let html = render(<LiveMicControls />);
    expect(buttons(html, "Replace")).toHaveLength(4);
    for (const attrs of buttons(html, "Replace")) expect(attrs).toMatch(DISABLED);
    signIn(["live.broadcast", "live.manageOthers"]);
    html = render(<LiveMicControls />);
    for (const attrs of buttons(html, "Replace")) expect(attrs).not.toMatch(DISABLED);
  });

  it("at the cap with one of them your own (another tab): not full for you -- it would be replaced", () => {
    onAirMany([1, 2, 3].map((i) => presenter(`s${i}`, `x${i}`, `P${i}`)).concat(presenter("mine", "u1", "pat")));
    signIn(["live.broadcast"]);
    expect(buttons(render(<MicButtons />), "off air")[0]).not.toMatch(DISABLED);
    expect(buttons(render(<LiveMicControls />), "Replace")).toEqual([]);
  });

  it("co-presenters: the headphone / turn-taking warning shows while this tab is on air next to someone", () => {
    signIn(["live.broadcast"]);
    useLiveMicStore.setState({ phase: "live", localSessionId: "mine", lastLocalSessionId: "mine" });
    onAirMany([presenter("mine", "u1", "pat")]);
    expect(render(<LiveMicControls />)).not.toContain("Several presenters on air");
    onAirMany([presenter("mine", "u1", "pat"), presenter("b", "u2", "Alex")]);
    expect(render(<LiveMicControls />)).toContain("Several presenters on air");
  });

  it("your own session from another tab: live.broadcast is enough to stop it", () => {
    onAir("u1", "pat");
    signIn(["live.broadcast"]);
    const html = render(<LiveMicControls />);
    expect(html).toContain("(another tab)");
    expect(buttons(html, "Stop")[0]).not.toMatch(DISABLED);
    expect(buttons(render(<OnAirIndicator />), "Stop broadcast")[0]).not.toMatch(DISABLED);
    signIn([]);
    expect(buttons(render(<OnAirIndicator />), "Stop broadcast")[0]).toMatch(DISABLED);
  });
});
