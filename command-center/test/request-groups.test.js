import assert from "node:assert/strict";
import { test } from "node:test";
import {
  RequestGroupStore,
  applyRequestGroupEvent,
} from "../public/request-groups.js";

const event = (status, timestamp, extra = {}) => ({
  status,
  timestamp,
  source: "mcp-gateway",
  ...extra,
});

test("all events with the same request ID reuse exactly one group", () => {
  const groups = new RequestGroupStore();
  const created = [];
  for (const requestId of [42, 42, 42]) {
    const group = groups.getOrCreate(requestId, () => {
      const row = {};
      created.push(row);
      return { row };
    });
    assert.equal(group.row, created[0]);
    applyRequestGroupEvent(group, event("completed", "2026-12-17T10:00:02Z"));
  }
  assert.equal(created.length, 1);
});

test("numeric and string representations of the same request ID share a group", () => {
  const groups = new RequestGroupStore();
  const create = () => ({ row: {} });
  const numeric = groups.getOrCreate(42, create);
  const string = groups.getOrCreate("42", create);
  assert.equal(numeric, string);
  assert.equal(numeric.requestId, 42);
  assert.notEqual(
    groups.getOrCreate(null, create),
    groups.getOrCreate(null, create),
  );
});

test("terminal gateway status does not regress when started arrives later", () => {
  const group = { severity: "normal" };
  applyRequestGroupEvent(group, event("completed", "2026-12-17T10:00:02Z"));
  applyRequestGroupEvent(group, event("started", "2026-12-17T10:00:03Z"));
  assert.equal(group.statusEvent.status, "completed");
  assert.equal(group.latestEvent.status, "started");
});

test("status and latest event are independent of event arrival order", () => {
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
    for (const item of ordered) applyRequestGroupEvent(group, item);
    return {
      latest: group.latestEvent.timestamp,
      status: group.statusEvent.status,
    };
  });
  assert.deepEqual(outcomes, [
    { latest: "2026-12-17T10:00:02Z", status: "completed" },
    { latest: "2026-12-17T10:00:02Z", status: "completed" },
    { latest: "2026-12-17T10:00:02Z", status: "completed" },
  ]);
});

test("failed wins a same-timestamp terminal-status tie deterministically", () => {
  const group = { severity: "normal" };
  applyRequestGroupEvent(group, event("completed", "2026-12-17T10:00:02Z"));
  applyRequestGroupEvent(group, event("failed", "2026-12-17T10:00:02Z"));
  assert.equal(group.statusEvent.status, "failed");
});
