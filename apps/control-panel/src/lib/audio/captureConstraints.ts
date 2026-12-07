/**
 * getUserMedia constraints for the broadcast microphone (ported from LiveSport's captureConstraints.js). Every
 * capture of the microphone in the panel's live-mic path uses this one builder: Chromium applies the processing of
 * the first open capture of a device to every later capture of that device, so a capture opened with the browser
 * defaults would silently switch echo cancellation/AGC back on for the broadcast.
 *
 * echoCancellation is OFF on purpose: Chrome-wide echo cancellation (Chrome 106+) feeds every sound Chrome plays
 * (the headphone monitor, the station preview, an HLS player in another tab) to the canceller as the far-end
 * reference, which made it remove the presenter's own voice from the broadcast. Presenters monitor on headphones,
 * so there is no acoustic echo to cancel in the first place. AGC is off because level control is the mic-volume
 * slider's (and the optional voice-processing chain's) job; it would "pump" against the ducked music bed.
 */

/** Rate the ingest AudioContext asks for, and the capture's ideal rate (the encoder decodes at 48 kHz). */
export const PREFERRED_SAMPLE_RATE = 48_000;

/**
 * Browser (WebRTC) noise suppression is OFF: it treats anything steady as noise and pulls it down, which made voices
 * sound processed. There is no UI switch; the engine still supports changing it per capture.
 */
export const NOISE_SUPPRESSION_DEFAULT = false;

/** `deviceId` "" means the system default input. */
export function buildCaptureConstraints(
  deviceId: string,
  { noiseSuppression = NOISE_SUPPRESSION_DEFAULT }: { noiseSuppression?: boolean } = {},
): { audio: MediaTrackConstraints } {
  return {
    audio: {
      deviceId: deviceId ? { exact: deviceId } : undefined,
      channelCount: { ideal: 1 },
      sampleRate: { ideal: PREFERRED_SAMPLE_RATE },
      echoCancellation: false,
      noiseSuppression: !!noiseSuppression,
      autoGainControl: false,
    },
  };
}

/**
 * WebKit (Safari, and every browser on iOS) on macOS 27 delivers the microphone ~25-30 dB too quiet for the first
 * ~4.7-4.9 s after getUserMedia when echoCancellation is off (as it is here), then switches to the real signal --
 * and stalls the AudioContext for ~0.3-0.5 s at the switch (plus ~0.35 s right after the open). There is no event
 * for it (no mute/unmute, no settings change); it happens on every open, also re-opens. Measured 2026-12-07 on Safari
 * 27.2's WebKit with the built-in microphone: live at gUM + 4.89-4.99 s in five runs; with echo cancellation on, the
 * capture is silent (zeros) for ~1.2 s instead. On air this was "the first ~2.5 s are quiet, then the volume jumps",
 * and the stalls left the first chunks ~1 s short of wall time (one encoder underrun per session). Going live
 * therefore waits until the capture is this old (BroadcastAudioEngine.captureWarmupRemainingMs).
 */
export const WEBKIT_CAPTURE_WARMUP_MS = 5_500;

/** Whether `userAgent` is a WebKit browser (Safari, any iOS browser) rather than Chromium or Gecko. */
export function isWebKitUserAgent(userAgent: string): boolean {
  if (!/AppleWebKit\//.test(userAgent)) return false; // Gecko (Firefox desktop)
  // Chromium-based browsers also say AppleWebKit; on iOS they are WebKit underneath (CriOS, EdgiOS, FxiOS, ...).
  return !/(Chrome|Chromium|Edg|OPR|Android)\//.test(userAgent);
}

/** How long a fresh capture needs before its audio is usable on air in the browser with `userAgent`. */
export function captureWarmupMsFor(userAgent: string): number {
  return isWebKitUserAgent(userAgent) ? WEBKIT_CAPTURE_WARMUP_MS : 0;
}

/**
 * Waits until the engine's current capture is past the browser's warm-up (`captureWarmupRemainingMs`: Safari delivers
 * the microphone ~25-30 dB too quiet for ~4.9 s after it opens; 0 in other browsers and for a capture that has been
 * open long enough, e.g. by the mic test). Re-checks after each wait, since a device switch restarts the warm-up.
 * Calls `onWaiting(true)` before the first wait and `onWaiting(false)` after the last; resolves false when
 * `cancelled()` became true meanwhile.
 */
export async function waitForCaptureWarmup(
  engine: { captureWarmupRemainingMs(): number },
  cancelled: () => boolean,
  onWaiting: (waiting: boolean) => void,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<boolean> {
  let remaining = engine.captureWarmupRemainingMs();
  if (!(remaining > 0)) return !cancelled();
  onWaiting(true);
  while (remaining > 0) {
    await sleep(Math.ceil(remaining));
    if (cancelled()) return false;
    remaining = engine.captureWarmupRemainingMs();
  }
  onWaiting(false);
  return true;
}
