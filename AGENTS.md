# Agent and Command Center conventions

## MCP correlation identifiers

The Gateway captures correlation metadata from each authenticated inbound HTTP request and carries it into the Command Center events emitted for that request. `traceparent` is parsed according to the W3C Trace Context field layout; the 32-hex-character trace ID and 16-hex-character span ID are retained separately. The opaque `x-openai-session` value is retained as the session key. These are observations from the inspected ChatGPT-to-Gateway traffic, not a claim that the headers have a permanent product-level contract:

- **`x-openai-session`** changes when switching chats in the observed traffic. Treat it as a chat/session grouping candidate and expose observed values in the session filter.
- **Trace ID** can be shared by multiple HTTP requests in one observed MCP communication sequence (such as discovery, initialization, initialized notification, and tool call). Group the top-level Command Center activity list by Trace ID.
- **Span ID** differed for each HTTP request in the observed sequence. Within a selected Trace ID, list events by Span ID and maintain each span's status independently. Apply the existing timestamp, terminal-status precedence, and severity rules to the Span ID item, not to the parent Trace ID. Use Span ID to associate command output with the request that produced it.
- **`x-request-id`** changed alongside Trace ID in the observations, but was not unique per HTTP request. Do not use it as the HTTP request key or as the activity grouping key.
- JSON-RPC request IDs can be reused across calls and are not sufficient as a unique grouping key. `Mcp-Session-Id` is distinct from `x-openai-session`.

Missing or malformed Trace IDs must not be placed in an arbitrary shared group. The activity list contains only events carrying a valid Trace ID. Keep the captured session, trace, and span metadata on both lifecycle and process-output events so the UI can correlate them without reconstructing identity from JSON-RPC IDs.

## Command Center display behavior

- The session filter enumerates distinct observed `x-openai-session` values as horizontally scrollable buttons. The selected session has an active visual state; its activity indicator pulses when an event arrives. An all-sessions button is the default.
- Panel **01 / MCP Activity** has one selectable item per Trace ID, labeled `id:N`. Do not display `requestId` as the item's identifier.
- Selecting a Trace ID populates panel **02 / Spans** with one item per valid Span ID in that trace. On desktop, panels 01 and 02 are side by side to maximize list height. Each Span ID item owns its status and severity; do not merge status across sibling spans. Label the item with the captured request command, falling back to tool/method and then Span ID; truncate long labels visually and retain the full value as a title. Its detail contains only events associated with that Span ID.
- Panel **03 / Live Console** accepts command-output events only when Trace ID, Span ID, and command are present. Show the command followed by its returned output, appending output lines at the tail one line every 100 ms. Keep the newest lines at the bottom and follow the tail as it grows.
- The session filter applies consistently to the Trace list, Span list, and Live Console. There is no workspace filter in the dashboard. Events without Trace ID are intentionally omitted from panel 01; events without a valid Span ID are omitted from panel 02; events without a command-associated Span are omitted from panel 03.
