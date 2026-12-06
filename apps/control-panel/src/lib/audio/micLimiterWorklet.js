/**
 * AudioWorklet processor "mic-limiter": the last stage of the broadcast insert in BroadcastAudioEngine
 * (voice processing -> mic gain -> this limiter -> ingest taps). It writes the limited mono signal to its output
 * (the MediaRecorder taps read it) and posts the input peak to the main thread for the level meter.
 *
 * A peak limiter: any sample that would exceed LIMIT_CEILING (-1 dBFS) pulls the gain down instantly to exactly
 * that level, and the gain recovers towards unity with a ~200 ms time constant. A hot input or a high mic-gain
 * setting (up to 400 %) is therefore turned down smoothly instead of being hard-clipped at full scale (which used
 * to square off the waveform -- audible, harsh distortion on air). Input below the ceiling passes bit-exactly.
 *
 * Message to the main thread, about every PEAK_INTERVAL_S: { peak: number }, the largest absolute float sample of
 * that interval *before* limiting (so 1 or more means the input is too hot and the limiter is working hard -- the
 * UI shows that as clipping).
 *
 * Loaded with `audioWorklet.addModule()`, so this file must stay dependency-free plain JavaScript.
 */
/** Limiter ceiling: -1 dBFS. */
const LIMIT_CEILING = 0.891;
/** Limiter release time constant, seconds. */
const LIMIT_RELEASE_S = 0.2;
/** How often the peak is posted (~15 times per second, the meter's refresh rate). */
const PEAK_INTERVAL_S = 0.066;

class MicLimiterProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    // `sampleRate` is a global of the AudioWorkletGlobalScope; 48 kHz otherwise (tests).
    const rate = typeof sampleRate === "number" ? sampleRate : 48_000;
    this.release = 1 - Math.exp(-1 / (LIMIT_RELEASE_S * rate));
    this.peakInterval = Math.max(1, Math.round(rate * PEAK_INTERVAL_S));
    this.gain = 1;
    this.peak = 0;
    this.counted = 0;
  }

  process(inputs, outputs) {
    // No channel data (source disconnected or the track ended) is processed as silence, so the peak clock and the
    // output keep running.
    const input = inputs[0] && inputs[0][0];
    const output = outputs[0] && outputs[0][0];
    const length = output ? output.length : input ? input.length : 128;

    for (let i = 0; i < length; i++) {
      const x = input ? input[i] : 0;
      const abs = x < 0 ? -x : x;
      if (abs > this.peak) this.peak = abs;
      if (this.gain < 1) this.gain += (1 - this.gain) * this.release;
      if (abs * this.gain > LIMIT_CEILING) this.gain = LIMIT_CEILING / abs;
      if (output) output[i] = this.gain < 1 ? x * this.gain : x;

      if (++this.counted === this.peakInterval) {
        this.port.postMessage({ peak: this.peak });
        this.counted = 0;
        this.peak = 0;
      }
    }
    return true;
  }
}

registerProcessor("mic-limiter", MicLimiterProcessor);
