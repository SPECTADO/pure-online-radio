import type { PodcastEpisodeSelection } from "@spectado/shared-types";

const SHORT_SELECTION_LABELS: Record<PodcastEpisodeSelection, string> = {
  LATEST: "Latest",
  SECOND_LATEST: "Latest − 1",
  RANDOM: "Random",
};

/** Small orange chip for podcast-specific row details ("skip played", how a dynamic item picks its episode). */
export function PodcastChip({ label, title }: { label: string; title?: string }) {
  return (
    <span
      title={title}
      className="shrink-0 rounded bg-orange-50 px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap text-orange-700"
    >
      {label}
    </span>
  );
}

/** Queue/Up Next marker for a dynamic podcast item: the shown episode is only the plan, the API re-resolves it
 * when the item starts. */
export function PodcastSelectionChip({ selection }: { selection: PodcastEpisodeSelection }) {
  return (
    <PodcastChip
      label={`${SHORT_SELECTION_LABELS[selection]} · resolved at play time`}
      title="The episode is picked again when this item starts, so a newer episode published meanwhile wins."
    />
  );
}
