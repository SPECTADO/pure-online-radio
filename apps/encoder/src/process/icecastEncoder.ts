import * as fs from "node:fs";
import * as path from "node:path";
import { ICECAST_CONTENT_TYPES, ICECAST_MOUNTS, type IcecastQuality, type StreamCodec, type StreamSettingsDTO } from "@spectado/shared-types";
import type { EncoderConfig } from "../config.js";
import type { Logger } from "../util/logger.js";
import { FfmpegProcess } from "./ffmpegProcess.js";
import { ProcessSupervisor } from "./processSupervisor.js";

/**
 * Touched while the push makes progress; the container healthcheck accepts it in place of a fresh HLS playlist
 * (docker-compose.prod.yml / deploy/docker-compose.yml). Next to the PCM FIFO directory, on the container's own
 * filesystem.
 */
export const ICECAST_PROGRESS_FILE = "/run/encoder/icecast.progress";

/** ffmpeg writes a `-progress` block this often (seconds). */
const PROGRESS_PERIOD_SEC = 2;
/** The push counts as healthy only while ffmpeg's output time advanced within this window. */
export const PROGRESS_STALE_MS = 10_000;
/** The progress file is rewritten at most this often. */
const PROGRESS_FILE_TOUCH_MS = 5_000;

/** Fixed by infra/docker/icecast/'s config template, like the mounts. */
const ICECAST_SOURCE_USER = "source";

/** Per codec: ffmpeg encoder, container and the Content-Type Icecast announces to listeners. */
const CODEC_OUTPUT: Record<StreamCodec, { encoder: string; format: string; contentType: string }> = {
  MP3: { encoder: "libmp3lame", format: "mp3", contentType: ICECAST_CONTENT_TYPES.MP3 },
  // Raw ADTS frames: the form a plain <audio> element and Icecast clients play for AAC.
  AAC: { encoder: "aac", format: "adts", contentType: ICECAST_CONTENT_TYPES.AAC },
};

/** Same two variants as HLS (masterEncoder.ts): low is mono 44.1 kHz, high stereo 48 kHz. */
const VARIANT: Record<IcecastQuality, { sampleRate: string; channels: string }> = {
  low: { sampleRate: "44100", channels: "1" },
  high: { sampleRate: "48000", channels: "2" },
};

export interface IcecastTarget {
  host: string;
  port: number;
  sourcePassword: string;
}

/**
 * Builds the argv for the Icecast push: ONE ffmpeg reads the master PCM FIFO (a FIFO can have only one reader)
 * and `asplit`s it into the two mounts, each its own icecast:// output. No `-re`: the FIFO already delivers real
 * time. The password goes in `-password`, never in the URL, so redactArgs() can mask it in the spawn log.
 * `-progress pipe:1` feeds IcecastEncoder's health. Exported standalone for unit tests.
 */
export function buildIcecastEncoderArgs(config: EncoderConfig, stream: StreamSettingsDTO, target: IcecastTarget): string[] {
  const codec = CODEC_OUTPUT[stream.codec];
  const bitrate: Record<IcecastQuality, number> = { low: stream.lowBitrateKbps, high: stream.highBitrateKbps };

  const output = (quality: IcecastQuality): string[] => [
    "-map",
    `[${quality}_in]`,
    "-c:a",
    codec.encoder,
    "-b:a",
    `${bitrate[quality]}k`,
    "-ar",
    VARIANT[quality].sampleRate,
    "-ac",
    VARIANT[quality].channels,
    "-f",
    codec.format,
    "-content_type",
    codec.contentType,
    "-ice_name",
    `Live stream (${quality})`,
    // Never list the station in public stream directories (out of scope for v0.6.0).
    "-ice_public",
    "0",
    "-password",
    target.sourcePassword,
    `icecast://${ICECAST_SOURCE_USER}@${target.host}:${target.port}${ICECAST_MOUNTS[quality]}`,
  ];

  return [
    "-nostdin",
    "-hide_banner",
    "-loglevel",
    "warning",
    "-progress",
    "pipe:1",
    "-stats_period",
    String(PROGRESS_PERIOD_SEC),

    "-f",
    "f32le",
    "-ar",
    "48000",
    "-ac",
    "2",
    "-i",
    config.pcmFifoPath,

    "-filter_complex",
    "asplit=2[low_in][high_in]",

    ...output("low"),
    ...output("high"),
  ];
}

/**
 * Follows ffmpeg's `-progress` output (key=value lines, one block per period) and remembers when the output
 * time last moved forward. A connected push advances every period; a stalled one (Icecast stopped reading) does
 * not, even while the process is alive -- which is why health comes from here and not from "process running".
 */
export class ProgressTracker {
  private carry = "";
  private lastOutTimeUs = -1;
  lastAdvanceAt: number | null = null;

  /** Feeds a stdout chunk; returns true if it moved the output time forward. */
  feed(chunk: string, now: number): boolean {
    this.carry += chunk;
    const lines = this.carry.split("\n");
    this.carry = lines.pop() ?? "";
    let advanced = false;
    for (const line of lines) {
      const match = /^out_time_us=(\d+)\s*$/.exec(line);
      if (!match) continue;
      const outTimeUs = Number(match[1]);
      if (outTimeUs > this.lastOutTimeUs) {
        this.lastOutTimeUs = outTimeUs;
        this.lastAdvanceAt = now;
        advanced = true;
      }
    }
    return advanced;
  }

  isAdvancing(now: number): boolean {
    return this.lastAdvanceAt !== null && now - this.lastAdvanceAt <= PROGRESS_STALE_MS;
  }
}

/**
 * The Icecast output (v0.6.0, README "Icecast output"): same start/stop/isHealthy shape as MasterEncoder, but the
 * one supervised ffmpeg pushes both mounts to the bundled Icecast instead of writing HLS files. Reconnect is
 * ProcessSupervisor's backoff: ffmpeg's icecast protocol does not reconnect, it exits when Icecast drops the
 * source (restart, wrong password), and the supervisor spawns a fresh push.
 */
export class IcecastEncoder {
  readonly outputMode = "ICECAST" as const;
  private readonly supervisor: ProcessSupervisor;
  private progress = new ProgressTracker();
  private lastProgressTouch = 0;
  private lastStderrLine: string | null = null;
  private lastReportedError: string | null = null;
  private progressFileWarned = false;
  private stopped = true;

  constructor(
    private readonly config: EncoderConfig,
    private readonly streamSettings: StreamSettingsDTO,
    private readonly target: IcecastTarget,
    private readonly logger: Logger,
    /** Reports why a push failed (last ffmpeg stderr line), once per distinct reason until it recovers. */
    private readonly reportError: (message: string) => void = () => {},
    private readonly progressFile: string = ICECAST_PROGRESS_FILE,
    private readonly now: () => number = Date.now,
  ) {
    this.supervisor = new ProcessSupervisor(() => this.createProcess(), this.logger.child({ component: "icecastEncoder" }));
  }

  start(): void {
    this.stopped = false;
    // A file left by a process that was killed (no stop()) says nothing about this push.
    this.removeProgressFile();
    this.removeHlsOutput();
    this.supervisor.start();
  }

  /** Settles once ffmpeg has exited and released the master FIFO. */
  stop(): Promise<void> {
    // Set first: a progress block still in ffmpeg's pipe must not write the file back after it is removed, or the
    // container healthcheck would accept a stopped push for another minute.
    this.stopped = true;
    const exited = this.supervisor.stop();
    this.removeProgressFile();
    return exited;
  }

  private removeProgressFile(): void {
    try {
      fs.rmSync(this.progressFile, { force: true });
    } catch (err) {
      this.logger.warn({ err, file: this.progressFile }, "could not remove the Icecast progress file");
    }
  }

  isHealthy(): boolean {
    return this.supervisor.isHealthy() && this.progress.isAdvancing(this.now());
  }

  /**
   * The HLS files stay on the persistent hls_output volume after a switch; removed so Caddy answers 404 for
   * /master.m3u8 instead of serving a frozen playlist, and so nothing reads a stale "current segment".
   */
  private removeHlsOutput(): void {
    for (const entry of ["master.m3u8", "low", "high"]) {
      try {
        fs.rmSync(path.join(this.config.hlsOutputDir, entry), { recursive: true, force: true });
      } catch (err) {
        this.logger.warn({ err, entry }, "could not remove stale HLS output");
      }
    }
  }

  /** Never let the password reach a log line or a published error, even if ffmpeg echoes it. */
  private scrub(line: string): string {
    return line.split(this.target.sourcePassword).join("***");
  }

  private onProgress(chunk: Buffer): void {
    if (this.stopped) return;
    const now = this.now();
    if (!this.progress.feed(chunk.toString("utf8"), now)) return;
    this.lastReportedError = null;
    if (now - this.lastProgressTouch < PROGRESS_FILE_TOUCH_MS) return;
    this.lastProgressTouch = now;
    // Synchronous (a few bytes every 5 s) so no write is still in flight when stop() removes the file.
    try {
      fs.writeFileSync(this.progressFile, `${new Date(now).toISOString()}\n`);
    } catch (err) {
      if (this.progressFileWarned) return;
      this.progressFileWarned = true;
      this.logger.warn({ err, file: this.progressFile }, "could not write the Icecast progress file (container healthcheck)");
    }
  }

  private createProcess(): FfmpegProcess {
    // A fresh push has made no progress yet: unhealthy until its first block arrives.
    this.progress = new ProgressTracker();
    this.lastStderrLine = null;
    const args = buildIcecastEncoderArgs(this.config, this.streamSettings, this.target);
    const proc = new FfmpegProcess("ffmpeg", args, this.logger);
    proc.on("stdout", (chunk: Buffer) => this.onProgress(chunk));
    proc.on("stderr", (line: string) => {
      const clean = this.scrub(line);
      this.lastStderrLine = clean;
      this.logger.debug({ line: clean }, "ffmpeg[icecast]");
    });
    proc.on("exit", (code: number | null, signal: NodeJS.Signals | null) => {
      this.logger.warn({ code, signal, lastLine: this.lastStderrLine }, "icecast encoder ffmpeg process exited");
      // An exit stop() asked for is not a failed push. ffmpeg traps SIGTERM and exits by itself with code 255, so
      // the signal alone does not tell ("Apply and Restart" away from Icecast used to publish a bogus "push failed").
      if (this.stopped || code === 0 || signal === "SIGTERM" || signal === "SIGKILL") return;
      const reason = this.lastStderrLine ?? `ffmpeg exited with code ${code}`;
      if (reason === this.lastReportedError) return;
      this.lastReportedError = reason;
      this.reportError(`Icecast push failed, retrying: ${reason}`);
    });
    return proc;
  }
}
