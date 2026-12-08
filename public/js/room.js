const params = new URLSearchParams(location.search);
const pathCode = (location.pathname.match(/\/r\/([0-9A-HJKMNP-TV-Z]{10})/i) || [])[1];
const code = (pathCode || params.get("code") || "").toUpperCase();
const roomEl = document.getElementById("room-code");
const statusEl = document.getElementById("status");
const roleEl = document.getElementById("role");
const peersEl = document.getElementById("peers");
const logEl = document.getElementById("log");
const closeBtn = document.getElementById("btn-close");

function log(line) {
  if (!logEl) return;
  logEl.textContent += line + "\n";
  logEl.scrollTop = logEl.scrollHeight;
}

if (roomEl) roomEl.textContent = code || "(无房间码)";

const clientId = crypto.randomUUID();
let role = params.get("role") === "sender" ? "sender" : "receiver";
// First visitor on create redirect: prefer sender
if (!params.get("role") && document.referrer.includes(location.origin)) {
  role = "sender";
}

let ws;
function connect() {
  if (!code) {
    statusEl.textContent = "缺少房间码";
    return;
  }
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const url = `${proto}//${location.host}/ws?room=${encodeURIComponent(code)}&role=${role}`;
  ws = new WebSocket(url);
  ws.addEventListener("open", () => {
    statusEl.textContent = "已连接";
    ws.send(JSON.stringify({ type: "hello", clientId, role, name: "web" }));
  });
  ws.addEventListener("message", (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { log("non-json"); return; }
    log(`← ${msg.type}`);
    if (msg.type === "welcome") {
      roleEl.textContent = `角色: ${msg.role}`;
      peersEl.textContent = `同伴: ${(msg.peers || []).map((p) => p.clientId.slice(0, 8)).join(", ") || "无"}`;
    }
    if (msg.type === "room_closed") {
      statusEl.textContent = `房间已关闭 (${msg.reason})`;
    }
    if (msg.type === "error") {
      statusEl.textContent = `错误: ${msg.code}`;
    }
  });
  ws.addEventListener("close", () => {
    statusEl.textContent = "连接已断开";
  });
}

closeBtn?.addEventListener("click", async () => {
  await fetch("/api/rooms/close", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code }),
  });
  ws?.close();
});

connect();
