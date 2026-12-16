const shell = document.querySelector("#shell-log");
const mcp = document.querySelector("#mcp-log");
const liveConsole = document.querySelector("#live-console");
const severityOf = (event) => {
  const value = `${event.status || ""} ${event.stream || ""} ${event.message || ""}`.toLowerCase();
  if (event.status === "failed" || event.stream === "stderr" || /\b(error|fatal|critical|denied|unavailable)\b/.test(value)) return "critical";
  if (/\b(warn|warning|retry|reconnect|degraded|maintenance|throttl|timeout)\b/.test(value)) return "warning";
  return "normal";
};
const pad = (value) => String(value).padStart(2, "0");
const timeOf = (value) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "--:--:--" :
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
};
const formatBytes = (bytes) => {
  if (!Number.isFinite(bytes)) return "--";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
};
const formatUptime = (seconds) => {
  if (!Number.isFinite(seconds)) return "--";
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return days ? `${days}d ${hours}h` : `${hours}h ${minutes}m`;
};
const appendShell = (event) => {
  if (shell.querySelector(".muted")) shell.replaceChildren();
  const row = document.createElement("p");
  row.className = `line ${event.stream === "stderr" ? "stderr" : ""} severity-${severityOf(event)}`;
  row.tabIndex = 0;
  row.setAttribute("role", "button");
  row.setAttribute("aria-expanded", "false");
  row.title = "Click to expand or collapse";
  for (const [className, value] of [
    ["stamp", timeOf(event.timestamp)],
    ["kind", event.tool || "PROCESS"],
    ["message", event.message || ""],
  ]) {
    const cell = document.createElement("span");
    cell.className = className;
    cell.textContent = value;
    row.append(cell);
  }
  shell.append(row);
  while (shell.children.length > 300) shell.firstElementChild.remove();
  shell.scrollTop = shell.scrollHeight;
  appendLiveConsole(event);
};
const appendLiveConsole = (event) => {
  if (liveConsole.querySelector(".muted")) liveConsole.replaceChildren();
  const entry = document.createElement("div");
  entry.className = `console-entry ${event.stream === "stderr" ? "stderr" : ""}`;
  const prompt = document.createElement("span");
  prompt.className = "prompt";
  prompt.textContent = `$ ${event.command || event.tool || "process"}`;
  const response = document.createElement("span");
  response.className = "response";
  response.textContent = event.message || "(no output)";
  entry.append(prompt, response);
  liveConsole.append(entry);
  while (liveConsole.children.length > 8) liveConsole.firstElementChild.remove();
};
const appendMcp = (event) => {
  if (mcp.querySelector(".muted")) mcp.replaceChildren();
  const row = document.createElement("div");
  row.className = `event ${event.status === "failed" ? "failed" : ""} severity-${severityOf(event)}`;
  row.tabIndex = 0;
  row.setAttribute("role", "button");
  row.setAttribute("aria-expanded", "false");
  row.title = "Click to expand or collapse";
  const meta = document.createElement("div");
  meta.className = "meta";
  const stamp = document.createElement("span");
  stamp.textContent = timeOf(event.timestamp);
  const source = document.createElement("span");
  source.textContent = event.source || "gateway";
  const title = document.createElement("strong");
  title.textContent = event.tool || event.method || "MCP";
  const detail = document.createElement("div");
  const duration = Number.isFinite(event.durationMs) ? ` · ${event.durationMs} ms` : "";
  detail.textContent = `${event.status || "observed"}${duration}`;
  meta.append(stamp, source);
  row.append(meta, title, detail);
  mcp.prepend(row);
  while (mcp.children.length > 100) mcp.lastElementChild.remove();
};
const toggleItem = (item) => {
  const expanded = item.classList.toggle("expanded");
  item.setAttribute("aria-expanded", String(expanded));
};
document.querySelector("#activity-toggle").addEventListener("click", () => {
  const panel = document.querySelector(".activity-panel");
  const expanded = panel.classList.toggle("expanded");
  document.querySelector("#activity-toggle").setAttribute("aria-expanded", String(expanded));
  const drawer = document.querySelector("#commander-drawer");
  drawer.setAttribute("aria-hidden", String(!expanded));
  drawer.inert = !expanded;
});
document.addEventListener("click", (event) => {
  const item = event.target.closest(".line, .event");
  if (item) toggleItem(item);
});
document.addEventListener("keydown", (event) => {
  if ((event.key === "Enter" || event.key === " ") &&
      event.target.matches(".line, .event")) {
    event.preventDefault();
    toggleItem(event.target);
  }
});
const receive = (event) => {
  if (event.type === "shell") appendShell(event);
  else if (event.type === "mcp") appendMcp(event);
};
const connect = () => {
  const stream = new EventSource("/api/events");
  stream.onopen = () => {
    document.querySelector("#connection").textContent = "CONNECTED";
    document.querySelector(".status").className = "status";
    document.querySelector("#bus-status").textContent = "LIVE";
  };
  stream.onmessage = (message) => {
    try {
      receive(JSON.parse(message.data));
    } catch (error) {
      console.error("Invalid event frame", error);
    }
  };
  stream.onerror = () => {
    document.querySelector("#connection").textContent = "RECONNECTING";
    document.querySelector(".status").className = "status warning";
    document.querySelector("#bus-status").textContent = "RECONNECTING";
  };
};
const refreshStatus = async () => {
  try {
    const response = await fetch("/api/status", { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const status = await response.json();
    document.querySelector("#event-count").textContent = status.eventsReceived.toLocaleString();
    document.querySelector("#client-count").textContent = status.activeClients.toLocaleString();
    document.querySelector("#tool-count").textContent = status.mcpCallsStarted.toLocaleString();
  } catch {
    document.querySelector("#bus-status").textContent = "DEGRADED";
  }
};
const refreshSandbox = async () => {
  try {
    const response = await fetch("/api/sandbox", { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const state = await response.json();
    const status = document.querySelector("#sandbox-status");
    const note = document.querySelector("#telemetry-note");
    status.textContent = state.status.toUpperCase().replaceAll("_", " ");
    status.className = state.status === "online" ? "live" :
      (["unavailable", "failed"].includes(state.status) ? "critical" : "warning");
    if (!state.metrics) {
      note.textContent = state.reason || "SANDBOX TELEMETRY UNAVAILABLE";
      return;
    }
    const metrics = state.metrics;
    document.querySelector("#hostname").textContent = metrics.hostname;
    document.querySelector("#platform").textContent = metrics.platform;
    document.querySelector("#uptime").textContent = formatUptime(metrics.uptimeSeconds);
    if (Number.isFinite(metrics.cpuPercent)) {
      document.querySelector("#cpu-label").textContent = `${metrics.cpuPercent.toFixed(1)}% / ${metrics.cpuLimitCores.toFixed(2)} cores`;
      document.querySelector("#cpu-bar").style.width = `${metrics.cpuPercent}%`;
      document.querySelector("#cpu-bar").className = metrics.cpuPercent >= 95 ? "critical" :
        (metrics.cpuPercent >= 80 ? "warning" : "");
      document.querySelector("#cpu-label").className = metrics.cpuPercent >= 95 ? "critical" :
        (metrics.cpuPercent >= 80 ? "warning" : "");
    } else {
      document.querySelector("#cpu-label").textContent = "SAMPLING";
      document.querySelector("#cpu-label").className = "";
      document.querySelector("#cpu-bar").style.width = "0%";
      document.querySelector("#cpu-bar").className = "";
    }
    const memoryPercent = metrics.memoryLimitBytes > 0 ?
      metrics.memoryBytes / metrics.memoryLimitBytes * 100 : null;
    document.querySelector("#memory-label").textContent = memoryPercent === null ?
      formatBytes(metrics.memoryBytes) :
      `${formatBytes(metrics.memoryBytes)} / ${formatBytes(metrics.memoryLimitBytes)} · ${memoryPercent.toFixed(1)}%`;
    document.querySelector("#memory-bar").style.width = memoryPercent === null ?
      "0%" : `${Math.min(100, memoryPercent)}%`;
    const memorySeverity = memoryPercent >= 95 ? "critical" :
      (memoryPercent >= 80 ? "warning" : "");
    document.querySelector("#memory-bar").className = memorySeverity;
    document.querySelector("#memory-label").className = memorySeverity;
    document.querySelector("#processes").textContent = metrics.processLimit === null ?
      String(metrics.processCount ?? "--") :
      `${metrics.processCount ?? "--"} / ${metrics.processLimit}`;
    note.textContent = state.lastSuccessAt ?
      `LAST SAMPLE ${timeOf(state.lastSuccessAt)} · LIVE CGROUP METRICS` :
      "LIVE CGROUP METRICS";
  } catch {
    document.querySelector("#sandbox-status").textContent = "UNAVAILABLE";
    document.querySelector("#sandbox-status").className = "critical";
    document.querySelector("#telemetry-note").textContent = "SANDBOX TELEMETRY REQUEST FAILED";
  }
};
setInterval(() => {
  document.querySelector("#clock").textContent = new Date().toLocaleTimeString(
    "en-GB", { hour12: false },
  );
}, 250);
setInterval(refreshStatus, 2000);
setInterval(refreshSandbox, 3000);
refreshStatus();
refreshSandbox();
connect();