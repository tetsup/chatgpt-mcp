import {
  TraceGroupStore,
  getOrCreateSpan,
  applySpanEvent,
} from "./request-groups.js";

const mcp = document.querySelector("#mcp-log");
const liveConsole = document.querySelector("#live-console");
const spanList = document.querySelector("#span-list");
const workspaceList = document.querySelector("#workspace-list");
const traceGroups = new TraceGroupStore();
const sessionFilter = document.querySelector("#session-filter");
const sessionIds = new Set();
let selectedSession = "";
let traceSequence = 0;
let selectedTraceId = "";
const traceNumbers = new Map();
const consoleQueue = [];
let consoleDraining = false;
const mcpEventRows = new Set();
const workspaceFilters = new Map();
const workspaceLedTimers = new Map();
const liveLines = [];
const maxLiveLines = 8;
let workspacesLoaded = false;
let workspaceSignature = "";
const pad = (value) => String(value).padStart(2, "0");
const timeOf = (value) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "--:--:--"
    : `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
};
const timestampOf = (value) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown timestamp";
  const datePart = date.toLocaleDateString("ja-JP", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return `${datePart} ${timeOf(value)}.${String(date.getMilliseconds()).padStart(3, "0")}`;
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
  const visibleLines = liveLines.filter(
    (line) =>
      isWorkspaceEnabled(line.workspace) &&
      (!selectedSession || line.sessionId === selectedSession),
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
  for (const row of mcpEventRows) {
    row.hidden =
      !isWorkspaceEnabled(row.dataset.workspace || null) ||
      (selectedSession && row.dataset.sessionId !== selectedSession);
  }
  renderLiveConsole();
  renderSpanList();
  if (![...mcpEventRows].some((row) => !row.hidden)) {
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
const appendDetailEvent = (row, event) => {
  const output = row.querySelector(".event-output");
  output.querySelector(".muted")?.remove();
  const entry = document.createElement("div");
  entry.className = "event-detail-entry";
  const meta = document.createElement("div");
  meta.className = "event-detail-meta";
  const timestamp = document.createElement("time");
  timestamp.dateTime = event.timestamp || "";
  timestamp.textContent = timestampOf(event.timestamp);
  const description = document.createElement("span");
  description.textContent = [
    event.source || "gateway",
    event.status || event.stream || event.type || "event",
  ]
    .filter(Boolean)
    .join(" · ")
    .toUpperCase();
  meta.append(timestamp, description);
  const message = document.createElement("pre");
  message.className = "stdout-block";
  const parts = [];
  if (event.command) parts.push(`$ ${event.command}`);
  if (event.message) parts.push(event.message);
  message.textContent = parts.join("\n") || "No additional details.";
  entry.append(meta, message);
  output.append(entry);
  while (output.children.length > 100) output.firstElementChild.remove();
};
const renderSpanList = () => {
  spanList.replaceChildren();
  const trace = traceGroups.get(selectedTraceId);
  if (!trace || trace.row.hidden) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "Select a Trace ID to inspect its spans.";
    spanList.append(empty);
    return;
  }
  const spans = [...trace.spans.values()].sort((a, b) => {
    const aTime = Date.parse(a.latestEvent?.timestamp) || 0;
    const bTime = Date.parse(b.latestEvent?.timestamp) || 0;
    return bTime - aTime;
  });
  if (!spans.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "No span events for this Trace ID yet.";
    spanList.append(empty);
    return;
  }
  for (const span of spans) spanList.append(span.row);
};
const updateTraceSummary = (trace) => {
  const latestEvent = trace.latestEvent;
  if (!latestEvent) return;
  trace.row.dataset.workspace = latestEvent.workspace || "";
  trace.row.dataset.sessionId = latestEvent.sessionId || "";
  trace.stamp.textContent = timeOf(latestEvent.timestamp);
  trace.source.textContent = latestEvent.source || "gateway";
  trace.title.textContent = `id:${traceNumbers.get(trace.traceId)}`;
  trace.state.textContent = `${trace.spans.size} SPAN${trace.spans.size === 1 ? "" : "S"}`;
  trace.traceIdLabel.textContent = trace.traceId.slice(0, 12);
  const selected = selectedTraceId === trace.traceId;
  trace.row.classList.toggle("selected", selected);
  trace.trigger.setAttribute("aria-pressed", String(selected));
  trace.row.hidden =
    !isWorkspaceEnabled(trace.row.dataset.workspace || null) ||
    (selectedSession && trace.row.dataset.sessionId !== selectedSession);
};
const getTraceGroup = (event) => {
  const group = traceGroups.getOrCreate(event.traceId, () => {
    const row = document.createElement("article");
    row.className = "event-row";
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "event";
    trigger.setAttribute("aria-pressed", "false");
    const meta = document.createElement("div");
    meta.className = "meta";
    const stamp = document.createElement("span");
    stamp.className = "event-time";
    const source = document.createElement("span");
    source.className = "event-source";
    meta.append(stamp, source);
    const title = document.createElement("strong");
    title.className = "event-title";
    const statusLine = document.createElement("div");
    statusLine.className = "event-status-line";
    const state = document.createElement("span");
    state.className = "event-state";
    const traceIdLabel = document.createElement("span");
    traceIdLabel.className = "event-trace-id";
    statusLine.append(state, traceIdLabel);
    trigger.append(meta, title, statusLine);
    const created = {
      key: event.traceId.toLowerCase(),
      traceId: event.traceId.toLowerCase(),
      row,
      trigger,
      stamp,
      source,
      title,
      state,
      traceIdLabel,
      spans: new Map(),
      latestEvent: null,
    };
    trigger.addEventListener("click", () => {
      selectedTraceId = created.traceId;
      for (const item of traceGroups.values()) updateTraceSummary(item);
      renderSpanList();
    });
    row.append(trigger);
    mcpEventRows.add(row);
    mcp.querySelector(":scope > .muted")?.remove();
    mcp.prepend(row);
    return created;
  });
  if (!group.row.isConnected) {
    mcpEventRows.add(group.row);
    mcp.querySelector(":scope > .muted")?.remove();
    mcp.prepend(group.row);
  }
  return group;
};
const getSpanGroup = (trace, event) => {
  const existing = trace.spans.get(event.spanId.toLowerCase());
  if (existing) return existing;
  const row = document.createElement("article");
  row.className = "span-row";
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "span";
  trigger.setAttribute("aria-expanded", "false");
  const heading = document.createElement("div");
  heading.className = "span-heading";
  const id = document.createElement("strong");
  id.textContent = event.spanId.toLowerCase();
  const state = document.createElement("span");
  state.className = "span-state";
  heading.append(id, state);
  const meta = document.createElement("div");
  meta.className = "span-meta";
  trigger.append(heading, meta);
  const output = document.createElement("div");
  output.className = "event-output";
  trigger.addEventListener("click", () => {
    const expanded = row.classList.toggle("expanded");
    trigger.setAttribute("aria-expanded", String(expanded));
  });
  row.append(trigger, output);
  return getOrCreateSpan(trace, event.spanId, () => ({
    row,
    trigger,
    state,
    meta,
  }));
};
const updateSpanSummary = (span, event) => {
  applySpanEvent(span, event);
  const latestEvent = span.latestEvent;
  const statusEvent = span.statusEvent || latestEvent;
  span.row.classList.remove(
    "severity-normal",
    "severity-warning",
    "severity-critical",
  );
  span.row.classList.add(`severity-${span.severity}`);
  span.state.textContent = (
    statusEvent.status ||
    statusEvent.stream ||
    "observed"
  ).toUpperCase();
  if (Number.isFinite(statusEvent.durationMs))
    span.state.textContent += ` · ${statusEvent.durationMs} ms`;
  span.meta.textContent = `${timeOf(latestEvent.timestamp)} · ${latestEvent.command || latestEvent.source || "MCP request"}`;
};
const drainConsoleQueue = async () => {
  if (consoleDraining) return;
  consoleDraining = true;
  while (consoleQueue.length) {
    const line = consoleQueue.shift();
    liveLines.push(line);
    if (liveLines.length > maxLiveLines)
      liveLines.splice(0, liveLines.length - maxLiveLines);
    renderLiveConsole();
    liveConsole.scrollTop = liveConsole.scrollHeight;
    if (consoleQueue.length)
      await new Promise((resolve) => setTimeout(resolve, 100));
  }
  consoleDraining = false;
};
const appendLiveConsole = (event) => {
  if (!event.traceId || !event.spanId || !event.command) return;
  const common = {
    workspace: event.workspace || null,
    sessionId: event.sessionId || "",
  };
  consoleQueue.push({ ...common, kind: "command", text: `$ ${event.command}` });
  const lines = String(event.message || "")
    .replace(/\r/g, "")
    .split("\n");
  for (const line of lines) {
    if (line.length || event.message)
      consoleQueue.push({
        ...common,
        kind: event.stream === "stderr" ? "stderr" : "response",
        text: line,
      });
  }
  void drainConsoleQueue();
};
const appendTraceEvent = (event) => {
  if (!event.traceId) return;
  let number = traceNumbers.get(event.traceId.toLowerCase());
  if (!number) {
    number = ++traceSequence;
    traceNumbers.set(event.traceId.toLowerCase(), number);
  }
  const trace = getTraceGroup(event);
  if (!trace) return;
  if (
    !trace.latestEvent ||
    Date.parse(event.timestamp) >= Date.parse(trace.latestEvent.timestamp)
  )
    trace.latestEvent = event;
  if (event.spanId && /^[\da-f]{16}$/i.test(event.spanId)) {
    const span = getSpanGroup(trace, event);
    appendDetailEvent(span.row, event);
    updateSpanSummary(span, event);
  }
  updateTraceSummary(trace);
  mcp.prepend(trace.row);
  if (selectedTraceId === trace.traceId) renderSpanList();
  trimEventGroups();
  if (!trace.row.hidden) mcp.querySelector(".empty-events")?.remove();
};
const appendShell = (event) => {
  if (event.traceId && event.spanId && event.command) appendLiveConsole(event);
  appendTraceEvent(event);
};
const appendMcp = (event) => appendTraceEvent(event);
const updateSessionFilter = (sessionId) => {
  if (!sessionId || sessionIds.has(sessionId)) return;
  sessionIds.add(sessionId);
  const option = document.createElement("option");
  option.value = sessionId;
  option.textContent =
    sessionId.length > 24 ? `${sessionId.slice(0, 24)}…` : sessionId;
  option.title = sessionId;
  sessionFilter.append(option);
};
sessionFilter.addEventListener("change", () => {
  selectedSession = sessionFilter.value;
  refreshVisibleEvents();
});
const trimEventGroups = () => {
  while (mcpEventRows.size > 100) {
    const oldest = [...mcp.children]
      .reverse()
      .find((child) => child.classList.contains("event-row"));
    if (!oldest) break;
    mcpEventRows.delete(oldest);
    oldest.remove();
  }
};
const receive = (event) => {
  updateSessionFilter(event.sessionId);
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
