const mcp = document.querySelector("#mcp-log");
const liveConsole = document.querySelector("#live-console");
const workspaceList = document.querySelector("#workspace-list");
const mcpRows = new Map();
const pendingOutputs = new Map();
const workspaceFilters = new Map();
const workspaceLedTimers = new Map();
const liveLines = [];
const maxLiveLines = 8;
let workspacesLoaded = false;
let workspaceSignature = "";
const severityOf = (event) => {
  const value =
    `${event.status || ""} ${event.stream || ""} ${event.message || ""}`.toLowerCase();
  if (
    event.status === "failed" ||
    event.stream === "stderr" ||
    /\b(error|fatal|critical|denied|unavailable)\b/.test(value)
  )
    return "critical";
  if (
    /\b(warn|warning|retry|reconnect|degraded|maintenance|throttl|timeout)\b/.test(
      value,
    )
  )
    return "warning";
  return "normal";
};
const pad = (value) => String(value).padStart(2, "0");
const timeOf = (value) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "--:--:--"
    : `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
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
const workspaceAncestors = (workspace) => {
  if (!workspace) return [];
  const parts = workspace.split("/");
  return parts.map((_, index) => parts.slice(0, index + 1).join("/"));
};
const isWorkspaceEnabled = (workspace) =>
  !workspacesLoaded ||
  (workspace
    ? workspaceAncestors(workspace).every(
        (id) => workspaceFilters.get(id) !== false,
      )
    : workspaceFilters.get("__unscoped__") !== false);
const syncWorkspaceButtons = () => {
  for (const button of workspaceList.querySelectorAll(
    ".workspace-chip[data-workspace]",
  )) {
    const id = button.dataset.workspace;
    const enabled =
      id === "__unscoped__"
        ? workspaceFilters.get(id) !== false
        : isWorkspaceEnabled(id);
    button.setAttribute("aria-pressed", String(enabled));
    button.classList.toggle("off", !enabled);
  }
};
const flashWorkspace = (workspace) => {
  for (const id of workspaceAncestors(workspace)) {
    const led = workspaceList.querySelector(
      `[data-workspace="${CSS.escape(id)}"] .workspace-led`,
    );
    if (!led) continue;
    led.classList.remove("lit");
    void led.offsetWidth;
    led.classList.add("lit");
    clearTimeout(workspaceLedTimers.get(id));
    workspaceLedTimers.set(
      id,
      setTimeout(() => led.classList.remove("lit"), 750),
    );
  }
};
const renderLiveConsole = () => {
  liveConsole.replaceChildren();
  const visibleLines = liveLines.filter((line) =>
    isWorkspaceEnabled(line.workspace),
  );
  if (!visibleLines.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "Waiting for command output...";
    liveConsole.append(empty);
    return;
  }
  for (const line of visibleLines) {
    const item = document.createElement("div");
    item.className = `console-line ${line.kind}${line === visibleLines.at(-1) ? " newest" : ""}`;
    item.textContent = line.text;
    liveConsole.append(item);
  }
};
const refreshVisibleEvents = () => {
  for (const [callId, row] of mcpRows) {
    row.hidden = !isWorkspaceEnabled(row.dataset.workspace || null);
  }
  renderLiveConsole();
  if (![...mcpRows.values()].some((row) => !row.hidden)) {
    if (!mcp.querySelector(".empty-events")) {
      const empty = document.createElement("p");
      empty.className = "muted empty-events";
      empty.textContent = "No matching MCP activity.";
      mcp.append(empty);
    }
  } else {
    mcp.querySelector(".empty-events")?.remove();
  }
};
const renderWorkspaces = (workspaces) => {
  const signature = JSON.stringify(
    workspaces.map(({ id, label, kind }) => ({ id, label, kind })),
  );
  if (signature === workspaceSignature) return;
  workspaceSignature = signature;
  workspaceList.replaceChildren();
  for (const workspace of workspaces) {
    workspaceFilters.set(
      workspace.id,
      workspaceFilters.get(workspace.id) ?? true,
    );
    const button = document.createElement("button");
    button.type = "button";
    button.className = `workspace-chip${workspace.kind === "project" ? " project-chip" : ""}`;
    button.dataset.workspace = workspace.id;
    button.title =
      workspace.kind === "workspace"
        ? `${workspace.project} / ${workspace.label}`
        : workspace.label;
    const led = document.createElement("i");
    led.className = "workspace-led";
    led.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.className = "workspace-name";
    label.textContent =
      workspace.kind === "workspace" ? `↳ ${workspace.label}` : workspace.label;
    button.append(led, label);
    button.addEventListener("click", () => {
      workspaceFilters.set(workspace.id, !workspaceFilters.get(workspace.id));
      syncWorkspaceButtons();
      refreshVisibleEvents();
    });
    workspaceList.append(button);
  }
  workspaceFilters.set(
    "__unscoped__",
    workspaceFilters.get("__unscoped__") ?? true,
  );
  const unscoped = document.createElement("button");
  unscoped.type = "button";
  unscoped.className = "workspace-chip unscoped-chip";
  unscoped.dataset.workspace = "__unscoped__";
  unscoped.title = "Events without a workspace path";
  const led = document.createElement("i");
  led.className = "workspace-led";
  led.setAttribute("aria-hidden", "true");
  const label = document.createElement("span");
  label.className = "workspace-name";
  label.textContent = "UNSCOPED";
  unscoped.append(led, label);
  unscoped.addEventListener("click", () => {
    workspaceFilters.set("__unscoped__", !workspaceFilters.get("__unscoped__"));
    syncWorkspaceButtons();
    refreshVisibleEvents();
  });
  workspaceList.append(unscoped);
  workspacesLoaded = true;
  syncWorkspaceButtons();
  refreshVisibleEvents();
};
const refreshWorkspaces = async () => {
  try {
    const response = await fetch("/api/workspaces", { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const result = await response.json();
    renderWorkspaces(result.workspaces || []);
  } catch {
    workspaceSignature = "";
    if (!workspaceList.querySelector(".workspace-chip")) {
      workspaceList.textContent = "WORKSPACE LIST UNAVAILABLE";
    }
  }
};
const updateRowOutput = (row, event) => {
  if (event.stream !== "stdout") return;
  const output = row.querySelector(".event-output");
  if (output.querySelector(".muted")) output.replaceChildren();
  const block = document.createElement("pre");
  block.className = "stdout-block";
  block.textContent = event.message || "(empty stdout)";
  output.append(block);
  while (output.children.length > 12) output.firstElementChild.remove();
};
const appendLiveConsole = (event) => {
  const workspace = event.workspace || null;
  if (event.command)
    liveLines.push({ kind: "command", text: `$ ${event.command}`, workspace });
  for (const line of String(event.message || "").split(/\r?\n/)) {
    if (line.length || event.message) {
      liveLines.push({
        kind: event.stream === "stderr" ? "stderr" : "response",
        text: line,
        workspace,
      });
    }
  }
  if (liveLines.length > maxLiveLines)
    liveLines.splice(0, liveLines.length - maxLiveLines);
  renderLiveConsole();
};
const appendShell = (event) => {
  const row = mcpRows.get(event.callId);
  if (row) {
    updateRowOutput(row, event);
  } else if (event.stream === "stdout" && event.callId) {
    const pending = pendingOutputs.get(event.callId) || [];
    pending.push(event);
    if (pending.length > 12) pending.shift();
    pendingOutputs.set(event.callId, pending);
    while (pendingOutputs.size > 100)
      pendingOutputs.delete(pendingOutputs.keys().next().value);
  }
  appendLiveConsole(event);
};
const appendMcp = (event) => {
  if (!event.callId) return;
  let row = mcpRows.get(event.callId);
  if (!row) {
    row = document.createElement("article");
    row.className = `event-row severity-${severityOf(event)}`;
    row.dataset.workspace = event.workspace || "";
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "event";
    trigger.setAttribute("aria-expanded", "false");
    const meta = document.createElement("div");
    meta.className = "meta";
    const stamp = document.createElement("span");
    stamp.className = "event-time";
    stamp.textContent = timeOf(event.timestamp);
    const source = document.createElement("span");
    source.className = "event-source";
    source.textContent = event.source || "gateway";
    meta.append(stamp, source);
    const title = document.createElement("strong");
    title.className = "event-title";
    title.textContent = event.tool || event.method || "MCP";
    const state = document.createElement("span");
    state.className = "event-state";
    state.textContent = "RUNNING";
    const output = document.createElement("div");
    output.className = "event-output";
    const placeholder = document.createElement("p");
    placeholder.className = "muted";
    placeholder.textContent = "Waiting for standard output...";
    output.append(placeholder);
    trigger.append(meta, title, state);
    trigger.addEventListener("click", () => {
      const expanded = row.classList.toggle("expanded");
      trigger.setAttribute("aria-expanded", String(expanded));
    });
    row.append(trigger, output);
    mcpRows.set(event.callId, row);
    mcp.querySelector(":scope > .muted")?.remove();
    mcp.prepend(row);
    for (const pending of pendingOutputs.get(event.callId) || [])
      updateRowOutput(row, pending);
    pendingOutputs.delete(event.callId);
    while (mcpRows.size > 100) {
      const oldest = mcp.lastElementChild;
      if (!oldest || oldest === row) break;
      mcpRows.delete([...mcpRows].find(([, value]) => value === oldest)?.[0]);
      oldest.remove();
    }
  }
  const state = row.querySelector(".event-state");
  if (event.status === "completed") state.textContent = "COMPLETED";
  else if (event.status === "failed") state.textContent = "FAILED";
  else state.textContent = "RUNNING";
  if (Number.isFinite(event.durationMs))
    state.textContent += ` · ${event.durationMs} ms`;
  row.classList.toggle("failed", event.status === "failed");
  row.classList.toggle("severity-critical", event.status === "failed");
  row.hidden = !isWorkspaceEnabled(event.workspace || null);
  if (row.hidden) return;
  mcp.querySelector(".empty-events")?.remove();
};
const receive = (event) => {
  if (event.type === "mcp") {
    flashWorkspace(event.workspace);
    appendMcp(event);
  } else if (event.type === "shell") {
    flashWorkspace(event.workspace);
    appendShell(event);
  }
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
    document.querySelector("#event-count").textContent =
      status.eventsReceived.toLocaleString();
    document.querySelector("#client-count").textContent =
      status.activeClients.toLocaleString();
    document.querySelector("#tool-count").textContent =
      status.mcpCallsStarted.toLocaleString();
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
    status.className =
      state.status === "online"
        ? "live"
        : ["unavailable", "failed"].includes(state.status)
          ? "critical"
          : "warning";
    if (!state.metrics) {
      note.textContent = state.reason || "SANDBOX TELEMETRY UNAVAILABLE";
      return;
    }
    const metrics = state.metrics;
    document.querySelector("#hostname").textContent = metrics.hostname;
    document.querySelector("#platform").textContent = metrics.platform;
    document.querySelector("#uptime").textContent = formatUptime(
      metrics.uptimeSeconds,
    );
    if (Number.isFinite(metrics.cpuPercent)) {
      document.querySelector("#cpu-label").textContent =
        `${metrics.cpuPercent.toFixed(1)}% / ${metrics.cpuLimitCores.toFixed(2)} cores`;
      document.querySelector("#cpu-bar").style.width = `${metrics.cpuPercent}%`;
      document.querySelector("#cpu-bar").className =
        metrics.cpuPercent >= 95
          ? "critical"
          : metrics.cpuPercent >= 80
            ? "warning"
            : "";
      document.querySelector("#cpu-label").className =
        metrics.cpuPercent >= 95
          ? "critical"
          : metrics.cpuPercent >= 80
            ? "warning"
            : "";
    } else {
      document.querySelector("#cpu-label").textContent = "SAMPLING";
      document.querySelector("#cpu-label").className = "";
      document.querySelector("#cpu-bar").style.width = "0%";
      document.querySelector("#cpu-bar").className = "";
    }
    const memoryPercent =
      metrics.memoryLimitBytes > 0
        ? (metrics.memoryBytes / metrics.memoryLimitBytes) * 100
        : null;
    document.querySelector("#memory-label").textContent =
      memoryPercent === null
        ? formatBytes(metrics.memoryBytes)
        : `${formatBytes(metrics.memoryBytes)} / ${formatBytes(metrics.memoryLimitBytes)} · ${memoryPercent.toFixed(1)}%`;
    document.querySelector("#memory-bar").style.width =
      memoryPercent === null ? "0%" : `${Math.min(100, memoryPercent)}%`;
    const memorySeverity =
      memoryPercent >= 95 ? "critical" : memoryPercent >= 80 ? "warning" : "";
    document.querySelector("#memory-bar").className = memorySeverity;
    document.querySelector("#memory-label").className = memorySeverity;
    document.querySelector("#processes").textContent =
      metrics.processLimit === null
        ? String(metrics.processCount ?? "--")
        : `${metrics.processCount ?? "--"} / ${metrics.processLimit}`;
    note.textContent = state.lastSuccessAt
      ? `LAST SAMPLE ${timeOf(state.lastSuccessAt)} · LIVE CGROUP METRICS`
      : "LIVE CGROUP METRICS";
  } catch {
    document.querySelector("#sandbox-status").textContent = "UNAVAILABLE";
    document.querySelector("#sandbox-status").className = "critical";
    document.querySelector("#telemetry-note").textContent =
      "SANDBOX TELEMETRY REQUEST FAILED";
  }
};
setInterval(() => {
  document.querySelector("#clock").textContent = new Date().toLocaleTimeString(
    "en-GB",
    { hour12: false },
  );
}, 250);
setInterval(refreshStatus, 2000);
setInterval(refreshSandbox, 3000);
refreshStatus();
refreshSandbox();
refreshWorkspaces();
setInterval(refreshWorkspaces, 15000);
connect();
