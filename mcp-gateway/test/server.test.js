import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";
import { createGatewayServer } from "../server.js";

let upstream;
let gateway;
let baseUrl;
const events = [];
let upstreamRequestCount = 0;
let upstreamRequestTarget;

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
}

function close(server) {
  return new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
}

before(async () => {
  upstream = http.createServer(async (req, res) => {
    upstreamRequestCount += 1;
    upstreamRequestTarget = req.url;
    if (req.method === "GET") {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "x-forwarded-session": req.headers["mcp-session-id"] || "missing",
      });
      res.end(": connected\n\n");
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    if (req.url === "/healthz") {
      res.writeHead(200).end("ok");
      return;
    }
    if (req.method === "DELETE") {
      res.writeHead(204).end();
      return;
    }
    const message = JSON.parse(body);
    if (message.method === "notifications/initialized") {
      res.writeHead(503, { "content-type": "application/json" });
      res.end('{"error":"upstream unavailable"}');
      return;
    }
    res.setHeader("mcp-session-id", "upstream-session-123");
    if (message.params?.name === "fail_tool") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -1, message: "tool failed" },
        }),
      );
      return;
    }
    if (
      ["read_process_output", "start_process"].includes(message.params?.name)
    ) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            content: [
              {
                type: "text",
                text:
                  message.params.name === "start_process"
                    ? "Process started with PID 123\nreal stdout"
                    : "real stdout\nsecond line",
              },
            ],
          },
        }),
      );
      return;
    }
    if (req.headers.accept?.includes("text/event-stream")) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(
        `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { tools: [] } })}\n\n`,
      );
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { tools: [] } }),
    );
  });
  await listen(upstream);
  gateway = createGatewayServer({
    upstreamUrl: `http://127.0.0.1:${upstream.address().port}`,
    apiKey: "test-secret",
    publishEvent: (event) => events.push(event),
  });
  await listen(gateway);
  baseUrl = `http://127.0.0.1:${gateway.address().port}`;
});

after(async () => {
  await close(gateway);
  await close(upstream);
});

test("logs event delivery failures without failing the proxied MCP request", async () => {
  const errors = [];
  const originalError = console.error;
  console.error = (...values) => errors.push(values.join(" "));
  const failingGateway = createGatewayServer({
    upstreamUrl: `http://127.0.0.1:${upstream.address().port}`,
    apiKey: "test-secret",
    publishEvent: async () => {
      throw new Error("event sink unavailable");
    },
  });
  await listen(failingGateway);
  try {
    const response = await fetch(
      `http://127.0.0.1:${failingGateway.address().port}/mcp`,
      {
        method: "POST",
        headers: {
          authorization: "Bearer test-secret",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 99,
          method: "tools/list",
        }),
      },
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      jsonrpc: "2.0",
      id: 99,
      result: { tools: [] },
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(
      errors.some((message) => message.includes("event sink unavailable")),
    );
  } finally {
    console.error = originalError;
    await close(failingGateway);
  }
});

test("health check does not require authentication", async () => {
  const response = await fetch(`${baseUrl}/healthz`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ok" });
});

test("rejects authority-form and absolute-form request targets without contacting upstream", async () => {
  for (const path of ["//127.0.0.1:1/mcp", "http://127.0.0.1:1/mcp"]) {
    const beforeCount = upstreamRequestCount;
    const response = await new Promise((resolve, reject) => {
      const request = http.request(
        baseUrl,
        {
          method: "POST",
          path,
          headers: { authorization: "Bearer test-secret" },
        },
        resolve,
      );
      request.on("error", reject);
      request.end();
    });
    assert.equal(response.statusCode, 400);
    response.resume();
    await new Promise((resolve) => response.on("end", resolve));
    assert.equal(upstreamRequestCount, beforeCount);
  }
});

test("forwards only the fixed upstream endpoint and drops incoming query strings", async () => {
  const beforeCount = upstreamRequestCount;
  const response = await fetch(
    `${baseUrl}/mcp?target=http%3A%2F%2F127.0.0.1%3A1%2Fadmin`,
    {
      method: "POST",
      headers: {
        authorization: "Bearer test-secret",
        "content-type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 45, method: "tools/list" }),
    },
  );

  assert.equal(response.status, 200);
  await response.json();
  assert.equal(upstreamRequestCount, beforeCount + 1);
  assert.equal(upstreamRequestTarget, "/mcp");
});

test("rejects requests without the configured bearer token", async () => {
  const response = await fetch(`${baseUrl}/mcp`, { method: "POST" });
  assert.equal(response.status, 401);
});

test("forwards MCP requests and emits method lifecycle events without arguments", async () => {
  events.length = 0;
  const request = {
    jsonrpc: "2.0",
    id: 42,
    method: "tools/call",
    params: { name: "read_file", arguments: { path: "/private/file" } },
  };
  const response = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      authorization: "Bearer test-secret",
      "content-type": "application/json",
      "x-openai-session": "chat-session-probe",
      traceparent: "00-6b249a5600000000e6fc96e70b0c3a80-51f7d232bd895018-01",
    },
    body: JSON.stringify(request),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    jsonrpc: "2.0",
    id: 42,
    result: { tools: [] },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(events[1].durationMs >= 0);
  assert.deepEqual(
    events.map(({ requestId }) => requestId),
    [42, 42],
  );
  assert.ok(events.every(({ callId }) => /^call-\d+$/.test(callId)));
  assert.ok(events.every((event) => event.sessionId === "chat-session-probe"));
  assert.ok(
    events.every(
      (event) => event.traceId === "6b249a5600000000e6fc96e70b0c3a80",
    ),
  );
  assert.ok(events.every((event) => event.spanId === "51f7d232bd895018"));
  assert.deepEqual(
    events.map(({ tool, status }) => ({ tool, status })),
    [
      { tool: "read_file", status: "started" },
      { tool: "read_file", status: "completed" },
    ],
  );
  assert.equal(JSON.stringify(events).includes("/private/file"), false);
});

test("logs raw request and response bodies, including notification requests", async () => {
  events.length = 0;
  const logs = [];
  const originalLog = console.log;
  console.log = (...values) => logs.push(values.join(" "));
  try {
    const response = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        authorization: "Bearer test-secret",
        "content-type": "application/json",
        "mcp-session-id": "client-session-456",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "tools/call",
        params: { name: "private_tool", arguments: { secret: "do-not-log" } },
      }),
    });
    assert.equal(response.status, 200);
    await response.json();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(events[0].requestId, null);
    assert.ok(logs.some((line) => line.includes('"method":"tools/call"')));
    assert.ok(logs.some((line) => line.includes('"secret":"do-not-log"')));
    assert.ok(logs.some((line) => line.includes('"result":{"tools":[]}')));
    assert.ok(logs.some((line) => line.includes("inbound request headers:")));
    assert.ok(
      logs.some((line) =>
        line.includes('["mcp-session-id","client-session-456"]'),
      ),
    );
    assert.ok(logs.some((line) => line.includes("upstream request headers:")));
    assert.ok(logs.some((line) => line.includes("upstream response headers:")));
    assert.ok(
      logs.some((line) =>
        line.includes('["mcp-session-id","upstream-session-123"]'),
      ),
    );
    assert.ok(logs.some((line) => line.includes("outbound response headers:")));
    const authorizationFingerprints = logs
      .filter((line) => line.includes('["authorization","[REDACTED sha256:'))
      .map((line) => line.match(/sha256:([0-9a-f]{12})/)?.[1]);
    assert.ok(authorizationFingerprints.length >= 2);
    assert.ok(authorizationFingerprints.every(Boolean));
    assert.ok(
      authorizationFingerprints.every(
        (value) => value === authorizationFingerprints[0],
      ),
    );
    assert.equal(
      logs.some((line) => line.includes("test-secret")),
      false,
    );
  } finally {
    console.log = originalLog;
  }
});

test("publishes real Desktop Commander output with the executed command", async () => {
  events.length = 0;
  const response = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      authorization: "Bearer test-secret",
      "content-type": "application/json",
      "x-openai-session": "command-session",
      traceparent: "00-6b249a5600000000e6fc96e70b0c3a80-601bfdefde9df2d5-01",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 45,
      method: "tools/call",
      params: {
        name: "start_process",
        arguments: {
          command:
            "cd /workspace/project-a/worktree-one && printf 'hello world'",
        },
      },
    }),
  });
  assert.equal(response.status, 200);
  await response.json();
  await new Promise((resolve) => setImmediate(resolve));
  const output = events.find((event) => event.type === "shell");
  assert.ok(output);
  assert.equal(output.source, "desktop-commander");
  assert.equal(output.sessionId, "command-session");
  assert.equal(output.traceId, "6b249a5600000000e6fc96e70b0c3a80");
  assert.equal(output.spanId, "601bfdefde9df2d5");
  assert.match(output.message, /real stdout/);
  assert.equal(
    output.command,
    "cd /workspace/project-a/worktree-one && printf 'hello world'",
  );
  assert.equal(output.workspacePath, "/workspace/project-a/worktree-one");
  const started = events.find((event) => event.status === "started");
  const completed = events.find((event) => event.status === "completed");
  assert.equal(output.callId, started.callId);
  assert.equal(completed.callId, started.callId);
  assert.equal(started.requestId, 45);
  assert.equal(output.requestId, 45);
  assert.equal(completed.requestId, 45);
  await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      authorization: "Bearer test-secret",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 46,
      method: "tools/call",
      params: { name: "read_process_output", arguments: { pid: 123 } },
    }),
  });
  await new Promise((resolve) => setImmediate(resolve));
  const followup = events.filter((event) => event.type === "shell").at(-1);
  assert.equal(followup.command, undefined);
  assert.equal(followup.workspacePath, "/workspace/project-a/worktree-one");
  assert.equal(followup.requestId, 46);
  assert.equal(JSON.stringify(events).includes('"pid":123'), false);
});

test("forwards MCP session headers and streaming POST responses", async () => {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      authorization: "Bearer test-secret",
      accept: "text/event-stream",
      "content-type": "application/json",
      "mcp-session-id": "session-123",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 44,
      method: "tools/list",
    }),
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/event-stream");
  assert.match(await response.text(), /"id":44/);
});

test("forwards MCP GET event streams and session headers", async () => {
  const response = await fetch(`${baseUrl}/mcp`, {
    headers: {
      authorization: "Bearer test-secret",
      accept: "text/event-stream",
      "mcp-session-id": "session-123",
    },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/event-stream");
  assert.equal(response.headers.get("x-forwarded-session"), "session-123");
  assert.equal(await response.text(), ": connected\n\n");
});

test("forwards MCP session termination requests", async () => {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: "DELETE",
    headers: {
      authorization: "Bearer test-secret",
      "mcp-session-id": "session-123",
    },
  });
  assert.equal(response.status, 204);
});

test("uses Copilot turn and tool-call metadata for Command Center correlation", async () => {
  events.length = 0;
  const request = {
    jsonrpc: "2.0",
    id: 73,
    method: "tools/call",
    params: {
      name: "search_repositories",
      arguments: { query: "tetsup/chatgpt-mcp" },
      _meta: {
        "com.github.copilot.turnId": "turn_copilot_abc123",
        "com.github.copilot.toolCallId": "toolu_copilot_xyz789",
      },
    },
  };
  const response = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      authorization: "Bearer test-secret",
      "content-type": "application/json",
    },
    body: JSON.stringify(request),
  });
  assert.equal(response.status, 200);
  await response.json();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(events.length, 2);
  assert.ok(events.every((event) => event.source === "copilot-cli"));
  assert.ok(events.every((event) => event.traceId === "turn_copilot_abc123"));
  assert.ok(events.every((event) => event.spanId === undefined));
  assert.ok(events.every((event) => event.callId === "toolu_copilot_xyz789"));
  assert.deepEqual(events.map((event) => event.status), ["started", "completed"]);
});

test("normalizes Copilot UUID correlation IDs to lowercase 32-character hex", async () => {
  events.length = 0;
  const request = {
    jsonrpc: "2.0",
    id: 74,
    method: "tools/call",
    params: {
      name: "search_repositories",
      arguments: {},
      _meta: {
        "com.github.copilot.turnId": "A1B2C3D4-E5F6-4789-ABCD-0123456789EF",
        "com.github.copilot.toolCallId": "FEDCBA98-7654-4321-ABCD-EF0123456789",
      },
    },
  };
  const response = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      authorization: "Bearer test-secret",
      "content-type": "application/json",
    },
    body: JSON.stringify(request),
  });
  assert.equal(response.status, 200);
  await response.json();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(events.length, 2);
  assert.ok(
    events.every(
      (event) => event.traceId === "a1b2c3d4e5f64789abcd0123456789ef",
    ),
  );
  assert.ok(
    events.every(
      (event) => event.callId === "fedcba9876544321abcdef0123456789",
    ),
  );
});

test("marks JSON-RPC tool errors as failed", async () => {
  events.length = 0;
  const response = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      authorization: "Bearer test-secret",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 43,
      method: "tools/call",
      params: { name: "fail_tool", arguments: {} },
    }),
  });
  assert.equal(response.status, 200);
  await response.json();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(
    events.map(({ status }) => status),
    ["started", "failed"],
  );
  assert.deepEqual(
    events.map(({ requestId }) => requestId),
    [43, 43],
  );
});

test("reports upstream transport failures with the originating Trace and Span IDs", async () => {
  const unavailable = http.createServer();
  await listen(unavailable);
  const port = unavailable.address().port;
  await close(unavailable);
  const transportEvents = [];
  const transportGateway = createGatewayServer({
    upstreamUrl: `http://127.0.0.1:${port}`,
    apiKey: "test-secret",
    publishEvent: (event) => transportEvents.push(event),
  });
  await listen(transportGateway);
  try {
    const response = await fetch(
      `http://127.0.0.1:${transportGateway.address().port}/mcp`,
      {
        method: "POST",
        headers: {
          authorization: "Bearer test-secret",
          "content-type": "application/json",
          traceparent:
            "00-6b249a5600000000e6fc96e70b0c3a80-51f7d232bd895018-01",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 77,
          method: "tools/call",
          params: { name: "read_file", arguments: {} },
        }),
      },
    );
    assert.equal(response.status, 502);
    await new Promise((resolve) => setImmediate(resolve));
    const failure = transportEvents.find((event) => event.tool === "upstream");
    assert.equal(failure.status, "failed");
    assert.equal(failure.method, "transport");
    assert.equal(failure.traceId, "6b249a5600000000e6fc96e70b0c3a80");
    assert.equal(failure.spanId, "51f7d232bd895018");
  } finally {
    await close(transportGateway);
  }
});

test("attributes HTTP failures for notifications without JSON-RPC IDs to their Trace", async () => {
  const before = events.length;
  const response = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      authorization: "Bearer test-secret",
      "content-type": "application/json",
      traceparent: "00-6b249a5600000000e6fc96e70b0c3a80-51f7d232bd895018-01",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      method: "notifications/initialized",
    }),
  });
  assert.equal(response.status, 503);
  const failures = events
    .slice(before)
    .filter(
      (event) =>
        event.method === "notifications/initialized" &&
        event.status === "failed",
    );
  assert.equal(failures.length, 1);
  assert.equal(failures[0].traceId, "6b249a5600000000e6fc96e70b0c3a80");
  assert.equal(failures[0].spanId, "51f7d232bd895018");
});
