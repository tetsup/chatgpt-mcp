import {
  TraceGroupStore,
  getOrCreateSpan,
  applySpanEvent,
  applyTraceEvent,
  isMainCommandEvent,
  traceCounts,
  isMainOperationFailed,
  isTraceActive,
  correlationKey,
} from "./request-groups.js";

const mcp = document.querySelector("#mcp-log");
const liveConsole = document.querySelector("#live-console");
const spanList = document.querySelector("#span-list");
const errorList = document.querySelector("#error-list");
const sessionList = document.querySelector("#session-list");

const panelToggleQuery = window.matchMedia("(max-width: 650px)");
const panelToggles = [...document.querySelectorAll(".panel-toggle")];
for (const toggle of panelToggles) {
  toggle.addEventListener("click", () => {
    if (!panelToggleQuery.matches) return;
    const expanded = toggle.getAttribute("aria-expanded") === "true";
    toggle.setAttribute("aria-expanded", String(!expanded));
    toggle.closest(".panel").classList.toggle("collapsed", expanded);
  });
}
panelToggleQuery.addEventListener("change", ({ matches }) => {
  if (matches) return;
  for (const toggle of panelToggles) {
    toggle.setAttribute("aria-expanded", "true");
    toggle.closest(".panel").classList.remove("collapsed");
  }
});

const traceGroups = new TraceGroupStore();
const errorRows = new Map();
let traceActiveWindowMs = 10_000;

const sessionIds = new Set();
let selectedSession = "";
let selectedTraceId = "";
const consoleQueue = [];
let consoleDraining = false;
const mcpEventRows = new Set();
const sessionLedTimers = new Map();
const sessionNumbers = new Map();
const liveLines = [];
const maxLiveLines = 8;
const consoleDrainIntervals = [
  { backlog: 100, interval: 10 },
  { backlog: 30, interval: 20 },
  { backlog: 10, interval: 50 },
];
const consoleDrainInterval = () =>
  consoleDrainIntervals.find(({ backlog }) => consoleQueue.length > backlog)
    ?.interval ?? 100;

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
const formatGigabytes = (bytes) =>
  Number.isFinite(bytes) ? (bytes / 1024 ** 3).toFixed(2) : "--";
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
const syncSessionButtons = () => {
  for (const button of sessionList.querySelectorAll(".session-chip")) {
    const selected = button.dataset.session === selectedSession;
    button.classList.toggle("selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  }
};
const flashSession = (sessionId) => {
  if (!sessionId) return;
  const led = sessionList.querySelector(
    `[data-session="${CSS.escape(sessionId)}"] .session-led`,
  );
  if (!led) return;
  led.classList.remove("lit");
  void led.offsetWidth;
  led.classList.add("lit");
  clearTimeout(sessionLedTimers.get(sessionId));
  sessionLedTimers.set(
    sessionId,
    setTimeout(() => led.classList.remove("lit"), 750),
  );
};
const renderLiveConsole = () => {
  liveConsole.replaceChildren();
  const visibleLines = liveLines.filter(
    (line) => !selectedSession || line.sessionId === selectedSession,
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
    row.hidden = selectedSession && row.dataset.sessionId !== selectedSession;
  }
  for (const row of errorRows.values()) {
    row.hidden = selectedSession && row.dataset.sessionId !== selectedSession;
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
    const aTime = Date.parse(a.startedEvent?.timestamp) || 0;
    const bTime = Date.parse(b.startedEvent?.timestamp) || 0;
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
  trace.row.dataset.sessionId = latestEvent.sessionId || "";
  const operation = trace.mainOperation;
  const response = operation?.responseEvent;
  const status = response?.status || (operation ? "started" : "waiting");
  const title = operation?.command || "Waiting for command…";
  const startTime = timeOf(trace.startedEvent?.timestamp);
  const endTime = response ? timeOf(response.timestamp) : "";
  trace.timeRange.textContent = endTime
    ? `${startTime} → ${endTime}`
    : startTime;
  trace.state.textContent = status.toUpperCase();
  trace.title.textContent = title;
  trace.title.title = title;
  trace.traceIdLabel.textContent = trace.traceId;
  const counts = traceCounts(trace);
  trace.counts.total.textContent = `▣ ${counts.total}`;
  trace.counts.succeeded.textContent = `✓ ${counts.succeeded}`;
  trace.counts.failed.textContent = `× ${counts.failed}`;
  trace.counts.communication.textContent = `⚠ ${counts.communicationErrors}`;
  trace.counts.total.setAttribute(
    "aria-label",
    `Command executions: ${counts.total}`,
  );
  trace.counts.succeeded.setAttribute(
    "aria-label",
    `Successful commands: ${counts.succeeded}`,
  );
  trace.counts.failed.setAttribute(
    "aria-label",
    `Failed commands: ${counts.failed}`,
  );
  trace.counts.communication.setAttribute(
    "aria-label",
    `Communication errors: ${counts.communicationErrors}`,
  );
  trace.counts.failed.classList.toggle("has-count", counts.failed > 0);
  trace.counts.communication.classList.toggle(
    "has-count",
    counts.communicationErrors > 0,
  );
  const active = isTraceActive(trace, Date.now(), traceActiveWindowMs);
  const running = Boolean(
    trace.mainOperation && !trace.mainOperation.responseEvent,
  );
  trace.row.classList.toggle("inactive", !active);
  trace.row.classList.toggle("active", active);
  trace.row.classList.toggle("running", running);
  trace.row.classList.toggle(
    "succeeded",
    Boolean(trace.mainOperation?.responseEvent?.status === "completed"),
  );
  trace.row.classList.toggle("failed", isMainOperationFailed(trace));
  const selected = selectedTraceId === trace.traceId;
  trace.row.classList.toggle("selected", selected);
  trace.trigger.setAttribute("aria-pressed", String(selected));
  trace.row.hidden =
    selectedSession && trace.row.dataset.sessionId !== selectedSession;
};
const renderErrors = (trace) => {
  for (const [key, error] of trace.errors) {
    const rowKey = `${trace.traceId}:${key}`;
    let row = errorRows.get(rowKey);
    if (!row) {
      row = document.createElement("article");
      row.className = "error-row";
      const heading = document.createElement("div");
      heading.className = "error-heading";
      const title = document.createElement("strong");
      const timestamp = document.createElement("time");
      heading.append(title, timestamp);
      const detail = document.createElement("div");
      detail.className = "error-detail";
      const traceId = document.createElement("div");
      traceId.className = "error-trace-id";
      row.append(heading, detail, traceId);
      row._parts = { title, timestamp, detail, traceId };
      row.dataset.traceId = trace.traceId;
      row.dataset.errorKey = key;
      errorRows.set(rowKey, row);
      errorList.prepend(row);
    }
    const { title, timestamp, detail, traceId } = row._parts;
    const label =
      error.errorKind === "communication"
        ? `COMMUNICATION · ${error.tool || error.method || "transport"}`
        : `COMMAND · ${error.command || error.tool || "unknown"}`;
    title.textContent = label;
    timestamp.textContent = timeOf(error.timestamp);
    timestamp.dateTime = error.timestamp || "";
    detail.textContent = error.message || `${label} failed`;
    traceId.textContent = trace.traceId;
    row.dataset.sessionId =
      error.sessionId || trace.latestEvent?.sessionId || "";
    row.title = `${label} · ${error.message || ""}`;
    row.classList.toggle(
      "communication-error",
      error.errorKind === "communication",
    );
    row.hidden = selectedSession && row.dataset.sessionId !== selectedSession;
  }
  for (const [rowKey, row] of errorRows) {
    if (
      row.dataset.traceId === trace.traceId &&
      !trace.errors.has(row.dataset.errorKey)
    ) {
      errorRows.delete(rowKey);
      row.remove();
    }
  }
  while (errorRows.size > 100) {
    const oldest = errorList.lastElementChild;
    if (!oldest) break;
    const key = [...errorRows].find(([, row]) => row === oldest)?.[0];
    if (!key) break;
    traceGroups
      .get(oldest.dataset.traceId)
      ?.errors.delete(oldest.dataset.errorKey);
    errorRows.delete(key);
    oldest.remove();
  }
  if (!errorRows.size) {
    if (!errorList.querySelector(".muted")) {
      const empty = document.createElement("p");
      empty.className = "muted";
      empty.textContent = "No errors observed.";
      errorList.append(empty);
    }
  } else {
    errorList.querySelector(".muted")?.remove();
  }
};
const getTraceGroup = (event) => {
  const group = traceGroups.getOrCreate(event.traceId, () => {
    const row = document.createElement("article");
    row.className = "event-row";
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "event";
    trigger.setAttribute("aria-pressed", "false");
    const indicator = document.createElement("span");
    indicator.className = "activity-indicator";
    indicator.setAttribute("aria-hidden", "true");
    const summary = document.createElement("div");
    summary.className = "event-summary";
    const timeRange = document.createElement("span");
    timeRange.className = "event-time-range";
    const state = document.createElement("span");
    state.className = "event-state";
    const title = document.createElement("strong");
    title.className = "event-title";
    summary.append(timeRange, state, title);
    const metadata = document.createElement("div");
    metadata.className = "event-metadata";
    const traceIdLabel = document.createElement("div");
    traceIdLabel.className = "event-trace-id";
    const counts = {};
    const countStrip = document.createElement("div");
    countStrip.className = "event-counts";
    for (const name of ["total", "succeeded", "failed", "communication"]) {
      const item = document.createElement("span");
      item.className = `event-count ${name}`;
      counts[name] = item;
      item.title = {
        total: "Command executions",
        succeeded: "Successful commands",
        failed: "Failed commands",
        communication: "Communication errors",
      }[name];
      countStrip.append(item);
    }
    metadata.append(traceIdLabel, countStrip);
    trigger.append(indicator, summary, metadata);
    const created = {
      key: correlationKey(event.traceId),
      traceId: correlationKey(event.traceId),
      row,
      trigger,
      timeRange,
      title,
      state,
      traceIdLabel,
      counts,
      spans: new Map(),
      latestEvent: null,
      startedEvent: null,
      mainOperation: null,
      operations: new Map(),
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
  }, event.source);
  if (!group.row.isConnected) {
    mcpEventRows.add(group.row);
    mcp.querySelector(":scope > .muted")?.remove();
    mcp.prepend(group.row);
  }
  return group;
};
const spanIdentity = (event) =>
  event.spanId || (event.source === "copilot-cli" ? event.callId : undefined);
const getSpanGroup = (trace, event) => {
  const spanIdValue = spanIdentity(event);
  const existing = trace.spans.get(correlationKey(spanIdValue));
  if (existing) return existing;
  const row = document.createElement("article");
  row.className = "span-row";
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "span";
  trigger.setAttribute("aria-expanded", "false");
  const indicator = document.createElement("span");
  indicator.className = "activity-indicator";
  indicator.setAttribute("aria-hidden", "true");
  const heading = document.createElement("div");
  heading.className = "span-heading";
  const id = document.createElement("strong");
  id.className = "span-command";
  id.textContent = event.command || event.tool || event.method || "MCP request";
  id.title = event.command || event.tool || event.method || spanIdValue;
  const state = document.createElement("span");
  state.className = "span-state";
  heading.append(id, state);
  const meta = document.createElement("div");
  meta.className = "span-meta";
  trigger.append(indicator, heading, meta);
  const output = document.createElement("div");
  output.className = "event-output";
  trigger.addEventListener("click", () => {
    const expanded = row.classList.toggle("expanded");
    trigger.setAttribute("aria-expanded", String(expanded));
  });
  row.append(trigger, output);
  return getOrCreateSpan(trace, spanIdValue, () => ({
    row,
    trigger,
    state,
    meta,
    command: event.command || "",
  }), event.source);
};
const updateSpanSummary = (span, event) => {
  applySpanEvent(span, event);
  const latestEvent = span.latestEvent;
  if (typeof event.command === "string" && event.command.trim()) {
    span.command = event.command.trim();
  }
  const command =
    span.command || latestEvent.tool || latestEvent.method || span.spanId;
  const statusEvent = span.statusEvent || latestEvent;
  span.row.classList.remove(
    "severity-normal",
    "severity-warning",
    "severity-critical",
  );
  span.row.classList.add(`severity-${span.severity}`);
  const status = span.statusEvent?.status;
  span.row.classList.toggle(
    "running",
    status !== "completed" && status !== "failed",
  );
  span.row.classList.toggle("succeeded", status === "completed");
  span.row.classList.toggle("failed", status === "failed");
  span.state.textContent = (
    statusEvent.status ||
    statusEvent.stream ||
    "observed"
  ).toUpperCase();
  if (Number.isFinite(statusEvent.durationMs))
    span.state.textContent += ` · ${statusEvent.durationMs} ms`;
  const commandLabel = span.row.querySelector(".span-command");
  commandLabel.textContent = command;
  commandLabel.title = command;
  span.trigger.setAttribute(
    "aria-label",
    `${command}: ${span.state.textContent}`,
  );
  span.meta.textContent = `${timeOf(latestEvent.timestamp)} · ${span.spanId}`;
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
      await new Promise((resolve) =>
        setTimeout(resolve, consoleDrainInterval()),
      );
  }
  consoleDraining = false;
};
const appendLiveConsole = (event) => {
  if (!event.traceId || !spanIdentity(event) || !event.command) return;
  const common = {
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
  const trace = getTraceGroup(event);
  if (!trace) return;
  applyTraceEvent(trace, event);
  if (
    isMainCommandEvent(event) &&
    spanIdentity(event) &&
    (/^[\da-f]{16}$/i.test(event.spanId || "") ||
      event.source === "copilot-cli")
  ) {
    const span = getSpanGroup(trace, event);
    appendDetailEvent(span.row, event);
    updateSpanSummary(span, event);
  }
  renderErrors(trace);
  updateTraceSummary(trace);
  mcp.prepend(trace.row);
  if (selectedTraceId === trace.traceId) renderSpanList();
  trimEventGroups();
  if (!trace.row.hidden) mcp.querySelector(".empty-events")?.remove();
};
const appendShell = (event) => {
  if (event.traceId && spanIdentity(event) && event.command) appendLiveConsole(event);
  appendTraceEvent(event);
};
const appendMcp = (event) => appendTraceEvent(event);
const updateSessionFilter = (sessionId) => {
  if (!sessionId || sessionIds.has(sessionId)) return;
  sessionIds.add(sessionId);
  const number = sessionNumbers.size + 1;
  sessionNumbers.set(sessionId, number);
  const button = document.createElement("button");
  button.type = "button";
  button.className = "session-chip";
  button.dataset.session = sessionId;
  button.title = sessionId;
  const led = document.createElement("i");
  led.className = "session-led";
  led.setAttribute("aria-hidden", "true");
  const label = document.createElement("span");
  label.className = "session-name";
  label.textContent = `S${String(number).padStart(2, "0")} · ${sessionId.slice(0, 10)}`;
  button.append(led, label);
  button.addEventListener("click", () => {
    selectedSession = sessionId;
    syncSessionButtons();
    refreshVisibleEvents();
  });
  sessionList.append(button);
  syncSessionButtons();
};
sessionList.addEventListener("click", (event) => {
  const button = event.target.closest(".session-chip");
  if (!button || !sessionList.contains(button) || button.dataset.session)
    return;
  selectedSession = "";
  syncSessionButtons();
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
    flashSession(event.sessionId);
    appendMcp(event);
  } else if (event.type === "shell") {
    flashSession(event.sessionId);
    appendShell(event);
  }
};
const loadConfig = async () => {
  try {
    const response = await fetch("/api/config", { cache: "no-store" });
    if (!response.ok) return;
    const config = await response.json();
    if (
      Number.isFinite(config.traceActiveWindowSeconds) &&
      config.traceActiveWindowSeconds > 0
    )
      traceActiveWindowMs = config.traceActiveWindowSeconds * 1000;
  } catch {
    // Keep the documented 10-second fallback when runtime config is unavailable.
  }
};
const refreshTraceActivity = () => {
  for (const trace of traceGroups.values()) updateTraceSummary(trace);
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
    const memoryUsedBytes = Number.isFinite(metrics.memoryUsedBytes)
      ? metrics.memoryUsedBytes
      : metrics.memoryBytes;
    const memoryCacheBytes = Number.isFinite(metrics.memoryCacheBytes)
      ? metrics.memoryCacheBytes
      : null;
    const memoryPercent =
      Number.isFinite(memoryUsedBytes) && metrics.memoryLimitBytes > 0
        ? (memoryUsedBytes / metrics.memoryLimitBytes) * 100
        : null;
    const memoryUsedWidth =
      memoryPercent === null
        ? 0
        : Math.min(100, (memoryUsedBytes / metrics.memoryLimitBytes) * 100);
    const memoryCacheWidth =
      metrics.memoryLimitBytes > 0
        ? Math.min(
            100 - memoryUsedWidth,
            ((memoryCacheBytes ?? 0) / metrics.memoryLimitBytes) * 100,
          )
        : 0;
    document.querySelector("#memory-label").textContent =
      `${formatGigabytes(memoryUsedBytes)} GB used · ${formatGigabytes(memoryCacheBytes)} GB cache` +
      (memoryPercent === null
        ? ""
        : ` / ${formatGigabytes(metrics.memoryLimitBytes)} GB · ${memoryPercent.toFixed(1)}%`);
    document.querySelector("#memory-bar").style.width = `${memoryUsedWidth}%`;
    document.querySelector("#memory-cache-bar").style.width =
      `${memoryCacheWidth}%`;
    document.querySelector("#memory-cache-bar").style.left =
      `${memoryUsedWidth}%`;
    const memorySeverity =
      memoryPercent >= 95 ? "critical" : memoryPercent >= 80 ? "warning" : "";
    document.querySelector("#memory-bar").className = memorySeverity;
    document.querySelector("#memory-cache-bar").className = memorySeverity;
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
setInterval(refreshTraceActivity, 1000);
loadConfig();
refreshStatus();
refreshSandbox();
connect();
