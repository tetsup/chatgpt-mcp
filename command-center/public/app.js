const shell = document.querySelector("#shell-log");
const mcp = document.querySelector("#mcp-log");
let eventCount = 0;
let shellCount = 0;
const pad = (value) => String(value).padStart(2, "0");
const timeOf = (value) => {
  const date = new Date(value);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
};
const addLine = (event) => {
  if (shell.querySelector(".muted")) shell.replaceChildren();
  const row = document.createElement("p");
  row.className = `line ${event.stream === "stderr" ? "stderr" : ""}`;
  for (const [className, value] of [
    ["stamp", timeOf(event.timestamp)],
    ["kind", event.stream === "stderr" ? "ERR" : "OUT"],
    ["message", event.message || event.command || "event"],
  ]) {
    const cell = document.createElement("span");
    cell.className = className;
    cell.textContent = value;
    row.append(cell);
  }
  shell.append(row);
  shell.scrollTop = shell.scrollHeight;
  shellCount++;
  document.querySelector("#stream-count").textContent = pad(
    Math.min(shellCount ? 1 : 0, 99),
  );
};
const addEvent = (event) => {
  if (mcp.querySelector(".muted")) mcp.replaceChildren();
  const row = document.createElement("div");
  row.className = "event";
  const meta = document.createElement("div");
  meta.className = "meta";
  const stamp = document.createElement("span");
  stamp.textContent = timeOf(event.timestamp);
  const source = document.createElement("span");
  source.textContent = event.source || "event-bus";
  const title = document.createElement("strong");
  title.textContent = event.tool || event.type || "EVENT";
  const message = document.createElement("div");
  message.textContent = event.message || event.status || "Activity received";
  meta.append(stamp, source);
  row.append(meta, title, message);
  mcp.prepend(row);
  while (mcp.children.length > 80) mcp.lastElementChild.remove();
};
const receive = (event) => {
  eventCount++;
  document.querySelector("#event-count").textContent = String(
    eventCount,
  ).padStart(4, "0");
  if (event.type === "shell") addLine(event);
  else addEvent(event);
};
const connect = () => {
  const stream = new EventSource("/api/events");
  stream.onopen = () => {
    document.querySelector("#connection").textContent = "CONNECTED";
    document.querySelector("#bus-status").textContent = "ONLINE";
  };
  stream.onmessage = (message) => {
    try {
      receive(JSON.parse(message.data));
    } catch (error) {
      console.error("Invalid event", error);
    }
  };
  stream.onerror = () => {
    document.querySelector("#connection").textContent = "RECONNECTING";
    document.querySelector("#bus-status").textContent = "RETRYING";
  };
};
const refreshSystem = async () => {
  try {
    const response = await fetch("/api/system");
    const system = await response.json();
    document.querySelector("#hostname").textContent = system.hostname;
    document.querySelector("#platform").textContent = system.platform;
    const rssMb = Math.round(system.memory.rssBytes / 1024 / 1024);
    const heapPercent = Math.round(
      (system.memory.heapUsedBytes / system.memory.heapTotalBytes) * 100,
    );
    document.querySelector("#memory").textContent = `${rssMb} MB`;
    document.querySelector("#memory-label").textContent = `${heapPercent}%`;
    document.querySelector("#memory-bar").style.width = `${heapPercent}%`;
    document.querySelector("#load").textContent = system.load
      .map((value) => value.toFixed(2))
      .join(" / ");
  } catch {
    document.querySelector("#bus-status").textContent = "DEGRADED";
  }
};
setInterval(() => {
  document.querySelector("#clock").textContent = new Date().toLocaleTimeString(
    "en-GB",
    { hour12: false },
  );
}, 250);
setInterval(refreshSystem, 5000);
refreshSystem();
connect();
