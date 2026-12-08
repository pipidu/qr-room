import { getClientId, RoomSocket } from "./ws.js";
import { COPY, fmt } from "./copy.js";
import { groupCode, isValidCode, normalizeCode } from "./code.js";
import { QrScanner } from "./scanner.js";
import { renderQr } from "./qr-render.js";

const MAX_PAYLOAD_BYTES = 2048;
const SIM_THROTTLE_MS = 1500; // simulate-send: double-tap guard for the same content within 1.5s
const MAX_PEERS = 32;
const NO_DECODE_MS = 8000; // after this long without a decode, show a brief C05 hint (outside the preview)
const NO_DECODE_HINT_MS = 3000; // C8: the hint is brief, never a permanent overlay

const $ = (id) => document.getElementById(id);
const els = {
  back: $("btn-back"),
  roomCode: $("room-code"),
  copyCode: $("btn-copy-code"),
  share: $("btn-share"),
  connDot: $("conn-dot"),
  connText: $("conn-text"),
  peerCount: $("peer-count"),
  myRole: $("my-role"),
  bannerReconnect: $("banner-reconnect"),
  bannerVacant: $("banner-vacant"),
  becomeSender: $("btn-become-sender"),
  roleSender: $("btn-role-sender"),
  roleReceiver: $("btn-role-receiver"),
  segSenderLabel: $("seg-sender-label"),
  segReceiverLabel: $("seg-receiver-label"),
  roleNote: $("role-note"),
  senderView: $("sender-view"),
  receiverView: $("receiver-view"),
  camera: $("camera"),
  video: $("video"),
  torch: $("btn-torch"),
  startScan: $("btn-start-scan"),
  startScan2: $("btn-start-scan-2"),
  skipScan: $("btn-skip-scan"),
  capsule: $("capsule"),
  capsuleTitle: $("capsule-title"),
  capsuleBody: $("capsule-body"),
  zoomCtl: $("zoom-ctl"),
  zoomRange: $("zoom-range"),
  zoomVal: $("zoom-val"),
  zoomOut: $("btn-zoom-out"),
  zoomIn: $("btn-zoom-in"),
  recentLabel: $("recent-label"),
  recentDelivered: $("recent-delivered"),
  recentEmpty: $("recent-empty"),
  recentBody: $("recent-body"),
  recentPayload: $("recent-payload"),
  forceRecent: $("btn-force-recent"),
  simBox: $("sim-box"),
  sim: $("sim-payload"),
  byteCount: $("byte-count"),
  send: $("btn-send"),
  force: $("btn-force"),
  qrArea: $("qr-area"),
  qrEmpty: $("qr-empty"),
  qrCanvas: $("qr-canvas"),
  qrFail: $("qr-fail"),
  qrMeta: $("qr-meta"),
  copyFail: $("btn-copy-fail"),
  summaryPayload: $("summary-payload"),
  expand: $("btn-expand"),
  copyPayload: $("btn-copy-payload"),
  close: $("btn-close"),
  leave: $("btn-leave"),
  modal: $("modal"),
  modalTitle: $("modal-title"),
  modalBody: $("modal-body"),
  modalPrimary: $("modal-primary"),
  modalSecondary: $("modal-secondary"),
  toast: $("toast"),
  toastTitle: $("toast-title"),
  toastBody: $("toast-body"),
};

// ---------- Room code from URL ----------
const params = new URLSearchParams(location.search);
const pathMatch = location.pathname.match(/\/r\/([^/?#]+)/);
const rawCode = pathMatch ? pathMatch[1] : params.get("code") || "";
let decodedRaw = rawCode;
try {
  decodedRaw = decodeURIComponent(rawCode);
} catch {
  /* keep raw */
}
const code = normalizeCode(decodedRaw);
const validCode = isValidCode(code);

const clientId = getClientId();

// ---------- State ----------
// Role intent never lives in the shareable URL (C7 #2): a friend copying the address bar
// must not land as "sender". Creator (set by the home/new-room flow in sessionStorage)
// defaults to sender; everyone else defaults to receiver. Legacy ?role= is ignored + stripped.
let isCreator = false;
try {
  isCreator = sessionStorage.getItem(`qr-room:creator:${code}`) === "1";
} catch {
  /* ignore */
}
let role = isCreator ? "sender" : "receiver";
if (params.has("role")) {
  params.delete("role");
  const qs = params.toString();
  try {
    history.replaceState(history.state, "", location.pathname + (qs ? `?${qs}` : "") + location.hash);
  } catch {
    /* ignore */
  }
}
const peers = new Map(); // clientId -> { clientId, role }
let roomClosed = false;
let welcomedOnce = false;
let connState = "connecting";
let lastPayload = null; // { payload, from, ts }
let lastSent = { payload: null, at: 0 }; // what this client last sent (any source)
let lastCameraPayload = null; // latest content this client sent; camera won't auto-send it again until content changes
const pendingScans = new Map(); // clientMsgId -> { payload, force, source }

const encoder = new TextEncoder();
const utf8Len = (s) => encoder.encode(s).byteLength;
const hhmm = (ts) => {
  const d = new Date(ts || Date.now());
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const inviteUrl = () => `${location.origin}/r/${code}`;

// ---------- Toast ----------
let toastTimer = null;
function toast(copy, kind = "", ms = 2000) {
  clearTimeout(toastTimer);
  els.toastTitle.textContent = typeof copy === "string" ? copy : copy.title || "";
  els.toastBody.textContent = typeof copy === "string" ? "" : copy.body || "";
  els.toast.dataset.kind = kind;
  els.toast.hidden = false;
  toastTimer = setTimeout(() => (els.toast.hidden = true), ms);
}

// ---------- Modal ----------
let modalLocked = false; // terminal modals (closed / not found) cannot be dismissed by backdrop
function openModal(copy, { onPrimary, onSecondary, danger = false, locked = false, vars } = {}) {
  els.modalTitle.textContent = fmt(copy.title, vars);
  els.modalBody.textContent = fmt(copy.body, vars);
  els.modalPrimary.textContent = copy.primary || "知道了";
  els.modalPrimary.classList.toggle("danger-solid", danger);
  els.modalPrimary.classList.toggle("primary", !danger);
  els.modalSecondary.hidden = !copy.secondary;
  els.modalSecondary.textContent = copy.secondary || "";
  modalLocked = locked;
  els.modalPrimary.onclick = () => {
    if (!locked) els.modal.close();
    onPrimary?.();
  };
  els.modalSecondary.onclick = () => {
    if (!locked) els.modal.close();
    onSecondary?.();
  };
  if (!els.modal.open) {
    if (typeof els.modal.showModal === "function") els.modal.showModal();
    else els.modal.setAttribute("open", "");
  }
}
els.modal.addEventListener("cancel", (ev) => {
  if (modalLocked) ev.preventDefault();
});

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast(COPY.C28, "ok", 1500);
    return true;
  } catch {
    toast(COPY.C29, "warn", 2500);
    return false;
  }
}

// ---------- Connection state (R2) ----------
const CONN_TEXT = {
  connecting: "连接中…",
  reconnecting: "重连中…",
  open: "已连接",
  closed: "重连中…",
  gave_up: "已断开",
  invalid_code: "房间码无效",
  room_closed: "已断开",
  not_found: "已断开",
};
function setConn(state) {
  connState = state;
  els.connDot.dataset.state = state;
  els.connText.textContent = CONN_TEXT[state] || state;
}

// ---------- Peers / roles ----------
function senderHolder() {
  for (const p of peers.values()) if (p.role === "sender") return p.clientId;
  return null;
}

function renderPeers() {
  els.peerCount.textContent = `${peers.size || "–"} / ${MAX_PEERS} 人`;
  if (lastPayload) renderRecent();
}

function renderRole() {
  const isSender = role === "sender";
  const holder = senderHolder();
  const senderTakenByOther = !!holder && holder !== clientId;

  els.roleSender.setAttribute("aria-pressed", String(isSender));
  els.roleReceiver.setAttribute("aria-pressed", String(!isSender));
  els.segSenderLabel.textContent = isSender ? "发送端（我）" : senderTakenByOther ? "发送端 · 已被占用" : "发送端";
  els.segReceiverLabel.textContent = !isSender ? "接收端（我）" : "接收端";
  els.roleSender.classList.toggle("taken", !isSender && senderTakenByOther);
  els.myRole.textContent = isSender ? "我是发送端" : "我是接收端";
  els.roleNote.textContent = !isSender && senderTakenByOther
    ? "同时仅 1 个活跃发送端 · 发送端由另一位成员担任"
    : "同时仅 1 个活跃发送端 · 其他成员可申请接手";

  els.senderView.hidden = !isSender;
  els.receiverView.hidden = isSender;
  els.simBox.hidden = !isSender;

  // C16: sender vacant and I am not the sender
  const vacant = welcomedOnce && !roomClosed && !holder && !isSender;
  els.bannerVacant.hidden = !vacant;

  if (!isSender) stopCamera("intro");
}

function upsertPeer(p) {
  if (!p || !p.clientId) return;
  if (p.role === "sender") {
    for (const q of peers.values()) if (q.role === "sender" && q.clientId !== p.clientId) q.role = "receiver";
  }
  peers.set(p.clientId, { clientId: p.clientId, role: p.role === "sender" ? "sender" : "receiver" });
}

// ---------- Payload display (R5 / R7 / R8) ----------
function renderRecent() {
  if (!lastPayload) {
    els.recentEmpty.hidden = false;
    els.recentBody.hidden = true;
    els.recentDelivered.hidden = true;
    els.recentLabel.textContent = "最近推送";
    return;
  }
  els.recentEmpty.hidden = true;
  els.recentBody.hidden = false;
  els.recentLabel.textContent = `最近推送 · ${hhmm(lastPayload.ts)}`;
  els.recentPayload.textContent = lastPayload.payload; // textContent only (XSS-safe)
  const others = Math.max(peers.size - 1, 0);
  els.recentDelivered.hidden = false;
  els.recentDelivered.textContent = `已发给 ${others} 人`;
}

let qrRenderSeq = 0;
async function renderReceiverQr() {
  const seq = ++qrRenderSeq;
  if (!lastPayload) {
    els.qrArea.dataset.state = "empty";
    els.qrEmpty.hidden = false;
    els.qrCanvas.hidden = true;
    els.qrFail.hidden = true;
    els.qrMeta.hidden = true;
    els.summaryPayload.textContent = "（暂无）";
    els.expand.hidden = true;
    return;
  }
  const ok = await renderQr(els.qrCanvas, lastPayload.payload, 300);
  if (seq !== qrRenderSeq) return;
  els.qrArea.dataset.state = ok ? "qr" : "fail";
  els.qrEmpty.hidden = true;
  els.qrCanvas.hidden = !ok;
  els.qrFail.hidden = ok;
  const mine = lastPayload.from === clientId;
  els.qrMeta.hidden = false;
  els.qrMeta.textContent = `${mine ? "来自我" : "来自发送端"} · ${hhmm(lastPayload.ts)} · 可直接用另一台设备扫`;
  els.summaryPayload.textContent = lastPayload.payload; // textContent only (XSS-safe)
  els.summaryPayload.classList.add("clamped");
  els.expand.textContent = "展开";
  requestAnimationFrame(() => {
    const overflowing = els.summaryPayload.scrollHeight > els.summaryPayload.clientHeight + 2;
    els.expand.hidden = !overflowing;
  });
}

function setLastPayload(lp) {
  if (!lp || typeof lp.payload !== "string") return;
  lastPayload = { payload: lp.payload, from: lp.from, ts: lp.ts || Date.now() };
  lastCameraPayload = lp.payload; // room's latest broadcast (incl. welcome late-join) → camera won't re-send it
  renderRecent();
  renderReceiverQr();
}

// ---------- Capsule (R4 bottom) ----------
let capsuleTimer = null;
function showCapsule(kind, copy, ms = 0) {
  clearTimeout(capsuleTimer);
  els.capsule.dataset.kind = kind;
  els.capsuleTitle.textContent = copy.title || "";
  els.capsuleBody.textContent = copy.body || "";
  els.capsule.hidden = false;
  if (ms) capsuleTimer = setTimeout(() => hideCapsule(), ms);
}
function hideCapsule() {
  clearTimeout(capsuleTimer);
  els.capsule.hidden = true;
}

// ---------- Camera (C5) ----------
let camState = "intro"; // intro | skipped | starting | live | denied | unavailable | insecure
let noDecodeTimer = null;
let lastDecodeAt = 0;

function setCamState(state) {
  camState = state;
  els.camera.dataset.cam = state;
  for (const card of els.camera.querySelectorAll(".cam-card")) {
    card.hidden = card.dataset.for !== state;
  }
  if (state !== "live") {
    hideCapsule();
    els.torch.hidden = true;
  }
}

const scanner = new QrScanner({
  video: els.video,
  onDetect: (text) => {
    lastDecodeAt = Date.now();
    clearTimeout(noDecodeTimer);
    pushPayload(text, { force: false, source: "camera" });
    armNoDecodeTimer();
  },
  onError: (kind) => {
    setCamState(kind); // C02 denied / C03 unavailable / C04 insecure
  },
});

function armNoDecodeTimer() {
  clearTimeout(noDecodeTimer);
  noDecodeTimer = setTimeout(() => {
    if (camState === "live" && Date.now() - lastDecodeAt >= NO_DECODE_MS) {
      // C8: brief, title-only hint below the preview; the viewfinder stays clear.
      showCapsule("fail", { title: COPY.C05.title }, NO_DECODE_HINT_MS);
    }
  }, NO_DECODE_MS);
}

async function startCamera() {
  if (role !== "sender" || roomClosed) return;
  setCamState("starting");
  const ok = await scanner.start();
  if (!ok) return;
  setCamState("live");
  setupZoom();
  lastDecodeAt = Date.now();
  // C8: no permanent "正在识别…" pill; the scan line already indicates scanning.
  hideCapsule();
  armNoDecodeTimer();
  els.torch.hidden = !scanner.torchSupported();
}

function stopCamera(nextState = "intro") {
  clearTimeout(noDecodeTimer);
  if (scanner.active) scanner.stop();
  els.zoomCtl.hidden = true;
  if (camState === "live" || camState === "starting") setCamState(nextState);
}

// ---------- Sending ----------
function pushPayload(payload, { force = false, source = "sim" } = {}) {
  if (roomClosed) return false;
  if (role !== "sender") {
    toast("你是接收端，请先切换为发送端", "warn");
    return false;
  }
  if (!payload) {
    if (source === "sim") toast("请输入要发送的内容", "warn");
    return false;
  }
  const bytes = utf8Len(payload);
  if (bytes > MAX_PAYLOAD_BYTES) {
    openModal(COPY.C09, { vars: { n: bytes } }); // C09
    return false;
  }
  const now = Date.now();
  if (!force && source === "camera" && lastCameraPayload === payload) {
    return false; // C7 #7: camera keeps decoding the same code → send it once, silently
  }
  if (!force && source !== "camera" && lastSent.payload === payload && now - lastSent.at < SIM_THROTTLE_MS) {
    if (source === "sim") toast("1.5 秒内相同内容不重复发送（可点「强制再发一次」）", "warn");
    return false;
  }
  const id = sock.sendScan(payload, { force });
  if (!id) {
    toast("未连接，发送失败", "warn");
    return false;
  }
  lastSent = { payload, at: now };
  lastCameraPayload = payload; // latest content sent by this client (A→B→A: A counts as a change)
  pendingScans.set(id, { payload, force, source });
  if (pendingScans.size > 50) pendingScans.delete(pendingScans.keys().next().value);
  return true;
}

function forceResendLast() {
  if (!lastPayload) {
    toast(COPY.C12.title, "warn");
    return;
  }
  pushPayload(lastPayload.payload, { force: true, source: "recent" });
}

// ---------- WS messages ----------
function handleMessage(msg) {
  switch (msg.type) {
    case "welcome": {
      role = msg.role === "sender" ? "sender" : "receiver";
      peers.clear();
      peers.set(clientId, { clientId, role });
      for (const p of msg.peers || []) upsertPeer(p);
      if (welcomedOnce) {
        els.bannerReconnect.hidden = true;
        toast(COPY.C24, "ok", 1500); // C24
      }
      welcomedOnce = true;
      if (msg.lastPayload) setLastPayload(msg.lastPayload); // late join
      renderPeers();
      renderRole();
      break;
    }
    case "peer_join":
      upsertPeer(msg.peer);
      renderPeers();
      renderRole();
      break;
    case "peer_leave":
      peers.delete(msg.clientId);
      renderPeers();
      renderRole();
      break;
    case "role_grant": {
      upsertPeer({ clientId: msg.clientId, role: msg.role });
      if (msg.clientId === clientId) {
        const prev = role;
        role = msg.role === "sender" ? "sender" : "receiver";
        peers.set(clientId, { clientId, role });
        if (welcomedOnce && prev !== role) {
          toast(role === "sender" ? COPY.C14 : COPY.C15, "", 2000); // C14 / C15
        }
      }
      renderPeers();
      renderRole();
      break;
    }
    case "role_deny":
      if (msg.reason === "sender_taken") openModal(COPY.C13); // C13
      else toast("角色切换被拒绝", "warn");
      renderRole();
      break;
    case "qr": {
      setLastPayload({ payload: msg.payload, from: msg.from, ts: msg.ts });
      const mine = pendingScans.get(msg.msgId);
      if (mine) {
        pendingScans.delete(msg.msgId);
        // C06 capsule: title only, shown below the preview (C8), auto-hides.
        if (role === "sender" && camState === "live") showCapsule("sent", { title: COPY.C06.title }, 1500);
        else toast(mine.force ? "已强制再发一次" : COPY.C06, "ok", 1500);
      }
      break;
    }
    case "scan_dup": {
      pendingScans.delete(msg.clientMsgId);
      if (role === "sender" && camState === "live") showCapsule("dup", { title: COPY.C07.title }, 2500); // C07, title only (C8: one line)
      else toast(COPY.C07, "warn", 2500);
      break;
    }
    case "error":
      if (msg.code === "payload_too_large") openModal(COPY.C09, { vars: { n: "?" } });
      else if (msg.code === "rate_limited") toast("发送太频繁，请稍后再试", "warn");
      else if (msg.code === "not_sender") toast("只有发送端可以发送", "warn");
      else toast("发送失败，请稍后再试", "warn");
      break;
    case "room_closed":
      onRoomGone(msg.reason === "idle_ttl" || msg.reason === "absolute_ttl" ? "expired" : "closed");
      break;
  }
}

function onRoomGone(kind) {
  if (roomClosed) return;
  roomClosed = true;
  stopCamera();
  setConn("room_closed");
  els.bannerReconnect.hidden = true;
  els.bannerVacant.hidden = true;
  renderRole();
  const copy = kind === "expired" ? COPY.C19 : kind === "not_found" ? COPY.C18 : COPY.C20;
  openModal(copy, {
    locked: true,
    onPrimary: kind === "not_found" ? () => (location.href = "/") : createNewRoom,
    onSecondary: () => (location.href = "/"),
  });
}

async function createNewRoom() {
  try {
    const res = await fetch("/api/rooms", { method: "POST" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.code) throw new Error("create_failed");
    try {
      sessionStorage.setItem(`qr-room:creator:${data.code}`, "1");
    } catch {
      /* ignore */
    }
    location.href = `/r/${encodeURIComponent(data.code)}`; // sender intent via sessionStorage creator flag
  } catch {
    location.href = "/";
  }
}

const sock = new RoomSocket({
  code,
  role,
  clientId,
  onMessage: handleMessage,
  onState: (state, detail) => {
    if (state === "not_found") return onRoomGone("not_found");
    if (state === "room_closed") return onRoomGone(detail?.reason ? "expired" : "closed");
    if (roomClosed) return;
    setConn(state);
    if (state === "reconnecting" || (state === "closed" && welcomedOnce)) {
      els.bannerReconnect.hidden = false; // C23
    }
    if (state === "open") els.bannerReconnect.hidden = true;
    if (state === "gave_up") {
      els.bannerReconnect.hidden = false;
    }
  },
});

// ---------- Role switching ----------
function claimRole(want) {
  if (roomClosed) return;
  if (want === role) return;
  if (want === "sender") {
    const holder = senderHolder();
    if (holder && holder !== clientId) {
      openModal(COPY.C13); // C13 without waiting for the server round-trip
      return;
    }
  }
  if (!sock.sendRoleClaim(want)) toast("未连接，无法切换角色", "warn");
}
els.roleSender.addEventListener("click", () => claimRole("sender"));
els.roleReceiver.addEventListener("click", () => claimRole("receiver"));
els.becomeSender.addEventListener("click", () => claimRole("sender"));

// ---------- Camera card buttons ----------
els.startScan.addEventListener("click", startCamera);
els.startScan2.addEventListener("click", startCamera);
els.skipScan.addEventListener("click", () => setCamState("skipped"));
els.camera.addEventListener("click", (ev) => {
  const btn = ev.target.closest("[data-action]");
  if (!btn) return;
  const action = btn.dataset.action;
  if (action === "reload") location.reload();
  else if (action === "retry") startCamera();
  else if (action === "to-receiver") claimRole("receiver");
});
let torchOn = false;
els.torch.addEventListener("click", async () => {
  const ok = await scanner.setTorch(!torchOn);
  if (ok) {
    torchOn = !torchOn;
    els.torch.setAttribute("aria-pressed", String(torchOn));
  }
});

// ---------- Zoom (hardware track zoom, else digital) ----------
let zoomState = { mode: "digital", min: 1, max: 4, step: 0.1, value: 1 };
function renderZoom() {
  els.zoomRange.min = String(zoomState.min);
  els.zoomRange.max = String(zoomState.max);
  els.zoomRange.step = String(zoomState.step || 0.1);
  els.zoomRange.value = String(zoomState.value);
  els.zoomVal.textContent = `${zoomState.value.toFixed(1)}×`;
}
function setupZoom() {
  zoomState = scanner.zoomInfo();
  els.zoomCtl.hidden = false;
  els.zoomCtl.dataset.mode = zoomState.mode;
  renderZoom();
}
let zoomApplySeq = 0;
async function applyZoom(v) {
  const seq = ++zoomApplySeq;
  const next = await scanner.setZoom(v);
  if (seq !== zoomApplySeq) return;
  zoomState = next;
  renderZoom();
}
els.zoomRange.addEventListener("input", () => applyZoom(Number(els.zoomRange.value)));
els.zoomOut.addEventListener("click", () => applyZoom(zoomState.value - Math.max(zoomState.step, (zoomState.max - zoomState.min) / 10)));
els.zoomIn.addEventListener("click", () => applyZoom(zoomState.value + Math.max(zoomState.step, (zoomState.max - zoomState.min) / 10)));

// Pinch-to-zoom on the preview (two fingers).
const pinch = { active: false, dist: 0, start: 1 };
const touchDist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
els.camera.addEventListener(
  "touchstart",
  (ev) => {
    if (ev.touches.length === 2 && camState === "live") {
      pinch.active = true;
      pinch.dist = touchDist(ev.touches);
      pinch.start = zoomState.value;
    }
  },
  { passive: true },
);
els.camera.addEventListener(
  "touchmove",
  (ev) => {
    if (!pinch.active || ev.touches.length !== 2) return;
    ev.preventDefault();
    const ratio = touchDist(ev.touches) / (pinch.dist || 1);
    applyZoom(pinch.start * ratio);
  },
  { passive: false },
);
const endPinch = (ev) => {
  if (ev.touches.length < 2) pinch.active = false;
};
els.camera.addEventListener("touchend", endPinch, { passive: true });
els.camera.addEventListener("touchcancel", endPinch, { passive: true });

// ---------- Simulate send ----------
function updateByteCount() {
  const n = utf8Len(els.sim.value);
  els.byteCount.textContent = `${n} / ${MAX_PAYLOAD_BYTES} 字节`;
  els.byteCount.dataset.over = String(n > MAX_PAYLOAD_BYTES);
}
els.sim.addEventListener("input", updateByteCount);
els.send.addEventListener("click", () => pushPayload(els.sim.value, { force: false, source: "sim" }));
els.force.addEventListener("click", () => pushPayload(els.sim.value, { force: true, source: "sim" }));
els.forceRecent.addEventListener("click", forceResendLast);

// ---------- Top bar: copy / share / back ----------
els.copyCode.addEventListener("click", () => copyText(code));
els.share.addEventListener("click", async () => {
  const vars = { 房间码: groupCode(code), host: location.host };
  const shareData = { title: COPY.C30.title, text: fmt(COPY.C30.body, vars), url: inviteUrl() };
  if (navigator.share) {
    try {
      await navigator.share(shareData);
      return;
    } catch (e) {
      if (e && e.name === "AbortError") return;
    }
  }
  await copyText(inviteUrl()); // fallback: copy link + C28
});

function confirmLeave() {
  if (roomClosed) {
    location.href = "/";
    return;
  }
  openModal(COPY.C27, {
    onPrimary: () => {
      sock.stop();
      stopCamera();
      location.href = "/";
    },
  });
}
els.back.addEventListener("click", confirmLeave);
els.leave.addEventListener("click", confirmLeave);

// ---------- Close room (creator only in UI; API itself is unauthenticated in v1) ----------
els.close.hidden = !isCreator;
els.close.addEventListener("click", () => {
  openModal(COPY.C26, {
    danger: true,
    onPrimary: async () => {
      try {
        const res = await fetch("/api/rooms/close", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code }),
        });
        if (!res.ok) toast("关闭房间失败，请稍后再试", "warn");
      } catch {
        toast("关闭房间失败，请稍后再试", "warn");
      }
    },
  });
});

// ---------- Receiver summary ----------
els.expand.addEventListener("click", () => {
  const clamped = els.summaryPayload.classList.toggle("clamped");
  els.expand.textContent = clamped ? "展开" : "收起";
});
els.copyPayload.addEventListener("click", () => lastPayload && copyText(lastPayload.payload));
els.copyFail.addEventListener("click", () => lastPayload && copyText(lastPayload.payload));

// ---------- Init ----------
setCamState("intro");
renderRecent();
renderReceiverQr();
updateByteCount();
renderRole();
if (!validCode) {
  els.roomCode.textContent = "(无效)";
  setConn("invalid_code");
  onRoomGone("not_found");
} else {
  els.roomCode.textContent = groupCode(code);
  document.title = `房间 ${groupCode(code)} · 二维码传输`;
  sock.connect();
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopCamera("intro");
});
window.addEventListener("pagehide", () => {
  sock.stop();
  scanner.stop();
});

// Debug/testing hook (no payloads exposed): lets tests assert camera state.
window.__qrRoom = {
  get camState() {
    return camState;
  },
  get role() {
    return role;
  },
  scannerActive: () => scanner.active,
};
