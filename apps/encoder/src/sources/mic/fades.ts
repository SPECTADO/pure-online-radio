/**
 * Short raised-cosine fades applied in place. Used on every start/stop/gap edge of mic audio so no edge is
 * ever a hard cut. The curve never reaches exactly 0 or 1 inside the ramp; the samples after a fade-out are
 * expected to be silence and the samples after a fade-in are at unity.
 */

/** Gain of sample `i` of a `len`-sample 0 -> 1 raised-cosine ramp. */
export function fadeInGain(i: number, len: number): number {
  const s = Math.sin((Math.PI / 2) * ((i + 1) / (len + 1)));
  return s * s;
}

/** Multiplies `buf[start..start+len)` by a 0 -> 1 ramp. */
export function applyFadeIn(buf: Float32Array, start: number, len: number): void {
  const n = Math.min(len, buf.length - start);
  for (let i = 0; i < n; i++) buf[start + i]! *= fadeInGain(i, n);
}

/** Multiplies `buf[start..start+len)` by a 1 -> 0 ramp. */
export function applyFadeOut(buf: Float32Array, start: number, len: number): void {
  const n = Math.min(len, buf.length - start);
  for (let i = 0; i < n; i++) buf[start + i]! *= fadeOutGain(i, n);
}

/** Gain of sample `i` of a `len`-sample 1 -> 0 raised-cosine ramp. */
export function fadeOutGain(i: number, len: number): number {
  return fadeInGain(len - 1 - i, len);
}
