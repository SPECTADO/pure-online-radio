import { equalPowerFadeInGain, equalPowerFadeOutGain } from "@spectado/shared-types";
import type { GainEnvelope } from "./types.js";

/**
 * Equal-power fade curves for TransitionSource: gain follows cos/sin rather
 * than a straight ramp so the *perceived* loudness of the two blended sources
 * stays roughly constant through the crossfade (a linear ramp momentarily
 * dips the combined loudness in the middle of the blend, since power falls
 * off faster than amplitude). The curves live in shared-types so the control
 * panel's Realtime monitor replays exactly the same fades.
 */
export class EqualPowerFadeOutEnvelope implements GainEnvelope {
  constructor(readonly durationMs: number) {}

  gainAt(elapsedMs: number): number {
    return equalPowerFadeOutGain(elapsedMs, this.durationMs);
  }
}

export class EqualPowerFadeInEnvelope implements GainEnvelope {
  constructor(readonly durationMs: number) {}

  gainAt(elapsedMs: number): number {
    return equalPowerFadeInGain(elapsedMs, this.durationMs);
  }
}
