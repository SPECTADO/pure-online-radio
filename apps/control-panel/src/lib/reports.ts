import type { AirplayView, PlaybackMediaKind } from "@spectado/shared-types";
import { apiUrl, refreshAccessToken } from "./apiClient";

/** Reports page helpers (v0.5.0, ADR-0021). */

/** "YYYY-MM" of the month before `now` (browser-local) -- the Reports page's default month. */
export function previousMonth(now: Date = new Date()): string {
  const d = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/** Month select options: value "01".."12", English month name as the label. */
export const MONTH_OPTIONS: ReadonlyArray<{ value: string; label: string }> = Array.from({ length: 12 }, (_, i) => ({
  value: String(i + 1).padStart(2, "0"),
  label: new Date(2000, i, 1).toLocaleString("en", { month: "long" }),
}));

/** Year select options, newest first: the current year and the 9 before it, plus `selectedYear` if it falls outside. */
export function reportYearOptions(selectedYear: number, now: Date = new Date()): number[] {
  const current = now.getFullYear();
  const years = Array.from({ length: 10 }, (_, i) => current - i);
  if (!years.includes(selectedYear)) years.push(selectedYear);
  return years.sort((a, b) => b - a);
}

/** Kind checkboxes, in display order. */
export const REPORT_KIND_OPTIONS: ReadonlyArray<{ kind: PlaybackMediaKind; label: string }> = [
  { kind: "SONG", label: "Songs" },
  { kind: "JINGLE", label: "Jingles" },
  { kind: "AD", label: "Ads" },
  { kind: "VOICE_TRACK", label: "Voice tracks" },
  { kind: "PODCAST", label: "Podcasts" },
  { kind: "EXTERNAL_STREAM", label: "External streams" },
  { kind: "LIVE_MIC", label: "Live mic" },
];

export function airplayQuery(month: string, kinds: readonly PlaybackMediaKind[], view: AirplayView): string {
  return new URLSearchParams({ month, kinds: kinds.join(","), view }).toString();
}

/** h:mm:ss with unbounded hours (monthly totals run past 24 h). */
export function formatLongDuration(ms: number | null): string {
  if (ms === null) return "—";
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/**
 * Downloads an api file with the session cookie (fetch with credentials, then a blob link), retrying once
 * after a token refresh on 401 -- a plain <a href> could not recover from an expired access cookie.
 */
export async function downloadApiFile(path: string, filename: string): Promise<void> {
  const get = () => fetch(apiUrl(path), { credentials: "include" });
  let res = await get();
  if (res.status === 401 && (await refreshAccessToken()) === "ok") res = await get();
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
