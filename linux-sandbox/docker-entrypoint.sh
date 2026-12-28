#!/bin/sh
set -eu

/usr/local/bin/init-desktop-commander-config

node /usr/src/app/sandbox-metrics.js &
metrics_pid=$!

supergateway --stdio "node /usr/src/app/dist/index.js" --outputTransport streamableHttp --port 8080 --host 0.0.0.0 &
gateway_pid=$!

cleanup() {
  kill "$gateway_pid" "$metrics_pid" 2>/dev/null || true
  wait "$gateway_pid" "$metrics_pid" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

if wait "$gateway_pid"; then
  status=0
else
  status=$?
fi
exit "$status"