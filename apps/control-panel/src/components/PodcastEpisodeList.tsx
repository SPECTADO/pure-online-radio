import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { PodcastEpisodeDTO, PodcastEpisodePageDTO } from "@spectado/shared-types";
import { apiClient } from "../lib/apiClient";
import { formatDate } from "../lib/format";
import { rowActionButton } from "../lib/buttonStyles";
import { formatEpisodeDuration, podcastEpisodeAudioPath, useQueuedEpisodeIds } from "../lib/podcasts";
import { useAddToQueue } from "../lib/useAddToQueue";
import { PreviewButton } from "./PreviewButton";
import { gateProps, useCan } from "../lib/permissions";

const PAGE_SIZE = 25;
const SEARCH_DEBOUNCE_MS = 300;

/**
 * Paged, searchable episode list of one podcast (newest first). By default only episodes still in the feed; the
 * "Show episodes no longer in the feed" toggle adds the rest (still playable as a fixed episode -- requirement:
 * any episode can be queued by hand). `queue` mode adds a fixed episode to the queue ("Add to queue" / "Play
 * next"), disabled with `queueDisabledReason` (e.g. an inactive podcast, which the api refuses); `pick` mode hands
 * the episode to `onPick` (schedule rules).
 */
export function PodcastEpisodeList({
  podcastId,
  mode,
  onPick,
  queueDisabledReason,
}: {
  podcastId: string;
  mode: "queue" | "pick";
  onPick?: (episode: PodcastEpisodeDTO) => void;
  queueDisabledReason?: string;
}) {
  const addToQueue = useAddToQueue();
  const canQueue = useCan("queue.manage");
  const queuedEpisodeIds = useQueuedEpisodeIds();
  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [includeUnavailable, setIncludeUnavailable] = useState(false);

  useEffect(() => {
    const id = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [searchInput]);

  // A different podcast (picker modal's podcast select) starts over on page 1.
  useEffect(() => {
    setPage(1);
  }, [podcastId]);

  const query = useQuery({
    queryKey: ["podcasts", podcastId, "episodes", { page, search, includeUnavailable }],
    queryFn: () => {
      const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
      if (search) params.set("search", search);
      if (includeUnavailable) params.set("includeUnavailable", "true");
      return apiClient.get<PodcastEpisodePageDTO>(`/podcasts/${encodeURIComponent(podcastId)}/episodes?${params}`);
    },
    placeholderData: keepPreviousData,
  });

  const data = query.data;
  const pageCount = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="flex flex-col gap-2">
      <input
        type="text"
        value={searchInput}
        onChange={(e) => setSearchInput(e.target.value)}
        // The picker modal can sit inside another modal's <form> (schedule rule): Enter must not submit it.
        onKeyDown={(e) => {
          if (e.key === "Enter") e.preventDefault();
        }}
        placeholder="Search episodes by title…"
        className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
      />
      <label className="flex items-center gap-2 text-xs text-slate-600">
        <input
          type="checkbox"
          checked={includeUnavailable}
          onChange={(e) => {
            setIncludeUnavailable(e.target.checked);
            setPage(1);
          }}
        />
        Show episodes no longer in the feed
      </label>
      {mode === "queue" && queueDisabledReason && <p className="text-xs text-slate-500">{queueDisabledReason}</p>}

      {query.isLoading && <p className="text-sm text-slate-500">Loading episodes…</p>}
      {query.isError && (
        <p className="text-sm text-red-600">Couldn't load episodes: {(query.error as Error).message}</p>
      )}

      {data && data.items.length === 0 && (
        <p className="text-sm text-slate-500">{search ? "No matching episodes." : "No episodes available."}</p>
      )}

      {data && data.items.length > 0 && (
        <ul className="divide-y divide-slate-100 overflow-hidden rounded-md border border-slate-200 bg-white">
          {data.items.map((episode) => (
            <li key={episode.id} className="flex items-center gap-3 px-3 py-2">
              <PreviewButton id={episode.id} path={podcastEpisodeAudioPath(episode.id)} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium text-slate-900" title={episode.title}>
                  {episode.title}
                </div>
                <div className="flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
                  <span>{formatDate(episode.publishedAt)}</span>
                  <span>·</span>
                  <span className="tabular-nums">
                    {formatEpisodeDuration(episode.durationMs, true)}
                  </span>
                  {!episode.isAvailable && (
                    <span
                      className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800"
                      title="No longer listed in the feed. It can still be queued by hand; rotation rules (latest / random) skip it."
                    >
                      not in feed
                    </span>
                  )}
                  {queuedEpisodeIds.has(episode.id) && (
                    <span
                      className="rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-medium text-blue-800"
                      title="This episode is already waiting in the queue."
                    >
                      In queue
                    </span>
                  )}
                  {episode.lastPlayedAt && (
                    <span
                      className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600"
                      title={`Played ${episode.playCount}×`}
                    >
                      played {formatDate(episode.lastPlayedAt)}
                    </span>
                  )}
                </div>
              </div>
              <div className="flex shrink-0 gap-2">
                {mode === "queue" ? (
                  <>
                    <button
                      type="button"
                      {...gateProps(canQueue, "queue.manage", {
                        disabled: addToQueue.isPending || queueDisabledReason !== undefined,
                        title: queueDisabledReason,
                      })}
                      onClick={() =>
                        addToQueue.mutate({
                          mediaKind: "PODCAST",
                          mediaId: podcastId,
                          podcastEpisodeId: episode.id,
                          title: episode.title,
                        })
                      }
                      className={rowActionButton}
                    >
                      Add to queue
                    </button>
                    <button
                      type="button"
                      {...gateProps(canQueue, "queue.manage", {
                        disabled: addToQueue.isPending || queueDisabledReason !== undefined,
                        title: queueDisabledReason,
                      })}
                      onClick={() =>
                        addToQueue.mutate({
                          mediaKind: "PODCAST",
                          mediaId: podcastId,
                          podcastEpisodeId: episode.id,
                          title: episode.title,
                          playNext: true,
                        })
                      }
                      className={rowActionButton}
                    >
                      Play next
                    </button>
                  </>
                ) : (
                  <button type="button" onClick={() => onPick?.(episode)} className={rowActionButton}>
                    Select
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {data && data.total > data.pageSize && (
        <div className="flex items-center justify-between text-xs text-slate-500">
          <span>
            Page {data.page} of {pageCount} · {data.total} episodes
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={page <= 1 || query.isFetching}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className={rowActionButton}
            >
              ‹ Prev
            </button>
            <button
              type="button"
              disabled={page >= pageCount || query.isFetching}
              onClick={() => setPage((p) => p + 1)}
              className={rowActionButton}
            >
              Next ›
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
