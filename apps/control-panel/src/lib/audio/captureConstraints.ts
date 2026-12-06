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
