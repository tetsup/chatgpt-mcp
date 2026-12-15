# MCP Gateway

A small authenticated Streamable HTTP reverse proxy between the OpenAI tunnel and Desktop Commander. It forwards MCP traffic without changing the JSON-RPC payload and emits method/tool lifecycle metadata to Command Center.

## Configuration

- `PORT` — listen port (default `8080`).
- `MCP_UPSTREAM_URL` — Desktop Commander Supergateway base URL (default `http://linux-sandbox:8080`).
- `SUPERGATEWAY_API_KEY` — required bearer token; must match the key configured on the tunnel client.
- `COMMAND_CENTER_EVENTS_URL` — optional event ingestion URL.

The gateway accepts `/mcp` only, plus an unauthenticated `/healthz` health check. It forwards GET, POST, and DELETE requests, including MCP session headers and streaming responses. Tool arguments and response contents are deliberately excluded from event records.

## Local tests

```sh
npm test
```
