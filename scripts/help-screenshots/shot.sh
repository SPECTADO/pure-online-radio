#!/bin/bash
# Usage: shot.sh <out.png> <url or "-" to keep the page> [js to run before capture] [wait seconds] [crop: x,y,w,h in CSS px]
# Captures the viewport of the front Safari window (which shot-setup made 1440x900).
set -euo pipefail
OUT="$1"; URL="$2"; JS="${3:-}"; WAIT="${4:-3}"; CROP="${5:-}"
if [ "$URL" != "-" ]; then
  osascript -e "tell application \"Safari\" to set URL of current tab of front window to \"$URL\""
  sleep "$WAIT"
fi
if [ -n "$JS" ]; then
  osascript -e "tell application \"Safari\" to do JavaScript \"$JS\" in current tab of front window" >/dev/null
  sleep "$WAIT"
fi
# Hide the mouse-hover state: move focus away is not possible; just capture.
GEOM=$(osascript -e 'tell application "Safari" to do JavaScript "[window.screenX, window.screenY + window.outerHeight - window.innerHeight, window.innerWidth, window.innerHeight].join(\",\")" in current tab of front window')
if [ "$CROP" = "dialog" ]; then
  CROP=$(osascript -e 'tell application "Safari" to do JavaScript "(function(){var r=document.querySelector(\"[role=dialog]\").getBoundingClientRect();var m=24;return [Math.max(0,Math.round(r.left-m)),Math.max(0,Math.round(r.top-m)),Math.round(r.width+2*m),Math.min(innerHeight,Math.round(r.height+2*m))].join(\",\")})()" in current tab of front window')
fi
if [ -n "$CROP" ]; then
  IFS=, read -r X Y W H <<<"$GEOM"; IFS=, read -r cx cy cw ch <<<"$CROP"
  GEOM="$((X+cx)),$((Y+cy)),$cw,$ch"
fi
screencapture -x -o -R "$GEOM" "$OUT"
echo "$OUT $(sips -g pixelWidth -g pixelHeight "$OUT" | awk '/pixel/{printf $2" "}')"
