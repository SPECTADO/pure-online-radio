/** `indeterminate`: the real length is unknown (a podcast that outlived its estimated duration) -- a full-width
 * pulsing bar instead of a fraction. */
export function ProgressBar({ progress, indeterminate = false }: { progress: number; indeterminate?: boolean }) {
  const pct = indeterminate ? 100 : Math.round(Math.min(1, Math.max(0, progress)) * 100);
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
      <div
        className={`h-full rounded-full transition-[width] ${indeterminate ? "animate-pulse bg-slate-400" : "bg-slate-900"}`}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}
