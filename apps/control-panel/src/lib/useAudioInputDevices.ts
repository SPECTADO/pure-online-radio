import { useCallback, useEffect, useState } from "react";

export interface AudioInputDevice {
  deviceId: string;
  label: string;
}

const PERMISSION_GRANTED_EVENT = "spectado:audio-permission-granted";

/**
 * Tells every mounted `useAudioInputDevices` that a getUserMedia call just succeeded. Browsers only reveal device
 * labels (and, in some, device ids) after the first grant, and don't reliably fire `devicechange` for it.
 */
export function notifyAudioPermissionGranted(): void {
  window.dispatchEvent(new Event(PERMISSION_GRANTED_EVENT));
}

/**
 * Lists the available microphones without ever opening one: it only calls `enumerateDevices()`, so a page that
 * merely renders a device picker never triggers a permission prompt or lights up the browser's recording
 * indicator. Until the user has granted access once (via "Test microphone", "Go live" or a recording), browsers
 * withhold the labels -- those entries show as "Microphone N" and `labelsAvailable` is false. The list refreshes
 * on `devicechange` (plug/unplug) and after a permission grant.
 */
export function useAudioInputDevices(): {
  devices: AudioInputDevice[];
  error: string | null;
  labelsAvailable: boolean;
} {
  const [devices, setDevices] = useState<AudioInputDevice[]>([]);
  const [labelsAvailable, setLabelsAvailable] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async (isCancelled: () => boolean) => {
    if (!navigator.mediaDevices?.enumerateDevices) {
      setError("This browser can't list audio input devices.");
      return;
    }
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      if (isCancelled()) return;
      // Without permission some browsers return a single placeholder entry with an empty id. Chrome's "default" and
      // "communications" pseudo-devices duplicate a real input and the picker's own "System default" entry.
      const inputs = all.filter(
        (d) =>
          d.kind === "audioinput" && d.deviceId !== "" && d.deviceId !== "default" && d.deviceId !== "communications",
      );
      setLabelsAvailable(inputs.some((d) => d.label !== ""));
      setDevices(inputs.map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Microphone ${i + 1}` })));
      setError(null);
    } catch (err) {
      if (!isCancelled()) setError(err instanceof Error ? err.message : "Couldn't list the audio input devices");
    }
  }, []);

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
