import { useEffect, useState } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { AuthUserDTO, Permission, StationSettingsDTO } from "@spectado/shared-types";
import { apiClient } from "../lib/apiClient";
import { useLiveMicStore } from "../lib/liveMicStore";
import { useAuthStore } from "../lib/authStore";
import { useOnAir } from "./LiveMicControls";
import { can, gateProps, liveSessionActionKey } from "../lib/permissions";
import { APP_VERSION, GITHUB_URL } from "../appInfo";

interface NavLeaf {
  to: string;
  label: string;
  end?: boolean;
  /** Hidden unless the user holds this key (a UI hint; the api enforces it). */
  requires?: Permission;
}

interface NavGroup {
  label: string;
  children: NavLeaf[];
}

const NAV_TOP: NavLeaf[] = [
  { to: "/", label: "Dashboard", end: true },
  { to: "/queue", label: "Queue" },
];

// Rendered after NAV_GROUPS -- always the last entries in the sidebar.
const NAV_BOTTOM: NavLeaf[] = [
  { to: "/listeners", label: "Listeners", requires: "system.view" },
  { to: "/reports", label: "Reports", requires: "reports.view" },
  { to: "/system-status", label: "System Status", requires: "system.view" },
];

const NAV_GROUPS: NavGroup[] = [
  {
    label: "Library",
    children: [
      { to: "/library/songs", label: "Songs Library" },
      { to: "/library/jingles", label: "Jingles Library" },
      { to: "/library/ads", label: "Ads Library" },
      { to: "/library/voice-tracks", label: "Voice Track" },
      { to: "/library/podcasts", label: "Podcasts" },
      { to: "/library/categories", label: "Categories" },
    ],
  },
  {
    label: "Schedule",
    children: [
      { to: "/schedule", label: "Schedule" },
      { to: "/external-streams", label: "External Streams" },
      { to: "/clock-wheels", label: "Clock Wheels" },
    ],
  },
  {
    label: "Settings",
    children: [
      { to: "/settings/station", label: "Station Settings" },
      { to: "/settings/web-player", label: "Web Player" },
      { to: "/settings/stream", label: "Stream Settings", requires: "settings.stream" },
      { to: "/settings/queue-rules", label: "Queue Rules" },
      { to: "/settings/scratch-pad", label: "Scratch Pad" },
      { to: "/settings/users", label: "Users", requires: "users.manage" },
      { to: "/settings/audit", label: "Audit Log", requires: "audit.view" },
    ],
  },
];

const leafVisible = (user: Pick<AuthUserDTO, "permissions"> | null, leaf: NavLeaf) =>
  !leaf.requires || can(user, leaf.requires);

/**
 * The nav the user gets: leaves whose `requires` key the user lacks are hidden (only pages whose data the
 * api refuses them -- pages every user may read stay, with their actions gated), and a group with no
 * visible leaf disappears entirely. Exported for tests.
 */
export function visibleNav(user: Pick<AuthUserDTO, "permissions"> | null) {
  return {
    top: NAV_TOP.filter((leaf) => leafVisible(user, leaf)),
    groups: NAV_GROUPS.map((group) => ({
      ...group,
      children: group.children.filter((leaf) => leafVisible(user, leaf)),
    })).filter((group) => group.children.length > 0),
    bottom: NAV_BOTTOM.filter((leaf) => leafVisible(user, leaf)),
  };
}

const leafLinkClass = ({ isActive }: { isActive: boolean }) =>
  `rounded-md px-3 py-2 text-sm font-medium transition-colors ${
    isActive ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"
  }`;

function isGroupActive(group: NavGroup, pathname: string): boolean {
  return group.children.some((child) => pathname === child.to || pathname.startsWith(`${child.to}/`));
}

function NavGroupSection({ group, active }: { group: NavGroup; active: boolean }) {
  const [open, setOpen] = useState(active);

  // Auto-expand (never auto-collapse) when navigation lands inside this
  // group -- e.g. a direct link to /clock-wheels/:id shouldn't hide itself.
  useEffect(() => {
    if (active) setOpen(true);
  }, [active]);

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center justify-between rounded-md px-3 py-2 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-100"
      >
        {group.label}
        <ChevronIcon open={open} />
      </button>
      {open && (
        <div className="ml-2 flex flex-col gap-1 border-l border-slate-200 pl-3 pt-1">
          {group.children.map((item) => (
            <NavLink key={item.to} to={item.to} end={item.end} className={leafLinkClass}>
              {item.label}
            </NavLink>
          ))}
        </div>
      )}
    </div>
  );
}

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="currentColor"
      aria-hidden="true"
      className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${open ? "rotate-90" : ""}`}
    >
      <path d="M7 5l6 5-6 5V5z" />
    </svg>
  );
}

/**
 * Visible on every route while anyone is on air: every presenter (several can be on air at once), who is talking, and
 * a stop button per presenter -- your own session needs live.broadcast (this tab's own broadcast can always be
 * stopped), someone else's live.manageOthers (disabled with a tooltip otherwise).
 */
export function OnAirIndicator() {
  const { phase, sessions, isLocal, isMine } = useOnAir();
  const localSessionId = useLiveMicStore((s) => s.localSessionId);
  const talking = useLiveMicStore((s) => s.talking);
  const stopLocal = useLiveMicStore((s) => s.stopLocal);
  const stopSession = useLiveMicStore((s) => s.stopSession);
  const user = useAuthStore((s) => s.user);
  // This tab going on air before the encoder reports it: a row of its own.
  const localPending = isLocal && !sessions.some((s) => s.sessionId === localSessionId);
  if (sessions.length === 0 && !isLocal) return null;

  const stopping = phase === "stopping";
  const onAirCount = sessions.filter((s) => s.state !== "ending").length + (localPending ? 1 : 0);

  return (
    <div className="mb-3 rounded-md bg-red-700 px-3 py-2 text-white">
      <div className="flex items-center gap-2 text-sm font-bold tracking-wide">
        <span className="h-2.5 w-2.5 shrink-0 animate-pulse rounded-full bg-white" aria-hidden="true" />
        ON AIR
        {onAirCount > 1 && <span className="text-xs font-medium text-red-100">· {onAirCount} presenters</span>}
      </div>
      <ul className="mt-1 flex flex-col gap-1.5">
        {localPending && (
          <PresenterRow
            name="you"
            label={phase === "acquiring" || phase === "connecting" ? "GOING ON AIR" : stopping ? "ENDING" : "ON AIR"}
            talking={false}
            canStop
            stopKey="live.broadcast"
            stopping={stopping}
            onStop={() => void stopLocal()}
          />
        )}
        {sessions.map((session) => {
          const thisTab = session.sessionId === localSessionId;
          const own = isMine(session);
          const ending = session.state === "ending" || (thisTab && stopping);
          const stopKey = own ? "live.broadcast" : liveSessionActionKey(user, session);
          const label =
            thisTab && (phase === "acquiring" || phase === "connecting")
              ? "GOING ON AIR"
              : session.state === "reconnecting" || (thisTab && phase === "reconnecting")
                ? "RECONNECTING"
                : ending
                  ? "ENDING"
                  : "ON AIR";
          return (
            <PresenterRow
              key={session.sessionId}
              name={own ? "you" : session.userName}
              label={label}
              talking={!!talking[session.sessionId] && !ending}
              // A session that is already draining needs no stop button; it is gone in a moment.
              showStop={!(session.state === "ending" && !thisTab)}
              canStop={thisTab || can(user, stopKey)}
              stopKey={stopKey}
              stopping={thisTab && stopping}
              onStop={() => void (thisTab ? stopLocal() : stopSession(session.sessionId))}
            />
          );
        })}
      </ul>
    </div>
  );
}

function PresenterRow(props: {
  name: string;
  label: string;
  talking: boolean;
  showStop?: boolean;
  canStop: boolean;
  stopKey: Permission;
  stopping: boolean;
  onStop: () => void;
}) {
  const { name, label, talking, showStop = true, canStop, stopKey, stopping, onStop } = props;
  return (
    <li data-presenter={name}>
      <div className="flex items-center gap-1.5 truncate text-xs text-red-100">
        <span
          data-talking={talking || undefined}
          className={`h-2 w-2 shrink-0 rounded-full ${talking ? "animate-pulse bg-white" : "bg-red-400"}`}
          aria-hidden="true"
          title={talking ? "Talking" : undefined}
        />
        <span className="truncate">
          {name} · {label}
          {talking && <span className="sr-only"> (talking)</span>}
        </span>
      </div>
      {showStop && (
        <button
          type="button"
          {...gateProps(canStop, stopKey, { disabled: stopping })}
          onClick={onStop}
          className="mt-1 w-full rounded bg-white px-2 py-1 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {stopping ? "Stopping…" : name === "you" ? "Stop broadcast" : `Stop ${name}`}
        </button>
      )}
    </li>
  );
}

export function NavSidebar() {
  const location = useLocation();
  const user = useAuthStore((s) => s.user);
  const { top, groups, bottom } = visibleNav(user);
  const stationQuery = useQuery({
    queryKey: ["public", "station"],
    queryFn: () => apiClient.get<StationSettingsDTO>("/public/station"),
  });

  return (
    <nav className="flex h-full w-56 shrink-0 flex-col gap-1 border-r border-slate-200 bg-white p-4">
      <div className="mb-4 truncate px-2 text-lg font-semibold text-slate-900">
        {stationQuery.data?.name ?? "Spectado"}
      </div>

      <OnAirIndicator />

      {top.map((item) => (
        <NavLink key={item.to} to={item.to} end={item.end} className={leafLinkClass}>
          {item.label}
        </NavLink>
      ))}

      <div className="mt-2 flex flex-col gap-1">
        {groups.map((group) => (
          <NavGroupSection key={group.label} group={group} active={isGroupActive(group, location.pathname)} />
        ))}
      </div>

      <div className="mt-2 flex flex-col gap-1">
        {bottom.map((item) => (
          <NavLink key={item.to} to={item.to} end={item.end} className={leafLinkClass}>
            {item.label}
          </NavLink>
        ))}
      </div>

      <div className="mt-auto flex items-center justify-between px-2 pt-4 text-xs text-slate-400">
        <span>v{APP_VERSION}</span>
        <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer" className="hover:text-slate-600">
          GitHub
        </a>
      </div>
    </nav>
  );
}
