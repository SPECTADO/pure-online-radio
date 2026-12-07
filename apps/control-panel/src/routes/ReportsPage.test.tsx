// Reports page (v0.5.0, ADR-0021): gating (nav entry + route guard) and the defaults -- previous month,
// Songs only, plays view -- rendered with react-dom/server; query data is pre-seeded, nothing is fetched.
import { afterEach, describe, expect, it, vi } from "vitest";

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
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AirplayReportDTO, AuthUserDTO, ListenersReportDTO, Permission } from "@spectado/shared-types";
import { useAuthStore } from "../lib/authStore";
import { airplayQuery, previousMonth } from "../lib/reports";
import { RequirePermission } from "../components/RequirePermission";
import { visibleNav } from "../components/NavSidebar";
import { ReportsPage } from "./ReportsPage";

function signIn(permissions: Permission[]) {
  useAuthStore.setState({
    user: { id: "u1", username: "pat", displayName: null, role: "MANAGER", permissions } as AuthUserDTO,
    hasHydrated: true,
  });
}

afterEach(() => {
  useAuthStore.setState({ user: null });
  vi.useRealTimers();
});

function render(month: string): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const report: AirplayReportDTO = {
    view: "plays",
    month,
    timeZone: "Europe/Prague",
    from: "2026-10-31T23:00:00.000Z",
    to: "2026-11-30T23:00:00.000Z",
    kinds: ["SONG"],
    totals: { plays: 1, distinctItems: 1, totalDurationMs: 180_000, avgListenersAtStart: 3, listenerHours: 0.15 },
    rows: [
      {
        id: "h1",
        startedAt: "2026-11-02T10:00:00.000Z",
        localDate: "2026-11-02",
        localTime: "11:00:00",
        mediaKind: "SONG",
        title: "Song One",
        artist: "Artist",
        album: null,
        composer: "Composer X",
        lyricist: null,
        publisher: "Pub Y",
        isrc: "CZ0000000001",
        year: 2001,
        durationMs: 180_000,
        listenersAtStart: 3,
        avgListeners: 3,
        peakListeners: 4,
        itemDeleted: false,
      },
    ],
  };
  client.setQueryData(["reports", "airplay", month, ["SONG"], "plays"], report);
  const listeners: ListenersReportDTO = { month, timeZone: "Europe/Prague", from: report.from, to: report.to, hours: [] };
  client.setQueryData(["reports", "listeners", month], listeners);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <RequirePermission perm="reports.view">
          <ReportsPage />
        </RequirePermission>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Reports page", () => {
  it("previousMonth: the month before, across a year boundary", () => {
    expect(previousMonth(new Date(2026, 11, 7))).toBe("2026-11");
    expect(previousMonth(new Date(2027, 0, 1))).toBe("2026-12");
    expect(airplayQuery("2026-11", ["SONG", "AD"], "summary")).toBe("month=2026-11&kinds=SONG%2CAD&view=summary");
  });

  it("with reports.view: defaults to the previous month, Songs only, plays view, rights columns shown", () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 7, 12), toFake: ["Date"] });
    signIn(["reports.view"]);
    const html = render("2026-11");
    expect(html).toContain('value="2026-11"');
    expect(html).toMatch(/<input type="checkbox" checked=""\/>Songs/);
    expect(html).toMatch(/<input type="checkbox"\/>Jingles/);
    expect(html).toMatch(/aria-pressed="true"[^>]*>Plays/);
    for (const col of ["Composer", "Lyricist", "Publisher", "ISRC", "Listeners at start", "Peak listeners"]) {
      expect(html).toContain(col);
    }
    expect(html).toContain("Composer X");
    expect(html).toContain("Download CSV");
    expect(html).toContain("Distinct songs");
  });

  it("without reports.view: no page, no nav entry", () => {
    signIn(["audit.view"]);
    const html = render("2026-11");
    expect(html).toContain("No permission");
    expect(html).not.toContain("Download CSV");
    const labels = (perms: Permission[]) => visibleNav({ permissions: perms }).bottom.map((l) => l.label);
    expect(labels([])).not.toContain("Reports");
    expect(labels(["reports.view"])).toContain("Reports");
  });
});
