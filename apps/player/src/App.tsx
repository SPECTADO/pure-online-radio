import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  PublicStreamSchema,
  type IcecastQuality,
  type NowPlayingDTO,
  type StationSettingsDTO,
} from "@spectado/shared-types";
import { apiClient, apiUrl } from "./lib/apiClient";
import { AlbumArt } from "./components/AlbumArt";
import { TrackInfo } from "./components/TrackInfo";
import { PlayerControls } from "./components/PlayerControls";
import { AudioElement } from "./components/AudioElement";
import { ConnectionErrorBanner } from "./components/ConnectionErrorBanner";
import { StationHeader } from "./components/StationHeader";
import { StationFooter } from "./components/StationFooter";
import { VOLUME_STORAGE_KEY, parseStoredVolume } from "./lib/volume";
import { QUALITY_STORAGE_KEY, parseStoredQuality, pickStreamSource } from "./lib/stream";

/** Consecutive failed now-playing polls before we show the connection banner. */
const FAILURE_THRESHOLD = 3;
/** How often the player re-reads the station's output, so an operator's HLS <-> Icecast switch reaches it. */
const STREAM_INFO_REFETCH_MS = 30_000;

function loadStoredVolume(): number {
  return parseStoredVolume(typeof window !== "undefined" ? localStorage.getItem(VOLUME_STORAGE_KEY) : null);
}

function loadStoredQuality(): IcecastQuality {
  return parseStoredQuality(typeof window !== "undefined" ? localStorage.getItem(QUALITY_STORAGE_KEY) : null);
}

export function App() {
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(loadStoredVolume);
  const [quality, setQuality] = useState(loadStoredQuality);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [consecutiveFailures, setConsecutiveFailures] = useState(0);

  const nowPlayingQuery = useQuery({
    queryKey: ["public", "now-playing"],
    queryFn: () => apiClient.get<NowPlayingDTO>("/public/now-playing"),
    refetchInterval: 5000,
    refetchIntervalInBackground: false,
  });

  const stationQuery = useQuery({
    queryKey: ["public", "station"],
    queryFn: () => apiClient.get<StationSettingsDTO>("/public/station"),
  });

  // The output listeners should open (HLS or an Icecast mount). Polled, and re-read when the tab comes back, so an
  // operator's output switch reaches an open player without a reload; AudioElement swaps the engine while playing.
  const streamQuery = useQuery({
    queryKey: ["public", "stream"],
    // Parsed, not cast: the engine is built from this answer, and one this player does not understand (another
    // version of the api during an upgrade) must count as a failed poll -- last answer kept, or the HLS fallback --
    // rather than crash the page.
    queryFn: async () => PublicStreamSchema.parse(await apiClient.get<unknown>("/public/stream")),
    refetchInterval: STREAM_INFO_REFETCH_MS,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: true,
  });
  // A failed poll keeps the last answer (react-query keeps data on error); only a first load that failed outright
  // (an api older than 0.6) falls back to HLS.
  const source = pickStreamSource(streamQuery.data, quality, streamQuery.isError);
  const icecast = streamQuery.data?.mode === "ICECAST" ? streamQuery.data.icecast : null;

  useEffect(() => {
    localStorage.setItem(VOLUME_STORAGE_KEY, String(volume));
  }, [volume]);

  useEffect(() => {
    localStorage.setItem(QUALITY_STORAGE_KEY, quality);
  }, [quality]);

  useEffect(() => {
    if (nowPlayingQuery.isSuccess) {
      setConsecutiveFailures(0);
    } else if (nowPlayingQuery.isError) {
      setConsecutiveFailures((c) => c + 1);
    }
    // dataUpdatedAt/errorUpdatedAt change on every fetch cycle (even when the
    // resulting isSuccess/isError value is unchanged from last time), which is
    // what lets us count *consecutive* failures across repeated polls.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nowPlayingQuery.dataUpdatedAt, nowPlayingQuery.errorUpdatedAt]);

  // Resume-from-background should feel instant rather than waiting for the
  // next 5s tick.
  useEffect(() => {
    function handleVisibilityChange() {
      if (document.visibilityState === "visible") {
        nowPlayingQuery.refetch();
        streamQuery.refetch();
      }
    }
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="flex min-h-screen w-full flex-col bg-slate-950">
      <AudioElement
        source={source}
        playing={playing}
        muted={muted}
        volume={volume}
        onError={setStreamError}
        onPlayingChange={setPlaying}
      />

      <StationHeader station={stationQuery.data} />

      <main className="flex flex-1 flex-col items-center justify-center gap-6 px-4 py-8 sm:gap-8 sm:px-6 sm:py-12">
        <AlbumArt
          coverArtUrl={nowPlayingQuery.data?.coverArtUrl ? apiUrl(nowPlayingQuery.data.coverArtUrl) : null}
          alt={nowPlayingQuery.data?.title ?? "Album art"}
        />

        <TrackInfo nowPlaying={nowPlayingQuery.data} />

        <PlayerControls
          playing={playing}
          muted={muted}
          volume={volume}
          // Icecast only: HLS players pick their variant themselves.
          qualities={
            icecast
              ? {
                  value: quality,
                  lowKbps: icecast.low.bitrateKbps,
                  highKbps: icecast.high.bitrateKbps,
                  onChange: setQuality,
                }
              : null
          }
          onTogglePlay={() => setPlaying((p) => !p)}
          onToggleMute={() => {
            // "Unmute" at volume 0 would otherwise change nothing audible.
            if (volume === 0) {
              setVolume(1);
              setMuted(false);
            } else {
              setMuted((m) => !m);
            }
          }}
          onVolumeChange={(v) => {
            setVolume(v);
            // Moving the slider up from a muted state is an explicit "I want to hear it".
            if (v > 0) setMuted(false);
          }}
        />

        <div className="flex w-full max-w-xs flex-col gap-2">
          <ConnectionErrorBanner visible={consecutiveFailures >= FAILURE_THRESHOLD} />
          {streamError && (
            <div className="rounded-lg border border-red-900/50 bg-red-950/50 px-4 py-2 text-center text-sm text-red-300">
              {streamError}
            </div>
          )}
        </div>
      </main>

      <StationFooter links={stationQuery.data?.links ?? []} />
    </div>
  );
}
