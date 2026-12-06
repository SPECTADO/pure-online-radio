/** Whether this browser lets a page pick the output device of a media element (`HTMLMediaElement.setSinkId`). */
export function canSelectOutputDevice(): boolean {
  return (
    typeof HTMLMediaElement !== "undefined" &&
    typeof (HTMLMediaElement.prototype as { setSinkId?: unknown }).setSinkId === "function"
  );
}

