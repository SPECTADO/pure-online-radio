import { useAuthStore } from "../lib/authStore";
import { useLiveMicStore } from "../lib/liveMicStore";
import { presenceEntries, usePresenceStore, type PresenceChipState, type PresenceEntry } from "../lib/presenceStore";
import { usePopover } from "../lib/usePopover";

const NO_SESSIONS: never[] = [];

/** How many avatar chips fit in the TopBar before "+N". */
const MAX_CHIPS = 5;

const CHIP_CLASS: Record<PresenceChipState, string> = {
  online: "bg-slate-200 text-slate-700",
  warming: "bg-amber-300 text-amber-950 animate-pulse",
  ready: "bg-amber-400 text-amber-950",
  onAir: "bg-red-600 text-white ring-2 ring-red-300",
  reconnecting: "bg-red-600 text-white",
};

export const CHIP_LABEL: Record<PresenceChipState, string> = {
  online: "Online",
  warming: "Mic ready (warming up)",
  ready: "Mic ready",
  onAir: "ON AIR",
  reconnecting: "On air, reconnecting",
};

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters = parts.length > 1 ? `${parts[0]![0]}${parts[1]![0]}` : name.slice(0, 2);
  return letters.toUpperCase();
}

function abilities(entry: PresenceEntry): string[] {
  const out: string[] = [];
  if (entry.canControl.playout) out.push("Playout");
  if (entry.canControl.queue) out.push("Queue");
  if (entry.canControl.live) out.push("Live mic");
  return out;
}

function Chip({ entry, you }: { entry: PresenceEntry; you: boolean }) {
  const title = `${entry.name}${you ? " (you)" : ""}: ${CHIP_LABEL[entry.chip]}${entry.talking ? " (talking)" : ""}${
    entry.canControlBroadcast ? ` · can control: ${abilities(entry).join(", ")}` : ""
  }`;
  return (
    <span
      title={title}
      data-chip={entry.chip}
      data-talking={entry.talking || undefined}
      className={`relative inline-flex h-7 w-7 items-center justify-center rounded-full text-[11px] font-semibold ring-2 ring-white ${CHIP_CLASS[entry.chip]}${
        // Talking: brighter and pulsing, so co-presenters see who has the floor (brief §4.4).
        entry.talking ? " bg-red-500 animate-pulse ring-red-200" : ""
      }`}
    >
      {initials(entry.name)}
      {entry.chip === "reconnecting" && (
        <span className="absolute -bottom-1 -left-1 rounded-full bg-amber-400 px-1 text-[9px] leading-tight text-amber-950" aria-hidden="true">
          !
        </span>
      )}
      {entry.canControlBroadcast && (
        // Badge: this person can control the broadcast (playout, queue or live mic).
        <span
          data-controls="true"
          className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-emerald-500 ring-2 ring-white"
          aria-hidden="true"
        />
      )}
    </span>
  );
}

/**
 * TopBar presence (v0.4.0, brief §3 / §4.4): how many users are logged in to the panel, a chip per user (mic state:
 * grey online, amber Mic ready, red ON AIR -- pulsing while that presenter is talking), a green dot on those who can
 * control the broadcast, and a popover listing everyone with their abilities. ON AIR comes from the encoder's live
 * sessions (several presenters can be on air) joined on userId; talking from `live.levels`.
 */
export function PresenceIndicator() {
  const snapshot = usePresenceStore((s) => s.snapshot);
  const sessions = useLiveMicStore((s) => s.server?.sessions ?? NO_SESSIONS);
  const talking = useLiveMicStore((s) => s.talking);
  const me = useAuthStore((s) => s.user);
  const { isOpen, setIsOpen, ref } = usePopover<HTMLDivElement>();
  const entries = presenceEntries(snapshot, sessions, talking);
  if (entries.length === 0) return null;

  const shown = entries.slice(0, MAX_CHIPS);
  const hidden = entries.length - shown.length;
  const controllers = entries.filter((e) => e.canControlBroadcast).length;

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setIsOpen((o) => !o)}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-label={`${entries.length} online, ${controllers} can control the broadcast`}
        className="flex items-center gap-2 rounded-md px-2 py-1 hover:bg-slate-50"
      >
        <span className="text-xs text-slate-500">
          <span className="font-semibold text-slate-700">{entries.length}</span> online
        </span>
        <span className="flex -space-x-1.5">
          {shown.map((entry) => (
            <Chip key={entry.userId} entry={entry} you={entry.userId === me?.id} />
          ))}
          {hidden > 0 && (
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-slate-100 text-[11px] text-slate-600 ring-2 ring-white">
              +{hidden}
            </span>
          )}
        </span>
      </button>
      {isOpen && (
        <div
          role="dialog"
          aria-label="Who is online"
          className="absolute right-0 z-20 mt-2 w-80 overflow-hidden rounded-md border border-slate-200 bg-white shadow-lg"
        >
          <p className="border-b border-slate-100 px-4 py-2 text-xs text-slate-500">
            {entries.length} online · {controllers} can control the broadcast
          </p>
          <ul className="max-h-80 overflow-auto py-1">
            {entries.map((entry) => {
              const can = abilities(entry);
              return (
                <li key={entry.userId} className="flex items-start gap-3 px-4 py-2">
                  <Chip entry={entry} you={entry.userId === me?.id} />
                  <div className="min-w-0 flex-1 text-sm">
                    <p className="truncate font-medium text-slate-800">
                      {entry.name}
                      {entry.userId === me?.id && <span className="font-normal text-slate-400"> (you)</span>}
                    </p>
                    <p className="text-xs text-slate-500">
                      {entry.role === "ADMIN" ? "Admin" : "Manager"} · {CHIP_LABEL[entry.chip]}
                      {entry.talking ? " · talking" : ""}
                      {entry.tabs > 1 ? ` · ${entry.tabs} tabs` : ""}
                    </p>
                    <p className="text-xs text-slate-500">{can.length > 0 ? `Can control: ${can.join(", ")}` : "Cannot control the broadcast"}</p>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
