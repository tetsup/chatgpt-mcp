const terminalStatuses = new Set(["completed", "failed"]);
const controlMethods = new Set([
  "initialize",
  "notifications/initialized",
  "server/discover",
]);

const isMainCommandEvent = (event) =>
  typeof event.tool === "string" &&
  event.tool.length > 0 &&
  event.tool !== event.method &&
  !controlMethods.has(event.method) &&
  !controlMethods.has(event.tool);

export function applyTraceEvent(group, event) {
  const timestamp = eventTime(event);
  if (!group.startedEvent || timestamp < eventTime(group.startedEvent))
    group.startedEvent = event;
  if (isLaterEvent(event, group.latestEvent)) group.latestEvent = event;
  if (!isMainCommandEvent(event)) return;

  const operationKey =
    event.callId || `${event.spanId || "unknown"}:${event.tool}`;
  let operation = group.operations.get(operationKey);
  if (!operation) {
    operation = {
      key: operationKey,
      command: event.tool,
      startedEvent: null,
      responseEvent: null,
    };
    group.operations.set(operationKey, operation);
  }
  if (!operation.startedEvent || timestamp < eventTime(operation.startedEvent))
    operation.startedEvent = event;
  if (
    terminalStatuses.has(event.status) &&
    isLaterEvent(event, operation.responseEvent)
  )
    operation.responseEvent = event;
  if (typeof event.tool === "string") operation.command = event.tool;

  const current = group.mainOperation;
  if (
    !current ||
    eventTime(operation.startedEvent) > eventTime(current.startedEvent) ||
    (eventTime(operation.startedEvent) === eventTime(current.startedEvent) &&
      operation.key > current.key)
  )
    group.mainOperation = operation;
}

const severityRank = { normal: 0, warning: 1, critical: 2 };

const eventTime = (event) => {
  if (!event) return Number.NEGATIVE_INFINITY;
  const value = Date.parse(event.timestamp);
  return Number.isFinite(value) ? value : Number.NEGATIVE_INFINITY;
};
const statusPriority = (event) =>
  event.status === "failed"
    ? 3
    : event.status === "completed"
      ? 2
      : event.status === "started"
        ? 1
        : 0;
const isLaterEvent = (candidate, current) => {
  if (!current) return true;
  const candidateTime = eventTime(candidate);
  const currentTime = eventTime(current);
  return candidateTime === currentTime
    ? statusPriority(candidate) > statusPriority(current)
    : candidateTime > currentTime;
};

export class TraceGroupStore {
  #groups = new Map();
  getOrCreate(traceId, create) {
    if (typeof traceId !== "string" || !/^[\da-f]{32}$/i.test(traceId))
      return null;
    const key = traceId.toLowerCase();
    let group = this.#groups.get(key);
    if (!group) {
      group = {
        key,
        traceId: key,
        ...create(),
        spans: new Map(),
        latestEvent: null,
        startedEvent: null,
        mainOperation: null,
        operations: new Map(),
      };
      this.#groups.set(key, group);
    }
    return group;
  }
  get(traceId) {
    return typeof traceId === "string"
      ? this.#groups.get(traceId.toLowerCase()) || null
      : null;
  }
  values() {
    return this.#groups.values();
  }
}

export function getOrCreateSpan(traceGroup, spanId, create) {
  if (typeof spanId !== "string" || !/^[\da-f]{16}$/i.test(spanId)) return null;
  const key = spanId.toLowerCase();
  let span = traceGroup.spans.get(key);
  if (!span) {
    span = {
      key,
      spanId: key,
      ...create(),
      latestEvent: null,
      statusEvent: null,
      severity: "normal",
    };
    traceGroup.spans.set(key, span);
  }
  return span;
}

export function applySpanEvent(group, event) {
  if (isLaterEvent(event, group.latestEvent)) group.latestEvent = event;
  if (event.status) {
    const currentTerminal = terminalStatuses.has(group.statusEvent?.status);
    const candidateTerminal = terminalStatuses.has(event.status);
    if (
      !group.statusEvent ||
      (candidateTerminal && !currentTerminal) ||
      (candidateTerminal === currentTerminal &&
        isLaterEvent(event, group.statusEvent))
    )
      group.statusEvent = event;
  }
  const value =
    `${event.status || ""} ${event.stream || ""} ${event.message || ""}`.toLowerCase();
  const severity =
    event.status === "failed" ||
    event.stream === "stderr" ||
    /\b(error|fatal|critical|denied|unavailable)\b/.test(value)
      ? "critical"
      : /\b(warn|warning|retry|reconnect|degraded|maintenance|throttl|timeout)\b/.test(
            value,
          )
        ? "warning"
        : "normal";
  if (severityRank[severity] > severityRank[group.severity])
    group.severity = severity;
}
