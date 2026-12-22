import http from "node:http";
import path from "node:path";
import { createHash, timingSafeEqual } from "node:crypto";

const sensitiveHeaders = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
]);

function fingerprintHeader(value) {
  const fingerprint = createHash("sha256")
    .update(Array.isArray(value) ? value.join(",") : String(value))
    .digest("hex")
    .slice(0, 12);
  return `[REDACTED sha256:${fingerprint}]`;
}

function logHeaders(label, headers) {
  const entries = Array.isArray(headers)
    ? Array.from({ length: Math.floor(headers.length / 2) }, (_, index) => [
        headers[index * 2],
        headers[index * 2 + 1],
      ])
    : Object.entries(headers);
  const loggedHeaders = entries.map(([name, value]) => [
    name,
    sensitiveHeaders.has(name.toLowerCase()) ? fingerprintHeader(value) : value,
  ]);
  console.log(`[mcp-gateway] ${label}:`);
  console.log(JSON.stringify(loggedHeaders));
}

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

function correlationHeaders(headers) {
  const traceparent = headers.traceparent;
  const match =
    typeof traceparent === "string"
      ? traceparent.match(
          /^[\da-f]{2}-([\da-f]{32})-([\da-f]{16})-[\da-f]{2}$/i,
        )
      : null;
  return {
    sessionId:
      typeof headers["x-openai-session"] === "string"
        ? headers["x-openai-session"]
        : undefined,
    traceId: match?.[1]?.toLowerCase(),
    spanId: match?.[2]?.toLowerCase(),
  };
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

function normalizeCopilotId(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 120)
    return undefined;
  const uuid =
    /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
  const compactUuid = /^[\da-f]{32}$/i;
  if (uuid.test(value)) return value.replaceAll("-", "").toLowerCase();
  if (compactUuid.test(value)) return value.toLowerCase();
  return value;
}

function copilotCorrelation(message) {
  const metadata = message?.params?._meta;
  const traceId = normalizeCopilotId(metadata?.["com.github.copilot.turnId"]);
  const callId = normalizeCopilotId(metadata?.["com.github.copilot.toolCallId"]);
  if (!traceId && !callId) return null;
  return {
    source: "copilot-cli",
    traceId,
    callId,
  };
}

function requestDescription(message, callId, headerCorrelation) {
  if (
    !message ||
    typeof message !== "object" ||
    typeof message.method !== "string"
  ) {
    return null;
  }
  const copilot = copilotCorrelation(message);
  return {
    id: message.id,
    callId: copilot?.callId || callId,
    correlation: copilot
      ? { ...headerCorrelation, ...copilot }
      : headerCorrelation,
    source: copilot?.source || "mcp-gateway",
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
    source:
      description.source === "copilot-cli" ? "copilot-cli" : "desktop-commander",
    tool: description.tool,
    command: description.command,
    callId: description.callId,
    requestId: description.id ?? null,
    ...description.correlation,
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

    logHeaders("inbound request headers", req.rawHeaders);
    const correlation = correlationHeaders(req.headers);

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

    logHeaders("upstream request headers", headers);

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
        logHeaders("upstream response headers", proxyRes.rawHeaders);
        logHeaders("outbound response headers", responseHeaders);
        res.writeHead(proxyRes.statusCode || 502, responseHeaders);

        const responseChunks = [];
        proxyRes.on("data", (chunk) => {
          responseChunks.push(chunk);
        });
        proxyRes.pipe(res);
        proxyRes.on("end", () => {
          const body = Buffer.concat(responseChunks).toString("utf8");
          console.log("[mcp-gateway] upstream response body (raw):");
          console.log(body);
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
              source: description.source,
              ...description.correlation,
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
                source: description.source,
                ...description.correlation,
                workspacePath: description.workspacePath,
                tool: description.tool || description.method,
                method: description.method,
                status: "failed",
                durationMs: Date.now() - description.startedAt,
                message: `${description.method} failed (HTTP ${proxyRes.statusCode})`,
              });
            }
            for (const description of notifications) {
              emit({
                callId: description.callId,
                requestId: null,
                source: description.source,
                ...description.correlation,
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
    const notifications = [];
    if (["GET", "HEAD", "DELETE"].includes(req.method || "")) {
      req.resume();
      proxyReq.end();
    } else {
      const requestChunks = [];
      req.on("data", (chunk) => {
        if (!proxyReq.write(chunk)) req.pause();
        requestChunks.push(chunk);
      });
      proxyReq.on("drain", () => req.resume());
      req.on("end", () => {
        const requestBody = Buffer.concat(requestChunks).toString("utf8");
        console.log("[mcp-gateway] inbound request body (raw):");
        console.log(requestBody);
        const messages = parseJsonMessages(requestBody);
        for (const message of messages) {
          const description = requestDescription(
            message,
            `call-${++callSequence}`,
            correlation,
          );
          if (!description) continue;
          const pendingDescription = {
            ...description,
            startedAt: Date.now(),
          };
          if (description.id !== undefined && description.id !== null) {
            pending.set(String(description.id), pendingDescription);
          } else {
            notifications.push(pendingDescription);
          }
          emit({
            callId: description.callId,
            requestId: description.id ?? null,
            source: description.source,
            ...description.correlation,
            workspacePath: description.workspacePath,
            tool: description.tool || description.method,
            method: description.method,
            status: "started",
            message: `${description.method} started`,
          });
        }
        proxyReq.end();
      });
    }

    proxyReq.on("error", (error) => {
      emit({
        callId: undefined,
        requestId: null,
        tool: "upstream",
        method: "transport",
        ...correlation,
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
