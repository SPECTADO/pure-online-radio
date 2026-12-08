import { describe, expect, it } from "vitest";
import { formFromSettings, formIssues, formToRequest, isFormDirty, type StreamForm } from "./streamForm";

const saved: StreamForm = {
  hls: { enabled: true, codec: "AAC", lowBitrateKbps: 64, highBitrateKbps: 256, segmentSeconds: 4, segmentCount: 8, lowLatencyEnabled: false },
  icecast: { enabled: false, codec: "MP3", lowBitrateKbps: 64, highBitrateKbps: 128 },
};

describe("stream form", () => {
  it("copies the saved settings and sends both groups in full", () => {
    const form = formFromSettings(saved);
    expect(form).toEqual(saved);
    expect(form.hls).not.toBe(saved.hls);
    expect(formToRequest(form)).toEqual({ hls: saved.hls, icecast: saved.icecast });
  });

  it("is dirty only when a field differs from the saved value", () => {
    const form = formFromSettings(saved);
    expect(isFormDirty(form, saved)).toBe(false);
    expect(isFormDirty({ ...form, icecast: { ...form.icecast, enabled: true } }, saved)).toBe(true);
    expect(isFormDirty({ ...form, hls: { ...form.hls, segmentCount: 9 } }, saved)).toBe(true);
  });

  it("reports the api's rules per output", () => {
    expect(formIssues(saved)).toEqual([]);
    const bad = formFromSettings(saved);
    bad.icecast.lowBitrateKbps = 200;
    bad.hls.codec = "MP3";
    bad.hls.lowLatencyEnabled = true;
    expect(formIssues(bad).map((i) => i.path.join("."))).toEqual(["icecast.highBitrateKbps", "hls.lowLatencyEnabled"]);
    // A disabled HLS output may keep MP3 with the LL flag.
    bad.hls.enabled = false;
    expect(formIssues(bad).map((i) => i.path.join("."))).toEqual(["icecast.highBitrateKbps"]);
  });
});
