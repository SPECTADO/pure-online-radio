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
    micGain: sanitizeMicGain(storedGain === null || storedGain === "" ? NaN : Number(storedGain)),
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
