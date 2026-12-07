import { useListenerStore } from "../lib/listenerStore";

export const LISTENER_CHIP_TOOLTIP = "Listeners in the last minute (all HLS players)";

/**
 * TopBar listener counter (v0.5.0, ADR-0020): a headphone icon and the live count from listenerStore. Hidden until
 * the first reading arrives. Includes the panel's own Stream monitor and every other HLS player (web player,
 * VLC, apps), see README "Listener counting" for what is and isn't counted.
 */
export function ListenerCountChip() {
  const count = useListenerStore((s) => s.count);
  if (!count) return null;
  return (
    <span
      title={LISTENER_CHIP_TOOLTIP}
      aria-label={`${count.listeners} ${count.listeners === 1 ? "listener" : "listeners"} in the last minute (all HLS players)`}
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
