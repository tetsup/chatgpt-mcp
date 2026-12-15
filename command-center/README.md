# Command Center (POC)

A read-only, mobile-friendly operations dashboard. It uses Server-Sent Events (SSE) for live updates and has no runtime dependencies beyond Node.js.

## Start

From the repository root:

```sh
docker compose up -d --build command-center
```

Open `http://127.0.0.1:8788/` on the Docker host. The service is bound to loopback; use a trusted reverse proxy or an explicit SSH tunnel for remote access.

## Event ingestion

The Compose service disables demo events. The MCP Gateway posts observed protocol events to this endpoint. For manual testing, publish an event with:

```sh
curl -X POST http://localhost:8788/api/events \
  -H 'content-type: application/json' \
  -d '{"type":"shell","source":"commander","stream":"stdout","command":"go test ./...","message":"ok pkg/fuse"}'
```

Accepted events are broadcast to connected browsers over SSE and retained in a bounded in-memory buffer (300 events). The endpoint is an internal integration seam and is not exposed as a host port. The gateway records MCP method/tool lifecycle metadata without recording tool arguments or result contents. Shell output capture is not implemented yet.

## Endpoints

- `GET /` — dashboard
- `GET /api/events` — Server-Sent Events stream
- `POST /api/events` — ingest one JSON event (max 64 KiB)
- `GET /api/system` — container Node.js runtime telemetry
- `GET /healthz` — health check
