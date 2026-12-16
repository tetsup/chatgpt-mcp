#!/bin/sh
set -eu

repo_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
tmp_dir=$(mktemp -d)
trap 'rm -rf "$tmp_dir"' EXIT HUP INT TERM

config_dir="$tmp_dir/runtime"
template="$repo_dir/config/desktop-commander.json"
initializer="$repo_dir/scripts/init-desktop-commander-config.sh"

DESKTOP_COMMANDER_CONFIG_DIR="$config_dir" \
DESKTOP_COMMANDER_CONFIG_TEMPLATE="$template" \
  "$initializer"
cmp "$template" "$config_dir/config.json"

# Existing runtime config must never be replaced by the committed defaults.
printf '%s\n' '{"userOwned":true}' > "$config_dir/config.json"
DESKTOP_COMMANDER_CONFIG_DIR="$config_dir" \
DESKTOP_COMMANDER_CONFIG_TEMPLATE="$template" \
  "$initializer"
test "$(cat "$config_dir/config.json")" = '{"userOwned":true}'

printf '%s\n' 'Desktop Commander config initialization tests passed.'