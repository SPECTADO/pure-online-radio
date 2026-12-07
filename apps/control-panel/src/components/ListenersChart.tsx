import type { ListenerHourDTO } from "@spectado/shared-types";

const WIDTH = 960;
const HEIGHT = 220;
const PAD = { top: 12, right: 12, bottom: 26, left: 40 };
const AVG_COLOR = "#2563eb"; // blue-600
const MAX_COLOR = "#f59e0b"; // amber-500

/** Nice round upper bound for the y axis (1, 2, 5 × 10^n). */
function niceCeil(value: number): number {
  if (value <= 0) return 1;
  const pow = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 5, 10]) if (step * pow >= value) return step * pow;
  return 10 * pow;
}

/** SVG path through the non-null points; a null hour breaks the line (no samples is not zero listeners). */
function linePath(values: (number | null)[], x: (i: number) => number, y: (v: number) => number): string {
  let d = "";
  let pen = false;
  values.forEach((v, i) => {
    if (v === null) {
      pen = false;
      return;
    }
    d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
    pen = true;
  });
  return d;
}

/**
 * Listeners over the month (v0.5.0 Reports page): hourly mean of the minute samples (blue) and the hourly
 * peak (amber), in station-local hours. A small hand-rolled SVG -- the panel has no chart library.
 */
export function ListenersChart({ hours }: { hours: ListenerHourDTO[] }) {
  const withData = hours.filter((h) => h.max !== null);
  if (withData.length === 0) {
    return <p className="text-sm text-slate-500">No listener samples for this month.</p>;
  }
  const top = niceCeil(Math.max(...withData.map((h) => h.max!)));
  const innerW = WIDTH - PAD.left - PAD.right;
  const innerH = HEIGHT - PAD.top - PAD.bottom;
  const x = (i: number) => PAD.left + (hours.length <= 1 ? 0 : (i / (hours.length - 1)) * innerW);
  const y = (v: number) => PAD.top + innerH - (v / top) * innerH;
  const ticks = [0, top / 2, top];
  // A label at local midnight of days 1, 8, 15, 22, 29.
  const dayTicks = hours
    .map((h, i) => ({ i, day: Number(h.local.slice(8, 10)), midnight: h.local.endsWith(" 00:00") }))
    .filter((t) => t.midnight && (t.day - 1) % 7 === 0);
  const peak = withData.reduce((best, h) => (h.max! > best.max! ? h : best));

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-4 text-xs text-slate-600">
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-0.5 w-4" style={{ background: AVG_COLOR }} /> Hourly average
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-0.5 w-4" style={{ background: MAX_COLOR }} /> Hourly peak
        </span>
        <span className="ml-auto text-slate-500">
          Peak {peak.max} at {peak.local}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        className="h-auto w-full"
        role="img"
        aria-label={`Listeners per hour; peak ${peak.max} at ${peak.local}`}
      >
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={WIDTH - PAD.right} y1={y(t)} y2={y(t)} stroke="#e2e8f0" strokeWidth={1} />
            <text x={PAD.left - 6} y={y(t) + 4} textAnchor="end" fontSize={11} fill="#64748b">
              {Number.isInteger(t) ? t : t.toFixed(1)}
            </text>
          </g>
        ))}
        {dayTicks.map((t) => (
          <text key={t.i} x={x(t.i)} y={HEIGHT - 8} textAnchor="middle" fontSize={11} fill="#64748b">
            {hours[t.i]!.local.slice(5, 10)}
          </text>
        ))}
        <path d={linePath(hours.map((h) => h.max), x, y)} fill="none" stroke={MAX_COLOR} strokeWidth={1.25} />
        <path d={linePath(hours.map((h) => h.avg), x, y)} fill="none" stroke={AVG_COLOR} strokeWidth={1.5} />
      </svg>
    </div>
  );
}
