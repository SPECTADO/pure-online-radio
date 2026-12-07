import { useQuery } from "@tanstack/react-query";
import type { PodcastDTO } from "@spectado/shared-types";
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

/** "45:12", or "≈ 30:00" when the duration is only an estimate (no itunes:duration in the feed). */
export function formatEpisodeDuration(durationMs: number, estimated: boolean): string {
  return `${estimated ? "≈ " : ""}${formatDuration(durationMs)}`;
}
