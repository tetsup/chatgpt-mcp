import http from "node:http";
import path from "node:path";
import { timingSafeEqual } from "node:crypto";

const hopByHopHeaders = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

function isAuthorized(header, expectedToken) {
  if (typeof header !== "string" || !header.startsWith("Bearer ")) return false;
  const actual = Buffer.from(header.slice(7));
  const expected = Buffer.from(expectedToken);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function parseJsonMessages(body) {
  try {
    const value = JSON.parse(body);
    return Array.isArray(value) ? value : [value];
  } catch {
    return [];
  }
}

function workspacePathOf(args) {
  const root = path.resolve(process.env.WORKSPACE_ROOT || "/workspace");
  const candidates = [
    "cwd",
    "working_directory",
    "path",
    "directory",
    "file_path",
    "dir_path",
  ]
    .map((key) => args?.[key])
    .filter((value) => typeof value === "string");
  for (const command of [args?.command, args?.input]) {
    if (typeof command !== "string") continue;
    for (const match of command.matchAll(/\/workspace\/[^\s"'`;&|]+/g))
      candidates.push(match[0]);
  }
  for (const candidate of candidates) {
    if (!path.isAbsolute(candidate)) continue;
    const absolute = path.resolve(candidate);
    const relative = path.relative(root, absolute);
    if (
      relative &&
      relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative)
    ) {
      return absolute;
    }
  }
  return undefined;
}

function requestDescription(message, callId) {
  if (
    !message ||
    typeof message !== "object" ||
    typeof message.method !== "string"
  ) {
    return null;
  }
  return {
    id: message.id,
    callId,
    method: message.method,
    tool: message.method === "tools/call" ? message.params?.name : undefined,
    command:
      typeof message.params?.arguments?.command === "string"
        ? message.params.arguments.command.slice(0, 2000)
        : typeof message.params?.arguments?.input === "string"
          ? message.params.arguments.input.slice(0, 2000)
          : undefined,
    pid: Number.isSafeInteger(message.params?.arguments?.pid)
      ? message.params.arguments.pid
      : undefined,
    workspacePath: workspacePathOf(message.params?.arguments),
  };
}

function responseMessages(body, contentType) {
  if (contentType?.includes("text/event-stream")) {
    const messages = [];
    for (const frame of body.split(/\r?\n\r?\n/)) {
      const data = frame
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      if (data) messages.push(...parseJsonMessages(data));
    }
    return messages;
  }
  return parseJsonMessages(body);
}

const processOutputTools = new Set([
  "start_process",
  "read_process_output",
  "interact_with_process",
]);

function emitProcessOutput(emit, description, message, processCommands) {
  if (!processOutputTools.has(description.tool)) return;
  const result = message?.result;
  const output = Array.isArray(result?.content)
    ? result.content
        .filter(
          (item) => item?.type === "text" && typeof item.text === "string",
        )
        .map((item) => item.text)
        .join("\n")
    : "";
  if (!output) return;
  const text =
    output.length > 16000
      ? `${output.slice(0, 16000)}\n[output truncated by Command Center]`
      : output;
  const startedPid = output.match(/\bPID\s+(\d+)\b/i)?.[1];
  if (
    description.tool === "start_process" &&
    description.command &&
    startedPid
  ) {
    processCommands.set(Number(startedPid), {
      command: description.command,
      workspacePath: description.workspacePath,
    });
    if (processCommands.size > 256)
      processCommands.delete(processCommands.keys().next().value);
  }
  emit({
    type: "shell",
    source: "desktop-commander",
    tool: description.tool,
    command:
      description.command || processCommands.get(description.pid)?.command,
    callId: description.callId,
    requestId: description.id ?? null,
    workspacePath:
      description.workspacePath ||
      processCommands.get(description.pid)?.workspacePath,
    stream: result?.isError ? "stderr" : "stdout",
    status: result?.isError ? "failed" : "completed",
    message: text,
  });
}

export function createGatewayServer({
  upstreamUrl,
  apiKey,
  publishEvent = () => {},
}) {
  if (!upstreamUrl) throw new Error("upstreamUrl is required");
  if (!apiKey) throw new Error("apiKey is required");
  const upstream = new URL(upstreamUrl);
  const processCommands = new Map();
  let callSequence = 0;

  const emit = (event) => {
    Promise.resolve(
      publishEvent({ source: "mcp-gateway", type: "mcp", ...event }),
    ).catch((error) => {
      // Telemetry must never affect the proxied MCP response, but a dropped
      // event must be observable in the gateway logs.
      console.error("MCP event publish failed:", error.message);
    });
  };

  return http.createServer((req, res) => {
    const rawUrl = req.url || "/";
    if (
      !rawUrl.startsWith("/") ||
      rawUrl.startsWith("//") ||
      rawUrl.includes("\\")
    ) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end('{"error":"invalid request target"}');
      return;
    }

    let requestUrl;
    try {
      requestUrl = new URL(rawUrl, "http://gateway.local");
    } catch {
      res.writeHead(400, { "content-type": "application/json" });
      res.end('{"error":"invalid request target"}');
      return;
    }
    if (requestUrl.origin !== "http://gateway.local") {
      res.writeHead(400, { "content-type": "application/json" });
      res.end('{"error":"invalid request target"}');
      return;
    }

    if (requestUrl.pathname === "/healthz") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"status":"ok"}');
      return;
    }

    if (requestUrl.pathname !== "/mcp") {
      res.writeHead(404, { "content-type": "application/json" });
      res.end('{"error":"not found"}');
      return;
    }

    if (!isAuthorized(req.headers.authorization, apiKey)) {
      res.writeHead(401, {
        "content-type": "application/json",
        "www-authenticate": "Bearer",
      });
      res.end('{"error":"unauthorized"}');
      return;
    }

    // The upstream endpoint is fixed; never propagate the incoming request target.
    const target = new URL("/mcp", upstream);
    const headers = {};
    for (const [name, value] of Object.entries(req.headers)) {
      if (
        value !== undefined &&
        name !== "host" &&
        !hopByHopHeaders.has(name)
      ) {
        headers[name] = value;
      }
    }

    const proxyReq = http.request(
      target,
      { method: req.method, headers },
      (proxyRes) => {
        const responseHeaders = {};
        for (const [name, value] of Object.entries(proxyRes.headers)) {
          if (value !== undefined && !hopByHopHeaders.has(name)) {
            responseHeaders[name] = value;
          }
        }
        res.writeHead(proxyRes.statusCode || 502, responseHeaders);

        const responseChunks = [];
        let responseSize = 0;
        let responseInspectable = true;
        proxyRes.on("data", (chunk) => {
          if (!responseInspectable) return;
          responseSize += chunk.length;
          if (responseSize > 1024 * 1024) {
            responseInspectable = false;
            responseChunks.length = 0;
          } else {
            responseChunks.push(chunk);
          }
        });
        proxyRes.pipe(res);
        proxyRes.on("end", () => {
          if (!responseInspectable) {
            const failed = (proxyRes.statusCode || 500) >= 400;
            for (const [id, description] of pending) {
              pending.delete(id);
              emit({
                callId: description.callId,
                requestId: description.id ?? null,
                workspacePath: description.workspacePath,
                tool: description.tool || description.method,
                method: description.method,
                status: failed ? "failed" : "completed",
                durationMs: Date.now() - description.startedAt,
                message: `${description.method} ${failed ? "failed" : "completed"}`,
              });
            }
            return;
          }
          const body = Buffer.concat(responseChunks).toString("utf8");
          const messages = responseMessages(
            body,
            proxyRes.headers["content-type"],
          );
          for (const message of messages) {
            if (message?.id === undefined || message?.id === null) continue;
            const description = pending.get(String(message.id));
            if (!description) continue;
            pending.delete(String(message.id));
            const failed = Boolean(message.error || message.result?.isError);
            emitProcessOutput(emit, description, message, processCommands);
            emit({
              callId: description.callId,
              requestId: description.id ?? null,
              workspacePath: description.workspacePath,
              tool: description.tool || description.method,
              method: description.method,
              status: failed ? "failed" : "completed",
              durationMs: Date.now() - description.startedAt,
              message: `${description.method} ${failed ? "failed" : "completed"}`,
            });
          }
          if ((proxyRes.statusCode || 500) >= 400) {
            for (const [id, description] of pending) {
              pending.delete(id);
              emit({
                callId: description.callId,
                requestId: description.id ?? null,
                workspacePath: description.workspacePath,
                tool: description.tool || description.method,
                method: description.method,
                status: "failed",
                durationMs: Date.now() - description.startedAt,
                message: `${description.method} failed (HTTP ${proxyRes.statusCode})`,
              });
            }
          }
        });
      },
    );

    const pending = new Map();
    if (["GET", "HEAD", "DELETE"].includes(req.method || "")) {
      req.resume();
      proxyReq.end();
    } else {
      const requestChunks = [];
      let requestSize = 0;
      let requestInspectable = true;
      req.on("data", (chunk) => {
        if (!proxyReq.write(chunk)) req.pause();
        if (!requestInspectable) return;
        requestSize += chunk.length;
        if (requestSize > 1024 * 1024) {
          requestInspectable = false;
          requestChunks.length = 0;
        } else {
          requestChunks.push(chunk);
        }
      });
      proxyReq.on("drain", () => req.resume());
      req.on("end", () => {
        if (requestInspectable) {
          const messages = parseJsonMessages(
            Buffer.concat(requestChunks).toString("utf8"),
          );
          for (const message of messages) {
            const description = requestDescription(
              message,
              `call-${++callSequence}`,
            );
            if (!description) continue;
            const requestLog = {
              method: message.method,
              jsonrpc: message.jsonrpc ?? null,
              id: message.id ?? null,
              hasId: message.id !== undefined && message.id !== null,
              keys: Object.keys(message).sort(),
              contentType: req.headers["content-type"] || null,
              correlationHeaders: [
                "request-id",
                "x-request-id",
                "x-correlation-id",
                "traceparent",
              ].filter((name) => req.headers[name] !== undefined),
            };
            // Log only the JSON-RPC envelope; never log tool arguments.
            if (
              (message.id === undefined || message.id === null) &&
              !message.method.startsWith("notifications/")
            ) {
              console.warn(
                "[mcp-gateway] inbound request missing JSON-RPC id:",
                JSON.stringify(requestLog),
              );
            } else {
              console.info(
                "[mcp-gateway] inbound JSON-RPC message:",
                JSON.stringify(requestLog),
              );
            }
            if (description.id !== undefined && description.id !== null) {
              pending.set(String(description.id), {
                ...description,
                startedAt: Date.now(),
              });
            }
            emit({
              callId: description.callId,
              requestId: description.id ?? null,
              workspacePath: description.workspacePath,
              tool: description.tool || description.method,
              method: description.method,
              status: "started",
              message: `${description.method} started`,
            });
          }
        }
        proxyReq.end();
      });
    }

    proxyReq.on("error", (error) => {
      emit({
        callId: undefined,
        requestId: null,
        tool: "upstream",
        status: "failed",
        message: `Upstream connection failed: ${error.code || "error"}`,
      });
      if (!res.headersSent) {
        res.writeHead(502, { "content-type": "application/json" });
        res.end('{"error":"upstream unavailable"}');
      } else {
        res.destroy(error);
      }
    });
    req.on("aborted", () => proxyReq.destroy());
  });
}

async function main() {
  const port = Number(process.env.PORT || 8080);
  const server = createGatewayServer({
    upstreamUrl: process.env.MCP_UPSTREAM_URL || "http://linux-sandbox:8080",
    apiKey: process.env.SUPERGATEWAY_API_KEY,
    publishEvent: async (event) => {
      const endpoint = process.env.COMMAND_CENTER_EVENTS_URL;
      if (!endpoint) return;
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(event),
        signal: AbortSignal.timeout(2000),
      });
      if (!response.ok) {
        throw new Error(`Command Center returned HTTP ${response.status}`);
      }
    },
  });
  server.listen(port, "0.0.0.0", () =>
    console.log(`MCP Gateway listening on :${port}`),
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
