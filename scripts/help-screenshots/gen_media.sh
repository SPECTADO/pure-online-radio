#!/bin/bash
# Generates fictional demo audio (chord tones) and cover art for the help screenshots.
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "${DEMO_MEDIA_DIR:-$HERE/media}" && cd "${DEMO_MEDIA_DIR:-$HERE/media}"
tone() { # out dur f1 f2 f3 title artist album year
  local out=$1 dur=$2 f1=$3 f2=$4 f3=$5
  ffmpeg -nostdin -loglevel error -y -f lavfi -i "sine=f=$f1:d=$dur" -f lavfi -i "sine=f=$f2:d=$dur" -f lavfi -i "sine=f=$f3:d=$dur" \
    -filter_complex "[0][1][2]amix=inputs=3,volume=0.6,tremolo=f=2:d=0.3,afade=t=in:d=2,afade=t=out:st=$((dur-3)):d=3,aformat=channel_layouts=stereo" \
    -metadata title="$6" -metadata artist="$7" -metadata album="$8" -metadata date="$9" -c:a libmp3lame -b:a 96k "$out"
}
cover() { ffmpeg -nostdin -loglevel error -y -f lavfi -i "gradients=s=600x600:c0=$2:c1=$3:x0=0:y0=0:x1=600:y1=600:d=1" -frames:v 1 "$1"; }
while IFS='|' read -r n dur f1 f2 f3 title artist album year c0 c1; do
  [ -z "$n" ] && continue
  tone "song$n.mp3" "$dur" "$f1" "$f2" "$f3" "$title" "$artist" "$album" "$year"
  [ -n "$c0" ] && cover "cover$n.png" "$c0" "$c1"
done < "$HERE/songs.txt"
j() { ffmpeg -nostdin -loglevel error -y -f lavfi -i "sine=f=$3:d=$2" -f lavfi -i "sine=f=$4:d=$2" -filter_complex "[0][1]amix=inputs=2,afade=t=out:st=$(( $2 - 1 )):d=1,aformat=channel_layouts=stereo" -metadata title="$5" -c:a libmp3lame -b:a 96k "$1"; }
j jingle1.mp3 6 523 659 "Radio Aurora Station ID"
j jingle2.mp3 8 440 554 "Top of the Hour"
j jingle3.mp3 5 587 740 "Sweeper - More Music"
j jingle4.mp3 10 392 494 "Promo - Weekend Vibes"
j ad1.mp3 30 330 415 "Green Leaf Bakery"
j ad2.mp3 25 349 440 "Northside Bike Repair"
j vt1.mp3 20 220 277 "Morning greeting - Eva"
j vt2.mp3 15 247 311 "Weather and traffic intro"
