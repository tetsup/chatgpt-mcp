import http from "node:http";
import os from "node:os";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 8788);
const clients = new Set();
const history = [];
const maxHistory = 300;
let sequence = 0;

function publish(event) {
  const item = {
    id: ++sequence,
    timestamp: new Date().toISOString(),
    ...event,
  };
  history.push(item);
  if (history.length > maxHistory) history.shift();
  const frame = `id: ${item.id}\ndata: ${JSON.stringify(item)}\n\n`;
  for (const client of clients) client.write(frame);
}

function json(res, status, value) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(value));
}

const mime = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
};

const server = http.createServer(async (req, res) => {
  const url = new URL(
    req.url || "/",
    `http://${req.headers.host || "localhost"}`,
  );

  if (url.pathname === "/healthz") return json(res, 200, { status: "ok" });
  if (url.pathname === "/api/events" && req.method === "GET") {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    res.write(": connected\n\n");
    for (const item of history)
      res.write(`id: ${item.id}\ndata: ${JSON.stringify(item)}\n\n`);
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
      publish({ source: "gateway", ...event });
      return json(res, 202, { accepted: true });
    } catch (error) {
      return json(res, 400, { error: error.message });
    }
  }
  if (url.pathname === "/api/system") {
    return json(res, 200, {
      hostname: os.hostname(),
      platform: `${os.platform()} ${os.arch()}`,
      uptime: os.uptime(),
      memory: {
        rssBytes: process.memoryUsage().rss,
        heapUsedBytes: process.memoryUsage().heapUsed,
        heapTotalBytes: process.memoryUsage().heapTotal,
      },
      load: os.loadavg(),
    });
  }

  const requested = url.pathname === "/" ? "/index.html" : url.pathname;
  const file = path.resolve(root, "public", `.${requested}`);
  if (!file.startsWith(path.resolve(root, "public") + path.sep))
    return json(res, 403, { error: "forbidden" });
  try {
    const content = await readFile(file);
    res.writeHead(200, {
      "content-type": mime[path.extname(file)] || "application/octet-stream",
    });
    res.end(content);
  } catch {
    json(res, 404, { error: "not found" });
  }
});

server.listen(port, "0.0.0.0", () =>
  console.log(`Command Center listening on :${port}`),
);
setInterval(
  () =>
    publish({
      type: "heartbeat",
      source: "command-center",
      message: "MONITORING LINK ACTIVE",
    }),
  5000,
).unref();

if (process.env.DEMO_MODE !== "false") {
  const samples = [
    {
      type: "shell",
      source: "demo-shell",
      stream: "stdout",
      command: "go test ./...",
      message: "?    github.com/tetsup/flexraid/pkg/io  [no test files]",
    },
    {
      type: "mcp",
      source: "demo-mcp",
      tool: "read_file",
      status: "completed",
      message: "Read AGENTS.md",
    },
    {
      type: "shell",
      source: "demo-shell",
      stream: "stdout",
      command: "go test ./...",
      message: "ok   github.com/tetsup/flexraid/pkg/fuse  0.021s",
    },
    {
      type: "mcp",
      source: "demo-mcp",
      tool: "start_process",
      status: "completed",
      message: "Process started",
    },
    {
      type: "shell",
      source: "demo-shell",
      stream: "stderr",
      command: "go test ./...",
      message: "warning: demonstration output only",
    },
  ];
  let index = 0;
  setInterval(() => publish(samples[index++ % samples.length]), 1700).unref();
}
