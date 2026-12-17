const terminalStatuses = new Set(["completed", "failed"]);
const severityRank = { normal: 0, warning: 1, critical: 2 };

const eventTime = (event) => {
  const value = Date.parse(event.timestamp);
  return Number.isFinite(value) ? value : Number.NEGATIVE_INFINITY;
};

const statusPriority = (event) => {
  if (event.status === "failed") return 3;
  if (event.status === "completed") return 2;
  if (event.status === "started") return 1;
  return 0;
};

const isLaterEvent = (candidate, current) => {
  if (!current) return true;
  const candidateTime = eventTime(candidate);
  const currentTime = eventTime(current);
  if (candidateTime !== currentTime) return candidateTime > currentTime;
  return statusPriority(candidate) > statusPriority(current);
};

export class RequestGroupStore {
  #groups = new Map();
  #ungroupedSequence = 0;

  getOrCreate(requestId, create) {
    const key =
      requestId === null || requestId === undefined
        ? `ungrouped:${++this.#ungroupedSequence}`
        : `request:${String(requestId)}`;
    let group = this.#groups.get(key);
    if (!group) {
      group = {
        key,
        requestId: requestId ?? null,
        ...create(),
        latestEvent: null,
        statusEvent: null,
        severity: "normal",
      };
      this.#groups.set(key, group);
    }
    return group;
  }
}

export function applyRequestGroupEvent(group, event) {
  if (isLaterEvent(event, group.latestEvent)) group.latestEvent = event;

  if (event.status) {
    const currentIsTerminal = terminalStatuses.has(group.statusEvent?.status);
    const candidateIsTerminal = terminalStatuses.has(event.status);
    if (
      !group.statusEvent ||
      (candidateIsTerminal && !currentIsTerminal) ||
      (candidateIsTerminal === currentIsTerminal &&
        isLaterEvent(event, group.statusEvent))
    ) {
      group.statusEvent = event;
    }
  }

  const value =
    `${event.status || ""} ${event.stream || ""} ${event.message || ""}`.toLowerCase();
  const severity =
    severityRank[
      event.status === "failed" ||
      event.stream === "stderr" ||
      /\b(error|fatal|critical|denied|unavailable)\b/.test(value)
        ? "critical"
        : /\b(warn|warning|retry|reconnect|degraded|maintenance|throttl|timeout)\b/.test(
              value,
            )
          ? "warning"
          : "normal"
    ];
  if (severity > severityRank[group.severity]) {
    group.severity = Object.keys(severityRank).find(
      (key) => severityRank[key] === severity,
    );
  }
}
