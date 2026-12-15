# Command Center (POC)

A read-only, mobile-friendly operations dashboard. It uses Server-Sent Events (SSE) for live updates and has no runtime dependencies beyond Node.js.

## Start

From the repository root:

```sh
docker compose up -d --build command-center
```

Open `http://<docker-host>:8788/` from a browser on the host or trusted LAN. The service is published on all host interfaces for phone access; do not expose it directly to the public Internet.

## Event ingestion

The POC starts in demo mode and labels sample events as `demo-*`. Disable samples with `DEMO_MODE=false`. A future gateway can publish actual MCP and shell events to the same-origin endpoint:

```sh
curl -X POST http://localhost:8788/api/events \
  -H 'content-type: application/json' \
  -d '{"type":"shell","source":"commander","stream":"stdout","command":"go test ./...","message":"ok pkg/fuse"}'
```

Accepted events are broadcast to connected browsers over SSE and retained in a bounded in-memory buffer (300 events). The endpoint is intentionally a small integration seam; this POC does not yet intercept Desktop Commander traffic or read its process sessions.

## Endpoints

- `GET /` — dashboard
- `GET /api/events` — Server-Sent Events stream
- `POST /api/events` — ingest one JSON event (max 64 KiB)
- `GET /api/system` — container Node.js runtime telemetry
- `GET /healthz` — health check
