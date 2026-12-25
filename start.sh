#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "Warning: ffmpeg is not installed. MP3 conversion and 1080p MP4 merging require ffmpeg."
fi

PORT="${PORT:-8000}"
echo "Starting TubeSave on http://0.0.0.0:${PORT}"
exec uvicorn server:app --host 0.0.0.0 --port "${PORT}"
