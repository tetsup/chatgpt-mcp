# Agent and Command Center conventions

## MCP correlation identifiers

The Gateway captures correlation metadata from each authenticated inbound HTTP request and carries it into the Command Center events emitted for that request. `traceparent` is parsed according to the W3C Trace Context field layout; the 32-hex-character trace ID and 16-hex-character span ID are retained separately. The opaque `x-openai-session` value is retained as the session key. These are observations from the inspected ChatGPT-to-Gateway traffic, not a claim that the headers have a permanent product-level contract:

- **`x-openai-session`** changes when switching chats in the observed traffic. Treat it as a chat/session grouping candidate and expose observed values in the session filter.
- **Trace ID** can be shared by multiple HTTP requests in one observed MCP communication sequence (such as discovery, initialization, initialized notification, and tool call). Group the top-level Command Center activity list by Trace ID.
- **Span ID** differed for each HTTP request in the observed sequence. Within a selected Trace ID, list events by Span ID and maintain each span's status independently. Apply the existing timestamp, terminal-status precedence, and severity rules to the Span ID item, not to the parent Trace ID. Use Span ID to associate command output with the request that produced it.
- **`x-request-id`** changed alongside Trace ID in the observations, but was not unique per HTTP request. Do not use it as the HTTP request key or as the activity grouping key.
- JSON-RPC request IDs can be reused across calls and are not sufficient as a unique grouping key. `Mcp-Session-Id` is distinct from `x-openai-session`.

Missing or malformed Trace IDs must not be placed in an arbitrary shared group. The activity list contains only events carrying a valid Trace ID. Keep the captured session, trace, and span metadata on both lifecycle and process-output events so the UI can correlate them without reconstructing identity from JSON-RPC IDs.
Copilot CLI MCP requests provide correlation identifiers in `message.params._meta`: `com.github.copilot.turnId` is the turn-level Trace ID, and `com.github.copilot.toolCallId` is the actionable call identity. Normalize UUID-form values (hyphenated or compact) to lowercase 32-character hexadecimal IDs at the Gateway boundary; preserve non-UUID opaque values unchanged. Carry the normalized values as `traceId` and `callId` respectively and mark the event source as `copilot-cli`. Do not reinterpret `toolCallId` as a W3C Span ID; the Command Center may use it as the per-call child key when rendering the Spans panel. Accept opaque IDs only for events explicitly marked as Copilot CLI, while retaining W3C validation for ordinary trace/span IDs.

## Command Center display behavior

- The session filter enumerates distinct observed `x-openai-session` values as horizontally scrollable buttons. The selected session has an active visual state; its activity indicator pulses when an event arrives. An all-sessions button is the default.
- Protocol setup requests `server/discover`, `initialize`, and `notifications/initialized` are not actionable commands. Exclude them from panel **02 / Spans**, the latest-command status in panel 01, and command totals. A failed setup request is instead a Trace-level communication error.
- Panel **01 / MCP Activity** has one selectable item per Trace ID. Its title and status belong to the latest started actionable command. Display Trace start time, that command's response end time when available, status, and title on the first line; display Trace ID and compact counts on the second line. Counts are unique actionable calls, successful calls, failed calls, and communication errors. Keep the item active while its latest command is running and for the configured quiet interval after its response. Do not dim inactive items; use a left-edge indicator that pulses in the success color only while the latest command is running, remains green after success, and turns red after command failure. The default `TRACE_ACTIVE_WINDOW_SECONDS` is 10 seconds (clamped to 300 seconds); the Command Center exposes the validated runtime value through `/api/config`.
- Selecting a Trace ID populates panel **02 / Spans** with one item per valid actionable command Span ID in that trace. On desktop, panels 01 and 02 are side by side. Each Span item owns its status and severity; do not merge status across sibling spans. Label it with the captured command and retain the full value as a title. Its left-edge indicator pulses green while running, remains green after success, and turns red after failure. Its detail contains only events associated with that Span ID.
- Panel **03 / Live Console** accepts command-output events only when Trace ID, Span ID, and command are present. Show the command followed by its returned output, appending output lines at the tail one line every 100 ms.
- Panel **04 / Errors** lists failed actionable commands and communication failures (including failed protocol setup and upstream transport events), deduplicated by call identity. The former Linux Sandbox panel is **05 / Linux Sandbox**.
- The session filter applies consistently to the Trace list, Span list, Live Console, and Errors. There is no workspace filter in the dashboard. Events without Trace ID are omitted from trace panels; events without a valid Span ID are omitted from panel 02; events without a command-associated Span are omitted from panel 03.

## Responsive panel sizing

- On mobile, panels 01–05 share available vertical space equally while expanded, subject to content-based maximum heights.
- Panels 01 and 02 should size to the natural height of their current list items; do not reserve a fixed number of rows. If the viewport cannot fit their content, keep the list scrollable within the panel.
- Panel 03 shows at most eight console text lines. Keep its content bottom-aligned; when the available panel height is insufficient, clip older lines at the top rather than changing the line count or making the tail area independently scrollable.
- Panel 04 / Errors should size to its current error list and scroll internally when constrained. Panel 05 / Linux Sandbox should size to the natural height required by all telemetry elements; if the viewport is too short, its content may scroll within the panel.
- Avoid a special flex-grow multiplier for panel 03. The equal-share layout and each panel's content-based cap determine the final height.

## Container file layout

Keep container-specific build files, entrypoints, runtime helpers, configuration templates, and their tests under that container directory (for example, `linux-sandbox/` and `copilot-cli/`). Compose services should pass only the environment variables they need through explicit `environment` entries; do not use `env_file`. Long-lived interactive tool containers should remain as Compose services with an idle command rather than being launched as one-off `run` containers.
