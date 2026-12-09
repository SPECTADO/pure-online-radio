import { prisma, type Podcast, type Prisma } from "@spectado/database";
import { logger } from "../../logger.js";
import {
  FetchTimeoutError,
  FetchTooLargeError,
  TooManyRedirectsError,
  UnsafeUrlError,
  readBodyCapped,
  safeFetch,
} from "../../lib/safeFetch.js";
import { sniffImageType } from "../../lib/safeMedia.js";
import { deleteObject, extensionFor, podcastImageKey, uploadObject } from "../../lib/storage.js";
import {
  DEFAULT_REFRESH_INTERVAL_MINUTES,
  FEED_FETCH_TIMEOUT_MS,
  FEED_MAX_BYTES,
  IMAGE_FETCH_TIMEOUT_MS,
  IMAGE_MAX_BYTES,
  MAX_EPISODES_PER_FEED,
  MAX_UNAVAILABLE_EPISODES_KEPT,
} from "./constants.js";
import { FeedParseError, parsePodcastFeed, type ParsedEpisode, type ParsedFeed } from "./feedParser.js";

/** Its message is user-facing: stored in Podcast.lastFetchError and returned as the 422 body of POST /podcasts. */
export class FeedFetchError extends Error {}

/** Whole-download deadline (headers are separately bounded by FEED_FETCH_TIMEOUT_MS). */
const FEED_DOWNLOAD_DEADLINE_MS = 60_000;
const MAX_FETCH_ERROR_LENGTH = 500;
const NO_EPISODES_ERROR = "feed has no audio episodes";

const LEGACY_CHARSETS = new Set(["iso-8859-1", "latin1", "windows-1250", "windows-1252", "cp1250", "cp1252"]);

/** UTF-8 unless the Content-Type charset or the XML declaration names one of the legacy 8-bit charsets
 * Czech/Western publishers still use. */
export function decodeFeedBody(body: Buffer, contentType: string | null): string {
  const declared =
    /charset=["']?([\w-]+)/i.exec(contentType ?? "")?.[1] ??
    /^\s*<\?xml[^>]*encoding=["']([\w-]+)["']/i.exec(body.subarray(0, 200).toString("latin1"))?.[1];
  const charset = declared?.toLowerCase();
  if (charset && LEGACY_CHARSETS.has(charset)) {
    const label = charset === "latin1" ? "iso-8859-1" : charset.replace(/^cp/, "windows-");
    return new TextDecoder(label).decode(body);
  }
  return new TextDecoder("utf-8").decode(body);
}

function describeFetchFailure(err: unknown): string {
  if (err instanceof FeedFetchError || err instanceof FeedParseError) return err.message;
  if (err instanceof UnsafeUrlError) {
    return /private|internal/.test(err.message)
      ? "feed URL points to a private/internal address"
      : `feed URL rejected: ${err.message}`;
  }
  if (err instanceof FetchTimeoutError) return `feed did not respond within ${FEED_FETCH_TIMEOUT_MS / 1000} s`;
  if (err instanceof FetchTooLargeError) return `feed is larger than ${FEED_MAX_BYTES / 1024 / 1024} MB`;
  if (err instanceof TooManyRedirectsError) return "feed redirected too many times";
  if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
    return `feed download took longer than ${FEED_DOWNLOAD_DEADLINE_MS / 1000} s`;
  }
  const cause = (err as { cause?: { code?: string; message?: string } })?.cause;
  return `could not fetch feed: ${cause?.code ?? cause?.message ?? (err as Error)?.message ?? String(err)}`;
}

/** Fetch + parse without touching the DB. Conditional GET when etag/lastModified are given ->
 * `{ notModified: true }` on 304. Every failure is a FeedFetchError with a user-facing message. */
export async function fetchFeed(
  feedUrl: string,
  cache?: { etag: string | null; lastModified: string | null },
): Promise<
  { notModified: true } | { notModified: false; feed: ParsedFeed; etag: string | null; lastModified: string | null }
> {
  try {
    const headers: Record<string, string> = {
      Accept: "application/rss+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5",
    };
    if (cache?.etag) headers["If-None-Match"] = cache.etag;
    if (cache?.lastModified) headers["If-Modified-Since"] = cache.lastModified;

    const { response } = await safeFetch(feedUrl, {
      headers,
      timeoutMs: FEED_FETCH_TIMEOUT_MS,
      signal: AbortSignal.timeout(FEED_DOWNLOAD_DEADLINE_MS),
    });
    if (response.status === 304) {
      await response.body?.cancel().catch(() => undefined);
      return { notModified: true };
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new FeedFetchError(`feed returned HTTP ${response.status}`);
    }

    const body = await readBodyCapped(response, FEED_MAX_BYTES);
    const feed = parsePodcastFeed(decodeFeedBody(body, response.headers.get("content-type")));
    return {
      notModified: false,
      feed,
      etag: response.headers.get("etag"),
      lastModified: response.headers.get("last-modified"),
    };
  } catch (err) {
    throw new FeedFetchError(describeFetchFailure(err).slice(0, MAX_FETCH_ERROR_LENGTH));
  }
}

export interface PreparedEpisode extends Omit<ParsedEpisode, "publishedAt"> {
  publishedAt: Date;
}

/**
 * Resolves every episode's publishedAt and keeps the newest MAX_EPISODES_PER_FEED (newest first).
 * A missing/invalid pubDate keeps the stored value for a known guid; a new guid without one gets
 * `now - feedIndex` ms, which keeps the feed's own (newest-first) order stable and treats undated
 * episodes as the newest -- the publisher just put them at the top. Ties are broken by feed order
 * (see below), so the result is strictly newest-first by publishedAt.
 */
export function prepareEpisodes(
  episodes: ParsedEpisode[],
  existingPublishedAt: ReadonlyMap<string, Date>,
  now: Date,
): PreparedEpisode[] {
  const resolved = episodes.map((episode, feedIndex) => ({
    ...episode,
    publishedAt: episode.publishedAt ?? existingPublishedAt.get(episode.guid) ?? new Date(now.getTime() - feedIndex),
  }));
  // Array.prototype.sort is stable, so equal dates keep feed order.
  resolved.sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime());
  // Make the order total: episodes sharing a publishedAt (date-only pubDates -- a morning and an evening
  // edition on the same day) are nudged 1 ms apart in feed order, so the stored dates alone rank them
  // the way the feed does. The id/createdAt tie-break can't: one createMany gives every row the same
  // createdAt and ascending cuids, i.e. the feed's newest gets the SMALLEST id. Deterministic, so an
  // unchanged feed re-derives the same dates on every refresh (no update churn).
  for (let i = 1; i < resolved.length; i++) {
    const previous = resolved[i - 1]!.publishedAt.getTime();
    if (resolved[i]!.publishedAt.getTime() >= previous) resolved[i]!.publishedAt = new Date(previous - 1);
  }
  return resolved.slice(0, MAX_EPISODES_PER_FEED);
}

/** Diff-based episode sync for one podcast (inside the caller's transaction): creates new guids,
 * updates changed ones (and revives ones that came back), marks every guid no longer in the feed
 * (or past the MAX_EPISODES_PER_FEED cut) unavailable. `parsed` must contain >= 1 episode. */
async function syncEpisodes(tx: Prisma.TransactionClient, podcastId: string, parsed: ParsedEpisode[], now: Date) {
  // Only the rows this feed still lists -- never every row the podcast ever had (that set only grows).
  const existing = await tx.podcastEpisode.findMany({
    where: { podcastId, guid: { in: parsed.map((episode) => episode.guid) } },
  });
  const byGuid = new Map(existing.map((row) => [row.guid, row]));
  const prepared = prepareEpisodes(parsed, new Map(existing.map((row) => [row.guid, row.publishedAt])), now);

  const creates: Prisma.PodcastEpisodeCreateManyInput[] = [];
  let updated = 0;
  for (const episode of prepared) {
    const data = {
      title: episode.title,
      description: episode.description,
      publishedAt: episode.publishedAt,
      enclosureUrl: episode.enclosureUrl,
      mimeType: episode.mimeType,
      enclosureLength: episode.enclosureLength,
      durationMs: episode.durationMs,
      durationEstimated: episode.durationEstimated,
    };
    const row = byGuid.get(episode.guid);
    if (!row) {
      creates.push({ podcastId, guid: episode.guid, ...data, isAvailable: true });
      continue;
    }
    const changed =
      !row.isAvailable ||
      row.title !== data.title ||
      row.description !== data.description ||
      row.publishedAt.getTime() !== data.publishedAt.getTime() ||
      row.enclosureUrl !== data.enclosureUrl ||
      row.mimeType !== data.mimeType ||
      row.enclosureLength !== data.enclosureLength ||
      row.durationMs !== data.durationMs ||
      row.durationEstimated !== data.durationEstimated;
    if (changed) {
      await tx.podcastEpisode.update({ where: { id: row.id }, data: { ...data, isAvailable: true } });
      updated++;
    }
  }
  if (creates.length) await tx.podcastEpisode.createMany({ data: creates, skipDuplicates: true });

  const keptGuids = prepared.map((episode) => episode.guid);
  const { count: removed } = await tx.podcastEpisode.updateMany({
    where: { podcastId, isAvailable: true, guid: { notIn: keptGuids } },
    data: { isAvailable: false },
  });

  // Bound the rows a feed can accumulate: keep the newest MAX_UNAVAILABLE_EPISODES_KEPT episodes that have
  // left the feed (still queueable by hand), delete older ones nothing references (no history, queue row
  // or schedule rule item -- those keep their episode forever).
  const prunable = await tx.podcastEpisode.findMany({
    where: {
      podcastId,
      isAvailable: false,
      scheduledItems: { none: {} },
      scheduleRuleItems: { none: {} },
      playbackHistory: { none: {} },
    },
    orderBy: [{ publishedAt: "desc" }, { id: "desc" }],
    skip: MAX_UNAVAILABLE_EPISODES_KEPT,
    select: { id: true },
  });
  if (prunable.length) {
    await tx.podcastEpisode.deleteMany({ where: { id: { in: prunable.map((row) => row.id) } } });
  }
  return { created: creates.length, updated, removed, pruned: prunable.length };
}

function feedFields(feed: ParsedFeed) {
  return {
    title: feed.title,
    description: feed.description,
    author: feed.author,
    siteUrl: feed.siteUrl,
    imageUrl: feed.imageUrl,
  };
}

/**
 * Copies the feed's cover image into Garage (served publicly by /public/podcasts/:id/image, so listeners'
 * browsers never contact the publisher). Runs when the image URL changed or no copy exists yet; a feed
 * that dropped its image drops the copy. Best-effort: failures are logged, never thrown.
 */
export async function syncPodcastImage(
  podcast: Pick<Podcast, "id" | "imageKey">,
  previousImageUrl: string | null,
  imageUrl: string | null,
): Promise<void> {
  try {
    if (!imageUrl) {
      if (podcast.imageKey) {
        await prisma.podcast.update({ where: { id: podcast.id }, data: { imageKey: null, imageMimeType: null } });
        await deleteObject(podcast.imageKey).catch(() => undefined);
      }
      return;
    }
    if (podcast.imageKey && previousImageUrl === imageUrl) return;

    const { response } = await safeFetch(imageUrl, {
      timeoutMs: IMAGE_FETCH_TIMEOUT_MS,
      headers: { Accept: "image/*" },
      signal: AbortSignal.timeout(IMAGE_FETCH_TIMEOUT_MS * 3),
    });
    const mimeType = (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (!response.ok || !mimeType.startsWith("image/")) {
      await response.body?.cancel().catch(() => undefined);
      logger.warn({ podcastId: podcast.id, status: response.status, mimeType }, "podcast image is not an image -- skipped");
      return;
    }
    const body = await readBodyCapped(response, IMAGE_MAX_BYTES);
    // The publisher's Content-Type is a claim (image/svg+xml would run script when opened on the station's
    // origin): the copy is kept only when its bytes are a raster image, under the detected type (lib/safeMedia.ts).
    const imageType = sniffImageType(body);
    if (!imageType) {
      logger.warn({ podcastId: podcast.id, mimeType }, "podcast image is not a JPEG, PNG, WebP or GIF -- skipped");
      return;
    }
    const key = podcastImageKey(podcast.id, extensionFor("", imageType));
    await uploadObject(key, body, imageType);
    await prisma.podcast.update({ where: { id: podcast.id }, data: { imageKey: key, imageMimeType: imageType } });
    if (podcast.imageKey && podcast.imageKey !== key) await deleteObject(podcast.imageKey).catch(() => undefined);
  } catch (err) {
    logger.warn({ err, podcastId: podcast.id }, "failed to copy podcast cover image");
  }
}

/**
 * POST /podcasts: fetches + parses the feed first (nothing is written when that fails), then creates
 * the Podcast with all its episodes in one transaction -- or revives a soft-deleted row with the same
 * feed URL (same id, so its history stays attached). Throws FeedFetchError ("feed has no audio
 * episodes" for a valid feed without playable items). The cover image is copied afterwards, best-effort.
 */
export async function createPodcastFromFeed(
  feedUrl: string,
  opts: { createdById: string; refreshIntervalMinutes?: number; now?: Date },
): Promise<Podcast> {
  const now = opts.now ?? new Date();
  const fetched = await fetchFeed(feedUrl);
  if (fetched.notModified) throw new FeedFetchError("feed returned HTTP 304 without a cached copy");
  const { feed } = fetched;
  if (feed.episodes.length === 0) throw new FeedFetchError(NO_EPISODES_ERROR);

  const fetchState = {
    lastFetchAttemptAt: now,
    lastFetchedAt: now,
    lastFetchError: null,
    httpEtag: fetched.etag,
    httpLastModified: fetched.lastModified,
  };

  // The route already answered 409 for a live row with this URL, so an existing row here is soft-deleted.
  const deleted = await prisma.podcast.findUnique({ where: { feedUrl } });
  const previousImageUrl = deleted?.imageUrl ?? null;

  const podcast = await prisma.$transaction(
    async (tx) => {
      const row = deleted
        ? await tx.podcast.update({
            where: { id: deleted.id },
            data: {
              ...feedFields(feed),
              ...fetchState,
              isActive: true,
              deletedAt: null,
              refreshIntervalMinutes: opts.refreshIntervalMinutes ?? deleted.refreshIntervalMinutes,
            },
          })
        : await tx.podcast.create({
            data: {
              feedUrl,
              ...feedFields(feed),
              ...fetchState,
              refreshIntervalMinutes: opts.refreshIntervalMinutes ?? DEFAULT_REFRESH_INTERVAL_MINUTES,
              createdById: opts.createdById,
            },
          });
      await syncEpisodes(tx, row.id, feed.episodes, now);
      return row;
    },
    { timeout: 30_000 },
  );

  await syncPodcastImage(podcast, previousImageUrl, feed.imageUrl);
  return (await prisma.podcast.findUnique({ where: { id: podcast.id } })) ?? podcast;
}

const inFlightRefreshes = new Map<string, Promise<void>>();

/**
 * Refreshes one podcast (scheduler tick + POST /podcasts/:id/refresh). Never throws for fetch/parse
 * problems: they land in lastFetchError (existing episodes are kept untouched), and lastFetchAttemptAt
 * always advances so a broken feed is retried on its normal interval, not every tick. Concurrent calls
 * for the same podcast share one in-flight refresh.
 */
export function refreshPodcast(podcastId: string, now = new Date()): Promise<void> {
  const existing = inFlightRefreshes.get(podcastId);
  if (existing) return existing;
  const run = doRefresh(podcastId, now).finally(() => inFlightRefreshes.delete(podcastId));
  inFlightRefreshes.set(podcastId, run);
  return run;
}

async function recordFailure(podcastId: string, now: Date, message: string): Promise<void> {
  await prisma.podcast.update({
    where: { id: podcastId },
    data: { lastFetchAttemptAt: now, lastFetchError: message.slice(0, MAX_FETCH_ERROR_LENGTH) },
  });
}

async function doRefresh(podcastId: string, now: Date): Promise<void> {
  const podcast = await prisma.podcast.findUnique({ where: { id: podcastId } });
  if (!podcast) return;

  let fetched: Awaited<ReturnType<typeof fetchFeed>>;
  try {
    // Only trust the conditional-GET validators while we actually have episodes to keep.
    const hasEpisodes = (await prisma.podcastEpisode.count({ where: { podcastId } })) > 0;
    fetched = await fetchFeed(
      podcast.feedUrl,
      hasEpisodes ? { etag: podcast.httpEtag, lastModified: podcast.httpLastModified } : undefined,
    );
  } catch (err) {
    const message = err instanceof FeedFetchError ? err.message : `refresh failed: ${(err as Error).message}`;
    logger.warn({ podcastId, error: message }, "podcast refresh failed");
    await recordFailure(podcastId, now, message);
    return;
  }

  if (fetched.notModified) {
    await prisma.podcast.update({
      where: { id: podcastId },
      data: { lastFetchAttemptAt: now, lastFetchedAt: now, lastFetchError: null },
    });
    logger.debug({ podcastId }, "podcast feed not modified");
    return;
  }

  const { feed } = fetched;
  if (feed.episodes.length === 0) {
    logger.warn({ podcastId }, "podcast feed has no audio episodes -- keeping the existing ones");
    await recordFailure(podcastId, now, NO_EPISODES_ERROR);
    return;
  }

  try {
    const stats = await prisma.$transaction(
      async (tx) => {
        const result = await syncEpisodes(tx, podcastId, feed.episodes, now);
        await tx.podcast.update({
          where: { id: podcastId },
          data: {
            ...feedFields(feed),
            lastFetchAttemptAt: now,
            lastFetchedAt: now,
            lastFetchError: null,
            httpEtag: fetched.etag,
            httpLastModified: fetched.lastModified,
          },
        });
        return result;
      },
      { timeout: 30_000 },
    );
    logger.info({ podcastId, ...stats }, "podcast refreshed");
  } catch (err) {
    logger.error({ err, podcastId }, "failed to store refreshed podcast episodes");
    await recordFailure(podcastId, now, `refresh failed: ${(err as Error).message}`);
    return;
  }

  await syncPodcastImage(podcast, podcast.imageUrl, feed.imageUrl);
}
