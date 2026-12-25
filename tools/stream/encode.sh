#!/usr/bin/env bash
# Encodes PCM (16-bit mono, 32 kHz, on stdin) into HLS segments for one station day:
#   <out>/<show>/<day>/00000.ts … 13499.ts, each exactly 6.4 s (200 AAC frames at 32 kHz),
# so segment n always starts 6.4 × n seconds after midnight, Sydney time.
# Usage: node render.mjs pop 2026-12-26 0 43200 | encode.sh pop 2026-12-26 out 0
# The optional last argument is where the PCM starts (seconds, a multiple of 6.4), so a day
# can be recorded in parts at once; timestamps and numbering carry on across the parts.
set -euo pipefail
show=$1 day=$2 out=$3/$1/$2 from=${4:-0}
mkdir -p "$out"
first=$(( from * 10 / 64 ))
# MF_GAIN_DB: one fixed gain, from a loudness measurement (the music measures about -25 LUFS;
# +9 dB brings it near -16 LUFS, usual for streams), so the level never pumps between segments.
# The limiter only catches rare peaks.
ffmpeg -hide_banner -loglevel warning -f s16le -ar 32000 -ac 1 -i - \
  -af "volume=${MF_GAIN_DB:-9}dB,alimiter=limit=0.89:level=false" \
  -c:a aac -b:a 64k -ar 32000 -output_ts_offset "$from" \
  -f hls -hls_time 6.4 -hls_list_size 0 -start_number "$first" -hls_segment_type mpegts \
  -hls_segment_filename "$out/%05d.ts" "$out/part-$first.m3u8"
