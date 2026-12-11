import type { ListenerCountDTO } from "@spectado/shared-types";
import { Link } from "react-router-dom";
import { useListenerStore } from "../lib/listenerStore";
import { useCan } from "../lib/permissions";

/**
 * What the number means (README "Listener counting"): the total of the outputs that run, HLS distinct players in the
 * last minute plus Icecast open connections. The tooltip shows the split.
 */
export function listenerChipDescription(count: Pick<ListenerCountDTO, "hls" | "icecast">): string {
  return `(HLS ${count.hls} + Icecast ${count.icecast}, all players)`;
}

export function listenerChipTooltip(count: Pick<ListenerCountDTO, "hls" | "icecast">): string {
  return `Listeners ${listenerChipDescription(count)}`;
}

export function listenerChipAriaLabel(count: Pick<ListenerCountDTO, "listeners" | "hls" | "icecast">): string {
  return `${count.listeners} ${count.listeners === 1 ? "listener" : "listeners"} ${listenerChipDescription(count)}`;
}

/**
 * TopBar listener counter (v0.5.0 ADR-0020, v0.6.0 ADR-0030): a headphone icon and the live count from
 * listenerStore. Hidden until the first reading arrives. The total of the running outputs (HLS: distinct players in
 * the last 60 s; Icecast: open connections on both mounts), split in the tooltip; includes the panel's own Stream monitor and every
 * other player (web player, VLC, apps), see README "Listener counting" for what is and isn't counted.
 * For a user with `system.view` it links to the Listeners page (charts and what played).
 */
export function ListenerCountChip() {
  const count = useListenerStore((s) => s.count);
  const canOpen = useCan("system.view");
  if (!count) return null;
  const content = (
    <>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="h-4 w-4 text-slate-400">
        <path d="M3 18v-6a9 9 0 0 1 18 0v6" />
        <path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z" />
      </svg>
      <span className="font-semibold tabular-nums text-slate-700">{count.listeners}</span>
    </>
  );
  const props = {
    title: listenerChipTooltip(count),
    "aria-label": listenerChipAriaLabel(count),
    "data-testid": "listener-count",
  };
  const className = "inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-slate-500";
  return canOpen ? (
    <Link to="/listeners" {...props} className={`${className} hover:bg-slate-100 hover:text-slate-700`}>
      {content}
    </Link>
  ) : (
    <span {...props} className={className}>
      {content}
    </span>
  );
}
