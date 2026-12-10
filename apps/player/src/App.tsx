import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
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
import {
  NOT_BROADCASTING_MESSAGE,
  QUALITY_STORAGE_KEY,
  fetchPublicStream,
  isNotBroadcasting,
  parseStoredQuality,
  pickStreamSource,
  streamRefetchInterval,
} from "./lib/stream";

/** Consecutive failed now-playing polls before we show the connection banner. */
const FAILURE_THRESHOLD = 3;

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
  // Since when the stream being played fails (AudioElement's onStreamFailingChange); null while it does not.
  const [streamFailingSince, setStreamFailingSince] = useState<number | null>(null);
  // Only while the listener wants sound: a paused player has nothing to recover.
  const recovering = playing && streamFailingSince !== null;
  const recoveringRef = useRef(recovering);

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
    // rather than crash the page. Past the browser's HTTP cache while the stream fails: a cached answer would still
    // name the output that was just switched off.
    queryFn: () => fetchPublicStream(recoveringRef.current),
    // Every 30 s, every 10 s while no output runs (the station recovers by itself, no reload needed), and every few
    // seconds while the stream being played fails (its output may be gone while the other one runs).
    refetchInterval: (query) =>
      streamRefetchInterval(query.state.data, recovering && streamFailingSince !== null ? Date.now() - streamFailingSince : null),
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: true,
  });
  // A failed poll keeps the last answer (react-query keeps data on error); only a first load that failed outright
  // (an api older than 0.6) falls back to HLS.
  const source = pickStreamSource(streamQuery.data, quality, streamQuery.isError);
  const notBroadcasting = isNotBroadcasting(streamQuery.data);
  const icecast = streamQuery.data?.preferred === "ICECAST" ? (streamQuery.data.icecast ?? null) : null;

  // The stream just started failing: re-read where to listen right away, not at the next poll. If its output was
  // switched off and the other one runs, the new answer swaps the engine (AudioElement).
  useEffect(() => {
    recoveringRef.current = recovering;
    if (recovering) void streamQuery.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recovering]);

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
        void nowPlayingQuery.refetch();
        void streamQuery.refetch();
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
        // The listener's wish to play is kept while nothing is broadcast: sound starts by itself when an output returns.
        playing={playing && source !== null}
        muted={muted}
        volume={volume}
        onError={setStreamError}
        onPlayingChange={setPlaying}
        onStreamFailingChange={(failing) =>
          setStreamFailingSince((since) => (failing ? (since ?? Date.now()) : null))
        }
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
          {notBroadcasting && (
            <div
              role="status"
              className="rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-center text-sm text-slate-300"
            >
              {NOT_BROADCASTING_MESSAGE}
              <span className="mt-0.5 block text-xs text-slate-500">We keep checking and will play as soon as it is back.</span>
            </div>
          )}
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
