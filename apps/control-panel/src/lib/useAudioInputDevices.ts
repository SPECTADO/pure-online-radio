import { useCallback, useEffect, useState } from "react";

export interface AudioInputDevice {
  deviceId: string;
  label: string;
}
/** Same shape as an input; a separate name for readability at call sites. */
export type AudioOutputDevice = AudioInputDevice;

const PERMISSION_GRANTED_EVENT = "spectado:audio-permission-granted";

/**
 * Tells every mounted `useAudioInputDevices`/`useAudioOutputDevices` that a getUserMedia call just succeeded. Browsers
 * only reveal device labels (and, in some, device ids) after the first grant, and don't reliably fire `devicechange`
 * for it.
 */
export function notifyAudioPermissionGranted(): void {
  window.dispatchEvent(new Event(PERMISSION_GRANTED_EVENT));
}

/**
 * Lists the available devices of one kind without ever opening one: it only calls `enumerateDevices()`, so a page
 * that merely renders a device picker never triggers a permission prompt or lights up the browser's recording
 * indicator. (A probe that did open the microphone would also have to use the live-mic capture constraints:
 * Chromium applies the processing of the first open capture of a device to later ones.) Until the user has granted
 * microphone access once (via "Test microphone", "Go live", the monitor or a recording), browsers withhold the
 * labels -- those entries show as "<fallback> N" and `labelsAvailable` is false. Chrome's "default" and
 * "communications" pseudo-devices are left out: they duplicate a real device and the picker's own "System default"
 * entry. The list refreshes on `devicechange` (plug/unplug) and after a permission grant.
 */
function useAudioDevices(
  kind: "audioinput" | "audiooutput",
  fallbackLabel: string,
): { devices: AudioInputDevice[]; error: string | null; labelsAvailable: boolean } {
  const [devices, setDevices] = useState<AudioInputDevice[]>([]);
  const [labelsAvailable, setLabelsAvailable] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(
    async (isCancelled: () => boolean) => {
      if (!navigator.mediaDevices?.enumerateDevices) {
        setError("This browser can't list audio devices.");
        return;
      }
      try {
        const all = await navigator.mediaDevices.enumerateDevices();
        if (isCancelled()) return;
        // Without permission some browsers return a single placeholder entry with an empty id.
        const matching = all.filter(
          (d) => d.kind === kind && d.deviceId !== "" && d.deviceId !== "default" && d.deviceId !== "communications",
        );
        setLabelsAvailable(matching.some((d) => d.label !== ""));
        setDevices(matching.map((d, i) => ({ deviceId: d.deviceId, label: d.label || `${fallbackLabel} ${i + 1}` })));
        setError(null);
      } catch (err) {
        if (!isCancelled()) setError(err instanceof Error ? err.message : "Couldn't list the audio devices");
      }
    },
    [kind, fallbackLabel],
  );

  useEffect(() => {
    let cancelled = false;
    const run = () => void refresh(() => cancelled);
    run();
    navigator.mediaDevices?.addEventListener?.("devicechange", run);
    window.addEventListener(PERMISSION_GRANTED_EVENT, run);
    return () => {
      cancelled = true;
      navigator.mediaDevices?.removeEventListener?.("devicechange", run);
      window.removeEventListener(PERMISSION_GRANTED_EVENT, run);
    };
  }, [refresh]);

  return { devices, error, labelsAvailable };
}

/** The available microphones (see useAudioDevices: never opens one). */
export function useAudioInputDevices(): {
  devices: AudioInputDevice[];
  error: string | null;
  labelsAvailable: boolean;
} {
  return useAudioDevices("audioinput", "Microphone");
}

/**
 * The available audio outputs, for picking the headphone monitor's output (BroadcastAudioEngine.setOutputDevice).
 * Safari lists none: it can only play on the system default.
 */
export function useAudioOutputDevices(): {
  devices: AudioOutputDevice[];
  error: string | null;
  labelsAvailable: boolean;
} {
  return useAudioDevices("audiooutput", "Output");
}
