import assert from "node:assert/strict";
import { test } from "node:test";
import { parseMemoryStat, splitMemoryUsage } from "../sandbox-memory.js";

test("reads the reclaimable inactive file cache from cgroup memory.stat", () => {
  assert.equal(
    parseMemoryStat("anon 123\nfile 456\ninactive_file 789\nactive_file 12\n"),
    789,
  );
});

test("returns null when inactive file cache is unavailable or invalid", () => {
  assert.equal(parseMemoryStat("anon 123\nfile 456\n"), null);
  assert.equal(parseMemoryStat("inactive_file nope\n"), null);
});

test("separates cache from used memory and clamps cache to total usage", () => {
  assert.deepEqual(splitMemoryUsage(1000, 300), {
    memoryUsedBytes: 700,
    memoryCacheBytes: 300,
  });
  assert.deepEqual(splitMemoryUsage(1000, 1200), {
    memoryUsedBytes: 0,
    memoryCacheBytes: 1000,
  });
});

test("preserves unavailable cache while keeping total memory as used", () => {
  assert.deepEqual(splitMemoryUsage(1000, null), {
    memoryUsedBytes: 1000,
    memoryCacheBytes: null,
  });
});

test("preserves unavailable total memory as unavailable", () => {
  assert.deepEqual(splitMemoryUsage(null, 100), {
    memoryUsedBytes: null,
    memoryCacheBytes: null,
  });
});
