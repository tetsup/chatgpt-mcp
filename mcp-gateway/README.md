# MCP Gateway

A small authenticated Streamable HTTP reverse proxy between the OpenAI tunnel and Desktop Commander. It forwards MCP traffic without changing the JSON-RPC payload and emits observed method/tool lifecycle events to Command Center.

## Configuration

- `PORT` — listen port (default `8080`).
- `MCP_UPSTREAM_URL` — Desktop Commander Supergateway base URL (default `http://linux-sandbox:8080`).
- `SUPERGATEWAY_API_KEY` — required bearer token; must match the key configured on the tunnel client.
- `COMMAND_CENTER_EVENTS_URL` — optional event ingestion URL.

The gateway accepts `/mcp` only, plus an unauthenticated `/healthz` health check. It forwards GET, POST, and DELETE requests, including MCP session headers and streaming responses. Tool arguments are never included in telemetry. Each event includes `requestId`, copied from the JSON-RPC message `id`, so lifecycle and shell-output events from the same request can be correlated. Events without a JSON-RPC ID (such as notifications or connection-level errors) use `null`.

For the Desktop Commander process tools `start_process`, `read_process_output`, and `interact_with_process`, text result blocks are additionally emitted as shell-output events. Each result is capped at 16 KiB. Other tool results, including file-read results, are not copied to the dashboard.

## Local tests

```sh
npm test
```