import type { ComponentHealth, ComponentStatusDTO } from "@spectado/shared-types";
import { ROUTING_TARGETS, routesFor, type RoutingTarget, type WebRoute } from "../lib/webRouting";

/** Target box colours by live health (GET /status components); "none" = nothing to check (the 404 block). */
const BOX: Record<ComponentHealth | "none", string> = {
  ok: "border-green-300 bg-green-50",
  degraded: "border-yellow-300 bg-yellow-50",
  error: "border-red-300 bg-red-50",
  unknown: "border-slate-300 bg-slate-50",
  idle: "border-sky-300 bg-sky-50",
  none: "border-slate-300 bg-white",
};
const DOT: Record<ComponentHealth, string> = {
  ok: "bg-green-500",
  degraded: "bg-yellow-500",
  error: "bg-red-500",
  unknown: "bg-slate-400",
  idle: "bg-sky-400",
};
const HEALTH_TEXT: Record<ComponentHealth, string> = {
  ok: "Operational",
  degraded: "Degraded",
  error: "Down",
  unknown: "Unknown",
  idle: "Idle",
};

type HealthOf = (key: string | null) => ComponentHealth | null;

/** Which stream outputs the encoder is not running (a fresh heartbeat says so). Their targets are drawn greyed out:
 * the component behind them may be healthy, but nothing is served there. */
export interface OutputsOff {
  hls: boolean;
  icecast: boolean;
}
const OFF_BOX = "border-slate-200 bg-slate-100";
const OFF_DOT = "bg-slate-300";

function isOff(target: RoutingTarget, off: OutputsOff | undefined): boolean {
  return !!off && ((target.key === "hls" && off.hls) || (target.key === "icecast" && off.icecast));
}

/**
 * System Status "Web server routing": how Caddy (apps/webserver/Caddyfile, mirrored in lib/webRouting.ts) sends
 * each public path to a module, with each target coloured by its live health. A CSS grid from `lg` up (clients |
 * Caddy routes | targets, one row per target); stacked cards below that.
 */
export function WebRoutingDiagram({ components, outputsOff }: { components: ComponentStatusDTO[]; outputsOff?: OutputsOff }) {
  const health: HealthOf = (key) => (key ? (components.find((c) => c.key === key)?.health ?? "unknown") : null);
  const rows = ROUTING_TARGETS.length;

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-6">
      <h2 className="mb-1 text-sm font-semibold uppercase tracking-wide text-slate-400">Web server routing</h2>
      <p className="mb-4 text-xs text-slate-500">
        Every public request enters through Caddy (the <code className="font-mono">webserver</code> container); paths
        are matched as in <code className="font-mono">apps/webserver/Caddyfile</code>. Targets are coloured by the
        component health above; a stream output that is switched off is grey.
      </p>

      <div
        className="flex flex-col gap-3 lg:grid lg:grid-cols-[8.5rem_1.5rem_minmax(0,1fr)_1.5rem_15rem] lg:gap-x-0 lg:gap-y-2"
        style={{ gridTemplateRows: `auto repeat(${rows}, auto)` }}
      >
        {/* Column headers (lg) */}
        <ColumnHeader col={1}>Clients</ColumnHeader>
        <ColumnHeader col={5}>Modules</ColumnHeader>

        {/* Clients box, spanning every row */}
        <div
          className="flex flex-col justify-center gap-2 rounded-lg border border-slate-300 bg-slate-50 p-3 text-sm lg:col-start-1"
          style={{ gridRow: `2 / span ${rows}` }}
        >
          <span className="font-medium text-slate-900">Clients</span>
          <ul className="flex flex-col gap-1 text-xs text-slate-600">
            <li>Listeners' browsers (player)</li>
            <li>HLS &amp; Icecast apps and players</li>
            <li>Staff browsers (control panel, live mic)</li>
          </ul>
        </div>
        <div className="hidden items-center lg:col-start-2 lg:flex" style={{ gridRow: `2 / span ${rows}` }}>
          <Arrow />
        </div>

        {/* Caddy frame behind the route cells; its title sits in the header row */}
        <div
          className="hidden rounded-lg border-2 border-slate-300 bg-slate-50 lg:col-start-3 lg:block"
          style={{ gridRow: `1 / span ${rows + 1}` }}
          aria-hidden
        />
        <div className="rounded-lg border-2 border-slate-300 bg-slate-50 px-3 py-2 lg:col-start-3 lg:row-start-1 lg:rounded-none lg:border-0 lg:bg-transparent">
          <CaddyTitle health={health("webserver")} />
        </div>

        {ROUTING_TARGETS.map((target, i) => (
          <TargetRow key={target.key} target={target} routes={routesFor(target.key)} row={i + 2} health={health} off={isOff(target, outputsOff)} />
        ))}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
        {(["ok", "idle", "degraded", "error", "unknown"] as const).map((h) => (
          <span key={h} className="flex items-center gap-1.5">
            <span className={`inline-block h-2 w-2 rounded-full ${DOT[h]}`} /> {HEALTH_TEXT[h]}
          </span>
        ))}
        <span className="flex items-center gap-1.5">
          <span className={`inline-block h-2 w-2 rounded-full ${OFF_DOT}`} /> Output off
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-3 w-5 rounded border border-dashed border-slate-400" /> internal network only
        </span>
      </div>
    </section>
  );
}

function ColumnHeader({ col, children }: { col: 1 | 5; children: string }) {
  return (
    <div
      className={`hidden self-end pb-1 text-xs font-semibold uppercase tracking-wide text-slate-400 lg:row-start-1 lg:block ${
        col === 1 ? "lg:col-start-1" : "lg:col-start-5"
      }`}
    >
      {children}
    </div>
  );
}

function CaddyTitle({ health }: { health: ComponentHealth | null }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      {health && <span className={`inline-block h-2 w-2 rounded-full ${DOT[health]}`} title={HEALTH_TEXT[health]} />}
      <span className="font-medium text-slate-900">Caddy</span>
      <span className="text-xs text-slate-500">
        :80 / :443 · <code className="font-mono">SITE_ADDRESS</code>
      </span>
    </div>
  );
}

/** One target: its routes inside the Caddy column, a connector, and the target box. `lg:contents` lets the three
 * cells join the parent grid on wide screens; below that the wrapper is a stacked card. */
function TargetRow({
  target,
  routes,
  row,
  health,
  off,
}: {
  target: RoutingTarget;
  routes: WebRoute[];
  row: number;
  health: HealthOf;
  off: boolean;
}) {
  const style = { gridRow: row };
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-slate-200 p-3 lg:contents">
      <ul className="relative flex flex-col gap-1.5 lg:col-start-3 lg:self-center lg:px-3" style={style}>
        {routes.map((route) => (
          <RouteLine key={`${route.directive} ${route.matcher}`} route={route} blocked={target.key === "blocked"} />
        ))}
      </ul>
      <div className="flex items-center lg:col-start-4" style={style}>
        <span className="text-xs text-slate-400 lg:hidden">↓</span>
        <span className="hidden w-full lg:flex">
          <Arrow />
        </span>
      </div>
      <TargetBox target={target} health={health} off={off} style={style} />
    </div>
  );
}

function RouteLine({ route, blocked }: { route: WebRoute; blocked: boolean }) {
  return (
    <li className="flex flex-wrap items-center gap-1">
      <code
        className={`rounded border bg-white px-1.5 py-0.5 font-mono text-xs ${
          blocked ? "border-red-200 text-red-700 line-through decoration-red-300" : "border-slate-300 text-slate-900"
        }`}
      >
        {route.directive === "redir" ? `${route.pattern} ↪` : route.pattern}
      </code>
      {route.notes.map((note) => (
        <span key={note} className="rounded bg-slate-200/70 px-1.5 py-0.5 text-[11px] leading-none text-slate-600">
          {note}
        </span>
      ))}
    </li>
  );
}

function TargetBox({
  target,
  health,
  off,
  style,
}: {
  target: RoutingTarget;
  health: HealthOf;
  off: boolean;
  style: { gridRow: number };
}) {
  const h = health(target.healthKey);
  // A fault of the component still shows through; only a healthy (or idle) target is greyed out.
  const grey = off && h !== "error" && h !== "degraded";
  return (
    <div className="flex flex-col gap-1.5 lg:col-start-5 lg:self-center" style={style} data-testid={`target-${target.key}`}>
      <div
        className={`rounded-lg border px-3 py-2 ${grey ? OFF_BOX : BOX[h ?? "none"]}`}
        title={grey ? "Output off" : h ? HEALTH_TEXT[h] : undefined}
      >
        <div className="flex items-center gap-2">
          {h && <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${grey ? OFF_DOT : DOT[h]}`} />}
          <span className={`text-sm font-medium ${grey ? "text-slate-500" : "text-slate-900"}`}>{target.label}</span>
          {grey && <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-500">Off</span>}
        </div>
        <div className="mt-0.5 break-words font-mono text-[11px] text-slate-500">{target.detail}</div>
        {target.remark && <div className="mt-1 text-[11px] text-slate-500">{target.remark}</div>}
      </div>
      {target.internal && (
        <div className="flex flex-wrap items-center gap-1 rounded-md border border-dashed border-slate-300 px-2 py-1">
          <span className="text-[11px] text-slate-400">behind it:</span>
          {target.internal.map((dep) => {
            const dh = health(dep.healthKey) ?? "unknown";
            return (
              <span
                key={dep.healthKey}
                className="flex items-center gap-1 rounded bg-white px-1.5 py-0.5 text-[11px] text-slate-700 ring-1 ring-slate-200"
                title={HEALTH_TEXT[dh]}
              >
                <span className={`inline-block h-1.5 w-1.5 rounded-full ${DOT[dh]}`} />
                {dep.label}
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Horizontal connector with an arrowhead, stretching to its cell. */
function Arrow() {
  return (
    <span className="flex w-full items-center" aria-hidden>
      <span className="h-px flex-1 bg-slate-400" />
      <span className="h-0 w-0 border-y-[4px] border-l-[6px] border-y-transparent border-l-slate-400" />
    </span>
  );
}
