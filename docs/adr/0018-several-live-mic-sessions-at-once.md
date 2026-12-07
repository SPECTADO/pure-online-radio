---
spoor_id: b2d91ef2-4b01-4016-b0e3-6f0ede29114d
adr: 18
title: Several live-mic sessions at once (up to 4, one per user), with a separate live.levels talking subject
status: proposed
date: 2026-12-07
deciders: [Ladislav Soukup (product decisions), Claude (design)]
tags: [v0-4-0, live-mic]
anchors: [apps/encoder/src/controllers/liveMicController.ts, apps/encoder/src/core/mixer.ts, apps/api/src/modules/liveMic/liveMic.routes.ts, apps/api/src/modules/liveMic/liveMicSessionState.ts, packages/shared-types/src/nats/messages.ts, apps/control-panel/src/lib/liveMicStore.ts]
---
# Several live-mic sessions at once (up to 4, one per user), with a separate live.levels talking subject

(Brief `docs/briefs/v0.4.0-multi-user.md` §7 calls this "ADR-0016"; that number was taken by the password-reset
rule, so it is recorded here as ADR-0018.) Supersedes ADR-0002 decision 5 ("a second start is refused unless
takeOver") and the single-session assumption of ADR-0007 and ADR-0011.

## Context

v0.4.0 has several users with per-user permissions (ADR-0014). The owner asked for several presenters on air at
once (brief Q6, amendment 13). The mixer already summed any number of mic sources and ducked the music while any of
them delivered; the websocket server and decoders were already per session. The single-session limit lived only in
the encoder's `LiveMicController.current`, the `live.state` wire shape (`session | null`) and the api's mirror with
its 409/takeOver rule.

## Decision

- **Encoder:** `LiveMicController` holds a `Map<sessionId, Session>`. At most `LIVE_MIC_MAX_SESSIONS = 4` sessions
  that are not `ending` — a **code constant**, not an env var or stream setting. **One session per user:** a
  `live.start` whose `userId` already has a session on air ends that one (`ending "replaced by your new session"`,
  close 4008). At the cap, a start is refused (ack `ok:false`, `LIVE_MIC_START_CAP_REACHED_ERROR`, `live.state`
  published first) unless it names `replaceSessionId`, which is ended `"taken over"`. A new session waits only for
  the tail of the **same user's** previous session (or the one it replaced); other presenters overlap freely.
- **Mixer:** −3 dB on the mic sum while two or more deliver at once (ramped over one frame), unity otherwise; the
  master limiter is unchanged. No per-presenter trim (not needed yet).
- **Contract:** `live.state` / heartbeat `live` / `GET /live-mic/state` carry `sessions[]`. For **one release** the
  deprecated `session` is still sent, and a payload with only `session` is upgraded by the shared schema, so an
  old encoder works with the new api. `takeOver` stays in the command (ignored by the new encoder; the api sends it
  only when everything on air is provably the caller's own, for an old encoder). Talking flags go on their own
  subject `radio.encoder.status.live.levels` (every 500 ms, on change only, −40 dBFS on-air peak with a 1 s hold),
  not into `live.state`, so level churn never touches session state.
- **api:** its own `sessionId → userId` map from issuance (amendment 6), the encoder-reported `userId` as fallback;
  unknown owner = someone else's (fail closed). Own session: `live.broadcast`; anyone else's (stop, replace):
  `live.manageOthers`. `POST /live-mic/stop` stops everyone (manageOthers unless all yours). 409 `capReached` lists
  every session.
- **Panel:** "stop mine" vs "stop this session" instead of `stopAny`; per-presenter rows with Stop / Replace; a
  talking dot and pulsing presence chip; the headphone confirmation extended to "Stream monitor while any session is
  on air".

## Consequences

- Turn-taking radio, not conversation: each voice is ~0.9 s late (ADR-0011) and presenters hear each other only
  through the HLS stream. Headphones are mandatory (a stream on speakers re-airs everyone); one room = one session
  (two open mics in a room give slapback/comb filtering). Both are documented in README.
- CPU/bandwidth stay bounded by the cap: one small ffmpeg Opus decoder and ~96 kbit/s per presenter.
- The legacy `session` field and the `takeOver` compatibility path must be removed in 0.5.0.
- The api's issuance map is in memory: after an api restart, ownership falls back to the encoder-reported userId.

## Alternatives rejected

- **WebRTC SFU** for real co-hosting (~150-300 ms): a second transport, L/XL, conflicts with ADR-0007.
- **In-band mix-minus return** over the mic websocket: M-L, still ~1.1-1.3 s one way; not worth it for conversation.
- **A server-side "standby" session for Mic ready:** constant uplink and a rework of ADR-0013.
- **Cap as env var / stream setting:** rejected by the owner (amendment 13).
- **Talking/levels inside `live.state`:** would republish session state at 2 Hz (amendment 13).
- **No compatibility shim (lockstep upgrade):** replaced by the one-release `session`/`sessions` acceptance
  (amendment 13).
