import { describe, expect, it } from "vitest";
import { capturingLogger } from "../__tests__/helpers.js";
import { FfmpegProcess, redactArgs } from "./ffmpegProcess.js";

describe("redactArgs", () => {
  it("masks the value after -password and nothing else", () => {
    expect(redactArgs(["-f", "mp3", "-password", "hunter2", "icecast://source@icecast:8000/low"])).toEqual([
      "-f",
      "mp3",
      "-password",
      "***",
      "icecast://source@icecast:8000/low",
    ]);
  });

  it("masks a password embedded in a URL's userinfo", () => {
    expect(redactArgs(["-i", "icecast://source:hunter2@icecast:8000/high"])).toEqual(["-i", "icecast://source:***@icecast:8000/high"]);
    expect(redactArgs(["https://user:p%40ss@example.com/stream.mp3"])).toEqual(["https://user:***@example.com/stream.mp3"]);
  });

  it("leaves URLs without a password and a trailing -password alone", () => {
    expect(redactArgs(["http://example.com:8000/a@b", "-password"])).toEqual(["http://example.com:8000/a@b", "-password"]);
  });
});

describe("FfmpegProcess spawn log", () => {
  it("never logs the secret argument", async () => {
    const { logger, lines } = capturingLogger();
    const proc = new FfmpegProcess(process.execPath, ["-e", "process.exit(0)", "--", "-password", "hunter2"], logger);
    const exited = new Promise((resolve) => proc.once("exit", resolve));
    proc.start();
    await exited;
    const spawnLine = lines.find((l) => l.includes("spawning child process"));
    expect(spawnLine).toBeDefined();
    expect(lines.join("\n")).not.toContain("hunter2");
  });

  it("never logs the secret argument when the spawn itself fails", async () => {
    // Node attaches the whole argv to a spawn error (`spawnargs`), and pino serializes an error's own properties.
    const { logger, lines } = capturingLogger();
    const proc = new FfmpegProcess("spectado-no-such-command", ["-password", "hunter2"], logger);
    const failed = new Promise<Error>((resolve) => proc.once("error", resolve));
    proc.start();
    const err = await failed;
    expect(lines.some((l) => l.includes("failed to spawn"))).toBe(true);
    expect(lines.join("\n")).not.toContain("hunter2");
    expect(JSON.stringify((err as Error & { spawnargs?: string[] }).spawnargs)).not.toContain("hunter2");
  });
});
