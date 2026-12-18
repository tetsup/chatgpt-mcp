import assert from "node:assert/strict";
import { test } from "node:test";
import {
  TraceGroupStore,
  applyTraceGroupEvent,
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
    for (const item of ordered) applyTraceGroupEvent(group, item);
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
  applyTraceGroupEvent(group, event("completed", "2026-12-17T10:00:02Z"));
  applyTraceGroupEvent(group, event("failed", "2026-12-17T10:00:02Z"));
  assert.equal(group.statusEvent.status, "failed");
});
