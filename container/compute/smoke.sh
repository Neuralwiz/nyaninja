#!/bin/sh
set -eu
timeout 30s xvfb-run -a -s '-screen 0 640x480x24 -nolisten tcp' sh -ec '
  xdpyinfo >/dev/null
  glxinfo -B
  ffmpeg -nostdin -hide_banner -loglevel error -f x11grab -video_size 640x480 -framerate 10 -i "$DISPLAY" -frames:v 3 -c:v libx264 -f null -
'
echo COMPUTE_SMOKE_OK
