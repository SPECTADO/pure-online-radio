/**
 * Station-time-zone maths for the airplay report (ADR-0021). Everything goes through the runtime's ICU
 * data via Intl -- never a fixed offset -- so DST months (Europe/Prague: March has 743 hours, October
 * 745) come out right. Pure; unit-tested in reportTime.test.ts.
 */

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** The zone's UTC offset (ms, local − UTC) at `instantMs`. */
export function zoneOffsetMs(instantMs: number, timeZone: string): number {
  const parts: Record<string, number> = {};
  for (const p of formatterFor(timeZone).formatToParts(new Date(instantMs))) {
    if (p.type !== "literal") parts[p.type] = Number(p.value);
  }
  const asUtc = Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!, parts.second!);
  const wholeSeconds = Math.floor(instantMs / 1000) * 1000;
  return asUtc - wholeSeconds;
}

/** UTC instant of the given local wall-clock time (two-pass offset lookup; correct on both sides of a DST change). */
export function localToUtc(
  year: number,
  month1: number,
  day: number,
  hour: number,
  timeZone: string,
): number {
  const wall = Date.UTC(year, month1 - 1, day, hour);
  const first = wall - zoneOffsetMs(wall, timeZone);
  const second = wall - zoneOffsetMs(first, timeZone);
  return second;
}

export interface MonthRange {
  /** UTC instant of local midnight on the 1st. */
  from: Date;
  /** UTC instant of local midnight on the 1st of the next month (exclusive). */
  to: Date;
}

/** `month` = "YYYY-MM" (already validated). */
export function monthRange(month: string, timeZone: string): MonthRange {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const next = m === 12 ? { y: y + 1, m: 1 } : { y, m: m + 1 };
  return {
    from: new Date(localToUtc(y, m, 1, 0, timeZone)),
    to: new Date(localToUtc(next.y, next.m, 1, 0, timeZone)),
  };
}

/** The month (YYYY-MM) before the one containing `now` in `timeZone` -- the report page's default. */
export function previousMonth(now: Date, timeZone: string): string {
  const local = new Date(now.getTime() + zoneOffsetMs(now.getTime(), timeZone));
  const y = local.getUTCFullYear();
  const m = local.getUTCMonth() + 1;
  const prev = m === 1 ? { y: y - 1, m: 12 } : { y, m: m - 1 };
  return `${prev.y}-${String(prev.m).padStart(2, "0")}`;
}

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * Formats instants as station-local date/time. Offsets are cached per 15-minute UTC slot (every real
 * zone transition falls on a 15-minute boundary), so a month of ~15k plays costs a few thousand Intl calls.
 */
export class LocalClock {
  private readonly offsets = new Map<number, number>();

  constructor(readonly timeZone: string) {}

  offset(instantMs: number): number {
    const slot = Math.floor(instantMs / 900_000);
    let o = this.offsets.get(slot);
    if (o === undefined) {
      o = zoneOffsetMs(slot * 900_000, this.timeZone);
      this.offsets.set(slot, o);
    }
    return o;
  }

  /** Local wall-clock time as a UTC-getter Date. */
  private wall(instantMs: number): Date {
    return new Date(instantMs + this.offset(instantMs));
  }

  date(instantMs: number): string {
    const d = this.wall(instantMs);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }

  time(instantMs: number): string {
    const d = this.wall(instantMs);
    return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  }

  /** "YYYY-MM-DD HH:00" of the local hour containing the instant. */
  hourLabel(instantMs: number): string {
    const d = this.wall(instantMs);
    return `${this.date(instantMs)} ${pad(d.getUTCHours())}:00`;
  }

  /**
   * UTC instant at which the local hour containing `instantMs` began. Keyed by instant, not by wall time,
   * so the repeated hour of an autumn DST change gives two buckets instead of one merged one.
   */
  localHourStart(instantMs: number): number {
    const wall = instantMs + this.offset(instantMs);
    const intoHour = ((wall % 3_600_000) + 3_600_000) % 3_600_000;
    return instantMs - intoHour;
  }
}
