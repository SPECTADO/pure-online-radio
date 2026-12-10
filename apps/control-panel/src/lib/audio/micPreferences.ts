/**
 * The presenter's persisted microphone preferences (this browser only). Read by the engine singleton when it is
 * created, so anything that opens the microphone through `getBroadcastEngine()` -- the live-mic controls or the
 * header monitor -- uses the same input, gain and voice processing; written by liveMicStore when the user changes
 * them.
 */

/** Highest mic gain (linear): 4 = +12 dB. */
export const MIC_GAIN_MAX = 4;

const STORAGE_KEYS = {
  deviceId: "spectado.liveMic.deviceId",
  micGain: "spectado.liveMic.micGain",
  voiceProcessing: "spectado.liveMic.voiceProcessing",
  settingsOpen: "spectado.liveMic.settingsOpen",
} as const;

export interface MicPreferences {
  /** Input device id; undefined = the system default. */
  deviceId: string | undefined;
  /** Linear mic gain, 0..MIC_GAIN_MAX. */
  micGain: number;
  /** Highpass + compressor chain on (the default) or off. */
  voiceProcessing: boolean;
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string | undefined): void {
  try {
    if (value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Preferences just won't persist (private mode / storage disabled).
  }
}

/** Mic gain is linear 0..MIC_GAIN_MAX; anything else (NaN from a corrupt preference, negatives) falls back to 1. */
export function sanitizeMicGain(gain: number): number {
  return Number.isFinite(gain) && gain >= 0 && gain <= MIC_GAIN_MAX ? gain : 1;
}

export function loadMicPreferences(): MicPreferences {
  const storedGain = readStorage(STORAGE_KEYS.micGain);
  return {
    deviceId: readStorage(STORAGE_KEYS.deviceId) || undefined,
    micGain: sanitizeMicGain(storedGain === null || storedGain === "" ? Number.NaN : Number(storedGain)),
    voiceProcessing: readStorage(STORAGE_KEYS.voiceProcessing) !== "false",
  };
}

export function saveMicDeviceId(deviceId: string | undefined): void {
  writeStorage(STORAGE_KEYS.deviceId, deviceId);
}

export function saveMicGain(gain: number): void {
  writeStorage(STORAGE_KEYS.micGain, String(gain));
}

export function saveVoiceProcessing(enabled: boolean): void {
  writeStorage(STORAGE_KEYS.voiceProcessing, String(enabled));
}

/** Whether the Dashboard's collapsible mic-settings block is expanded. Closed unless the presenter opened it. */
export function loadMicSettingsOpen(): boolean {
  return readStorage(STORAGE_KEYS.settingsOpen) === "true";
}

export function saveMicSettingsOpen(open: boolean): void {
  writeStorage(STORAGE_KEYS.settingsOpen, String(open));
}

/** The collapsed mic-settings block's one-line summary, in parts so the UI can drop the least important on narrow screens. */
export interface MicSettingsSummary {
  /** Selected input's label, or "System default". */
  device: string;
  /** e.g. "Mic 120%". */
  mic: string;
  /** e.g. "Music 30%" (the music-under-mic volume). */
  music: string;
  /** "Voice processing on" / "Voice processing off". */
  voice: string;
}

export function summarizeMicSettings(input: {
  deviceId: string | undefined;
  devices: ReadonlyArray<{ deviceId: string; label: string }>;
  micGain: number;
  musicVolume: number;
  voiceProcessing: boolean;
}): MicSettingsSummary {
  const device =
    input.deviceId === undefined
      ? "System default"
      : (input.devices.find((d) => d.deviceId === input.deviceId)?.label ?? "Selected microphone");
  return {
    device,
    mic: `Mic ${Math.round(input.micGain * 100)}%`,
    music: `Music ${Math.round(input.musicVolume * 100)}%`,
    voice: `Voice processing ${input.voiceProcessing ? "on" : "off"}`,
  };
}

/** The summary as one string (accessible name / tooltip). */
export function formatMicSettingsSummary(summary: MicSettingsSummary): string {
  return [summary.device, summary.mic, summary.music, summary.voice].join(" · ");
}
