/**
 * AudioWorklet processor "mic-capture": collects the mono input into fixed-size frames, converts each to
 * signed 16-bit PCM and posts it to the main thread (see liveMicBroadcast.ts).
 *
 * A peak limiter runs before the conversion: any sample that would exceed LIMIT_CEILING (-1 dBFS) pulls the gain
 * down instantly to exactly that level, and the gain recovers towards unity with a ~200 ms time constant. A hot
 * input or a high mic-gain setting (up to 400 %) is therefore turned down smoothly instead of being hard-clipped
 * at full scale (which used to square off the waveform -- audible, harsh distortion on air). Input below the
 * ceiling passes bit-exactly.
 *
 * Message to the main thread: { pcm: ArrayBuffer (Int16 samples, transferred), peak: number }, where `peak` is the
 * largest absolute float sample of the frame before limiting (so a value of 1 or more means the input is too hot
 * and the limiter is working hard -- the UI shows that as clipping).
 *
 * The frame length arrives via `processorOptions.frameSamples` so the browser and the encoder agree on it through
 * the shared protocol constants rather than a second copy here.
 *
 * Loaded with `audioWorklet.addModule()`, so this file must stay dependency-free plain JavaScript.
 */
/** Limiter ceiling: -1 dBFS. */
const LIMIT_CEILING = 0.891;
/** Limiter release time constant, seconds. */
const LIMIT_RELEASE_S = 0.2;

class MicCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const requested = options && options.processorOptions && options.processorOptions.frameSamples;
    // 20 ms at 48 kHz when the option is missing or nonsense; the main thread always passes it.
    this.frameSamples = Number.isInteger(requested) && requested > 0 ? requested : 960;
    this.pcm = new Int16Array(this.frameSamples);
    this.fill = 0;
    this.peak = 0;
    // `sampleRate` is a global of the AudioWorkletGlobalScope; 50 frames per second otherwise (tests).
    const rate = typeof sampleRate === "number" ? sampleRate : this.frameSamples * 50;
    this.release = 1 - Math.exp(-1 / (LIMIT_RELEASE_S * rate));
    this.gain = 1;
  }

  process(inputs) {
    // No channel data (source disconnected or the track ended) is captured as silence so the timeline never stalls.
    const channel = inputs[0] && inputs[0][0];
    const length = channel ? channel.length : 128;

    for (let i = 0; i < length; i++) {
      const x = channel ? channel[i] : 0;
      const abs = x < 0 ? -x : x;
      if (abs > this.peak) this.peak = abs;
      if (this.gain < 1) this.gain += (1 - this.gain) * this.release;
      if (abs * this.gain > LIMIT_CEILING) this.gain = LIMIT_CEILING / abs;
      const y = this.gain < 1 ? x * this.gain : x;
      const clamped = y > 1 ? 1 : y < -1 ? -1 : y;
      this.pcm[this.fill++] = Math.round(clamped < 0 ? clamped * 32768 : clamped * 32767);

      if (this.fill === this.frameSamples) {
        const buffer = this.pcm.buffer;
        this.port.postMessage({ pcm: buffer, peak: this.peak }, [buffer]);
        this.pcm = new Int16Array(this.frameSamples);
        this.fill = 0;
        this.peak = 0;
      }
    }
    return true;
  }
}

registerProcessor("mic-capture", MicCaptureProcessor);
