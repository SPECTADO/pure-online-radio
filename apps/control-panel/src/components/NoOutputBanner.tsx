import { Link } from "react-router-dom";
import { useCan } from "../lib/permissions";
import { useNoOutputRunning } from "../lib/useEncoderStatus";

/**
 * A persistent warning on every panel page while the encoder runs no output (v0.7.0, brief section 5): the programme
 * keeps playing but nothing reaches listeners. Shown from the encoder's own heartbeat, so it appears for every user
 * within seconds and disappears as soon as an output runs. It links to Stream Settings for those who may change it.
 */
export function NoOutputBanner() {
  const noOutput = useNoOutputRunning();
  const canChange = useCan("settings.stream");
  if (!noOutput) return null;
  return (
    <div
      role="alert"
      data-testid="no-output-banner"
      className="flex items-center justify-between gap-4 border-b border-amber-300 bg-amber-100 px-6 py-2 text-sm text-amber-900"
    >
      <span>
        <strong>The station is not broadcasting.</strong> No output (HLS or Icecast) is running, so listeners hear
        nothing. The queue and schedule keep running.
      </span>
      {canChange && (
        <Link to="/settings/stream" className="shrink-0 font-medium underline hover:text-amber-950">
          Open Stream Settings
        </Link>
      )}
    </div>
  );
}
