#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
for tool in node npm pnpm git fnm; do
  if location=$(command -v "$tool"); then
    version=$("$tool" --version 2>/dev/null) || version="无法启动"
    printf '%s: %s (%s)\n' "$tool" "$version" "$location"
  else
    printf '%s: 未找到\n' "$tool"
  fi
done
