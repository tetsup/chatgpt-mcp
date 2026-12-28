#!/usr/bin/env bash
set -Eeuo pipefail

if [[ -n "${SUPERGATEWAY_API_KEY:-}" ]]; then
  if ! copilot mcp list 2>/dev/null | grep -q 'chatgpt-mcp'; then
    copilot mcp add \
      --transport http \
      --header "Authorization: Bearer ${SUPERGATEWAY_API_KEY}" \
      chatgpt-mcp \
      "${MCP_GATEWAY_URL:-http://mcp-gateway:8080/mcp}"
  fi
else
  echo "SUPERGATEWAY_API_KEY is unset; chatgpt-mcp was not registered."
fi

exec copilot "$@"
