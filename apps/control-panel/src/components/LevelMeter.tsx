import { LIVE_MIC_LEVEL_FLOOR_DB } from "@spectado/shared-types";
import { useLiveMicStore } from "../lib/liveMicStore";

/** Lowest level the bar shows; quieter input reads as an empty bar. */
const METER_FLOOR_DB = -60;

function barColor(db: number): string {
  if (db >= -3) return "bg-red-500";
  if (db >= -12) return "bg-yellow-400";
  return "bg-green-500";
}

/** Peak input level (dBFS) of the microphone with a clip indicator. Fed by the worklet via the live-mic store. */
export function LevelMeter() {
  const levelDb = useLiveMicStore((s) => s.levelDb);
  const clipping = useLiveMicStore((s) => s.clipping);
  const percent = Math.max(0, Math.min(100, ((levelDb - METER_FLOOR_DB) / -METER_FLOOR_DB) * 100));

  return (
    <div className="flex items-center gap-2">
      <div
        className="relative h-3 min-w-0 flex-1 overflow-hidden rounded bg-slate-200"
        role="meter"
        aria-label="Microphone input level"
        aria-valuemin={METER_FLOOR_DB}
        aria-valuemax={0}
        aria-valuenow={Math.max(levelDb, LIVE_MIC_LEVEL_FLOOR_DB)}
      >
        <div className={`h-full transition-[width] duration-75 ${barColor(levelDb)}`} style={{ width: `${percent}%` }} />
      </div>
      <span
        title="Lights up when the input clips -- lower the mic volume"
        className={`w-10 shrink-0 rounded px-1 text-center text-[10px] font-bold uppercase ${
          clipping ? "bg-red-600 text-white" : "bg-slate-100 text-slate-300"
        }`}
      >
        clip
      </span>
    </div>
  );
}
