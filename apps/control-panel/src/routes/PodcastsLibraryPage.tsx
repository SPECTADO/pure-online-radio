import { type FormEvent, useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { CreatePodcastRequestDTO, PodcastDTO, UpdatePodcastRequestDTO } from "@spectado/shared-types";
import { apiClient, apiUrl, ApiError } from "../lib/apiClient";
import { showToast } from "../lib/toastStore";
import { useAudioPreviewStore } from "../lib/audioPreviewStore";
import { useAddToQueue } from "../lib/useAddToQueue";
import { rowActionButton, rowActionButtonDanger } from "../lib/buttonStyles";
import { formatDate, formatRelativeTime } from "../lib/format";
import { PODCASTS_KEY, usePodcasts } from "../lib/podcasts";
import { ComingSoon } from "../components/ComingSoon";
import { Modal } from "../components/Modal";
import { PodcastEpisodeList } from "../components/PodcastEpisodeList";
import { gateProps, useCan } from "../lib/permissions";

const inputClass =
  "rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500";
const smallSelectClass =
  "rounded-md border border-slate-300 px-2 py-1 text-xs focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500";

const REFRESH_INTERVALS_MIN = [15, 30, 60, 180, 360, 1440];

function formatInterval(minutes: number): string {
  if (minutes < 60) return `every ${minutes} min`;
  if (minutes === 1440) return "daily";
  return `every ${minutes / 60} h`;
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback;
}

export function PodcastsLibraryPage() {
  const canSubscribe = useCan("library.podcasts.subscribe");
  const queryClient = useQueryClient();
  const stopPreview = useAudioPreviewStore((s) => s.stop);
  const query = usePodcasts();
  const [feedUrl, setFeedUrl] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PodcastDTO | null>(null);

  useEffect(() => stopPreview, [stopPreview]);

  const addMutation = useMutation({
    mutationFn: (body: CreatePodcastRequestDTO) => apiClient.post<PodcastDTO>("/podcasts", body),
    onSuccess: (podcast) => {
      void queryClient.invalidateQueries({ queryKey: PODCASTS_KEY });
      showToast(
        "success",
        `Added "${podcast.title}" (${podcast.episodeCount} episode${podcast.episodeCount === 1 ? "" : "s"})`,
      );
      setFeedUrl("");
    },
    onError: (err) => showToast("error", `Couldn't add the podcast: ${errorMessage(err, "request failed")}`),
  });

  const deleteMutation = useMutation({
    mutationFn: (podcast: PodcastDTO) => apiClient.delete(`/podcasts/${podcast.id}`),
    onSuccess: (_data, podcast) => {
      void queryClient.invalidateQueries({ queryKey: PODCASTS_KEY });
      showToast("success", `Deleted "${podcast.title}"`);
      setPendingDelete(null);
    },
    onError: (err, podcast) => {
      showToast("error", `Couldn't delete "${podcast.title}": ${errorMessage(err, "Delete failed")}`);
    },
  });

  function handleAdd(e: FormEvent) {
    e.preventDefault();
    const url = feedUrl.trim();
    if (!url) return;
    addMutation.mutate({ feedUrl: url });
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold text-slate-900">Podcasts</h1>
      </div>

      {/* Subscribing is the whole form: hidden without library.podcasts.subscribe. */}
      {canSubscribe && (
        <form onSubmit={handleAdd} className="flex flex-wrap items-center gap-2">
          <input
            type="url"
            value={feedUrl}
            onChange={(e) => setFeedUrl(e.target.value)}
            placeholder="Podcast RSS feed URL (https://…)"
            className={`${inputClass} min-w-[16rem] flex-1`}
            disabled={addMutation.isPending}
            required
          />
          <button
            type="submit"
            disabled={addMutation.isPending || feedUrl.trim() === ""}
            className="flex items-center gap-2 rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {addMutation.isPending && (
              <span
                aria-hidden="true"
                className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white"
              />
            )}
            {addMutation.isPending ? "Fetching feed…" : "Add podcast"}
          </button>
        </form>
      )}

      {query.isLoading && <p className="text-sm text-slate-500">Loading…</p>}

      {query.isError && (
        <div className="rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">
          Couldn't load podcasts: {(query.error as Error).message}
        </div>
      )}

      {query.data && query.data.length === 0 && (
        <ComingSoon
          title="No podcasts yet"
          detail="Add a podcast's RSS feed URL above. Episodes stream straight from the publisher when they air."
        />
      )}

      {query.data && query.data.length > 0 && (
        <ul className="flex flex-col gap-3">
          {query.data.map((podcast) => (
            <PodcastCard
              key={podcast.id}
              podcast={podcast}
              expanded={expandedId === podcast.id}
              onToggleExpand={() => setExpandedId((cur) => (cur === podcast.id ? null : podcast.id))}
              onDelete={() => setPendingDelete(podcast)}
            />
          ))}
        </ul>
      )}

      {pendingDelete && (
        <Modal title="Delete podcast" onClose={() => setPendingDelete(null)}>
          <p className="text-sm text-slate-600">
            Delete "{pendingDelete.title}"? It stops refreshing and can no longer be queued. Play history is kept, and
            adding the same feed URL again restores it.
          </p>
          {deleteMutation.isError && (
            <p className="mt-2 text-sm text-red-600">{errorMessage(deleteMutation.error, "Delete failed")}</p>
          )}
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setPendingDelete(null)}
              className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => deleteMutation.mutate(pendingDelete)}
              disabled={deleteMutation.isPending}
              className="rounded-md bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-60"
            >
              {deleteMutation.isPending ? "Deleting…" : "Delete"}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function PodcastCard({
  podcast,
  expanded,
  onToggleExpand,
  onDelete,
}: {
  podcast: PodcastDTO;
  expanded: boolean;
  onToggleExpand: () => void;
  onDelete: () => void;
}) {
  const queryClient = useQueryClient();
  const addToQueue = useAddToQueue();
  const canManageQueue = useCan("queue.manage");
  const canEdit = useCan("library.podcasts.edit");
  const canDelete = useCan("library.podcasts.delete");

  const patchMutation = useMutation({
    mutationFn: (body: UpdatePodcastRequestDTO) => apiClient.patch<PodcastDTO>(`/podcasts/${podcast.id}`, body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: PODCASTS_KEY }),
    onError: (err) => showToast("error", `Couldn't update "${podcast.title}": ${errorMessage(err, "request failed")}`),
  });

  const refreshMutation = useMutation({
    mutationFn: () => apiClient.post<PodcastDTO>(`/podcasts/${podcast.id}/refresh`),
    onSuccess: (fresh) => {
      void queryClient.invalidateQueries({ queryKey: PODCASTS_KEY });
      void queryClient.invalidateQueries({ queryKey: ["podcasts", podcast.id, "episodes"] });
      if (fresh.lastFetchError) showToast("error", `Refreshing "${fresh.title}" failed: ${fresh.lastFetchError}`);
      else showToast("success", `Refreshed "${fresh.title}" (${fresh.episodeCount} episodes)`);
    },
    onError: (err) => showToast("error", `Couldn't refresh "${podcast.title}": ${errorMessage(err, "request failed")}`),
  });

  const hasQueueableEpisodes = podcast.isActive && podcast.episodeCount > 0;

  function queueLatest(playNext: boolean) {
    addToQueue.mutate({
      mediaKind: "PODCAST",
      mediaId: podcast.id,
      podcastSelection: "LATEST",
      title: podcast.latestEpisode?.title ?? `${podcast.title} (latest)`,
      playNext,
    });
  }

  return (
    <li
      className={`rounded-lg border border-slate-200 bg-white ${podcast.isActive ? "" : "bg-slate-50/60"}`}
    >
      <div className="flex flex-wrap items-start gap-4 p-4">
        <div
          className={`flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-md bg-slate-100 ${
            podcast.isActive ? "" : "opacity-50"
          }`}
        >
          {podcast.imageUrl ? (
            <img src={apiUrl(podcast.imageUrl)} alt="" className="h-full w-full object-cover" />
          ) : (
            <span className="text-2xl text-slate-400">&#127897;</span>
          )}
        </div>

        <div className={`min-w-0 flex-1 ${podcast.isActive ? "" : "opacity-60"}`}>
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-base font-medium text-slate-900">{podcast.title}</span>
            {!podcast.isActive && (
              <span className="rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-500">inactive</span>
            )}
            {podcast.lastFetchError && (
              <span
                className="rounded bg-red-600 px-2 py-0.5 text-xs font-semibold text-white"
                title={podcast.lastFetchError}
              >
                fetch error
              </span>
            )}
          </div>
          <div className="truncate text-sm text-slate-500">
            {podcast.author ?? "—"} · {podcast.episodeCount} episode{podcast.episodeCount === 1 ? "" : "s"}
          </div>
          {podcast.latestEpisode && (
            <div className="truncate text-xs text-slate-500" title={podcast.latestEpisode.title}>
              Latest: <span className="text-slate-700">{podcast.latestEpisode.title}</span> ·{" "}
              {formatDate(podcast.latestEpisode.publishedAt)}
            </div>
          )}
          <div className="text-xs text-slate-400">
            Last fetched {formatRelativeTime(podcast.lastFetchedAt)}
          </div>
        </div>

        <div className="flex flex-col items-end gap-2">
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-1.5 text-xs text-slate-600">
              <input
                type="checkbox"
                checked={podcast.isActive}
                {...gateProps(canEdit, "library.podcasts.edit", { disabled: patchMutation.isPending })}
                onChange={(e) => patchMutation.mutate({ isActive: e.target.checked })}
              />
              Active
            </label>
            <select
              value={podcast.refreshIntervalMinutes}
              {...gateProps(canEdit, "library.podcasts.edit", { disabled: patchMutation.isPending })}
              onChange={(e) => patchMutation.mutate({ refreshIntervalMinutes: Number(e.target.value) })}
              className={smallSelectClass}
              aria-label="Refresh interval"
            >
              {/* Keep a non-standard stored value selectable instead of silently showing another one. */}
              {!REFRESH_INTERVALS_MIN.includes(podcast.refreshIntervalMinutes) && (
                <option value={podcast.refreshIntervalMinutes}>
                  {formatInterval(podcast.refreshIntervalMinutes)}
                </option>
              )}
              {REFRESH_INTERVALS_MIN.map((minutes) => (
                <option key={minutes} value={minutes}>
                  Refresh {formatInterval(minutes)}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              {...gateProps(canEdit, "library.podcasts.edit", { disabled: refreshMutation.isPending })}
              onClick={() => refreshMutation.mutate()}
              className={rowActionButton}
            >
              {refreshMutation.isPending ? "Refreshing…" : "Refresh"}
            </button>
            <button
              type="button"
              {...gateProps(canManageQueue, "queue.manage", { disabled: !hasQueueableEpisodes || addToQueue.isPending })}
              onClick={() => queueLatest(false)}
              className={rowActionButton}
            >
              Queue latest
            </button>
            <button
              type="button"
              {...gateProps(canManageQueue, "queue.manage", { disabled: !hasQueueableEpisodes || addToQueue.isPending })}
              onClick={() => queueLatest(true)}
              className={rowActionButton}
            >
              Play latest next
            </button>
            <button
              type="button"
              {...gateProps(canDelete, "library.podcasts.delete")}
              onClick={onDelete}
              className={rowActionButtonDanger}
            >
              Delete
            </button>
          </div>
        </div>
      </div>

      <div className="border-t border-slate-100 px-4 py-2">
        <button
          type="button"
          onClick={onToggleExpand}
          aria-expanded={expanded}
          className="text-xs font-medium text-slate-500 hover:text-slate-700"
        >
          {expanded ? "▾" : "▸"} Episodes
        </button>
        {expanded && (
          <div className="mt-2">
            <PodcastEpisodeList
              podcastId={podcast.id}
              mode="queue"
              queueDisabledReason={podcast.isActive ? undefined : "This podcast is inactive. Activate it to queue episodes."}
            />
          </div>
        )}
      </div>
    </li>
  );
}
