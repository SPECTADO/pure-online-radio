import { useEffect, useState, type ReactNode } from "react";
import type { ListenerHourDTO } from "@spectado/shared-types";

const PAD = { top: 12, right: 12, bottom: 26, left: 40 };
const AVG_COLOR = "#2563eb"; // blue-600
const MAX_COLOR = "#f59e0b"; // amber-500

/** One x position of the chart: mean and peak listeners, both null when there are no samples (not zero). */
export interface ListenerPoint {
  avg: number | null;
  max: number | null;
}

/** An x-axis label under point `index`. */
export interface ChartTick {
  index: number;
  label: string;
}

/** Nice round upper bound for the y axis (1, 2, 5 × 10^n). */
function niceCeil(value: number): number {
  if (value <= 0) return 1;
  const pow = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 5, 10]) if (step * pow >= value) return step * pow;
  return 10 * pow;
}

/** Index runs [from, to] of consecutive non-null (or null, with `nulls`) values. */
function runs(values: (number | null)[], nulls = false): [number, number][] {
  const out: [number, number][] = [];
  let begin = -1;
  values.forEach((v, i) => {
    const hit = nulls ? v === null : v !== null;
    if (hit && begin < 0) begin = i;
    if (!hit && begin >= 0) {
      out.push([begin, i - 1]);
      begin = -1;
    }
  });
  if (begin >= 0) out.push([begin, values.length - 1]);
  return out;
}

/** SVG path through the non-null points; a null point breaks the line (no samples is not zero listeners). */
function linePath(values: (number | null)[], x: (i: number) => number, y: (v: number) => number): string {
  return runs(values)
    .map(([a, b]) => {
      let d = "";
      for (let i = a; i <= b; i++) d += `${i === a ? "M" : "L"}${x(i).toFixed(1)},${y(values[i]!).toFixed(1)}`;
      return d;
    })
    .join("");
}

/** Closed area under each non-null run, down to the baseline. */
function areaPath(values: (number | null)[], x: (i: number) => number, y: (v: number) => number, base: number): string {
  return runs(values)
    .filter(([a, b]) => b > a)
    .map(
      ([a, b]) =>
        `${linePath(values.slice(a, b + 1), (i) => x(a + i), y)}L${x(b).toFixed(1)},${base}L${x(a).toFixed(1)},${base}Z`,
    )
    .join("");
}

export interface ListenerSeriesChartProps {
  points: ListenerPoint[];
  ticks: ChartTick[];
  avgLabel: string;
  maxLabel: string;
  /** Right-aligned text in the legend row. */
  summary?: ReactNode;
  ariaLabel: string;
  emptyText: string;
  /** Fill the area under the average and draw the peak faint (System Status); plain lines otherwise (Reports). */
  area?: boolean;
  /** Mark stretches without samples with a faint band ("no data yet" before the first sample). */
  markGaps?: boolean;
  /** viewBox size until the container is measured; then the width follows the container (1 unit = 1 px), so the
   * labels keep their size on narrow screens instead of shrinking with the SVG. */
  width?: number;
  height?: number;
}

/**
 * Listeners over time: the mean of the minute samples (blue) and the peak (amber) per point. A small hand-rolled
 * SVG -- the panel has no chart library. Used by the Reports page (hourly, month) and System Status (5-minute
 * buckets, last 24 h).
 */
export function ListenerSeriesChart({
  points,
  ticks,
  avgLabel,
  maxLabel,
  summary,
  ariaLabel,
  emptyText,
  area = false,
  markGaps = false,
  width = 960,
  height = 220,
}: ListenerSeriesChartProps) {
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [measured, setMeasured] = useState<number | null>(null);
  useEffect(() => {
    if (!box || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      const w = Math.round(entry?.contentRect.width ?? 0);
      if (w > 0) setMeasured(w);
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [box]);
  if (measured !== null) width = Math.max(320, measured);

  const maxes = points.map((p) => p.max).filter((m): m is number => m !== null);
  if (maxes.length === 0) {
    return <p className="text-sm text-slate-500">{emptyText}</p>;
  }
  const top = niceCeil(Math.max(...maxes));
  const innerW = width - PAD.left - PAD.right;
  const innerH = height - PAD.top - PAD.bottom;
  const base = PAD.top + innerH;
  const x = (i: number) => PAD.left + (points.length <= 1 ? 0 : (i / (points.length - 1)) * innerW);
  const y = (v: number) => base - (v / top) * innerH;
  const yTicks = [0, top / 2, top];
  const avgs = points.map((p) => p.avg);
  const step = points.length <= 1 ? innerW : innerW / (points.length - 1);
  const gaps = markGaps ? runs(avgs, true) : [];
  const gapEdges = (a: number, b: number): [number, number] => [
    Math.max(PAD.left, x(a) - step / 2),
    Math.min(width - PAD.right, x(b) + step / 2),
  ];
  // A run of one point has no line segment; draw it as a dot so a lone bucket is still visible.
  const lone = runs(avgs).filter(([a, b]) => a === b);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-0.5 w-4" style={{ background: AVG_COLOR }} /> {avgLabel}
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-0.5 w-4" style={{ background: MAX_COLOR, opacity: area ? 0.6 : 1 }} />{" "}
          {maxLabel}
        </span>
        {summary && <span className="ml-auto text-slate-500">{summary}</span>}
      </div>
      <div ref={setBox}>
        <svg viewBox={`0 0 ${width} ${height}`} className="h-auto w-full" role="img" aria-label={ariaLabel}>
          {gaps.map(([a, b]) => {
            const [x0, x1] = gapEdges(a, b);
            return <rect key={`gap-${a}`} x={x0} y={PAD.top} width={x1 - x0} height={innerH} fill="#f1f5f9" />;
          })}
          {yTicks.map((t) => (
            <g key={t}>
              <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} stroke="#e2e8f0" strokeWidth={1} />
              <text x={PAD.left - 6} y={y(t) + 4} textAnchor="end" fontSize={11} fill="#64748b">
                {Number.isInteger(t) ? t : t.toFixed(1)}
              </text>
            </g>
          ))}
          {ticks.map((t) => (
            <g key={t.index}>
              <line x1={x(t.index)} x2={x(t.index)} y1={base} y2={base + 4} stroke="#cbd5e1" strokeWidth={1} />
              <text x={x(t.index)} y={height - 8} textAnchor="middle" fontSize={11} fill="#64748b">
                {t.label}
              </text>
            </g>
          ))}
          {gaps.map(([a, b]) => {
            const [x0, x1] = gapEdges(a, b);
            return (
              x1 - x0 >= 70 && (
                <text
                  key={`gap-label-${a}`}
                  x={(x0 + x1) / 2}
                  y={PAD.top + innerH / 4 + 4}
                  textAnchor="middle"
                  fontSize={11}
                  fill="#94a3b8"
                >
                  {a === 0 ? "no data yet" : "no data"}
                </text>
              )
            );
          })}
          {area && <path d={areaPath(avgs, x, y, base)} fill={AVG_COLOR} fillOpacity={0.12} stroke="none" />}
          <path
            d={linePath(
              points.map((p) => p.max),
              x,
              y,
            )}
            fill="none"
            stroke={MAX_COLOR}
            strokeWidth={area ? 1 : 1.25}
            strokeOpacity={area ? 0.6 : 1}
          />
          <path d={linePath(avgs, x, y)} fill="none" stroke={AVG_COLOR} strokeWidth={1.5} />
          {lone.map(([i]) => (
            <circle key={`dot-${i}`} cx={x(i)} cy={y(avgs[i]!)} r={2} fill={AVG_COLOR} />
          ))}
        </svg>
      </div>
    </div>
  );
}

/**
 * Listeners over the month (v0.5.0 Reports page): hourly mean of the minute samples and the hourly peak, in
 * station-local hours, labelled at local midnight of days 1, 8, 15, 22, 29.
 */
export function ListenersChart({ hours }: { hours: ListenerHourDTO[] }) {
  const ticks = hours
    .map((h, i) => ({
      i,
      day: Number(h.local.slice(8, 10)),
      midnight: h.local.endsWith(" 00:00"),
    }))
    .filter((t) => t.midnight && (t.day - 1) % 7 === 0)
    .map((t) => ({ index: t.i, label: hours[t.i]!.local.slice(5, 10) }));
  const withData = hours.filter((h) => h.max !== null);
  const peak = withData.reduce<ListenerHourDTO | null>((best, h) => (best === null || h.max! > best.max! ? h : best), null);

  return (
    <ListenerSeriesChart
      points={hours}
      ticks={ticks}
      avgLabel="Hourly average"
      maxLabel="Hourly peak"
      summary={peak && `Peak ${peak.max} at ${peak.local}`}
      ariaLabel={peak ? `Listeners per hour; peak ${peak.max} at ${peak.local}` : "Listeners per hour"}
      emptyText="No listener samples for this month."
    />
  );
}
