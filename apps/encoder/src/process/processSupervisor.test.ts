import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { silentLogger } from "../__tests__/helpers.js";
import type { FfmpegProcess } from "./ffmpegProcess.js";
import { ProcessSupervisor } from "./processSupervisor.js";

class FakeProc extends EventEmitter {
  pid: number | undefined;
  killed = false;
  constructor(private readonly spawnOk: boolean) {
    super();
  }
  start(): void {
    this.pid = this.spawnOk ? 1234 : undefined;
    // Node reports a failed spawn asynchronously, with 'error' only.
    if (!this.spawnOk) queueMicrotask(() => this.emit("error", new Error("spawn ENOENT")));
  }
  signals: string[] = [];
  kill(signal = "SIGTERM"): void {
    this.killed = true;
    this.signals.push(signal);
  }
}

describe("ProcessSupervisor", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("restarts after a spawn failure that only emits 'error', and is not healthy meanwhile", async () => {
    const procs: FakeProc[] = [];
    const sup = new ProcessSupervisor(() => {
      const p = new FakeProc(procs.length >= 1); // first spawn fails, second succeeds
      procs.push(p);
      return p as unknown as FfmpegProcess;
    }, silentLogger());
    sup.start();
    expect(sup.isHealthy()).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(procs).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(procs).toHaveLength(2);
    expect(sup.isHealthy()).toBe(true);
    sup.stop();
  });

  it("schedules a single restart when both 'error' and 'exit' fire", async () => {
    const procs: FakeProc[] = [];
    const sup = new ProcessSupervisor(() => {
      const p = new FakeProc(true);
      procs.push(p);
      return p as unknown as FfmpegProcess;
    }, silentLogger());
    sup.start();
    procs[0]!.emit("exit", 1, null);
    procs[0]!.emit("exit", 1, null);
    await vi.advanceTimersByTimeAsync(500);
    expect(procs).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(2000);
    expect(procs).toHaveLength(2);
    sup.stop();
  });

  it("stop() settles only once the process has exited", async () => {
    const proc = new FakeProc(true);
    const sup = new ProcessSupervisor(() => proc as unknown as FfmpegProcess, silentLogger());
    sup.start();
    let settled = false;
    const stopped = sup.stop().then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(100);
    expect(proc.signals).toEqual(["SIGTERM"]);
    expect(settled).toBe(false);
    proc.emit("exit", 0, "SIGTERM");
    await stopped;
    expect(settled).toBe(true);
    expect(sup.isHealthy()).toBe(false);
  });

  it("stop() escalates to SIGKILL when the process ignores SIGTERM", async () => {
    const proc = new FakeProc(true);
    const sup = new ProcessSupervisor(() => proc as unknown as FfmpegProcess, silentLogger());
    sup.start();
    const stopped = sup.stop();
    await vi.advanceTimersByTimeAsync(3000);
    expect(proc.signals).toEqual(["SIGTERM", "SIGKILL"]);
    proc.emit("exit", null, "SIGKILL");
    await stopped;
  });

  it("stop() settles at once when nothing is running", async () => {
    const factory = vi.fn(() => new FakeProc(true) as unknown as FfmpegProcess);
    const sup = new ProcessSupervisor(factory, silentLogger());
    await expect(sup.stop()).resolves.toBeUndefined();
    expect(factory).not.toHaveBeenCalled();
    expect(sup.isHealthy()).toBe(false);
  });
});
