import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  formatMicSettingsSummary,
  loadMicSettingsOpen,
  saveMicSettingsOpen,
  summarizeMicSettings,
} from "./micPreferences";

function fakeStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k) => map.get(k) ?? null,
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (k) => void map.delete(k),
    setItem: (k, v) => void map.set(k, String(v)),
  };
}

describe("mic settings block open/closed", () => {
  beforeEach(() => vi.stubGlobal("localStorage", fakeStorage()));
  afterEach(() => vi.unstubAllGlobals());

  it("is closed by default", () => {
    expect(loadMicSettingsOpen()).toBe(false);
  });

  it("remembers open and closed", () => {
    saveMicSettingsOpen(true);
    expect(localStorage.getItem("spectado.liveMic.settingsOpen")).toBe("true");
    expect(loadMicSettingsOpen()).toBe(true);
    saveMicSettingsOpen(false);
    expect(loadMicSettingsOpen()).toBe(false);
  });

  it("treats a corrupt value as closed", () => {
    localStorage.setItem("spectado.liveMic.settingsOpen", "yes");
    expect(loadMicSettingsOpen()).toBe(false);
  });

  it("stays closed (and does not throw) without storage", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    });
    expect(() => saveMicSettingsOpen(true)).not.toThrow();
    expect(loadMicSettingsOpen()).toBe(false);
  });
});

describe("summarizeMicSettings", () => {
  const devices = [
    { deviceId: "a", label: "MacBook Pro Microphone" },
    { deviceId: "b", label: "USB Audio" },
  ];

  it("names the selected device and the volumes", () => {
    const summary = summarizeMicSettings({ deviceId: "a", devices, micGain: 1.2, musicVolume: 0.3, voiceProcessing: true });
    expect(summary).toEqual({
      device: "MacBook Pro Microphone",
      mic: "Mic 120%",
      music: "Music 30%",
      voice: "Voice processing on",
    });
    expect(formatMicSettingsSummary(summary)).toBe("MacBook Pro Microphone · Mic 120% · Music 30% · Voice processing on");
  });

  it("says System default when no device is chosen", () => {
    const summary = summarizeMicSettings({ deviceId: undefined, devices, micGain: 1, musicVolume: 0, voiceProcessing: false });
    expect(summary.device).toBe("System default");
    expect(summary.mic).toBe("Mic 100%");
    expect(summary.music).toBe("Music 0%");
    expect(summary.voice).toBe("Voice processing off");
  });

  it("rounds the percentages", () => {
    const summary = summarizeMicSettings({ deviceId: undefined, devices: [], micGain: 0.333, musicVolume: 0.275, voiceProcessing: true });
    expect(summary.mic).toBe("Mic 33%");
    expect(summary.music).toBe("Music 28%");
  });

  it("falls back when the saved device is not listed (yet)", () => {
    expect(summarizeMicSettings({ deviceId: "gone", devices, micGain: 1, musicVolume: 0.3, voiceProcessing: true }).device).toBe(
      "Selected microphone",
    );
  });
});
