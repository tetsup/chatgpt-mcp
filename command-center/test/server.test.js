import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let child;
let baseUrl;
let workspaceRoot;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

before(async () => {
  workspaceRoot = await mkdtemp(
    path.join(os.tmpdir(), "command-center-workspaces-"),
  );
  await mkdir(path.join(workspaceRoot, "project-a", "worktree-one"), {
    recursive: true,
  });
  await mkdir(path.join(workspaceRoot, "project-b", "worktree-two"), {
    recursive: true,
  });
  await mkdir(
    path.join(workspaceRoot, "project-a", "worktree-one", "nested-too-deep"),
    { recursive: true },
  );
  await mkdir(path.join(workspaceRoot, ".hidden-project", "ignored"), {
    recursive: true,
  });
  const env = { ...process.env, PORT: "0", WORKSPACE_ROOT: workspaceRoot };
  delete env.TRACE_ACTIVE_WINDOW_SECONDS;
  delete env.SANDBOX_METRICS_URL;
  delete env.SANDBOX_METRICS_TOKEN;
  child = spawn(process.execPath, ["server.js"], {
    cwd: root,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error(`server did not start: ${output}`)),
      5000,
    );
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      output += chunk;
      const match = output.match(/Command Center listening on :(\d+)/);
      if (match) {
        clearTimeout(timeout);
        baseUrl = `http://127.0.0.1:${match[1]}`;
        resolve();
      }
    });
    child.once("error", reject);
    child.once("exit", (code) =>
      reject(new Error(`server exited ${code}: ${output}`)),
    );
  });
});

after(async () => {
  if (child && child.exitCode === null) {
    child.kill("SIGTERM");
    await new Promise((resolve) => child.once("exit", resolve));
  }
  if (workspaceRoot) await rm(workspaceRoot, { recursive: true, force: true });
});

test("lists only directories within two levels below the workspace root", async () => {
  const response = await fetch(`${baseUrl}/api/workspaces`);
  assert.equal(response.status, 200);
  const workspaces = (await response.json()).workspaces;
  assert.deepEqual(
    workspaces.map(({ id, kind }) => ({ id, kind })),
    [
      { id: "project-a", kind: "project" },
      { id: "project-a/worktree-one", kind: "workspace" },
      { id: "project-b", kind: "project" },
      { id: "project-b/worktree-two", kind: "workspace" },
    ],
  );
});

test("does not generate synthetic events", async () => {
  await delay(50);
  const status = await (await fetch(`${baseUrl}/api/status`)).json();
  assert.equal(status.eventsReceived, 0);
  assert.equal(status.activeClients, 0);
});

test("counts only ingested events and strips unrecognized fields", async () => {
  const before = await (await fetch(`${baseUrl}/api/status`)).json();
  const response = await fetch(`${baseUrl}/api/events`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      type: "shell",
      source: "desktop-commander",
      tool: "read_process_output",
      command: "printf 'hello world'",
      stream: "stdout",
      message: "actual process output",
      arguments: { secret: "must not be retained" },
    }),
  });
  assert.equal(response.status, 202);
  const status = await (await fetch(`${baseUrl}/api/status`)).json();
  assert.equal(status.eventsReceived, before.eventsReceived + 1);
  assert.equal(status.shellEvents, before.shellEvents + 1);
  assert.equal(JSON.stringify(status).includes("secret"), false);
  const sandbox = await (await fetch(`${baseUrl}/api/sandbox`)).json();
  assert.equal(sandbox.status, "not_configured");
});

test("does not attribute paths outside the workspace mount", async () => {
  const before = await (await fetch(`${baseUrl}/api/status`)).json();
  const events = await fetch(`${baseUrl}/api/events`, {
    headers: { "last-event-id": String(before.eventsReceived) },
  });
  const reader = events.body.getReader();
  await reader.read();
  const response = await fetch(`${baseUrl}/api/events`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      type: "mcp",
      source: "test",
      tool: "read_file",
      workspacePath: "/etc/passwd",
    }),
  });
  assert.equal(response.status, 202);
  const frame = await reader.read();
  assert.match(new TextDecoder().decode(frame.value), /"workspace":null/);
  const status = await (await fetch(`${baseUrl}/api/status`)).json();
  assert.equal(status.eventsReceived, before.eventsReceived + 1);
  await reader.cancel();
});

test("keeps MCP activity visible when the producer omits callId", async () => {
  const before = await (await fetch(`${baseUrl}/api/status`)).json();
  const controller = new AbortController();
  const stream = await fetch(`${baseUrl}/api/events`, {
    headers: { "last-event-id": String(before.eventsReceived) },
    signal: controller.signal,
  });
  const reader = stream.body.getReader();
  await reader.read();

  const response = await fetch(`${baseUrl}/api/events`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      type: "mcp",
      source: "legacy-gateway",
      method: "tools/call",
      tool: "read_file",
      status: "failed",
      requestId: 123,
    }),
  });
  assert.equal(response.status, 202);
  const frame = await reader.read();
  const text = new TextDecoder().decode(frame.value);
  assert.doesNotMatch(text, /"callId":"event-/);
  assert.match(text, /"requestId":123/);
  assert.match(text, /"tool":"read_file"/);
  controller.abort();
});

test("preserves validated session, trace, and span correlation metadata", async () => {
  const before = await (await fetch(`${baseUrl}/api/status`)).json();
  const controller = new AbortController();
  const stream = await fetch(`${baseUrl}/api/events`, {
    headers: { "last-event-id": String(before.eventsReceived) },
    signal: controller.signal,
  });
  const reader = stream.body.getReader();
  await reader.read();
  const response = await fetch(`${baseUrl}/api/events`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      type: "mcp",
      source: "gateway",
      sessionId: "chat-session-1",
      traceId: "6b249a5600000000e6fc96e70b0c3a80",
      spanId: "51f7d232bd895018",
      requestId: 1,
    }),
  });
  assert.equal(response.status, 202);
  const frame = new TextDecoder().decode((await reader.read()).value);
  assert.match(frame, /"sessionId":"chat-session-1"/);
  assert.match(frame, /"traceId":"6b249a5600000000e6fc96e70b0c3a80"/);
  assert.match(frame, /"spanId":"51f7d232bd895018"/);
  controller.abort();
});

test("preserves Copilot opaque turn and tool-call identifiers", async () => {
  const before = await (await fetch(`${baseUrl}/api/status`)).json();
  const controller = new AbortController();
  const stream = await fetch(`${baseUrl}/api/events`, {
    headers: { "last-event-id": String(before.eventsReceived) },
    signal: controller.signal,
  });
  const reader = stream.body.getReader();
  await reader.read();
  const response = await fetch(`${baseUrl}/api/events`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      type: "mcp",
      source: "copilot-cli",
      traceId: "turn_copilot_abc123",
      callId: "toolu_copilot_xyz789",
      method: "tools/call",
      tool: "search_repositories",
      status: "started",
    }),
  });
  assert.equal(response.status, 202);
  const frame = new TextDecoder().decode((await reader.read()).value);
  assert.match(frame, /"source":"copilot-cli"/);
  assert.match(frame, /"traceId":"turn_copilot_abc123"/);
  assert.doesNotMatch(frame, /"spanId":"toolu_copilot_xyz789"/);
  assert.match(frame, /"callId":"toolu_copilot_xyz789"/);
  controller.abort();
});

test("rejects unsupported event types", async () => {
  const response = await fetch(`${baseUrl}/api/events`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: "heartbeat", message: "fake" }),
  });
  assert.equal(response.status, 400);
});

test("tracks live SSE clients and streams real ingested events", async () => {
  const before = await (await fetch(`${baseUrl}/api/status`)).json();
  const controller = new AbortController();
  const response = await fetch(`${baseUrl}/api/events`, {
    signal: controller.signal,
  });
  const reader = response.body.getReader();
  await reader.read();
  await delay(20);
  let status = await (await fetch(`${baseUrl}/api/status`)).json();
  assert.equal(status.activeClients, 1);

  await fetch(`${baseUrl}/api/events`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      type: "mcp",
      source: "test-gateway",
      method: "tools/call",
      status: "started",
      tool: "list_files",
      callId: "call-1",
      workspacePath: path.join(
        workspaceRoot,
        "project-a",
        "worktree-one",
        "file.txt",
      ),
    }),
  });
  const frame = await reader.read();
  assert.match(new TextDecoder().decode(frame.value), /list_files/);
  const frameText = new TextDecoder().decode(frame.value);
  assert.match(frameText, /call-1/);
  assert.match(frameText, /project-a\/worktree-one/);

  controller.abort();
  await delay(20);
  status = await (await fetch(`${baseUrl}/api/status`)).json();
  assert.equal(status.activeClients, 0);
});

test("exposes the default configurable Trace active window", async () => {
  const response = await fetch(`${baseUrl}/api/config`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { traceActiveWindowSeconds: 10 });
});

test("replays at most the latest 100 events after the client cursor", async () => {
  const before = await (await fetch(`${baseUrl}/api/status`)).json();
  for (let index = 0; index < 105; index++) {
    const response = await fetch(`${baseUrl}/api/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "shell",
        source: "replay-test",
        command: `command-${index}`,
      }),
    });
    assert.equal(response.status, 202);
  }

  const response = await fetch(`${baseUrl}/api/events`, {
    headers: { "last-event-id": String(before.eventsReceived) },
  });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const events = [];
  while (events.length < 100) {
    const { value, done } = await reader.read();
    assert.equal(done, false);
    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split("\n\n");
    buffer = frames.pop();
    for (const frame of frames) {
      const data = frame.split("\n").find((line) => line.startsWith("data: "));
      if (data) events.push(JSON.parse(data.slice(6)));
    }
  }
  await reader.cancel();

  assert.equal(events.length, 100);
  assert.equal(events[0].command, "command-5");
  assert.equal(events.at(-1).command, "command-104");
});
