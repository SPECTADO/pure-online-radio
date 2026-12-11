import { describe, expect, it } from "vitest";
import { prefersNativeHls } from "./engine";

describe("prefersNativeHls", () => {
  it("hands the playlist to Safari and iOS browsers", () => {
    expect(prefersNativeHls({ canPlayNative: true, appleVendor: true, hasMediaSource: true })).toBe(true);
    expect(prefersNativeHls({ canPlayNative: true, appleVendor: true, hasMediaSource: false })).toBe(true);
  });

  it("uses native HLS where hls.js has nothing to run on", () => {
    expect(prefersNativeHls({ canPlayNative: true, appleVendor: false, hasMediaSource: false })).toBe(true);
  });

  it("keeps hls.js everywhere else, also in a Chromium that reports native HLS", () => {
    expect(prefersNativeHls({ canPlayNative: true, appleVendor: false, hasMediaSource: true })).toBe(false);
    expect(prefersNativeHls({ canPlayNative: false, appleVendor: false, hasMediaSource: true })).toBe(false);
    expect(prefersNativeHls({ canPlayNative: false, appleVendor: true, hasMediaSource: true })).toBe(false);
  });
});
