import http from "node:http";
import os from "node:os";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.dirname(fileURLToPath(import.meta.url));
const publicRoot = path.resolve(root, "public");
const workspaceRoot = path.resolve(process.env.WORKSPACE_ROOT || "/workspace");
const port = Number(process.env.PORT || 8788);
const traceActiveWindowSeconds =
  Number.isFinite(Number(process.env.TRACE_ACTIVE_WINDOW_SECONDS)) &&
  Number(process.env.TRACE_ACTIVE_WINDOW_SECONDS) > 0
    ? Math.min(300, Number(process.env.TRACE_ACTIVE_WINDOW_SECONDS))
    : 10;
const clients = new Set();
const history = [];
const maxHistory = 500;
const maxReplayEvents = 100;
const startedAt = Date.now();
let sequence = 0;
let sandbox = {
  status: "connecting",
  metrics: null,
  lastSuccessAt: null,
  reason: null,
};
let previousCpuSample = null;
let workspaceCache = [];
let workspaceCacheAt = 0;

function publish(event) {
  const item = {
    id: ++sequence,
    timestamp: new Date().toISOString(),
    ...event,
  };
  history.push(item);
  if (history.length > maxHistory) history.shift();
  const frame = `id: ${item.id}\ndata: ${JSON.stringify(item)}\n\n`;
  for (const client of clients) {
    if (!client.destroyed) client.write(frame);
  }
}

function json(res, status, value) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(value));
}

function safeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

async function refreshSandbox() {
  const endpoint = process.env.SANDBOX_METRICS_URL;
  const token = process.env.SANDBOX_METRICS_TOKEN;
  if (!endpoint || !token) {
    sandbox = {
      status: "not_configured",
      metrics: null,
      lastSuccessAt: null,
      reason: "metrics endpoint or token is not configured",
    };
    return;
  }

  try {
    const response = await fetch(endpoint, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(2500),
    });
    if (!response.ok) {
      sandbox = {
        ...sandbox,
        status: "unavailable",
        reason: `metrics_http_${response.status}`,
      };
      return;
    }
    const metrics = await response.json();
    const now = Date.now();
    let cpuPercent = null;
    if (
      Number.isFinite(metrics.cpuUsageMicros) &&
      Number.isFinite(metrics.cpuLimitCores) &&
      metrics.cpuLimitCores > 0 &&
      previousCpuSample
    ) {
      const elapsedMicros = (now - previousCpuSample.at) * 1000;
      const usedMicros = metrics.cpuUsageMicros - previousCpuSample.usage;
      if (elapsedMicros > 0 && usedMicros >= 0) {
        cpuPercent = Math.min(
          100,
          Math.max(
            0,
            (usedMicros / elapsedMicros / metrics.cpuLimitCores) * 100,
          ),
        );
      }
    }
    if (Number.isFinite(metrics.cpuUsageMicros)) {
      previousCpuSample = { at: now, usage: metrics.cpuUsageMicros };
    }
    sandbox = {
      status: "online",
      lastSuccessAt: new Date(now).toISOString(),
      reason: null,
      metrics: {
        hostname: String(metrics.hostname || "linux-sandbox"),
        platform: String(metrics.platform || "unknown"),
        uptimeSeconds: safeInteger(metrics.uptimeSeconds),
        cpuPercent,
        cpuLimitCores: Number.isFinite(metrics.cpuLimitCores)
          ? metrics.cpuLimitCores
          : null,
        memoryBytes: safeInteger(metrics.memoryBytes),
        memoryUsedBytes: safeInteger(metrics.memoryUsedBytes),
        memoryCacheBytes: safeInteger(metrics.memoryCacheBytes),
        memoryLimitBytes: safeInteger(metrics.memoryLimitBytes),
        processCount: safeInteger(metrics.processCount),
        processLimit: safeInteger(metrics.processLimit),
        collectedAt: metrics.collectedAt || null,
      },
    };
  } catch (error) {
    sandbox = {
      ...sandbox,
      status: "unavailable",
      reason:
        error.name === "TimeoutError"
          ? "metrics_timeout"
          : "metrics_connection_failed",
    };
  }
}

async function listWorkspaces() {
  const maxDepth = 2;
  const workspaces = [];

  async function visit(directory, parentId = "", depth = 0) {
    if (depth >= maxDepth) return;

    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const id = parentId ? `${parentId}/${entry.name}` : entry.name;
      workspaces.push({
        id,
        label: entry.name,
        project: id.split("/")[0],
        kind: depth === 0 ? "project" : "workspace",
      });
      await visit(path.join(directory, entry.name), id, depth + 1);
    }
  }

  // The root itself is a container, not a workspace. Only list its first two levels.
  await visit(workspaceRoot);
  return workspaces.sort((a, b) => a.id.localeCompare(b.id));
}

async function getWorkspaces() {
  if (Date.now() - workspaceCacheAt > 10000) {
    try {
      workspaceCache = await listWorkspaces();
    } catch {
      workspaceCache = [];
    }
    workspaceCacheAt = Date.now();
  }
  return workspaceCache;
}

function workspaceForPath(value, workspaces) {
  if (
    typeof value !== "string" ||
    !path.isAbsolute(value) ||
    value.includes("\0")
  )
    return null;
  const absolute = path.resolve(workspaceRoot, value);
  const relative = path.relative(workspaceRoot, absolute);
  if (
    !relative ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  )
    return null;
  const normalized = relative.split(path.sep).join("/");
  return (
    workspaces
      .filter(
        (workspace) =>
          normalized === workspace.id ||
          normalized.startsWith(`${workspace.id}/`),
      )
      .sort((a, b) => b.id.length - a.id.length)[0]?.id || null
  );
}

function statusSnapshot() {
  const mcpCalls = history.filter(
    (event) => event.type === "mcp" && event.method === "tools/call",
  );
  const completed = mcpCalls.filter(
    (event) => event.status === "completed",
  ).length;
  const failed = mcpCalls.filter((event) => event.status === "failed").length;
  return {
    uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
    activeClients: clients.size,
    eventsReceived: sequence,
    shellEvents: history.filter((event) => event.type === "shell").length,
    mcpCallsStarted: mcpCalls.filter((event) => event.status === "started")
      .length,
    mcpCallsCompleted: completed,
    mcpCallsFailed: failed,
    lastEventAt: history.at(-1)?.timestamp || null,
  };
}

const mime = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://command-center.local");

  if (url.pathname === "/healthz") return json(res, 200, { status: "ok" });

  if (url.pathname === "/api/status" && req.method === "GET") {
    return json(res, 200, statusSnapshot());
  }

  if (url.pathname === "/api/config" && req.method === "GET") {
    return json(res, 200, { traceActiveWindowSeconds });
  }

  if (url.pathname === "/api/sandbox" && req.method === "GET") {
    return json(res, 200, sandbox);
  }

  if (url.pathname === "/api/workspaces" && req.method === "GET") {
    return json(res, 200, { workspaces: await getWorkspaces() });
  }

  if (url.pathname === "/api/events" && req.method === "GET") {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-store",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    res.write("retry: 3000\n: connected\n\n");
    const lastId = Number(req.headers["last-event-id"] || 0);
    const replay = history
      .filter((item) => Number.isSafeInteger(lastId) && item.id > lastId)
      .slice(-maxReplayEvents);
    for (const item of replay) {
      res.write(`id: ${item.id}\ndata: ${JSON.stringify(item)}\n\n`);
    }
    clients.add(res);
    res.on("close", () => clients.delete(res));
    return;
  }

  if (url.pathname === "/api/events" && req.method === "POST") {
    let body = "";
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 65536)
        return json(res, 413, { error: "event too large" });
    }
    try {
      const event = JSON.parse(body);
      if (!event || typeof event !== "object" || Array.isArray(event))
        throw new Error("event must be an object");
      if (!["mcp", "shell"].includes(event.type))
        throw new Error("unsupported event type");
      const source =
        typeof event.source === "string"
          ? event.source.slice(0, 80)
          : "unknown";
      const isCopilot = source === "copilot-cli";
      const validCopilotId = (value) =>
        typeof value === "string" && value.length > 0 && value.length <= 120;
      const normalized = {
        type: event.type,
        source,
        tool:
          typeof event.tool === "string" ? event.tool.slice(0, 120) : undefined,
        command:
          typeof event.command === "string"
            ? event.command.slice(0, 2000)
            : undefined,
        method:
          typeof event.method === "string"
            ? event.method.slice(0, 120)
            : undefined,
        status:
          typeof event.status === "string"
            ? event.status.slice(0, 40)
            : undefined,
        stream: event.stream === "stderr" ? "stderr" : "stdout",
        durationMs: Number.isFinite(event.durationMs)
          ? Math.max(0, event.durationMs)
          : undefined,
        message:
          typeof event.message === "string"
            ? event.message.slice(0, 16000)
            : "",
        // Preserve the producer's call identity; never substitute the
        // Command Center event sequence for a request-level identifier.
        callId:
          typeof event.callId === "string" && event.callId.length
            ? event.callId.slice(0, 120)
            : undefined,
        requestId:
          typeof event.requestId === "string" ||
          Number.isFinite(event.requestId)
            ? event.requestId
            : null,
        sessionId:
          typeof event.sessionId === "string"
            ? event.sessionId.slice(0, 512)
            : undefined,
        traceId:
          typeof event.traceId === "string" &&
          (/^[\da-f]{32}$/i.test(event.traceId) ||
            (isCopilot && validCopilotId(event.traceId)))
            ? /^[\da-f]{32}$/i.test(event.traceId)
              ? event.traceId.toLowerCase()
              : event.traceId
            : undefined,
        spanId:
          typeof event.spanId === "string" &&
          /^[\da-f]{16}$/i.test(event.spanId)
            ? event.spanId.toLowerCase()
            : undefined,
        workspace: workspaceForPath(event.workspacePath, await getWorkspaces()),
      };
      publish(normalized);
      return json(res, 202, { accepted: true, id: sequence });
    } catch (error) {
      return json(res, 400, { error: error.message });
    }
  }

  const requested = url.pathname === "/" ? "/index.html" : url.pathname;
  const file = path.resolve(publicRoot, `.${requested}`);
  if (!file.startsWith(publicRoot + path.sep))
    return json(res, 403, { error: "forbidden" });
  try {
    const content = await readFile(file);
    res.writeHead(200, {
      "content-type": mime[path.extname(file)] || "application/octet-stream",
      "cache-control": "no-cache",
    });
    res.end(content);
  } catch {
    json(res, 404, { error: "not found" });
  }
});

const keepalive = setInterval(() => {
  for (const client of clients) {
    if (!client.destroyed) client.write(": keepalive\n\n");
  }
}, 15000).unref();

const sandboxPoll = setInterval(refreshSandbox, 3000).unref();
refreshSandbox();

server.listen(port, "0.0.0.0", () =>
  console.log(`Command Center listening on :${server.address().port}`),
);

function shutdown() {
  clearInterval(keepalive);
  clearInterval(sandboxPoll);
  for (const client of clients) client.end();
  server.close();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
