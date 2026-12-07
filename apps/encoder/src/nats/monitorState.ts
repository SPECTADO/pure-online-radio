import type {
  JinglePlayCommand,
  LiveStateSnapshot,
  MonitorJingle,
  MonitorMic,
  MonitorOutgoing,
  MonitorPrimary,
  MonitorState,
  MonitorTrack,
  TrackDirectiveDTO,
} from "@spectado/shared-types";
import type { Logger } from "../util/logger.js";

/**
 * The one seam to the live-mic code: the monitor's `mic` field. `active` is "any presenter's session is live", from the same
 * `live.state` snapshot the heartbeat embeds. `ducked` is the mixer's own duck state (Mixer.micDuckEngaged: the mic
 * is delivering audio, or the duck is holding after it stopped) -- the panel ramps its music duck on that flag's
 * transitions, so it cannot be derived from the session state: an `ending` session still plays its buffered tail
 * (ducked), a `reconnecting` one holds for a moment, and a `live` one is not ducked before its first audio.
 */
export function monitorMicFromLiveState(snapshot: LiveStateSnapshot, ducked: boolean): MonitorMic {
  return { active: snapshot.sessions.some((s) => s.state === "live"), ducked, musicVolume: snapshot.musicVolume };
}

export interface MonitorStateTrackerOptions {
  /** Validates and sends one `radio.encoder.status.monitor` message (StatusPublisher.publishMonitor). */
  publish: (state: MonitorState) => void;
  /** Read at every publish -- see monitorMicFromLiveState. */
  readMic: () => MonitorMic;
  logger: Logger;
  now?: () => Date;
}

export interface SetTrackOptions {
  /** File offset ffmpeg was started at (the directive's mixInPointMs, or 0). */
  startOffsetMs: number;
  /** 0 = hard cut; else the incoming song's equal-power fade-in length. */
  fadeInMs: number;
  /** The track fading out underneath, or null for a hard cut. */
  outgoing: MonitorOutgoing | null;
}

/**
 * Holds the encoder's resolved mix state for the control panel's Realtime monitor and publishes the whole of it on
 * every change (and again on each heartbeat tick via `republish`, so a late joiner or a restarted api converges).
 * The controllers report each mount/unmount right after they touch the mixer, so every `startedAt` is the encoder
 * wall clock at mount time.
 *
 * Publishing never throws into the caller: these calls sit inside the queue's advance chain and the relay/jingle
 * handlers, where a failed status publish must not stop playback.
 */
export class MonitorStateTracker {
  private seq = 0;
  private primary: MonitorPrimary = { kind: "silence" };
  private jingle: MonitorJingle | null = null;
  private readonly now: () => Date;

  constructor(private readonly options: MonitorStateTrackerOptions) {
    this.now = options.now ?? (() => new Date());
  }

  /** The track currently on the primary bus (what the next crossfade fades out of), or null. */
  get currentTrack(): MonitorTrack | null {
    return this.primary.kind === "track" ? this.primary.track : null;
  }

  setTrack(directive: TrackDirectiveDTO, startedAt: Date, options: SetTrackOptions): void {
    this.primary = {
      kind: "track",
      track: {
        mediaKind: directive.mediaKind,
        mediaId: directive.mediaId,
        title: directive.title,
        startedAt: startedAt.toISOString(),
        startOffsetMs: Math.max(0, Math.round(options.startOffsetMs)),
        fileDurationMs: directive.durationMs,
        fadeInMs: Math.max(0, Math.round(options.fadeInMs)),
        // PODCAST without itunes:duration: fileDurationMs is an estimate, so the panel must not treat the
        // track as over once it passes it. Omitted (= false) when the directive doesn't say.
        ...(directive.durationEstimated !== undefined ? { durationEstimated: directive.durationEstimated } : {}),
      },
      outgoing: options.outgoing,
    };
    this.publish();
  }

  /** A crossfade finished: the outgoing track is gone from the bus. No-op (no publish) when nothing is fading out. */
  clearOutgoing(): void {
    if (this.primary.kind !== "track" || this.primary.outgoing === null) return;
    this.primary = { ...this.primary, outgoing: null };
    this.publish();
  }

  setRelay(relayId: string, name: string, startedAt: Date): void {
    this.primary = { kind: "relay", relayId, name, startedAt: startedAt.toISOString() };
    this.publish();
  }

  setSilence(): void {
    this.primary = { kind: "silence" };
    this.publish();
  }

  /** `command` null = the overlay was cleared (natural end, jingle.stop or the hang backstop). */
  setJingle(command: JinglePlayCommand | null, startedAt: Date = this.now()): void {
    this.jingle = command
      ? {
          jingleId: command.jingleId,
          title: command.title,
          startedAt: startedAt.toISOString(),
          durationMs: command.durationMs,
          duckDb: command.duckDb,
          fadeInMs: command.fadeInMs,
          fadeOutMs: command.fadeOutMs,
        }
      : null;
    this.publish();
  }

  /** Re-sends the unchanged state (heartbeat tick, live-mic change) with a fresh `ts`/`seq`. */
  republish(): void {
    this.publish();
  }

  private publish(): void {
    const state: MonitorState = {
      ts: this.now().toISOString(),
      seq: this.seq++,
      primary: this.primary,
      jingle: this.jingle,
      mic: this.safeReadMic(),
    };
    try {
      this.options.publish(state);
    } catch (err) {
      this.options.logger.error({ err }, "failed to publish monitor state");
    }
  }

  private safeReadMic(): MonitorMic {
    try {
      return this.options.readMic();
    } catch (err) {
      this.options.logger.warn({ err }, "could not read live-mic state for the monitor");
      return { active: false, ducked: false, musicVolume: 1 };
    }
  }
}
