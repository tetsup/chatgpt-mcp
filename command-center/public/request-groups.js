const terminalStatuses = new Set(["completed", "failed"]);
export const controlMethods = new Set([
  "initialize",
  "notifications/initialized",
  "server/discover",
]);

export const isCommunicationEvent = (event) =>
  controlMethods.has(event.method) ||
  controlMethods.has(event.tool) ||
  event.tool === "upstream" ||
  (typeof event.method === "string" && event.tool === event.method);

export const isMainCommandEvent = (event) =>
  typeof event.tool === "string" &&
  event.tool.length > 0 &&
  !isCommunicationEvent(event) &&
  event.tool !== event.method;

export function applyTraceEvent(group, event) {
  const timestamp = eventTime(event);
  if (!group.startedEvent || timestamp < eventTime(group.startedEvent))
    group.startedEvent = event;
  if (isLaterEvent(event, group.latestEvent)) group.latestEvent = event;

  if (isCommunicationEvent(event)) {
    const key =
      event.callId ||
      `${event.spanId || "unknown"}:${event.tool || event.method}`;
    const current = group.communicationEvents.get(key);
    if (event.status && (!current || isLaterEvent(event, current))) {
      group.communicationEvents.set(key, event);
      if (event.status === "failed") {
        group.communicationErrors.set(key, event);
        group.errors.set(key, { ...event, errorKind: "communication" });
      } else if (event.status === "completed") {
        group.communicationErrors.delete(key);
        group.errors.delete(key);
      }
    }
    if (
      event.tool === "upstream" &&
      event.status === "failed" &&
      event.spanId
    ) {
      const operation = [...group.operations.values()].find(
        (item) => item.spanId === event.spanId,
      );
      if (operation && isLaterEvent(event, operation.responseEvent))
        operation.responseEvent = event;
    }
    return;
  }
  if (!isMainCommandEvent(event)) return;

  const operationKey =
    event.callId || `${event.spanId || "unknown"}:${event.tool}`;
  let operation = group.operations.get(operationKey);
  if (!operation) {
    operation = {
      key: operationKey,
      command: event.command || event.tool,
      tool: event.tool,
      spanId: event.spanId,
      startedEvent: null,
      responseEvent: null,
    };
    group.operations.set(operationKey, operation);
    const transportFailure = [...group.communicationErrors.values()].find(
      (item) => item.tool === "upstream" && item.spanId === operation.spanId,
    );
    if (transportFailure) operation.responseEvent = transportFailure;
  }
  if (!operation.startedEvent || timestamp < eventTime(operation.startedEvent))
    operation.startedEvent = event;
  if (typeof event.command === "string" && event.command.trim())
    operation.command = event.command.trim();
  else if (!operation.command && typeof event.tool === "string")
    operation.command = event.tool;
  if (event.type === "shell" && event.status === "failed" && event.message) {
    operation.failureDetail = event.message;
    if (operation.responseEvent?.status === "failed") {
      group.errors.set(operationKey, {
        ...operation.responseEvent,
        errorKind: "command",
        command: operation.command,
        message: operation.failureDetail,
      });
    }
  }
  if (
    event.type !== "shell" &&
    terminalStatuses.has(event.status) &&
    isLaterEvent(event, operation.responseEvent)
  ) {
    operation.responseEvent = event;
    if (event.status === "failed") {
      group.errors.set(operationKey, {
        ...event,
        errorKind: "command",
        command: operation.command,
        message: operation.failureDetail || event.message,
      });
    } else {
      group.errors.delete(operationKey);
    }
  }

  const current = group.mainOperation;
  if (
    !current ||
    eventTime(operation.startedEvent) > eventTime(current.startedEvent) ||
    (eventTime(operation.startedEvent) === eventTime(current.startedEvent) &&
      operation.key > current.key)
  )
    group.mainOperation = operation;
}

export function isMainOperationFailed(group) {
  return group.mainOperation?.responseEvent?.status === "failed";
}

export function traceCounts(group) {
  const operations = [...group.operations.values()];
  return {
    total: operations.length,
    succeeded: operations.filter(
      (item) => item.responseEvent?.status === "completed",
    ).length,
    failed: operations.filter((item) => item.responseEvent?.status === "failed")
      .length,
    communicationErrors: group.communicationErrors.size,
  };
}

export function isTraceActive(group, now, activeWindowMs) {
  const latest = group.mainOperation;
  if (!latest) return false;
  if (!latest.responseEvent) return true;
  return now - eventTime(latest.responseEvent) < activeWindowMs;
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

export const correlationKey = (value) =>
  /^[\da-f]{32}$/i.test(value) || /^[\da-f]{16}$/i.test(value)
    ? value.toLowerCase()
    : value;

export class TraceGroupStore {
  #groups = new Map();
  getOrCreate(traceId, create, source) {
    if (
      typeof traceId !== "string" ||
      (!/^[\da-f]{32}$/i.test(traceId) &&
        !(source === "copilot-cli" && traceId.length > 0 && traceId.length <= 120))
    )
      return null;
    const key = correlationKey(traceId);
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
        communicationErrors: new Map(),
        communicationEvents: new Map(),
        errors: new Map(),
      };
      this.#groups.set(key, group);
    }
    return group;
  }
  get(traceId) {
    return typeof traceId === "string"
      ? this.#groups.get(correlationKey(traceId)) || null
      : null;
  }
  values() {
    return this.#groups.values();
  }
}

export function getOrCreateSpan(traceGroup, spanId, create, source) {
  if (
    typeof spanId !== "string" ||
    (!/^[\da-f]{16}$/i.test(spanId) &&
      !(source === "copilot-cli" && spanId.length > 0 && spanId.length <= 120))
  )
    return null;
  const key = correlationKey(spanId);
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
  if (!group.startedEvent || eventTime(event) < eventTime(group.startedEvent))
    group.startedEvent = event;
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
