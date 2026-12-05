import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const publishVolume = vi.fn();
const readSettings = vi.fn();

vi.mock("../../logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("../../nats/publishers.js", () => ({
  publishLiveMusicVolumeCommand: (...a: unknown[]) => publishVolume(...a),
}));
vi.mock("../settings/stationSettings.js", () => ({
  ensureStationSettings: () => readSettings(),
}));

const sync = await import("./musicVolumeSync.js");

describe("musicVolumeSync", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-05T12:00:00Z"));
    sync.resetMusicVolumeSync();
    publishVolume.mockReset().mockResolvedValue({ commandId: "c1" });
    readSettings.mockReset().mockResolvedValue({ id: "s1", liveMusicVolume: 0.55 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("re-sends the saved volume to an encoder that reports its default after a restart", async () => {
    await sync.reconcileEncoderMusicVolume(0.3);
    expect(publishVolume).toHaveBeenCalledWith({ volume: 0.55, userId: null });
  });

  it("does nothing (and reads no settings) once the encoder matches the cached saved value", async () => {
    sync.rememberPersistedMusicVolume(0.55);
    await sync.reconcileEncoderMusicVolume(0.55);
    expect(readSettings).not.toHaveBeenCalled();
    expect(publishVolume).not.toHaveBeenCalled();
  });

  it("re-reads the saved value on a mismatch and stays quiet when the encoder was right", async () => {
    sync.rememberPersistedMusicVolume(0.2); // stale cache
    await sync.reconcileEncoderMusicVolume(0.55);
    expect(readSettings).toHaveBeenCalledTimes(1);
    expect(publishVolume).not.toHaveBeenCalled();
  });

  it("rate-limits corrections", async () => {
    await sync.reconcileEncoderMusicVolume(0.3);
    await sync.reconcileEncoderMusicVolume(0.3);
    expect(publishVolume).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(sync.MUSIC_VOLUME_SYNC_MIN_INTERVAL_MS);
    await sync.reconcileEncoderMusicVolume(0.3);
    expect(publishVolume).toHaveBeenCalledTimes(2);
  });

  it("drops a reconcile whose settings read raced a newer save (no stale cache, no re-send of the old value)", async () => {
    sync.rememberPersistedMusicVolume(0.4); // v1 saved and sent
    let finishRead!: (v: { id: string; liveMusicVolume: number }) => void;
    readSettings.mockReturnValueOnce(new Promise((resolve) => (finishRead = resolve)));
    const reconcile = sync.reconcileEncoderMusicVolume(0.3); // heartbeat still reports v0; the read starts
    sync.rememberPersistedMusicVolume(0.6); // v2 saved and sent while the read is in flight
    finishRead({ id: "s1", liveMusicVolume: 0.4 }); // the read returns v1
    await reconcile;
    expect(publishVolume).not.toHaveBeenCalled();
    // The cache still holds v2: a heartbeat reporting v2 needs no read and no correction.
    await sync.reconcileEncoderMusicVolume(0.6);
    expect(readSettings).toHaveBeenCalledTimes(1);
    expect(publishVolume).not.toHaveBeenCalled();
  });

  it("swallows database and publish failures", async () => {
    readSettings.mockRejectedValueOnce(new Error("db down"));
    await expect(sync.reconcileEncoderMusicVolume(0.3)).resolves.toBeUndefined();
    publishVolume.mockRejectedValueOnce(new Error("nats down"));
    await expect(sync.reconcileEncoderMusicVolume(0.3)).resolves.toBeUndefined();
  });
});
