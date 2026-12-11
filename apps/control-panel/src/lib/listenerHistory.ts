import type { TimeFormat } from "@spectado/shared-types";
import type { ChartTick } from "../components/ListenersChart";

/** The zone if this browser knows it, else undefined (= the browser's own zone). */
export function usableTimeZone(timeZone: string | null | undefined): string | undefined {
  if (!timeZone) return undefined;
  try {
    new Intl.DateTimeFormat("en", { timeZone });
    return timeZone;
  } catch {
    return undefined;
  }
}

/** "14:00" (24h) or "2 PM" (12h) for a local hour 0-23. */
export function hourLabel(hour: number, timeFormat: TimeFormat): string {
  if (timeFormat === "24h") return `${String(hour).padStart(2, "0")}:00`;
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${h12} ${hour < 12 ? "AM" : "PM"}`;
}

/**
 * X-axis ticks for the listener history: the bucket containing each local full hour divisible by `everyHours`
 * in `timeZone` (undefined = the browser's zone). Ticks within `edge` points of either end are dropped so their
 * labels don't run off the plot.
 */
export function hourTicks(
  starts: readonly string[],
  bucketMinutes: number,
  timeZone: string | undefined,
  everyHours: number,
  timeFormat: TimeFormat,
  edge = 3,
): ChartTick[] {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23",
  });
  const ticks: ChartTick[] = [];
  starts.forEach((iso, index) => {
    if (index < edge || index > starts.length - 1 - edge) return;
    const parts = fmt.formatToParts(new Date(iso));
    const hour = Number(parts.find((p) => p.type === "hour")?.value);
    const minute = Number(parts.find((p) => p.type === "minute")?.value);
    if (minute < bucketMinutes && hour % everyHours === 0) ticks.push({ index, label: hourLabel(hour, timeFormat) });
  });
  return ticks;
}

/**
 * X-axis ticks for a multi-day history (hourly buckets): the bucket holding each local midnight, every `everyDays`
 * days counted back from the newest one, labelled "12 Dec" in `timeZone`. Ticks within `edge` points of either end
 * are dropped so their labels don't run off the plot.
 */
export function dayTicks(starts: readonly string[], timeZone: string | undefined, everyDays: number, edge = 6): ChartTick[] {
  const hourFmt = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "numeric", hourCycle: "h23" });
  const dayFmt = new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "short" });
  const midnights: ChartTick[] = [];
  starts.forEach((iso, index) => {
    const date = new Date(iso);
    if (Number(hourFmt.format(date)) === 0) midnights.push({ index, label: dayFmt.format(date) });
  });
  return midnights
    .filter((_tick, i) => (midnights.length - 1 - i) % everyDays === 0)
    .filter((tick) => tick.index >= edge && tick.index <= starts.length - 1 - edge);
}
