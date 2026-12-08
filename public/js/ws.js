// Room WebSocket client: connect `/ws?room=&role=`, hello, light reconnect, send helpers.
const CODE_RE = /^[0-9A-HJKMNP-TV-Z]{10}$/;

export function getClientId() {
  const key = "qr-room:clientId";
  try {
    let id = sessionStorage.getItem(key);
    if (!id) {
      id = crypto.randomUUID();
      sessionStorage.setItem(key, id);
    }
    return id;
  } catch {
    return crypto.randomUUID();
  }
}

export class RoomSocket {
  /**
   * @param {{ code: string, role: "sender"|"receiver", clientId: string, name?: string,
   *           onMessage?: (msg: any) => void, onState?: (state: string, detail?: any) => void,
   *           maxRetries?: number }} opts
   */
  constructor(opts) {
    this.code = opts.code;
    this.role = opts.role;
    this.clientId = opts.clientId;
    this.name = opts.name || "web";
    this.onMessage = opts.onMessage || (() => {});
    this.onState = opts.onState || (() => {});
    this.maxRetries = opts.maxRetries ?? 5;
    this.ws = null;
    this.retries = 0;
    this.stopped = false;
    this.roomClosed = false;
    this.retryTimer = null;
    this.pingTimer = null;
  }

  get connected() {
    return !!this.ws && this.ws.readyState === WebSocket.OPEN;
  }

  connect() {
    if (this.stopped || this.roomClosed) return;
    if (!CODE_RE.test(this.code)) {
      this.onState("invalid_code");
      return;
    }
    clearTimeout(this.retryTimer);
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${proto}//${location.host}/ws?room=${encodeURIComponent(this.code)}&role=${this.role}`;
    this.onState(this.retries > 0 ? "reconnecting" : "connecting");
    let ws;
    try {
      ws = new WebSocket(url);
    } catch (e) {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.addEventListener("open", () => {
      if (ws !== this.ws) return;
      this.retries = 0;
      this.onState("open");
      this.send({ type: "hello", clientId: this.clientId, role: this.role, name: this.name });
      clearInterval(this.pingTimer);
      // Server auto-responds "pong" without waking the DO from hibernation.
      this.pingTimer = setInterval(() => this.connected && ws.send("ping"), 30000);
    });

    ws.addEventListener("message", (ev) => {
      if (ws !== this.ws || typeof ev.data !== "string" || ev.data === "pong") return;
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== "string") return;
      if (msg.type === "room_closed") this.roomClosed = true;
      if (msg.type === "welcome" && (msg.role === "sender" || msg.role === "receiver")) {
        this.role = msg.role;
      }
      if (msg.type === "role_grant" && msg.clientId === this.clientId) {
        this.role = msg.role;
      }
      this.onMessage(msg);
    });

    ws.addEventListener("close", (ev) => {
      if (ws !== this.ws) return;
      clearInterval(this.pingTimer);
      this.onState("closed", { code: ev.code, reason: ev.reason });
      this.scheduleReconnect();
    });

    ws.addEventListener("error", () => {
      /* close event follows */
    });
  }

  scheduleReconnect() {
    if (this.stopped || this.roomClosed) return;
    // Browsers hide the HTTP status of a failed WS handshake, so ask the join
    // API whether the room is gone (404 not_found / 410 closed) before retrying.
    this.checkRoomAlive().then((alive) => {
      if (!alive || this.stopped || this.roomClosed) return;
      this.scheduleReconnectAfterCheck();
    });
  }

  async checkRoomAlive() {
    try {
      const res = await fetch(`/api/rooms/${encodeURIComponent(this.code)}`, { cache: "no-store" });
      // Successful join check returns closed:true for rooms past their TTL.
      const data = res.ok ? await res.json().catch(() => ({})) : {};
      if (res.status === 404 || res.status === 410 || data.closed === true) {
        this.roomClosed = true;
        const expired =
          res.status === 410 &&
          typeof data.expiresAtAbsolute === "number" &&
          Date.now() >= data.expiresAtAbsolute;
        this.onState(res.status === 404 ? "not_found" : "room_closed", {
          reason: expired ? "absolute_ttl" : undefined,
        });
        return false;
      }
      // 429 (IP limit) or 5xx: inconclusive, keep normal retry behaviour.
      return true;
    } catch {
      return true;
    }
  }

  scheduleReconnectAfterCheck() {
    if (this.stopped || this.roomClosed) return;
    if (this.retries >= this.maxRetries) {
      this.onState("gave_up");
      return;
    }
    const delay = Math.min(1000 * 2 ** this.retries, 8000);
    this.retries += 1;
    this.retryTimer = setTimeout(() => this.connect(), delay);
  }

  /** Manual retry after gave_up. */
  retryNow() {
    this.retries = 0;
    this.stopped = false;
    this.connect();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    clearInterval(this.pingTimer);
    try {
      this.ws?.close(1000, "client_leave");
    } catch {
      /* ignore */
    }
  }

  send(obj) {
    if (!this.connected) return false;
    this.ws.send(JSON.stringify(obj));
    return true;
  }

  /** @param {string} payload @param {{ force?: boolean }} [opts] */
  sendScan(payload, opts = {}) {
    const clientMsgId = crypto.randomUUID();
    const ok = this.send({
      type: "scan",
      payload,
      clientMsgId,
      scannedAt: Date.now(),
      force: !!opts.force,
    });
    return ok ? clientMsgId : null;
  }

  /** @param {"sender"|"receiver"} role */
  sendRoleClaim(role) {
    return this.send({ type: "role_claim", role });
  }
}
