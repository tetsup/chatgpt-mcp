#!/bin/sh
set -eu

config_dir="${DESKTOP_COMMANDER_CONFIG_DIR:-/root/.claude-server-commander}"
template="${DESKTOP_COMMANDER_CONFIG_TEMPLATE:-/usr/src/app/config/desktop-commander.json}"
config_file="$config_dir/config.json"

mkdir -p "$config_dir"

# Runtime state belongs to the mounted directory. Seed it only on first start.
if [ -e "$config_file" ]; then
  exit 0
fi

if [ ! -r "$template" ]; then
  echo "Desktop Commander config template is not readable: $template" >&2
  exit 1
fi

tmp_file="$config_file.tmp.$$"
trap 'rm -f "$tmp_file"' EXIT HUP INT TERM
cp "$template" "$tmp_file"
chmod 0600 "$tmp_file"
mv "$tmp_file" "$config_file"