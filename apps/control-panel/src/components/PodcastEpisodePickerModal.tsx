import { useState } from "react";
import type { PodcastDTO, PodcastEpisodeDTO } from "@spectado/shared-types";
import { usePodcasts } from "../lib/podcasts";
import { Modal } from "./Modal";
import { PodcastEpisodeList } from "./PodcastEpisodeList";

const selectClass =
  "w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500";

/**
 * Modal episode browser. With `podcastId` it shows that podcast's episodes; without one it starts with a select of
 * the active podcasts. `queue` mode (Quick Add) queues episodes straight from the list; `pick` mode (schedule item
 * picker) calls `onPick` with the episode and its podcast and closes.
 */
export function PodcastEpisodePickerModal({
  podcastId: fixedPodcastId,
  mode,
  onPick,
  onClose,
}: {
  podcastId?: string;
  mode: "queue" | "pick";
  onPick?: (episode: PodcastEpisodeDTO, podcast: PodcastDTO) => void;
  onClose: () => void;
}) {
  const podcastsQuery = usePodcasts();
  const podcasts = podcastsQuery.data ?? [];
  const activePodcasts = podcasts.filter((p) => p.isActive);
  const [selectedId, setSelectedId] = useState<string>(fixedPodcastId ?? "");
  const podcastId = fixedPodcastId ?? (selectedId || activePodcasts[0]?.id || "");
  const podcast = podcasts.find((p) => p.id === podcastId);

  return (
    <Modal title={podcast ? `Episodes · ${podcast.title}` : "Pick a podcast episode"} onClose={onClose} wide>
      <div className="flex flex-col gap-3">
        {!fixedPodcastId && (
          <select value={podcastId} onChange={(e) => setSelectedId(e.target.value)} className={selectClass}>
            {activePodcasts.length === 0 && <option value="">No active podcasts</option>}
            {activePodcasts.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
        )}
        {podcastsQuery.isLoading && <p className="text-sm text-slate-500">Loading…</p>}
        {podcastId && (
          <PodcastEpisodeList
            podcastId={podcastId}
            mode={mode}
            onPick={(episode) => {
              if (!podcast) return;
              onPick?.(episode, podcast);
              onClose();
            }}
          />
        )}
      </div>
    </Modal>
  );
}
