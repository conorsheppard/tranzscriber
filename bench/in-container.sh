#!/usr/bin/env bash
# Runs inside the worker image (built with both models). Prepares the audio, runs each
# model with the same flags the worker uses, and writes raw outputs to /out for scoring.
set -euo pipefail

STEP="${STEP:-6}"           # use every STEP-th chapter of each test set
MODELS="${MODELS:-base.en tiny.en}"
THREADS="${THREADS:-2}"
WAV=/tmp/wav
mkdir -p "$WAV" /out/ref /out/log

echo "== preparing audio (one file per chapter, 16 kHz mono, as the worker's decoder produces)"
: > /out/durations.tsv
for set in test-clean test-other; do
  find "/data/LibriSpeech/$set" -mindepth 2 -maxdepth 2 -type d | sort | awk -v k="$STEP" 'NR % k == 1' |
  while read -r chapter; do
    id="${set}_$(basename "$(dirname "$chapter")")-$(basename "$chapter")"
    find "$chapter" -name '*.flac' | sort | sed "s/.*/file '&'/" > /tmp/list.txt
    ffmpeg -nostdin -loglevel error -y -f concat -safe 0 -i /tmp/list.txt -ac 1 -ar 16000 -c:a pcm_s16le "$WAV/$id.wav"
    # Reference text: the transcript file's lines in order, without the utterance ids.
    sort "$chapter"/*.trans.txt | cut -d' ' -f2- | tr '\n' ' ' > "/out/ref/$id.txt"
    printf '%s\t%s\n' "$id" "$(( ($(stat -c %s "$WAV/$id.wav") - 44) / 32000 ))" >> /out/durations.tsv
  done
done
echo "   $(wc -l < /out/durations.tsv) chapters, $(awk '{s+=$2} END {printf "%.1f", s/60}' /out/durations.tsv) minutes"

# Clips with no speech at all. A good configuration returns nothing for these.
mkdir -p /tmp/stress
ffmpeg -nostdin -loglevel error -y -f lavfi -i anullsrc=r=16000:cl=mono -t 30 /tmp/stress/silence.wav
ffmpeg -nostdin -loglevel error -y -f lavfi -i "anoisesrc=r=16000:color=pink:amplitude=0.1" -t 30 -ac 1 /tmp/stress/noise.wav
ffmpeg -nostdin -loglevel error -y -f lavfi -i "sine=frequency=440:sample_rate=16000" -f lavfi -i "sine=frequency=660:sample_rate=16000" \
  -filter_complex "amix=inputs=2,tremolo=f=4:d=0.7" -t 30 -ac 1 /tmp/stress/tones.wav

run() { # run <model> <files...> : transcribe, recording elapsed time and peak memory
  local model="$1"; shift
  whisper-cli -m "/models/ggml-$model.bin" -t "$THREADS" -l en --vad -vm /models/ggml-silero-vad.bin -nt -otxt "$@" \
    > /dev/null 2> "/out/log/$model.log" &
  local pid=$! peak=0 now
  while kill -0 "$pid" 2>/dev/null; do
    now="$(awk '/VmHWM/ {print $2}' "/proc/$pid/status" 2>/dev/null || true)"
    [ -n "${now:-}" ] && [ "$now" -gt "$peak" ] && peak="$now"
    sleep 0.5
  done
  wait "$pid"
  PEAK_KB="$peak"
}

: > /out/runs.tsv
for model in $MODELS; do
  echo "== $model"
  mkdir -p "/out/hyp/$model" "/out/stress/$model"
  start="$(date +%s.%N)"
  run "$model" "$WAV"/*.wav
  end="$(date +%s.%N)"
  for f in "$WAV"/*.wav; do mv "$f.txt" "/out/hyp/$model/$(basename "$f" .wav).txt"; done
  printf '%s\t%s\t%s\n' "$model" "$(echo "$end - $start" | awk '{print $1 - $3}')" "$PEAK_KB" >> /out/runs.tsv
  run "$model" /tmp/stress/*.wav
  for f in /tmp/stress/*.wav; do mv "$f.txt" "/out/stress/$model/$(basename "$f" .wav).txt"; done
done

cat > /out/meta.json <<JSON
{"arch": "$(uname -m)", "cpu": "$(awk -F': ' '/model name/ {print $2; exit}' /proc/cpuinfo)", "cpus_visible": $(nproc),
 "threads": $THREADS, "step": $STEP, "whisper_cpp": "$(whisper-cli --version 2>&1 | head -1 | tr -d '"')"}
JSON
echo "== done"
