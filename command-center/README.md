# Command Center

A read-only, mobile-friendly operations dashboard for the Desktop Commander sandbox. It displays real MCP Gateway observations, process output returned by Desktop Commander process tools, and Linux cgroup telemetry. It does not generate demo events or execute commands.

## Start

From the repository root:

```sh
docker compose up -d --build
```

Open `http://<docker-host>:8788/`. The dashboard is published on all host interfaces; restrict access with your host firewall or a trusted reverse proxy when it should not be publicly reachable.

The `linux-sandbox` CPU and memory limits can be overridden in the repository-root `.env` file with `LINUX_SANDBOX_CPUS` and `LINUX_SANDBOX_MEMORY`. Defaults remain `1.0` CPU and `2G` memory when these variables are unset.

## Live data

- **MCP activity:** the Gateway reports observed JSON-RPC method/tool starts and completions, including duration and errors. The top-level activity list is grouped by W3C Trace ID. Selecting a trace lists its individual Span IDs; each span maintains its own status and severity using the existing event-ordering rules. The chat-session filter uses horizontally scrollable session buttons based on the observed `x-openai-session` header; the selected session is highlighted and its activity indicator pulses when events arrive. Events without a valid Trace ID are omitted from the activity list. Tool arguments are not recorded.
- **Command output:** text returned by Desktop Commander `start_process`, `read_process_output`, and `interact_with_process` calls is forwarded to the live console when the event has a Trace ID, Span ID, and associated command. Output is appended one line every 100 ms, with the newest output kept at the bottom. Output is capped at 16 KiB per tool result. Other tool results and file contents are not copied into the console.
- **Sandbox telemetry:** a small authenticated metrics endpoint inside `linux-sandbox` reads cgroup v2 CPU, memory, and process counters. The dashboard samples it every three seconds. CPU percentage is calculated from successive cgroup CPU-time samples and normalized to the configured CPU quota.
- **Dashboard status:** event and connected-browser counts are measured by Command Center itself. Counts are since the current process start and event history is held in memory (500 events).

If the sandbox metrics endpoint is unavailable, the UI shows an unavailable state rather than substituting Command Center's own resource usage. CPU is shown as sampling until two measurements are available.

## Security and scope

- Dashboard HTTP is published on host port `8788` on all interfaces. Protect it with network/firewall controls; the dashboard exposes live command output.
- Sandbox metrics are reachable only on the internal Compose network and require the configured bearer token.
- The Gateway forwards only to its fixed upstream MCP endpoint; incoming request targets are not used to build upstream URLs.
- Shell output is intentionally visible in the local dashboard. Do not use the dashboard in a shared or untrusted browser session when commands may print secrets.
- Event history and counters are in-memory and reset when Command Center restarts. This is an operational console, not an audit log or durable monitoring system.

## Endpoints

- `GET /` — dashboard
- `GET /api/events` — SSE stream with bounded event replay
- `POST /api/events` — internal event ingestion (max 64 KiB)
- `GET /api/status` — actual in-memory event and client counters
- `GET /api/sandbox` — latest authenticated sandbox cgroup sample
- `GET /healthz` — health check
