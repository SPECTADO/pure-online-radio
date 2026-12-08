import type { StreamOutputMode } from "@spectado/shared-types";
import { useListenerStore } from "../lib/listenerStore";

/**
 * What the number means, by the source that counted it (README "Listener counting"): the words after "Listeners" /
 * "3 listeners". No source = a pre-0.6 api, which only counted HLS but did not say so.
 */
export function listenerChipDescription(source: StreamOutputMode | undefined): string {
  if (source === "ICECAST") return "connected now (both stream qualities, all players)";
  if (source === "HLS") return "in the last minute (all players)";
  return "(all players)";
}

export function listenerChipTooltip(source: StreamOutputMode | undefined): string {
  return `Listeners ${listenerChipDescription(source)}`;
}

export function listenerChipAriaLabel(listeners: number, source: StreamOutputMode | undefined): string {
  return `${listeners} ${listeners === 1 ? "listener" : "listeners"} ${listenerChipDescription(source)}`;
}

/**
 * TopBar listener counter (v0.5.0 ADR-0020, v0.6.0 ADR-0023): a headphone icon and the live count from
 * listenerStore. Hidden until the first reading arrives. Counted from the active output (HLS: distinct players in
 * the last 60 s; Icecast: open connections on both mounts) and includes the panel's own Stream monitor and every
 * other player (web player, VLC, apps), see README "Listener counting" for what is and isn't counted.
 */
export function ListenerCountChip() {
  const count = useListenerStore((s) => s.count);
  if (!count) return null;
  return (
    <span
      title={listenerChipTooltip(count.source)}
      aria-label={listenerChipAriaLabel(count.listeners, count.source)}
      data-testid="listener-count"
      className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-slate-500"
    >
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="h-4 w-4 text-slate-400">
        <path d="M3 18v-6a9 9 0 0 1 18 0v6" />
        <path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z" />
      </svg>
      <span className="font-semibold tabular-nums text-slate-700">{count.listeners}</span>
    </span>
  );
}
