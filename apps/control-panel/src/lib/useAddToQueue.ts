import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { MediaKind, PodcastEpisodeSelection } from "@spectado/shared-types";
import { apiClient, ApiError } from "./apiClient";
import { showToast } from "./toastStore";

export interface AddToQueueParams {
  mediaKind: MediaKind;
  /** For PODCAST: the podcast id, plus exactly one of podcastEpisodeId / podcastSelection. */
  mediaId: string;
  title: string;
  playNext?: boolean;
  podcastEpisodeId?: string | null;
  podcastSelection?: PodcastEpisodeSelection | null;
  skipIfAlreadyPlayed?: boolean;
}

/** Shared "add to queue" mutation used by the Queue page's search results and
 * every library page's row action -- keeps the invalidate/toast logic in one place. */
export function useAddToQueue() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (params: AddToQueueParams) =>
      apiClient.post("/queue/items", {
        mediaKind: params.mediaKind,
        mediaId: params.mediaId,
        playNext: params.playNext,
        // Omitted when undefined (JSON.stringify drops them), so non-podcast requests are unchanged.
        podcastEpisodeId: params.podcastEpisodeId,
        podcastSelection: params.podcastSelection,
        skipIfAlreadyPlayed: params.skipIfAlreadyPlayed,
      }),
    onSuccess: (_data, params) => {
      void queryClient.invalidateQueries({ queryKey: ["queue"] });
      showToast("success", params.playNext ? `"${params.title}" will play next` : `Added "${params.title}" to the queue`);
    },
    onError: (err, params) => {
      showToast(
        "error",
        `Couldn't add "${params.title}" to the queue: ${err instanceof ApiError ? err.message : "request failed"}`,
      );
    },
  });
}
