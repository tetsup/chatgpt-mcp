export function parseMemoryStat(content) {
  const line = content
    .split(/\r?\n/)
    .find((entry) => entry.startsWith("inactive_file "));
  if (!line) return null;
  const value = Number(line.trim().split(/\s+/)[1]);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function splitMemoryUsage(memoryBytes, memoryCacheBytes) {
  if (!Number.isSafeInteger(memoryBytes) || memoryBytes < 0) {
    return { memoryUsedBytes: null, memoryCacheBytes: null };
  }
  const cacheBytes =
    Number.isSafeInteger(memoryCacheBytes) && memoryCacheBytes >= 0
      ? Math.min(memoryBytes, memoryCacheBytes)
      : null;
  return {
    memoryUsedBytes: memoryBytes - (cacheBytes ?? 0),
    memoryCacheBytes: cacheBytes,
  };
}
