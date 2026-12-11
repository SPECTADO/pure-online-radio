import type {
  AdvanceCommand,
  NowPlayingStatus,
  PlaybackMode,
  SetModeCommand,
  TrackDirectiveDTO,
} from "@spectado/shared-types";
import type { Mixer } from "../core/mixer.js";
import type { Source } from "../core/types.js";
import { EqualPowerFadeInEnvelope, EqualPowerFadeOutEnvelope } from "../core/crossfadeEnvelope.js";
import type { ApiClient } from "../api/apiClient.js";
import type { StatusPublisher } from "../nats/statusPublisher.js";
import type { MonitorStateTracker } from "../nats/monitorState.js";
import type { Logger } from "../util/logger.js";
import { QueueSource } from "../sources/queueSource.js";
import { SilenceSource } from "../sources/silenceSource.js";
import { TransitionSource } from "../sources/transitionSource.js";

/** If a queue source never emits "ended" (e.g. a hung ffmpeg decode), force an advance shortly after it should have finished. Only ever the backstop for non-song primary items -- see activateTrack. */
const SAFETY_MARGIN_MS = 5000;
/** Retry delay after a transient failure fetching the next directive (distinct from SilenceDirective.retryAfterMs, which is the API's own "queue is genuinely empty" pacing). */
const FETCH_FAILURE_RETRY_MS = 5000;
/** Ceiling for the exponential backoff after consecutive failed decodes (see QueueSource's "ended"). */
const MAX_DECODE_FAILURE_BACKOFF_MS = 60_000;
/** setTimeout's ceiling (~24.8 days); a longer delay overflows and fires immediately. */
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;

/** Backstop bounds for an estimated podcast duration (see podcastBackstopMs). */
const ESTIMATED_PODCAST_BACKSTOP_MIN_MS = 90 * 60_000;
const ESTIMATED_PODCAST_BACKSTOP_MAX_MS = 4 * 3_600_000;

/** Last-resort backstop for PODCAST items (the real end is EOF; hangs are caught by QueueSource's stall
 * watchdog). Generous because dynamic ad insertion makes real lengths differ from itunes:duration, and an
 * estimated duration (no itunes:duration) can be far off in either direction -- but still bounded relative
 * to it: 3x the estimate within [90 min, 4 h], so an "episode" that never reaches EOF (a live stream URL
 * the stream proxy didn't recognise) can't hold the air for half a day. */
export function podcastBackstopMs(directive: TrackDirectiveDTO): number {
  const ms = directive.durationEstimated
    ? Math.min(
        ESTIMATED_PODCAST_BACKSTOP_MAX_MS,
        Math.max(ESTIMATED_PODCAST_BACKSTOP_MIN_MS, 3 * directive.durationMs),
      )
    : directive.durationMs + Math.max(10 * 60_000, Math.round(directive.durationMs * 0.25));
  return Math.min(ms, MAX_TIMER_DELAY_MS);
}

/**
 * A presenter-initiated song change (skip / manual start) waits for the live mic's playout lag
 * (LiveMicController.micPlayoutLagMs) plus this margin -- the click reaches the encoder some tens of ms after it
 * happened, and the last syllable should not be crossfaded into.
 */
export const MIC_TAIL_MARGIN_MS = 100;
/**
 * Upper bound of that wait, so a stalled link or a large backlog can never hold a song change for long. The normal
 * lag is ~0.85-0.95 s (one 250 ms chunk + the 600 ms playout hold); a backlog above the playout buffer's trim
 * threshold is cut anyway.
 */
export const MAX_MIC_TAIL_WAIT_MS = 3_000;

/** What the queue needs to know about the live mic (LiveMicController). */
export interface MicPlayoutLag {
  /** ms until the mic audio captured up to now has played into the mix; 0 when no mic is on air. */
  micPlayoutLagMs(): number;
}

export interface QueueControllerOptions {
  /** The live mic, so a presenter's song change waits for their last words (see MIC_TAIL_MARGIN_MS). */
  micPlayout?: MicPlayoutLag | null;
  /** Injected by tests. */
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** "auto" = boot / a source's natural end / a silence-retry or backstop timer; "mixout" = a song's
 * own proactive crossfade trigger at its mixOutPointMs (it's still audible -- see runAdvance). */
type AdvanceReason = AdvanceCommand["reason"] | "auto" | "mixout";

type SongDirective = TrackDirectiveDTO & {
  mixInPointMs: number;
  mixInDurationMs: number;
  mixOutPointMs: number;
  mixOutDurationMs: number;
};

/** Only SONG-to-SONG transitions crossfade (see beginCrossfade) -- the API
 * only ever resolves mix points for songs, leaving them null for jingles/ads. */
function isSongDirective(directive: TrackDirectiveDTO): directive is SongDirective {
  return directive.mediaKind === "SONG" && directive.mixInPointMs !== null;
}

interface PendingTransition {
  transitionSource: TransitionSource;
  /** The Source to destroy() once this transition completes -- may itself be
   * a still-fading TransitionSource from an interrupted earlier crossfade. */
  outgoingToDestroy: Source;
  completeTimer: NodeJS.Timeout;
}

/**
 * REAL: the primary-slot state machine. Drives the whole "one queue item
 * after another, silence when empty" behavior by calling
 * `apiClient.fetchNextDirective()` -- which atomically dequeues the head of
 * the manual queue server-side -- whenever it decides playback should
 * advance: at boot, when the current track's source signals `"ended"`, on an
 * explicit AdvanceCommand (skip/manual-start/scheduled), or after a silence
 * directive's `retryAfterMs`.
 *
 * `apiClient.fetchNextDirective()` is only ever called from here -- see
 * apiClient.ts for why a second caller (e.g. a leftover fixed-interval poll)
 * would double-claim/skip queue items.
 *
 * Song-to-song crossfading: `beginCrossfade` is the single entry point for
 * every one of the triggers above. For two consecutive SONG items it fetches
 * the next directive *before* the current one ends (proactively, at the
 * current song's resolved mixOutPointMs) and blends the two via
 * TransitionSource instead of the hard cut used for every other transition
 * (jingle/ad primary items, silence, relay). An explicit skip goes through
 * the exact same path, just triggered immediately instead of at the natural
 * mix-out point -- see the class-level comment on beginCrossfade below.
 */
export class QueueController {
  /** The track currently considered "now playing" and its raw decode source
   * (never a transition wrapper) -- what the *next* crossfade fades out of,
   * and what the mixer's primary becomes once an in-flight transition completes. */
  private activeSource: QueueSource | null = null;
  private activeDirective: TrackDirectiveDTO | null = null;
  /** Set only while the mixer's primary is actually a blended TransitionSource. */
  private pendingTransition: PendingTransition | null = null;
  private advanceTimer: NodeJS.Timeout | null = null;
  private mode: PlaybackMode = "LIVE";
  private lastNowPlaying: NowPlayingStatus | null = null;
  /** Every advance runs strictly one after another on this chain. runAdvance reads its "outgoing"
   * state before awaiting the fetch, so two concurrent runs (double-clicked Skip, a skip racing a
   * scheduled AT_TIME advance or the mix-out timer) would each claim an item against the same
   * stale state -- one claimed item never heard, its ffmpeg/transition leaked. */
  private advanceChain: Promise<void> = Promise.resolve();
  /** A relay owns the mixer's primary slot (RelayController) -- nothing here may touch it. */
  private suspendedForRelay = false;
  /** Already claimed server-side (GET /internal/playback/next has a dequeue side effect) but not
   * mounted yet: a relay took over mid-fetch, or a mix-out trigger fetched an item that can't
   * crossfade, so the current song plays out first. Mounted by the next advance instead of
   * fetching again -- never dropped, or the item would be lost while recorded as played. */
  private deferredDirective: TrackDirectiveDTO | null = null;
  private consecutiveDecodeFailures = 0;
  /** A failed PODCAST stream skips straight to the next item once (a dead publisher URL must not cause
   * dead air); a further failure before any audio plays falls back to the normal backoff, so a station
   * whose network is down doesn't burn through -- and record as played -- the whole queue in seconds.
   * Reset together with consecutiveDecodeFailures on the next decoded audio. */
  private immediateFailureSkipUsed = false;

  private readonly micPlayout: MicPlayoutLag | null;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    private readonly mixer: Mixer,
    private readonly apiClient: ApiClient,
    private readonly statusPublisher: StatusPublisher,
    private readonly monitor: MonitorStateTracker,
    private readonly logger: Logger,
    options: QueueControllerOptions = {},
  ) {
    this.micPlayout = options.micPlayout ?? null;
    this.sleep = options.sleep ?? defaultSleep;
  }

  /** Kicks off the first advance at boot. */
  start(): void {
    void this.beginCrossfade("auto", null);
  }

  async handleAdvance(command: AdvanceCommand): Promise<void> {
    await this.beginCrossfade(command.reason);
  }

  /** Current playback mode -- read by RelayController to fill NowPlayingStatus.mode when mounting a relay. */
  get currentMode(): PlaybackMode {
    return this.mode;
  }

  /**
   * Called by RelayController right before it takes over the mixer's primary
   * slot for a relay: stops this controller's own advance-timer/current-
   * source bookkeeping from fighting over ownership of the bus while the
   * relay is live. Does not touch the mixer itself -- RelayController does
   * that immediately after.
   */
  suspendForRelay(): void {
    this.suspendedForRelay = true;
    this.teardownActivePlayback();
    // No monitor update here: RelayController reports the relay mount right after, and a "silence" in
    // between would only make the panel tear its decks down for a moment.
  }

  /**
   * Called by RelayController once the relay has ended/stopped/failed --
   * resumes normal queue-driven playback from wherever it left off, same as
   * any other "auto" advance (mounting a directive deferred mid-relay first).
   */
  resumeAfterRelay(): void {
    this.suspendedForRelay = false;
    void this.beginCrossfade("auto", null);
  }

  async handleSetMode(command: SetModeCommand): Promise<void> {
    const previousMode = this.mode;
    this.mode = command.mode;
    this.logger.info({ mode: this.mode }, "playback mode changed");

    // Switching into AUTO while sitting on manual-mode silence resumes
    // playback immediately rather than waiting for an explicit skip.
    if (previousMode === "MANUAL" && this.mode === "LIVE" && !this.activeSource && !this.suspendedForRelay) {
      void this.beginCrossfade("auto", null);
      return;
    }

    // No advance triggered above -- the dashboard's AUTO/MANUAL pill has
    // nothing else to react to until the next real now-playing event (which
    // might be minutes away, or never if nothing is currently playing), so
    // push the mode change to clients immediately.
    if (this.lastNowPlaying) {
      this.publishStatus({ ...this.lastNowPlaying, mode: this.mode, ts: new Date().toISOString() });
    }
  }

  /**
   * Single entry point for every forward move: boot, a source's natural
   * "ended", the proactive crossfade-trigger timer scheduled at a song's own
   * mixOutPointMs, and every explicit AdvanceCommand. An explicit skip isn't
   * special-cased into a hard cut: it just calls this early (before the
   * scheduled trigger would have), so it crossfades exactly like a natural
   * transition instead of clicking straight to the next track.
   *
   * Serialized on `advanceChain`. Internal triggers pass `expectedActive` --
   * the active source when they fired -- and are dropped as stale if another
   * advance has replaced it by the time they run (e.g. an outgoing song's
   * "ended" queued behind the very crossfade that replaced it). Explicit
   * commands pass nothing and always run: two Skip clicks are two skips.
   */
  private beginCrossfade(reason: AdvanceReason, expectedActive?: QueueSource | null): Promise<void> {
    this.advanceChain = this.advanceChain
      .then(() => {
        if (expectedActive !== undefined && expectedActive !== this.activeSource) {
          this.logger.debug({ reason }, "stale advance trigger -- playback already moved on");
          return;
        }
        return this.runAdvance(reason);
      })
      .catch((err: unknown) => {
        this.logger.error({ err, reason }, "queue advance failed");
      });
    return this.advanceChain;
  }

  private async runAdvance(reason: AdvanceReason): Promise<void> {
    if (this.suspendedForRelay) {
      this.logger.info({ reason }, "advance ignored while a relay owns the primary slot");
      return;
    }
    if (reason === "skip" || reason === "manual-start") {
      await this.waitForMicTail(reason);
      if (this.suspendedForRelay) {
        this.logger.info({ reason }, "advance ignored while a relay owns the primary slot");
        return;
      }
    }
    this.clearAdvanceTimer();

    const outgoingDirective = this.activeDirective;
    const previousTrackId = outgoingDirective?.mediaId ?? null;
    // Only a song's mix-out trigger fires while it's still audible with its tail
    // left to play; that's what decides whether a non-crossfade can wait.
    const outgoingStillPlaying =
      reason === "mixout" && this.activeSource !== null && outgoingDirective !== null && isSongDirective(outgoingDirective);
    const outgoingRemainingMs = outgoingStillPlaying
      ? Math.max(0, outgoingDirective.durationMs - outgoingDirective.mixOutPointMs)
      : 0;

    // MANUAL mode: only an explicit AdvanceCommand (skip) moves playback
    // forward. An "auto" trigger (track ended, boot, silence retry) just holds
    // silence until the user clicks Skip -- and mustn't call
    // fetchNextDirective, which has the side effect of dequeuing the head of
    // the queue, since nothing is going to play it. A song's mix-out trigger
    // lets it play to its real end first (its own "ended" then lands here).
    if ((reason === "auto" || reason === "mixout") && this.mode === "MANUAL") {
      if (outgoingStillPlaying) {
        this.scheduleAdvance(outgoingRemainingMs + SAFETY_MARGIN_MS, "auto");
        return;
      }
      this.hardCutToSilence(this.takeOutgoingSource());
      return;
    }

    const deferred = this.deferredDirective;
    this.deferredDirective = null;
    const directive = deferred ?? (await this.apiClient.fetchNextDirective());

    if (this.suspendedForRelay) {
      // A relay took the primary slot while the fetch was in flight -- the
      // item is already claimed, so keep it for resumeAfterRelay.
      if (directive?.type === "track") this.deferredDirective = directive;
      return;
    }

    const crossfadable =
      directive?.type === "track" &&
      outgoingDirective !== null &&
      isSongDirective(outgoingDirective) &&
      isSongDirective(directive) &&
      (this.activeSource !== null || this.pendingTransition !== null);

    if (outgoingStillPlaying && !crossfadable) {
      // Song -> jingle/ad/voice track/podcast/silence: no crossfade, and a hard cut
      // here would chop the song's last mix-out window. Let it play out; its
      // "ended" (or this backstop, for a hung decode) mounts what was fetched.
      if (directive?.type === "track") this.deferredDirective = directive;
      this.scheduleAdvance(outgoingRemainingMs + SAFETY_MARGIN_MS, "auto");
      return;
    }

    const outgoingSource = this.takeOutgoingSource();

    if (!directive) {
      this.hardCutToSilence(outgoingSource);
      this.scheduleAdvance(FETCH_FAILURE_RETRY_MS, "auto");
      return;
    }

    if (directive.type === "silence") {
      this.hardCutToSilence(outgoingSource);
      this.scheduleAdvance(directive.retryAfterMs, "auto");
      return;
    }

    if (directive.type === "external_relay") {
      // Defensive/unreachable: the API never returns external_relay from the
      // queue-resolution endpoint -- relay playback is started via the relay
      // commands (RelayController). If one ever arrives, treat it like silence
      // with a short retry instead of mounting it from here.
      this.logger.warn({ directive }, "unexpected external_relay playback directive from the queue endpoint; treating as silence");
      this.hardCutToSilence(outgoingSource);
      this.scheduleAdvance(FETCH_FAILURE_RETRY_MS, "auto");
      return;
    }

    if (outgoingSource && outgoingDirective && isSongDirective(outgoingDirective) && isSongDirective(directive)) {
      this.beginTrackCrossfade(outgoingSource, outgoingDirective, directive, previousTrackId, reason);
      return;
    }

    // Hard cut: either side isn't a song (jingle/ad primary item, or nothing
    // was playing before -- boot/after silence/after a relay), or the
    // previous track already finished naturally with nothing queued behind it.
    outgoingSource?.destroy?.();
    const startOffsetMs = isSongDirective(directive) ? directive.mixInPointMs : 0;
    const source = new QueueSource(directive, this.logger, startOffsetMs);
    this.mixer.setPrimarySource(source, "track");
    const mountedAt = new Date();
    this.monitor.setTrack(directive, mountedAt, { startOffsetMs, fadeInMs: 0, outgoing: null });
    this.activateTrack(source, directive, previousTrackId, reason, mountedAt);
  }

  /**
   * The live mic reaches the mix later than it was spoken (one MediaRecorder chunk + the playout hold), so a song
   * started the moment the presenter clicks would play over their last words. A presenter's own song change (skip,
   * manual start) -- whether they are still ON AIR or have just gone off air and the mic tail is draining -- therefore
   * waits until the mic audio captured up to the click has played, bounded by MAX_MIC_TAIL_WAIT_MS. Natural song
   * ends, mix-out triggers and scheduled advances never wait: talking over an intro is normal radio, and a schedule
   * is not the presenter's cue. The music duck needs no special handling: it follows the mic's delivery, so it
   * releases (1 s) when the drained mic is unmounted, while the new song fades in.
   */
  private async waitForMicTail(reason: AdvanceReason): Promise<void> {
    const lagMs = this.micPlayout?.micPlayoutLagMs() ?? 0;
    if (!(lagMs > 0)) return;
    const waitMs = Math.min(MAX_MIC_TAIL_WAIT_MS, Math.ceil(lagMs + MIC_TAIL_MARGIN_MS));
    this.logger.info(
      { reason, micLagMs: Math.round(lagMs), waitMs },
      "song change waits for the live mic's words up to the click to go on air",
    );
    await this.sleep(waitMs);
  }

  /** What's actually audible on the primary slot right now, detached from the
   * bookkeeping: an in-flight blend (whose destroy() cascades into both
   * sides) or else the plain active source. The caller destroys or re-wraps it. */
  private takeOutgoingSource(): Source | null {
    // If a transition is already blending, its own blend becomes the
    // "outgoing" side instead of being torn down -- a second skip mid-fade
    // keeps fading out of whatever's actually audible right now rather than
    // cutting it off hard. destroy() on the eventual replacement transition
    // cascades into this one, so nothing leaks the ffmpeg processes underneath.
    if (this.pendingTransition) {
      clearTimeout(this.pendingTransition.completeTimer);
      const { transitionSource } = this.pendingTransition;
      this.pendingTransition = null;
      return transitionSource;
    }
    return this.activeSource;
  }

  private beginTrackCrossfade(
    outgoingSource: Source,
    outgoingDirective: SongDirective,
    incomingDirective: SongDirective,
    previousTrackId: string | null,
    reason: AdvanceReason,
  ): void {
    const incomingSource = new QueueSource(incomingDirective, this.logger, incomingDirective.mixInPointMs);
    const transitionSource = new TransitionSource(
      outgoingSource,
      incomingSource,
      new EqualPowerFadeOutEnvelope(outgoingDirective.mixOutDurationMs),
      new EqualPowerFadeInEnvelope(incomingDirective.mixInDurationMs),
    );
    this.mixer.setPrimarySource(transitionSource, "track");
    const mountedAt = new Date();
    // Only the newest outgoing is reported: on a second skip mid-fade, the still-fading blend is faded out
    // as a whole under the previous incoming song's mix-out, so that song is the one the panel fades out.
    const fadingOut = this.monitor.currentTrack;
    this.monitor.setTrack(incomingDirective, mountedAt, {
      startOffsetMs: incomingDirective.mixInPointMs,
      fadeInMs: incomingDirective.mixInDurationMs,
      outgoing: fadingOut
        ? { track: fadingOut, fadeStartedAt: mountedAt.toISOString(), fadeOutMs: outgoingDirective.mixOutDurationMs }
        : null,
    });

    const transitionDurationMs = Math.max(outgoingDirective.mixOutDurationMs, incomingDirective.mixInDurationMs);
    const completeTimer = setTimeout(
      () => this.completeCrossfade(transitionSource, incomingSource),
      transitionDurationMs,
    );
    this.pendingTransition = { transitionSource, outgoingToDestroy: outgoingSource, completeTimer };

    // The incoming song is "now playing" from the moment it starts fading
    // in, same as any other mount -- no separate "crossfading" status.
    this.activateTrack(incomingSource, incomingDirective, previousTrackId, reason, mountedAt);
  }

  /** Fires once a crossfade's transition window elapses: swap the mixer
   * straight onto the plain incoming source and release the outgoing chain. */
  private completeCrossfade(transitionSource: TransitionSource, incomingSource: QueueSource): void {
    // Already superseded by a later beginCrossfade (which clears
    // pendingTransition and this timer) -- guard in case both still fire in
    // the same tick.
    if (this.pendingTransition?.transitionSource !== transitionSource) return;

    const { outgoingToDestroy } = this.pendingTransition;
    this.pendingTransition = null;
    this.mixer.setPrimarySource(incomingSource, "track");
    outgoingToDestroy.destroy?.();
    this.monitor.clearOutgoing();
  }

  /** Marks `source`/`directive` as the active track, publishes now-playing,
   * and schedules whatever comes next -- a song's proactive crossfade
   * trigger, or the old fixed safety-margin advance for everything else. */
  private activateTrack(
    source: QueueSource,
    directive: TrackDirectiveDTO,
    previousTrackId: string | null,
    reason: AdvanceReason,
    /** When `source` was mounted on the mixer -- now-playing's startedAt, the same instant the monitor reports. */
    mountedAt: Date,
  ): void {
    this.activeSource = source;
    this.activeDirective = directive;
    source.once("audio", () => {
      this.consecutiveDecodeFailures = 0;
      this.immediateFailureSkipUsed = false;
    });
    const isPodcast = directive.mediaKind === "PODCAST";
    source.once("ended", (failed: boolean) => {
      if (this.activeSource !== source) return;
      if (!failed) {
        if (isPodcast && source.stalled) {
          this.reportPodcastProblem(`podcast episode "${directive.title}" stalled and was cut`);
        }
        void this.beginCrossfade("auto", source);
        return;
      }
      if (isPodcast) {
        this.reportPodcastProblem(`podcast episode "${directive.title}" could not be streamed`);
        // It never aired: let the api drop the claim's history row, or skip-if-already-played rules
        // would treat the episode as played forever (best-effort, never blocks the advance).
        if (directive.scheduledItemId) void this.apiClient.reportPlaybackFailed(directive.scheduledItemId);
        if (this.consecutiveDecodeFailures === 0 && !this.immediateFailureSkipUsed) {
          this.immediateFailureSkipUsed = true;
          this.logger.warn(
            { mediaId: directive.mediaId, url: directive.url, stalled: source.stalled },
            "podcast episode could not be streamed -- advancing to the next item immediately",
          );
          void this.beginCrossfade("auto", source);
          return;
        }
      }
      // Decode never worked (storage down, 403/404 URL, corrupt file). Advancing
      // straight away would claim -- and record as played -- the whole queue in
      // seconds, so back off exponentially instead (through the same backstop
      // timer, so a skip still overrides it).
      this.consecutiveDecodeFailures++;
      const backoffMs = Math.min(
        FETCH_FAILURE_RETRY_MS * 2 ** (this.consecutiveDecodeFailures - 1),
        MAX_DECODE_FAILURE_BACKOFF_MS,
      );
      this.logger.warn(
        { mediaId: directive.mediaId, consecutiveFailures: this.consecutiveDecodeFailures, backoffMs },
        "queue item failed to decode -- backing off before the next advance",
      );
      this.scheduleAdvance(backoffMs, "auto");
    });

    // Songs start at mixInPointMs and hand over at mixOutPointMs, so that's their
    // real time on air -- consumers compute "ends at" as startedAt + durationMs
    // (dashboard countdown, the api's ASAP external-stream dueSoon check).
    const onAirMs = isSongDirective(directive) ? directive.mixOutPointMs - directive.mixInPointMs : 0;
    const ts = mountedAt.toISOString();
    this.publishStatus({
      ts,
      trackId: directive.mediaId,
      isLive: true,
      type: directive.mediaKind === "JINGLE" ? "jingle" : "track",
      title: directive.title,
      artist: directive.artist,
      album: null,
      coverArtUrl: directive.coverArtUrl,
      startedAt: ts,
      // PODCAST: the feed's claim or an estimate, never the real end (EOF) -- so now-playing always flags
      // it durationEstimated: the dashboard shows "≈" and switches to elapsed time past it, and the api's
      // ASAP external streams wait for the item to change instead of cutting the episode.
      durationMs: onAirMs > 0 ? onAirMs : directive.durationMs,
      durationEstimated: isPodcast || (directive.durationEstimated ?? false),
      isPodcast,
      mode: this.mode,
    });
    this.statusPublisher.publishQueueAdvanced({
      ts,
      previousTrackId,
      currentTrackId: directive.mediaId,
      reason: reason === "mixout" ? "auto" : reason,
    });

    if (isSongDirective(directive)) {
      // Proactively re-enters beginCrossfade well before this song's natural
      // end, so the next song has time to fade in underneath it. A plain
      // setTimeout, not dependent on ffmpeg emitting anything -- this
      // replaces the old fixed SAFETY_MARGIN_MS timer for songs entirely,
      // since it's already immune to the hung-decode case that timer guarded
      // against. If what comes next can't crossfade, runAdvance lets the song
      // play out instead of cutting its tail.
      this.scheduleAdvance(Math.max(0, directive.mixOutPointMs - directive.mixInPointMs), "mixout");
    } else {
      // Non-song primary items (jingle/ad/voice track/podcast) are driven by
      // their own "ended" event above (a podcast never crossfades -- it ends
      // at its natural EOF), with this timer only as a hung-decode backstop.
      // A podcast's duration is only the feed's claim (or an estimate), so its
      // backstop is far more generous -- QueueSource's stall watchdog is what
      // actually catches a hung remote stream.
      this.scheduleAdvance(
        isPodcast ? podcastBackstopMs(directive) : directive.durationMs + SAFETY_MARGIN_MS,
        "auto",
      );
    }
  }

  /** Surfaces a podcast streaming problem on radio.encoder.status.error. Never throws into the advance path. */
  private reportPodcastProblem(message: string): void {
    try {
      this.statusPublisher.publishError("queue", message, "warning", true);
    } catch (err) {
      this.logger.warn({ err, message }, "failed to publish podcast error status");
    }
  }

  private hardCutToSilence(outgoingSource: Source | null): void {
    outgoingSource?.destroy?.();
    this.activeSource = null;
    this.activeDirective = null;
    this.mixer.setPrimarySource(new SilenceSource(), "none");
    this.monitor.setSilence();

    this.publishStatus({
      ts: new Date().toISOString(),
      trackId: null,
      isLive: false,
      type: "silence",
      title: null,
      artist: null,
      album: null,
      coverArtUrl: null,
      startedAt: null,
      durationMs: null,
      mode: this.mode,
    });
  }

  private publishStatus(status: NowPlayingStatus): void {
    this.lastNowPlaying = status;
    this.statusPublisher.publishNowPlaying(status);
  }

  private teardownActivePlayback(): void {
    this.clearAdvanceTimer();
    if (this.pendingTransition) {
      clearTimeout(this.pendingTransition.completeTimer);
      this.pendingTransition.transitionSource.destroy();
      this.pendingTransition = null;
    }
    if (this.activeSource) {
      this.activeSource.removeAllListeners("ended");
      this.activeSource.destroy();
      this.activeSource = null;
    }
    this.activeDirective = null;
  }

  private scheduleAdvance(delayMs: number, reason: "auto" | "mixout"): void {
    this.clearAdvanceTimer();
    const expectedActive = this.activeSource;
    this.advanceTimer = setTimeout(() => void this.beginCrossfade(reason, expectedActive), delayMs);
  }

  private clearAdvanceTimer(): void {
    if (this.advanceTimer) {
      clearTimeout(this.advanceTimer);
      this.advanceTimer = null;
    }
  }
}
