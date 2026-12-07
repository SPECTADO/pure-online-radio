/**
 * The denormalized columns of a PlaybackHistoryEntry written when an item is claimed
 * (claimNextQueueItem in internal.routes.ts). History must stay correct after the Song is edited or
 * deleted, and the v0.5.0 airplay report reads these snapshots first (ADR-0021), so the rights metadata
 * is copied here at play time. Pure, so it is unit-tested without a database.
 */
export interface SnapshotSource {
  song: {
    artist: string;
    album: string | null;
    composer: string | null;
    lyricist: string | null;
    publisher: string | null;
    isrc: string | null;
  } | null;
  podcastEpisode: { podcast: { title: string } } | null;
}

export interface HistorySnapshot {
  titleSnapshot: string;
  artistSnapshot: string | null;
  albumSnapshot: string | null;
  composerSnapshot: string | null;
  lyricistSnapshot: string | null;
  publisherSnapshot: string | null;
  isrcSnapshot: string | null;
  listenersAtStart: number | null;
}

/**
 * Hook point for the listener collector: returns the current HLS listener count, or null when unknown.
 * The collector registers itself via `setListenerCountProvider` once its UDP socket is bound (and resets
 * it on stop); until then -- or when the port can't be bound -- `listenersAtStart` stays null.
 */
export type ListenerCountProvider = () => number | null;

let listenerCountProvider: ListenerCountProvider = () => null;

export function setListenerCountProvider(provider: ListenerCountProvider): void {
  listenerCountProvider = provider;
}

export function currentListenerCount(): number | null {
  return listenerCountProvider();
}

export function historySnapshot(
  item: SnapshotSource,
  mediaTitle: string,
  listenersAtStart: number | null = currentListenerCount(),
): HistorySnapshot {
  const song = item.song;
  return {
    titleSnapshot: mediaTitle,
    artistSnapshot: song?.artist ?? item.podcastEpisode?.podcast.title ?? null,
    albumSnapshot: song?.album ?? null,
    composerSnapshot: song?.composer ?? null,
    lyricistSnapshot: song?.lyricist ?? null,
    publisherSnapshot: song?.publisher ?? null,
    isrcSnapshot: song?.isrc ?? null,
    listenersAtStart,
  };
}
