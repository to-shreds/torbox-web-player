#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

# Original synthetic video and tones. The tones identify tracks when measuring
# decoded PCM: 880 Hz is the English-tagged track and 440 Hz is French-tagged.
video='color=c=0x23344a:s=96x64:r=12:d=18'
english='sine=f=880:r=48000:d=18'
french='sine=f=440:r=48000:d=18'
ff() { ffmpeg -hide_banner -loglevel error -y "$@"; }
h264=(-c:v libx264 -preset ultrafast -pix_fmt yuv420p -threads 1)
aac=(-c:a aac -b:a 32k)
for lang in eng fra; do
  tone="$english"
  if [[ "$lang" == fra ]]; then tone="$french"; fi
  ff -f lavfi -i "$video" -f lavfi -i "$tone" "${h264[@]}" "${aac[@]}" \
    -metadata:s:a:0 language="$lang" -movflags +faststart "aac-$lang.mp4"
done
ff -f lavfi -i "$video" -f lavfi -i "$english" "${h264[@]}" "${aac[@]}" -metadata:s:a:0 language=eng aac-tail.mp4
ff -f lavfi -i "$video" -f lavfi -i "$french" -f lavfi -i "$english" -map 0:v -map 1:a -map 2:a \
  "${h264[@]}" "${aac[@]}" -metadata:s:a:0 language=fra -metadata:s:a:1 language=eng \
  -disposition:a:0 default -disposition:a:1 0 bilingual.mp4
ff -f lavfi -i "$video" -f lavfi -i "$french" -f lavfi -i "$english" -map 0:v -map 1:a -map 2:a \
  "${h264[@]}" "${aac[@]}" -metadata:s:a:0 language=fra -metadata:s:a:1 language=eng \
  -disposition:a:0 default -disposition:a:1 0 bilingual.mkv
ff -f lavfi -i "$video" "${h264[@]}" -an -movflags +faststart no-audio.mp4
ff -f lavfi -i "$video" -f lavfi -i 'anullsrc=r=48000:cl=stereo:d=18' "${h264[@]}" "${aac[@]}" \
  -metadata:s:a:0 language=eng -movflags +faststart silent-aac.mp4
ff -f lavfi -i "$video" -f lavfi -i "$english" -af volume=.006 "${h264[@]}" "${aac[@]}" \
  -metadata:s:a:0 language=eng -movflags +faststart quiet-aac.mp4
ff -f lavfi -i "$video" -itsoffset 7.5 -f lavfi -i 'sine=f=880:r=48000:d=10' "${h264[@]}" "${aac[@]}" \
  -metadata:s:a:0 language=eng delayed-aac.mkv
for codec in ac3 eac3 dca; do
  audio=(-c:a "$codec" -ac 6 -b:a 160k)
  if [[ "$codec" == dca ]]; then audio=(-c:a dca -ac 2 -strict -2 -b:a 512k); fi
  ff -f lavfi -i "${video/%18/8}" -f lavfi -i "${english/%18/8}" "${h264[@]}" "${audio[@]}" \
    -metadata:s:a:0 language=eng "$codec.mkv"
done
ff -f lavfi -i "$video" -f lavfi -i "$english" -c:v libvpx -b:v 36k -threads 1 -c:a libopus -b:a 24k \
  -metadata:s:a:0 language=eng opus.webm
ff -f lavfi -i "${video/%18/3}" -f lavfi -i "${english/%18/3}" -c:v libtheora -c:a libvorbis tone.ogv
ff -i aac-fra.mp4 -c copy -metadata:s:a:0 language=eng -movflags +faststart mislabeled.mp4
