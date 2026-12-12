import { Router } from "express";
import { prisma } from "@spectado/database";
import {
  HEARTBEAT_STALE_MS,
  ListenerCountSchema,
  ListenerHistoryQuerySchema,
  ListenerHistorySchema,
  MonitorSnapshotResponseSchema,
  PlayedHistoryQuerySchema,
  PlayedHistorySchema,
  SystemStatusSchema,
  type CategoryLibraryStatsDTO,
  type ComponentStatusDTO,
  type HeartbeatStatus,
  type LibraryStatsDTO,
  type ListenerHistoryDTO,
  type MonitorSnapshotResponseDTO,
  type PlayedHistoryDTO,
  type QueueStatsDTO,
  STREAM_OUTPUT_KEYS,
  type StreamOutputKey,
  type SystemStatusDTO,
} from "@spectado/shared-types";
import { logger } from "../../logger.js";
import { getStorageStats, isStorageHealthy } from "../../lib/storage.js";
import { getNatsUptimeSec, isNatsConnected } from "../../nats/client.js";
import { getRedisUptimeSec, redis } from "../../redis/client.js";
import { currentIcecastPoll } from "../icecast/icecastPoller.js";
import { getLatestHeartbeat } from "./heartbeatCache.js";
import { icecastComponent } from "./icecastComponent.js";
import { getMonitorState } from "./monitorCache.js";
import { currentListeners } from "../listeners/listenerService.js";
import { bucketMinutesFor, buildListenerHistory, historyWindow } from "../listeners/listenerHistory.js";
import { ensureStationSettings } from "../settings/stationSettings.js";
import { getActiveOutputs } from "../settings/activeOutputs.js";
import { allow, authOnly } from "../../middleware/routeAccess.js";

export const statusRoutes = Router();

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : "unknown error";
}

function checkApi(): ComponentStatusDTO {
  return { key: "api", label: "API", health: "ok", uptimeSec: process.uptime(), message: null, currentSegment: null };
}

async function checkDatabase(): Promise<ComponentStatusDTO> {
  try {
    // extract(epoch FROM ...) comes back as Prisma's arbitrary-precision
    // Decimal wrapper, not a plain number -- Number() unwraps it via its
    // valueOf()/toString(), same as any other Prisma Decimal field.
    const rows = await prisma.$queryRaw<
      { uptimeSec: unknown }[]
    >`SELECT extract(epoch FROM now() - pg_postmaster_start_time()) AS "uptimeSec"`;
    const uptimeSec = rows[0]?.uptimeSec != null ? Number(rows[0].uptimeSec) : null;
    return { key: "database", label: "Database (Postgres)", health: "ok", uptimeSec, message: null, currentSegment: null };
  } catch (err) {
    return {
      key: "database",
      label: "Database (Postgres)",
      health: "error",
      uptimeSec: null,
      message: describeError(err),
      currentSegment: null,
    };
  }
}

async function checkRedis(): Promise<ComponentStatusDTO> {
  try {
    await redis.ping();
    return {
      key: "redis",
      label: "Redis",
      health: "ok",
      uptimeSec: await getRedisUptimeSec(),
      message: null,
      currentSegment: null,
    };
  } catch (err) {
    return { key: "redis", label: "Redis", health: "error", uptimeSec: null, message: describeError(err), currentSegment: null };
  }
}

async function checkNats(): Promise<ComponentStatusDTO> {
  const connected = isNatsConnected();
  return {
    key: "nats",
    label: "NATS",
    health: connected ? "ok" : "error",
    uptimeSec: connected ? await getNatsUptimeSec() : null,
    message: connected ? null : "not connected",
    currentSegment: null,
  };
}

async function checkStorage(): Promise<ComponentStatusDTO> {
  const healthy = await isStorageHealthy();
  return {
    key: "storage",
    label: "Object storage (Garage S3)",
    health: healthy ? "ok" : "error",
    uptimeSec: null,
    message: healthy ? null : "bucket unreachable",
    currentSegment: null,
  };
}

function checkEncoder(): ComponentStatusDTO {
  const heartbeat = getLatestHeartbeat();
  if (!heartbeat) {
    return {
      key: "encoder",
      label: "Encoder",
      health: "unknown",
      uptimeSec: null,
      message: "no heartbeat received yet",
      currentSegment: null,
    };
  }

  const ageMs = Date.now() - heartbeat.receivedAt;
  if (ageMs > HEARTBEAT_STALE_MS) {
    return {
      key: "encoder",
      label: "Encoder",
      health: "error",
      uptimeSec: heartbeat.status.uptimeSec,
      message: `no heartbeat for ${Math.round(ageMs / 1000)}s`,
      currentSegment: heartbeat.status.currentSegment,
    };
  }

  const output = encoderOutputHealth(heartbeat.status);
  return {
    key: "encoder",
    label: "Encoder",
    health: output.health,
    uptimeSec: heartbeat.status.uptimeSec,
    message: output.message,
    currentSegment: heartbeat.status.currentSegment,
  };
}

/**
 * The encoder component from a fresh heartbeat, per output (v0.7.0): `degraded` when a running output is unhealthy
 * (with the encoder's reason when it sent one) and also when an output reports an `error` while healthy or not
 * running -- e.g. the refusal of the Icecast output (no ICECAST_SOURCE_PASSWORD): the station may be on air, but not
 * with every output that was saved. The messages of both outputs are joined. With no output running at all it is
 * also `degraded` ("No output enabled: the station is not broadcasting", or "No output is running: …" followed by
 * the reason when an enabled output could not run): a warning, not an outage.
 */
export function encoderOutputHealth(
  status: Pick<HeartbeatStatus, "outputs">,
): { health: "ok" | "degraded"; message: string | null } {
  const messages: string[] = [];
  for (const key of STREAM_OUTPUT_KEYS) {
    const output = status.outputs[key];
    if (output.running && !output.healthy) {
      const base = encoderOutputUnhealthyMessage(key);
      messages.push(output.error ? `${base}: ${output.error}` : base);
    } else if (output.error) {
      messages.push(output.error);
    }
  }
  // No output running is the saved choice, not an outage, but the station is silent: a warning (degraded). When an
  // output reports an error it was enabled and could not run (e.g. Icecast refused), so "enabled" would be wrong.
  if (!STREAM_OUTPUT_KEYS.some((key) => status.outputs[key].running)) {
    messages.unshift(messages.length > 0 ? NO_OUTPUT_RUNNING_MESSAGE : NO_OUTPUT_MESSAGE);
  }
  return messages.length > 0 ? { health: "degraded", message: messages.join("; ") } : { health: "ok", message: null };
}

export const NO_OUTPUT_MESSAGE = "No output enabled: the station is not broadcasting";
/** No output runs although one is enabled: the reason (the output's error) follows it. */
export const NO_OUTPUT_RUNNING_MESSAGE = "No output is running: the station is not broadcasting";

/** What an unhealthy running output is called in the encoder component. */
export function encoderOutputUnhealthyMessage(output: StreamOutputKey): string {
  return output === "icecast" ? "Icecast push unhealthy (no progress, reconnecting)" : "HLS writer unhealthy";
}

/**
 * The api container shares the `edge` docker network with `webserver` (see
 * docker-compose.yml), so these are real reachability checks of the Caddy
 * front door and the static bundles it serves -- not merely inferred from
 * "this request reached the api", since the control panel's dev-HMR server
 * talks to the api directly and can bypass Caddy entirely.
 */
async function checkHttp(key: string, label: string, path: string): Promise<ComponentStatusDTO> {
  try {
    const res = await fetch(`http://webserver${path}`, { signal: AbortSignal.timeout(2000) });
    return {
      key,
      label,
      health: res.ok ? "ok" : "degraded",
      uptimeSec: null,
      message: res.ok ? null : `HTTP ${res.status}`,
      currentSegment: null,
    };
  } catch (err) {
    return { key, label, health: "error", uptimeSec: null, message: describeError(err), currentSegment: null };
  }
}

/** null (not thrown) on failure -- a downed Postgres/object storage must not 500 the
 * whole status page when the "components" section above is there precisely
 * to report that same outage. */
async function safely<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (err) {
    logger.warn({ err }, "[status] stats query failed");
    return null;
  }
}

async function getLibraryStats(): Promise<LibraryStatsDTO> {
  const [songsTotal, songsActive, jinglesTotal, jinglesActive, adsTotal, adsActive, categories] = await Promise.all([
    prisma.song.count(),
    prisma.song.count({ where: { isActive: true } }),
    prisma.jingle.count(),
    prisma.jingle.count({ where: { isActive: true } }),
    prisma.ad.count(),
    prisma.ad.count({ where: { isActive: true } }),
    prisma.category.findMany({
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
        _count: {
          select: {
            songs: { where: { isActive: true } },
            jingles: { where: { isActive: true } },
            ads: { where: { isActive: true } },
          },
        },
      },
    }),
  ]);

  const byCategory: CategoryLibraryStatsDTO[] = categories.map((category) => ({
    categoryId: category.id,
    categoryName: category.name,
    activeSongs: category._count.songs,
    activeJingles: category._count.jingles,
    activeAds: category._count.ads,
  }));

  return {
    songs: { total: songsTotal, active: songsActive },
    jingles: { total: jinglesTotal, active: jinglesActive },
    ads: { total: adsTotal, active: adsActive },
    byCategory,
  };
}

/** Same "queue" definition GET /queue itself uses: due one-off items,
 * clock-wheel-filled items, and manually-queued ones -- not schedule-rule
 * items still waiting for a future fire time (those live under
 * /schedule/upcoming). `manual` is broken out separately since it's the one
 * subset a manager actually chose to queue by hand. */
async function getQueueStats(): Promise<QueueStatsDTO> {
  const now = new Date();
  const [total, manual] = await Promise.all([
    prisma.scheduledItem.count({
      where: {
        status: "PENDING",
        OR: [{ scheduledFor: null }, { clockWheelStepId: { not: null } }, { scheduledFor: { lte: now } }],
      },
    }),
    prisma.scheduledItem.count({ where: { status: "PENDING", scheduledFor: null } }),
  ]);
  return { total, manual };
}

statusRoutes.get("/", allow("system.view"), async (_req, res) => {
  const [components, library, storage, queue] = await Promise.all([
    Promise.all([
      checkApi(),
      checkDatabase(),
      checkRedis(),
      checkNats(),
      checkStorage(),
      checkEncoder(),
      Promise.all([currentIcecastPoll(), getActiveOutputs()]).then(([poll, active]) => icecastComponent(poll, active.icecast !== null)),
      checkHttp("webserver", "Web server (Caddy)", "/env-config.js"),
      checkHttp("control-panel", "Control Panel", "/manage/"),
      checkHttp("player", "Web Player", "/"),
    ]),
    safely(getLibraryStats),
    safely(getStorageStats),
    safely(getQueueStats),
  ]);

  const status: SystemStatusDTO = {
    generatedAt: new Date().toISOString(),
    components,
    library,
    storage,
    queue,
  };
  res.json(SystemStatusSchema.parse(status));
});

/**
 * The control panel's Realtime monitor: the latest cached `status.monitor` plus this api's clock, for an NTP-style
 * clock-offset estimate (api and encoder share a host clock in the supported single-host deployment). `serverTime`
 * is taken after the Redis read so it is as close as possible to the response leaving.
 */
statusRoutes.get("/monitor", authOnly(), async (_req, res) => {
  const cached = await getMonitorState();
  const snapshot: MonitorSnapshotResponseDTO = {
    serverTime: new Date().toISOString(),
    state: cached?.state ?? null,
    receivedAt: cached?.receivedAt ?? null,
  };
  res.setHeader("Cache-Control", "no-store");
  res.json(MonitorSnapshotResponseSchema.parse(snapshot));
});

/**
 * The live listener count, the running outputs summed with the split (README "Listener counting"): HLS = distinct
 * clients that fetched a playlist within the last 60 s (ADR-0020), Icecast = open connections on both mounts
 * (ADR-0030); an output that is off counts 0. Auth-only like the panel's other header widgets; the panel loads it once, then follows `radio.control.listeners`.
 */
statusRoutes.get("/listeners", authOnly(), (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(ListenerCountSchema.parse(currentListeners()));
});

/**
 * The listener charts (System Status: 24 h; Listeners page: 24 h and 30 days): the last `hours` (default 24, clamped
 * to 30 days) of ListenerSample minutes in buckets (bucketMinutesFor) with avg/max, the window's mean and peak, and
 * the live count. `system.view`, like the rest of the System Status data (GET /status).
 */
statusRoutes.get("/listeners/history", allow("system.view"), async (req, res, next) => {
  const parsed = ListenerHistoryQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid query", issues: parsed.error.issues });
    return;
  }
  try {
    const { hours } = parsed.data;
    const now = Date.now();
    const bucketMinutes = bucketMinutesFor(hours);
    const { from, to } = historyWindow(hours, bucketMinutes, now);
    const [{ timeZone }, samples] = await Promise.all([
      ensureStationSettings(),
      prisma.listenerSample.findMany({
        where: { at: { gte: from, lt: to } },
        select: { at: true, listeners: true, peak: true, hlsListeners: true, icecastListeners: true },
      }),
    ]);
    const body: ListenerHistoryDTO = {
      hours,
      bucketMinutes,
      timeZone,
      from: from.toISOString(),
      to: to.toISOString(),
      current: currentListeners(now),
      ...buildListenerHistory(samples, from, to, bucketMinutes),
    };
    res.setHeader("Cache-Control", "no-store");
    res.json(ListenerHistorySchema.parse(body));
  } catch (err) {
    next(err);
  }
});

/**
 * The Listeners page's "played" list: every playback-history entry that started in the last `hours` (default 6,
 * clamped to 24), newest first, with the title and artist as they were when it played. `system.view`, like the
 * listener history next to it.
 */
statusRoutes.get("/played", allow("system.view"), async (req, res, next) => {
  const parsed = PlayedHistoryQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid query", issues: parsed.error.issues });
    return;
  }
  try {
    const { hours } = parsed.data;
    const from = new Date(Date.now() - hours * 3_600_000);
    const [{ timeZone }, entries] = await Promise.all([
      ensureStationSettings(),
      prisma.playbackHistoryEntry.findMany({
        where: { startedAt: { gte: from } },
        orderBy: [{ startedAt: "desc" }, { id: "desc" }],
        select: {
          id: true,
          mediaKind: true,
          source: true,
          titleSnapshot: true,
          artistSnapshot: true,
          startedAt: true,
          endedAt: true,
          durationMs: true,
          listenersAtStart: true,
        },
      }),
    ]);
    const body: PlayedHistoryDTO = {
      hours,
      from: from.toISOString(),
      timeZone,
      items: entries.map((e) => ({
        id: e.id,
        mediaKind: e.mediaKind,
        source: e.source,
        title: e.titleSnapshot,
        artist: e.artistSnapshot,
        startedAt: e.startedAt.toISOString(),
        endedAt: e.endedAt ? e.endedAt.toISOString() : null,
        durationMs: e.durationMs !== null ? Math.max(0, e.durationMs) : null,
        listenersAtStart: e.listenersAtStart,
      })),
    };
    res.setHeader("Cache-Control", "no-store");
    res.json(PlayedHistorySchema.parse(body));
  } catch (err) {
    next(err);
  }
});
