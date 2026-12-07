import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { PodcastDTO, QueueEntryDTO } from "@spectado/shared-types";
import { apiClient } from "./apiClient";
import { formatDuration } from "./format";

export const PODCASTS_KEY = ["podcasts"];

/** Every (non-deleted) podcast, title-sorted by the API -- shared by the Podcasts page, Quick Add, the clock-wheel
 * step picker and the schedule item picker (same query key, so one fetch serves them all). */
export function usePodcasts() {
  return useQuery({
    queryKey: PODCASTS_KEY,
    queryFn: () => apiClient.get<PodcastDTO[]>("/podcasts"),
  });
}

/** Authenticated, Range-capable API proxy of an episode's enclosure (panel preview; on air the encoder streams the
 * publisher's URL directly). */
export function podcastEpisodeAudioPath(episodeId: string): string {
  return `/podcasts/episodes/${encodeURIComponent(episodeId)}/audio`;
}

/** "45:12", or "≈ 30:00" when the duration is only an estimate. */
export function formatEpisodeDuration(durationMs: number, estimated: boolean): string {
  return `${estimated ? "≈ " : ""}${formatDuration(durationMs)}`;
}

/** Duration of a queue/schedule item: podcast durations are always approximate (the feed's enclosure duration is
 * unreliable and the file plays to its real end), so PODCAST items always get the "≈" -- matching the Dashboard's
 * now-playing -- whatever `durationEstimated` says. */
export function formatItemDuration(item: { mediaKind: string; durationMs: number; durationEstimated?: boolean }): string {
  return formatEpisodeDuration(item.durationMs, item.mediaKind === "PODCAST" || item.durationEstimated === true);
}

/** Ids of the podcast episodes with a PENDING entry in the queue (entry.mediaId is the planned episode id; dynamic
 * LATEST/RANDOM entries are only a plan, so they don't count as "this episode is queued"). */
export function pendingQueuedEpisodeIds(queue: readonly QueueEntryDTO[]): Set<string> {
  const ids = new Set<string>();
  for (const entry of queue) {
    if (entry.mediaKind === "PODCAST" && entry.status === "PENDING" && entry.podcastSelection === null) {
      ids.add(entry.mediaId);
    }
  }
  return ids;
}

/** Same ["queue"] query (and 10 s poll) the Queue page uses, so it is shared/cached with it. */
export function useQueuedEpisodeIds(): Set<string> {
  const query = useQuery({
    queryKey: ["queue"],
    queryFn: () => apiClient.get<QueueEntryDTO[]>("/queue"),
    retry: false,
    refetchInterval: 10_000,
  });
  return useMemo(() => pendingQueuedEpisodeIds(query.data ?? []), [query.data]);
}
