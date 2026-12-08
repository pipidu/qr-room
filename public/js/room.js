import { getClientId, RoomSocket } from "./ws.js";

const MAX_PAYLOAD_BYTES = 2048;
const CLIENT_THROTTLE_MS = 1500;
const CODE_RE = /^[0-9A-HJKMNP-TV-Z]{10}$/;

const $ = (id) => document.getElementById(id);
const els = {
  conn: $("conn"),
  roomCode: $("room-code"),
  shareLink: $("share-link"),
  copy: $("btn-copy"),
  status: $("status"),
  myId: $("my-id"),
  roleSender: $("btn-role-sender"),
  roleReceiver: $("btn-role-receiver"),
  roleNote: $("role-note"),
  senderPanel: $("sender-panel"),
  sim: $("sim-payload"),
  byteCount: $("byte-count"),
  send: $("btn-send"),
  force: $("btn-force"),
  latest: $("latest-payload"),
  latestMeta: $("latest-meta"),
  peerCount: $("peer-count"),
  peers: $("peers"),
  close: $("btn-close"),
  log: $("log"),
};

const params = new URLSearchParams(location.search);
const pathMatch = location.pathname.match(/\/r\/([^/?#]+)/);
const rawCode = pathMatch ? pathMatch[1] : params.get("code") || "";
const code = decodeURIComponent(rawCode)
  .toUpperCase()
  .replace(/[ILO]/g, (c) => (c === "O" ? "0" : "1"))
  .replace(/[^0-9A-Z]/g, "");
const validCode = CODE_RE.test(code) && code.length === 10;

const clientId = getClientId();
const shortId = (id) => (id ? String(id).slice(0, 6) : "?");

let role = params.get("role") === "sender" ? "sender" : "receiver";
const peers = new Map(); // clientId -> { clientId, role, name }
let roomClosed = false;
let welcomed = false;
let lastSent = { payload: null, at: 0 };
const pendingScans = new Map(); // clientMsgId -> { payload, force }

const encoder = new TextEncoder();
const utf8Len = (s) => encoder.encode(s).byteLength;

function setStatus(text, kind = "info") {
  els.status.textContent = text;
  els.status.dataset.kind = kind;
}

function logEvent(line) {
  if (!els.log) return;
  const t = new Date().toLocaleTimeString();
  els.log.textContent = `${t} ${line}\n` + els.log.textContent.slice(0, 4000);
}

const CONN_TEXT = {
  connecting: "连接中…",
  reconnecting: "重连中…",
  open: "已连接",
  closed: "已断开",
  gave_up: "连接失败",
  invalid_code: "房间码无效",
  room_closed: "房间已关闭",
  not_found: "房间不存在",
};

function setConn(state) {
  els.conn.dataset.state = state;
  els.conn.textContent = CONN_TEXT[state] || state;
}

function renderRole() {
  const isSender = role === "sender";
  els.roleSender.setAttribute("aria-pressed", String(isSender));
  els.roleReceiver.setAttribute("aria-pressed", String(!isSender));
  els.senderPanel.classList.toggle("inactive", !isSender);
  els.send.disabled = !isSender || roomClosed;
  els.force.disabled = !isSender || roomClosed;
}

function renderPeers() {
  els.peers.replaceChildren();
  const list = [...peers.values()];
  els.peerCount.textContent = `${list.length} 人`;
  for (const p of list) {
    const li = document.createElement("li");
    const id = document.createElement("span");
    id.className = "mono";
    id.textContent = shortId(p.clientId) + (p.clientId === clientId ? "（我）" : "");
    const r = document.createElement("span");
    r.className = "tag";
    r.dataset.role = p.role;
    r.textContent = p.role === "sender" ? "发送端" : "接收端";
    li.append(id, r);
    els.peers.append(li);
  }
}

function upsertPeer(p) {
  if (!p || !p.clientId) return;
  peers.set(p.clientId, { clientId: p.clientId, role: p.role, name: p.name });
  renderPeers();
}

function showPayload(lp) {
  if (!lp || typeof lp.payload !== "string") return;
  // textContent only — never innerHTML with payload (XSS).
  els.latest.textContent = lp.payload;
  const t = lp.ts ? new Date(lp.ts).toLocaleTimeString() : "";
  els.latestMeta.textContent = `来自 ${shortId(lp.from)} · ${t}`;
}

const ERROR_TEXT = {
  bad_message: "消息格式不合法",
  frame_too_large: "消息过大，已拒绝",
  payload_too_large: "内容超过 2048 字节，未发送",
  rate_limited: "发送太频繁（每房每秒最多 5 条），请稍后再试",
  not_sender: "只有发送端可以发送",
  not_ready: "尚未完成入房，请稍候",
};

const CLOSED_TEXT = {
  owner_close: "房间已被关闭",
  idle_ttl: "房间因长时间无活动已过期",
  absolute_ttl: "房间已到 2 小时上限",
  closed: "房间已关闭",
};

function handleMessage(msg) {
  logEvent(`← ${msg.type}${msg.code ? ` (${msg.code})` : ""}`);
  switch (msg.type) {
    case "welcome": {
      role = msg.role === "sender" ? "sender" : "receiver";
      peers.clear();
      peers.set(clientId, { clientId, role });
      for (const p of msg.peers || []) upsertPeer(p);
      renderPeers();
      renderRole();
      welcomed = true;
      if (msg.lastPayload) showPayload(msg.lastPayload);
      setStatus(`已入房，当前角色：${role === "sender" ? "发送端" : "接收端"}`, "ok");
      break;
    }
    case "peer_join":
      upsertPeer(msg.peer);
      break;
    case "peer_leave":
      peers.delete(msg.clientId);
      renderPeers();
      break;
    case "role_grant": {
      if (msg.clientId === clientId) {
        const changed = role !== msg.role || welcomed;
        role = msg.role;
        renderRole();
        if (changed) setStatus(`已切换为${role === "sender" ? "发送端" : "接收端"}`, "ok");
      } else {
        setStatus(`成员 ${shortId(msg.clientId)} 成为${msg.role === "sender" ? "发送端" : "接收端"}`);
      }
      const p = peers.get(msg.clientId);
      if (p) {
        // Only one active sender: demote others locally.
        if (msg.role === "sender") for (const q of peers.values()) if (q.role === "sender") q.role = "receiver";
        p.role = msg.role;
        renderPeers();
      }
      break;
    }
    case "role_deny":
      setStatus(
        msg.reason === "sender_taken" ? "发送端已被占用，你仍是接收端" : `角色切换被拒绝：${msg.reason || ""}`,
        "warn",
      );
      renderRole();
      break;
    case "qr": {
      showPayload({ payload: msg.payload, from: msg.from, ts: msg.ts });
      const mine = pendingScans.get(msg.msgId);
      if (mine) {
        pendingScans.delete(msg.msgId);
        setStatus(mine.force ? "已强制再发并广播" : "已发送并广播", "ok");
      } else if (msg.from !== clientId) {
        setStatus(`收到来自 ${shortId(msg.from)} 的新内容`, "ok");
      }
      break;
    }
    case "scan_dup":
      pendingScans.delete(msg.clientMsgId);
      setStatus("3 秒内相同内容已发送过，未重复广播（可点「强制再发」）", "warn");
      break;
    case "error":
      setStatus(ERROR_TEXT[msg.code] || `错误：${msg.code}`, "error");
      break;
    case "room_closed":
      roomClosed = true;
      setConn("room_closed");
      setStatus(`${CLOSED_TEXT[msg.reason] || "房间已关闭"}，无法再收发`, "error");
      renderRole();
      break;
  }
}

const sock = new RoomSocket({
  code,
  role,
  clientId,
  onMessage: handleMessage,
  onState: (state) => {
    if (state === "not_found" || state === "room_closed") {
      roomClosed = true;
      setConn(state);
      setStatus(
        state === "not_found"
          ? "房间不存在：请确认房间码，或回首页创建新房间"
          : "房间已关闭或已过期，无法再收发",
        "error",
      );
      renderRole();
      return;
    }
    if (roomClosed) return;
    setConn(state);
    if (state === "closed") setStatus("连接断开，正在尝试重连…", "warn");
    if (state === "gave_up") setStatus("多次重连失败，点击状态栏重试", "error");
  },
});

function claimRole(want) {
  if (roomClosed) return;
  if (want === role) {
    setStatus(`你已经是${want === "sender" ? "发送端" : "接收端"}`);
    return;
  }
  if (!sock.sendRoleClaim(want)) setStatus("未连接，无法切换角色", "error");
}

function updateByteCount() {
  const n = utf8Len(els.sim.value);
  els.byteCount.textContent = `${n} / ${MAX_PAYLOAD_BYTES} 字节`;
  els.byteCount.dataset.over = String(n > MAX_PAYLOAD_BYTES);
}

function sendScan(force) {
  if (roomClosed) return;
  if (role !== "sender") {
    setStatus("你是接收端，请先切换为发送端", "warn");
    return;
  }
  const payload = els.sim.value;
  if (!payload) {
    setStatus("请输入要发送的内容", "warn");
    return;
  }
  if (utf8Len(payload) > MAX_PAYLOAD_BYTES) {
    setStatus(`内容 ${utf8Len(payload)} 字节，超过 ${MAX_PAYLOAD_BYTES} 字节上限`, "error");
    return;
  }
  const now = Date.now();
  if (!force && lastSent.payload === payload && now - lastSent.at < CLIENT_THROTTLE_MS) {
    setStatus("1.5 秒内相同内容不重复发送（可点「强制再发」）", "warn");
    return;
  }
  const id = sock.sendScan(payload, { force });
  if (!id) {
    setStatus("未连接，发送失败", "error");
    return;
  }
  lastSent = { payload, at: now };
  pendingScans.set(id, { payload, force });
  if (pendingScans.size > 50) pendingScans.delete(pendingScans.keys().next().value);
  logEvent(`→ scan${force ? " (force)" : ""} ${utf8Len(payload)}B`);
  setStatus("发送中…");
}

els.roleSender.addEventListener("click", () => claimRole("sender"));
els.roleReceiver.addEventListener("click", () => claimRole("receiver"));
els.send.addEventListener("click", () => sendScan(false));
els.force.addEventListener("click", () => sendScan(true));
els.sim.addEventListener("input", updateByteCount);
els.conn.addEventListener("click", () => {
  if (els.conn.dataset.state === "gave_up") sock.retryNow();
});

els.copy.addEventListener("click", async () => {
  const url = `${location.origin}/r/${code}`;
  try {
    await navigator.clipboard.writeText(url);
    setStatus("邀请链接已复制", "ok");
  } catch {
    setStatus(`请手动复制：${url}`);
  }
});

els.close.addEventListener("click", async () => {
  if (!confirm("确定关闭房间？所有成员都会断开。")) return;
  try {
    const res = await fetch("/api/rooms/close", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setStatus(`关房失败：${data.error || res.status}`, "error");
    }
  } catch (e) {
    setStatus("关房请求失败", "error");
  }
});

// Init
els.myId.textContent = `我：${shortId(clientId)}`;
if (!validCode) {
  els.roomCode.textContent = "(无有效房间码)";
  setConn("invalid_code");
  setStatus("链接中没有有效的 10 位房间码，请回首页重新加入", "error");
  renderRole();
} else {
  els.roomCode.textContent = code;
  els.shareLink.textContent = `${location.origin}/r/${code}`;
  renderRole();
  updateByteCount();
  sock.connect();
}
window.addEventListener("pagehide", () => sock.stop());
