/**
 * Canonical NATS subject namespace. Three namespaces, each with a single
 * publisher role enforced at the NATS auth layer (see infra/docker/nats/nats-server.conf):
 *
 *  - radio.encoder.cmd.*    published by: api        | subscribed by: encoder
 *  - radio.encoder.status.* published by: encoder     | subscribed by: api, control-panel (read-only)
 *  - radio.control.*        published by: api        | subscribed by: control-panel (read-only)
 *
 * The browser (control-panel) NATS-ws credential is subscribe-only across the
 * board — all commands go browser -> authenticated HTTP -> api -> NATS.
 */
export const NATS_SUBJECTS = {
  cmd: {
    advance: "radio.encoder.cmd.advance",
    setMode: "radio.encoder.cmd.setMode",
    jinglePlay: "radio.encoder.cmd.jingle.play",
    jingleStop: "radio.encoder.cmd.jingle.stop",
    liveStart: "radio.encoder.cmd.live.start",
    liveStop: "radio.encoder.cmd.live.stop",
    liveMusicVolume: "radio.encoder.cmd.live.musicVolume",
    relayStart: "radio.encoder.cmd.relay.start",
    relayStop: "radio.encoder.cmd.relay.stop",
    relayCancel: "radio.encoder.cmd.relay.cancel",
    // Re-read the saved stream settings and swap the output pipeline ("Apply and Restart", v0.6.0).
    outputReload: "radio.encoder.cmd.output.reload",
  },
  encoderStatus: {
    heartbeat: "radio.encoder.status.heartbeat",
    nowPlaying: "radio.encoder.status.nowPlaying",
    queueAdvanced: "radio.encoder.status.queueAdvanced",
    jingleStarted: "radio.encoder.status.jingle.started",
    jingleEnded: "radio.encoder.status.jingle.ended",
    liveState: "radio.encoder.status.live.state",
    // Who is talking (per-session flag, ~2 Hz, on change only); see LiveLevelsStatusSchema.
    liveLevels: "radio.encoder.status.live.levels",
    relayStarted: "radio.encoder.status.relay.started",
    relayEnded: "radio.encoder.status.relay.ended",
    error: "radio.encoder.status.error",
    commandAck: "radio.encoder.status.commandAck",
    // Full mix state for the control panel's Realtime monitor (nats/monitor.ts); also re-sent on every heartbeat.
    monitor: "radio.encoder.status.monitor",
  },
  control: {
    mode: "radio.control.mode",
    queueUpdated: "radio.control.queueUpdated",
    alert: "radio.control.alert",
    // Full presence snapshot (who is logged in to the panel, who can control the broadcast, Mic ready);
    // published by the api on every change. See dto/presence.ts.
    presence: "radio.control.presence",
    // Live listener count {listeners, at, source} of the active output (HLS or Icecast), published by the api every
    // 10 s. See dto/listeners.ts.
    listeners: "radio.control.listeners",
  },
} as const;

/** Subscribe-all wildcards, handy for the api's single encoder-status subscriber and the browser client. */
export const NATS_WILDCARDS = {
  cmd: "radio.encoder.cmd.>",
  encoderStatus: "radio.encoder.status.>",
  control: "radio.control.>",
} as const;
