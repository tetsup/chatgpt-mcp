import assert from "node:assert/strict";
import { test } from "node:test";
import {
  TraceGroupStore,
  applySpanEvent,
  applyTraceEvent,
  getOrCreateSpan,
  traceCounts,
  isMainOperationFailed,
  isMainCommandEvent,
  isTraceActive,
} from "../public/request-groups.js";

const trace = "6b249a5600000000e6fc96e70b0c3a80";
const event = (status, timestamp, extra = {}) => ({
  status,
  timestamp,
  source: "mcp-gateway",
  ...extra,
});

test("events sharing a Trace ID reuse one group", () => {
  const groups = new TraceGroupStore();
  const first = groups.getOrCreate(trace, () => ({ row: {} }));
  const second = groups.getOrCreate(trace.toUpperCase(), () => ({ row: {} }));
  assert.equal(first, second);
  assert.equal(first.traceId, trace);
});

test("events without a valid Trace ID are not grouped", () => {
  const groups = new TraceGroupStore();
  assert.equal(
    groups.getOrCreate(null, () => ({})),
    null,
  );
  assert.equal(
    groups.getOrCreate("not-a-trace", () => ({})),
    null,
  );
});

test("groups Copilot turns and tool calls by their opaque correlation IDs", () => {
  const groups = new TraceGroupStore();
  const turnId = "turn_copilot_abc123";
  const toolCallId = "toolu_copilot_xyz789";
  const group = groups.getOrCreate(turnId, () => ({}), "copilot-cli");
  assert.equal(groups.get(turnId), group);
  const span = getOrCreateSpan(
    group,
    toolCallId,
    () => ({ command: "search_repositories" }),
    "copilot-cli",
  );
  assert.equal(span.spanId, toolCallId);
  assert.equal(
    getOrCreateSpan(group, toolCallId, () => ({}), "copilot-cli"),
    span,
  );
  assert.equal(groups.getOrCreate(turnId, () => ({})), null);
  assert.equal(getOrCreateSpan(group, toolCallId, () => ({})), null);
});

test("terminal status and latest event remain deterministic under reordering", () => {
  const events = [
    event("started", "2026-12-17T10:00:00Z"),
    event(undefined, "2026-12-17T10:00:01Z", { stream: "stdout" }),
    event("completed", "2026-12-17T10:00:02Z"),
  ];
  const outcomes = [
    events,
    [...events].reverse(),
    [events[1], events[2], events[0]],
  ].map((ordered) => {
    const group = { severity: "normal" };
    for (const item of ordered) applySpanEvent(group, item);
    return {
      latest: group.latestEvent.timestamp,
      status: group.statusEvent.status,
    };
  });
  assert.deepEqual(
    outcomes,
    Array(3).fill({ latest: "2026-12-17T10:00:02Z", status: "completed" }),
  );
});

test("failure wins a same-timestamp terminal status tie", () => {
  const group = { severity: "normal" };
  applySpanEvent(group, event("completed", "2026-12-17T10:00:02Z"));
  applySpanEvent(group, event("failed", "2026-12-17T10:00:02Z"));
  assert.equal(group.statusEvent.status, "failed");
});

test("Span IDs maintain independent status within one Trace ID", () => {
  const groups = new TraceGroupStore();
  const traceGroup = groups.getOrCreate(trace, () => ({}));
  const first = getOrCreateSpan(traceGroup, "1b97c3dd80444f7f", () => ({}));
  const second = getOrCreateSpan(traceGroup, "6ed00305c54eb507", () => ({}));
  assert.notEqual(first, second);
  assert.equal(
    getOrCreateSpan(traceGroup, "1B97C3DD80444F7F", () => ({})),
    first,
  );
  applySpanEvent(first, event("completed", "2026-12-18T10:00:02Z"));
  applySpanEvent(second, event("started", "2026-12-18T10:00:03Z"));
  assert.equal(first.statusEvent.status, "completed");
  assert.equal(second.statusEvent.status, "started");
});

test("malformed Span IDs are not grouped", () => {
  const groups = new TraceGroupStore();
  const traceGroup = groups.getOrCreate(trace, () => ({}));
  assert.equal(
    getOrCreateSpan(traceGroup, "not-a-span", () => ({})),
    null,
  );
});

test("Trace title ignores protocol setup events until an actionable tool starts", () => {
  const group = {
    operations: new Map(),
    communicationErrors: new Map(),
    communicationEvents: new Map(),
    errors: new Map(),
    latestEvent: null,
    startedEvent: null,
    mainOperation: null,
  };
  applyTraceEvent(
    group,
    event("started", "2026-12-19T09:48:43Z", {
      method: "server/discover",
      tool: "server/discover",
    }),
  );
  applyTraceEvent(
    group,
    event("completed", "2026-12-19T09:48:44Z", {
      method: "initialize",
      tool: "initialize",
    }),
  );
  applyTraceEvent(
    group,
    event("started", "2026-12-19T09:48:45Z", {
      method: "notifications/initialized",
      tool: "notifications/initialized",
    }),
  );
  assert.equal(group.mainOperation, null);
  applyTraceEvent(
    group,
    event("started", "2026-12-19T09:48:47Z", {
      method: "tools/call",
      tool: "read_file",
      callId: "call-4",
    }),
  );
  assert.equal(group.mainOperation.command, "read_file");
  assert.equal(group.mainOperation.startedEvent.status, "started");
  assert.equal(group.startedEvent.timestamp, "2026-12-19T09:48:43Z");
});

test("Trace title follows the latest actionable command and uses its last response", () => {
  const group = {
    operations: new Map(),
    communicationErrors: new Map(),
    communicationEvents: new Map(),
    errors: new Map(),
    latestEvent: null,
    startedEvent: null,
    mainOperation: null,
  };
  const readStarted = event("started", "2026-12-19T09:48:47Z", {
    method: "tools/call",
    tool: "read_file",
    callId: "read-1",
  });
  const writeStarted = event("started", "2026-12-19T09:48:50Z", {
    method: "tools/call",
    tool: "write_file",
    callId: "write-1",
  });
  applyTraceEvent(group, readStarted);
  applyTraceEvent(group, writeStarted);
  applyTraceEvent(
    group,
    event("completed", "2026-12-19T09:48:51Z", {
      method: "tools/call",
      tool: "read_file",
      callId: "read-1",
    }),
  );
  assert.equal(group.mainOperation.command, "write_file");
  assert.equal(group.mainOperation.responseEvent, null);
  applyTraceEvent(
    group,
    event("completed", "2026-12-19T09:48:53Z", {
      method: "tools/call",
      tool: "write_file",
      callId: "write-1",
    }),
  );
  applyTraceEvent(
    group,
    event("completed", "2026-12-19T09:48:54Z", {
      method: "tools/call",
      tool: "write_file",
      callId: "write-1",
    }),
  );
  assert.equal(
    group.mainOperation.responseEvent.timestamp,
    "2026-12-19T09:48:54Z",
  );
});

test("Trace command selection is deterministic when events arrive out of order", () => {
  const group = {
    operations: new Map(),
    communicationErrors: new Map(),
    communicationEvents: new Map(),
    errors: new Map(),
    latestEvent: null,
    startedEvent: null,
    mainOperation: null,
  };
  applyTraceEvent(
    group,
    event("started", "2026-12-19T09:48:50Z", {
      method: "tools/call",
      tool: "write_file",
      callId: "write-1",
    }),
  );
  applyTraceEvent(
    group,
    event("started", "2026-12-19T09:48:47Z", {
      method: "tools/call",
      tool: "read_file",
      callId: "read-1",
    }),
  );
  assert.equal(group.mainOperation.command, "write_file");
});

test("control methods are excluded from command history and counted as communication failures", () => {
  const group = {
    operations: new Map(),
    communicationErrors: new Map(),
    communicationEvents: new Map(),
    errors: new Map(),
    latestEvent: null,
    startedEvent: null,
    mainOperation: null,
  };
  for (const method of [
    "server/discover",
    "initialize",
    "notifications/initialized",
  ]) {
    applyTraceEvent(
      group,
      event("started", "2026-12-19T12:00:00Z", {
        method,
        tool: method,
        callId: `${method}-start`,
      }),
    );
  }
  applyTraceEvent(
    group,
    event("failed", "2026-12-19T12:00:01Z", {
      method: "server/discover",
      tool: "server/discover",
      callId: "discover-1",
      message: "server/discover failed",
    }),
  );
  assert.equal(group.operations.size, 0);
  assert.equal(group.mainOperation, null);
  assert.deepEqual(traceCounts(group), {
    total: 0,
    succeeded: 0,
    failed: 0,
    communicationErrors: 1,
  });
  assert.equal(group.errors.get("discover-1").errorKind, "communication");
  assert.equal(
    isMainCommandEvent({ method: "initialize", tool: "initialize" }),
    false,
  );
});

test("main command counts are deduplicated by call identity and track terminal outcomes", () => {
  const group = {
    operations: new Map(),
    communicationErrors: new Map(),
    communicationEvents: new Map(),
    errors: new Map(),
    latestEvent: null,
    startedEvent: null,
    mainOperation: null,
  };
  const start = event("started", "2026-12-19T12:00:00Z", {
    method: "tools/call",
    tool: "start_process",
    command: "git status",
    callId: "call-1",
  });
  applyTraceEvent(group, start);
  applyTraceEvent(
    group,
    event("completed", "2026-12-19T12:00:01Z", {
      type: "shell",
      tool: "start_process",
      command: "git status",
      callId: "call-1",
    }),
  );
  applyTraceEvent(
    group,
    event("completed", "2026-12-19T12:00:02Z", {
      method: "tools/call",
      tool: "start_process",
      command: "git status",
      callId: "call-1",
    }),
  );
  applyTraceEvent(
    group,
    event("started", "2026-12-19T12:00:03Z", {
      method: "tools/call",
      tool: "read_file",
      command: "read_file",
      callId: "call-2",
    }),
  );
  applyTraceEvent(
    group,
    event("failed", "2026-12-19T12:00:04Z", {
      method: "tools/call",
      tool: "read_file",
      command: "read_file",
      callId: "call-2",
      message: "permission denied",
    }),
  );
  assert.deepEqual(traceCounts(group), {
    total: 2,
    succeeded: 1,
    failed: 1,
    communicationErrors: 0,
  });
  assert.equal(group.mainOperation.command, "read_file");
  assert.equal(group.errors.get("call-2").errorKind, "command");
});

test("trace remains active until the configured interval after its last command response", () => {
  const group = {
    operations: new Map(),
    communicationErrors: new Map(),
    communicationEvents: new Map(),
    errors: new Map(),
    latestEvent: null,
    startedEvent: null,
    mainOperation: null,
  };
  applyTraceEvent(
    group,
    event("started", "2026-12-19T12:00:00.000Z", {
      method: "tools/call",
      tool: "read_file",
      callId: "call-1",
    }),
  );
  assert.equal(
    isTraceActive(group, Date.parse("2026-12-19T12:00:20Z"), 10_000),
    true,
  );
  applyTraceEvent(
    group,
    event("completed", "2026-12-19T12:00:05.000Z", {
      method: "tools/call",
      tool: "read_file",
      callId: "call-1",
    }),
  );
  assert.equal(
    isTraceActive(group, Date.parse("2026-12-19T12:00:14.999Z"), 10_000),
    true,
  );
  assert.equal(
    isTraceActive(group, Date.parse("2026-12-19T12:00:15.000Z"), 10_000),
    false,
  );
});

test("failed non-tool protocol methods are counted as communication errors", () => {
  const group = new TraceGroupStore().getOrCreate(trace, () => ({}));
  applyTraceEvent(
    group,
    event("started", "2026-12-19T12:01:00Z", {
      method: "tools/list",
      tool: "tools/list",
      callId: "list-1",
    }),
  );
  applyTraceEvent(
    group,
    event("failed", "2026-12-19T12:01:01Z", {
      method: "tools/list",
      tool: "tools/list",
      callId: "list-1",
    }),
  );
  assert.deepEqual(traceCounts(group), {
    total: 0,
    succeeded: 0,
    failed: 0,
    communicationErrors: 1,
  });
  assert.equal(group.errors.get("list-1").errorKind, "communication");
});

test("an upstream transport failure terminates its matching command by Span ID", () => {
  const group = new TraceGroupStore().getOrCreate(trace, () => ({}));
  applyTraceEvent(
    group,
    event("started", "2026-12-19T12:02:00Z", {
      method: "tools/call",
      tool: "read_file",
      callId: "read-transport",
      spanId: "51f7d232bd895018",
    }),
  );
  applyTraceEvent(
    group,
    event("failed", "2026-12-19T12:02:01Z", {
      method: "transport",
      tool: "upstream",
      spanId: "51f7d232bd895018",
      message: "Upstream connection failed: ECONNREFUSED",
    }),
  );
  assert.equal(group.mainOperation.responseEvent.tool, "upstream");
  assert.deepEqual(traceCounts(group), {
    total: 1,
    succeeded: 0,
    failed: 1,
    communicationErrors: 1,
  });
});

test("Trace failure styling follows only the latest main command result", () => {
  const group = { mainOperation: null };
  assert.equal(isMainOperationFailed(group), false);

  group.mainOperation = {
    responseEvent: { status: "started" },
  };
  assert.equal(isMainOperationFailed(group), false);

  group.mainOperation.responseEvent = { status: "completed" };
  assert.equal(isMainOperationFailed(group), false);

  group.mainOperation.responseEvent = { status: "failed" };
  assert.equal(isMainOperationFailed(group), true);
});
