import type { NowPlayingDTO } from "@spectado/shared-types";

interface TrackInfoProps {
  nowPlaying: NowPlayingDTO | undefined;
}

export function TrackInfo({ nowPlaying }: TrackInfoProps) {
  if (!nowPlaying || !nowPlaying.isLive) {
    return (
      <div className="text-center">
        <p className="text-lg font-medium text-slate-300">Off air</p>
        <p className="text-sm text-slate-500">Back shortly &mdash; thanks for listening.</p>
      </div>
    );
  }

  const title = nowPlaying.title ?? "Live broadcast";
  const subtitle = `${nowPlaying.artist ?? ""}${nowPlaying.album ? ` · ${nowPlaying.album}` : ""}`;

  // The wrapper needs a bounded width: inside <main>'s `items-center` flex column a child is only as wide as its
  // content, so without it `truncate` never kicks in and a long title (podcast episodes) widens the whole page into a
  // horizontal scroll. Long titles wrap to at most two lines; the full text is in the tooltip.
  return (
    <div className="w-full max-w-md min-w-0 text-center">
      <p className="line-clamp-2 break-words text-xl font-semibold text-white" title={title}>
        {title}
      </p>
      <p className="truncate text-sm text-slate-400" title={subtitle || undefined}>
        {subtitle || "\u00a0"}
      </p>
    </div>
  );
}
