import http from "node:http";
import os from "node:os";
import { readFile } from "node:fs/promises";
import { timingSafeEqual } from "node:crypto";
import { parseMemoryStat, splitMemoryUsage } from "./sandbox-memory.js";

const port = Number(process.env.SANDBOX_METRICS_PORT || 8081);
const token =
  process.env.SANDBOX_METRICS_TOKEN || process.env.SUPERGATEWAY_API_KEY;

function authorized(header) {
  if (!token || typeof header !== "string" || !header.startsWith("Bearer "))
    return false;
  const actual = Buffer.from(header.slice(7));
  const expected = Buffer.from(token);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function readNumber(path) {
  try {
    const value = (await readFile(path, "utf8")).trim();
    return value === "max" ? null : Number(value);
  } catch {
    return null;
  }
}

async function readMemoryCache() {
  try {
    return parseMemoryStat(
      await readFile("/sys/fs/cgroup/memory.stat", "utf8"),
    );
  } catch {
    return null;
  }
}

async function readCpu() {
  try {
    const values = Object.fromEntries(
      (await readFile("/sys/fs/cgroup/cpu.stat", "utf8"))
        .trim()
        .split("\n")
        .map((line) => line.split(/\s+/)),
    );
    return Number(values.usage_usec) || null;
  } catch {
    return null;
  }
}

async function readCpuLimit() {
  try {
    const [quota, period] = (await readFile("/sys/fs/cgroup/cpu.max", "utf8"))
      .trim()
      .split(/\s+/);
    if (quota === "max") return os.availableParallelism?.() || os.cpus().length;
    return Number(quota) / Number(period);
  } catch {
    return null;
  }
}

async function snapshot() {
  const [
    memoryBytes,
    memoryCacheBytes,
    memoryLimitBytes,
    processCount,
    processLimit,
    cpuUsageMicros,
    cpuLimitCores,
  ] = await Promise.all([
    readNumber("/sys/fs/cgroup/memory.current"),
    readMemoryCache(),
    readNumber("/sys/fs/cgroup/memory.max"),
    readNumber("/sys/fs/cgroup/pids.current"),
    readNumber("/sys/fs/cgroup/pids.max"),
    readCpu(),
    readCpuLimit(),
  ]);
  const memory = splitMemoryUsage(memoryBytes, memoryCacheBytes);
  return {
    hostname: os.hostname(),
    platform: `${os.platform()} ${os.arch()}`,
    uptimeSeconds: os.uptime(),
    cpuUsageMicros,
    cpuLimitCores,
    memoryBytes,
    ...memory,
    memoryLimitBytes,
    processCount,
    processLimit,
    collectedAt: new Date().toISOString(),
  };
}

const server = http.createServer(async (req, res) => {
  if (req.url === "/healthz") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ status: "ok" }));
    return;
  }
  if (req.url !== "/metrics" || req.method !== "GET") {
    res.writeHead(404).end();
    return;
  }
  if (!authorized(req.headers.authorization)) {
    res.writeHead(401, {
      "content-type": "application/json",
      "www-authenticate": "Bearer",
    });
    res.end(JSON.stringify({ error: "unauthorized" }));
    return;
  }
  try {
    res.writeHead(200, {
      "content-type": "application/json",
      "cache-control": "no-store",
    });
    res.end(JSON.stringify(await snapshot()));
  } catch {
    res.writeHead(503, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "metrics unavailable" }));
  }
});

server.listen(port, "0.0.0.0", () =>
  console.log(`Sandbox metrics listening on :${port}`),
);
