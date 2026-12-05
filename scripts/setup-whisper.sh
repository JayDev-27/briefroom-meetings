#!/bin/sh
# Optional one-command setup for 100% offline, open-source speech-to-text (whisper.cpp, MIT license).
set -eu

MODEL="${1:-base.en}"
DIR="$HOME/.briefroom/models"
DEST="$DIR/ggml-$MODEL.bin"
URL="https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-$MODEL.bin"

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

if ! command -v whisper-cli >/dev/null 2>&1; then
  if command -v brew >/dev/null 2>&1; then
    echo "Installing whisper-cpp via Homebrew..."
    brew install whisper-cpp
  else
    echo "Install whisper.cpp (whisper-cli) first, or use Groq's free Whisper tier." >&2
    exit 1
  fi
fi

mkdir -p "$DIR"
if [ ! -f "$DEST" ]; then
  echo "Downloading ggml-$MODEL.bin to $DEST..."
  curl -fsSL -o "$DEST.tmp" "$URL"
  mv "$DEST.tmp" "$DEST"
fi

echo "Local Whisper ready:"
echo "  whisper-cli: $(command -v whisper-cli)"
echo "  model:       $DEST"
