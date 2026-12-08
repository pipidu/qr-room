import { DurableObject } from "cloudflare:workers";
import { isValidRoomCode } from "./codes";
import {
  assertPayloadSize,
  jsonSend,
  parseClientMessage,
  type ClientHello,
  type ClientScan,
  type ServerMessage,
} from "./protocol";
import {
  ABSOLUTE_TTL_MS,
  DEDUPE_WINDOW_MS,
  IDLE_TTL_MS,
  MAX_CONNECTIONS,
  type LastPayload,
  type PeerInfo,
  type RoomMeta,
  type SessionAttachment,
  type SessionRole,
} from "./types";

const META_KEY = "meta";
const LAST_PAYLOAD_KEY = "lastPayload";
const DEDUPE_KEY = "dedupe";

type DedupeState = { hash: string; at: number };

/**
 * Room Durable Object — one instance per roomCode (DO name === code).
 * Uses WebSocket Hibernation API only (acceptWebSocket; never server.accept() as main path).
 */
export class Room extends DurableObject<Env> {
  private sessions = new Map<WebSocket, SessionAttachment>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Rebuild in-memory session map after hibernation.
    this.ctx.getWebSockets().forEach((ws) => {
      const att = ws.deserializeAttachment() as SessionAttachment | null;
      if (att && att.clientId) {
        this.sessions.set(ws, att);
      }
    });
    this.ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair("ping", "pong"),
    );
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    // Internal init from Worker create
    if (path === "/internal/init" && request.method === "POST") {
      return this.handleInit(request);
    }
    if (path === "/internal/status" && request.method === "GET") {
      return this.handleStatus();
    }
    if (path === "/internal/close" && request.method === "POST") {
      return this.handleCloseApi("owner_close");
    }

    // WebSocket upgrade
    const upgrade = request.headers.get("Upgrade");
    if (upgrade?.toLowerCase() === "websocket") {
      return this.handleWebSocket(request);
    }

    return new Response("Not found", { status: 404 });
  }

  private async handleInit(request: Request): Promise<Response> {
    const body = (await request.json().catch(() => ({}))) as {
      code?: string;
      createdAt?: number;
    };
    const code = body.code ?? "";
    if (!isValidRoomCode(code)) {
      return Response.json({ error: "invalid_code" }, { status: 400 });
    }
    const existing = await this.getMeta();
    if (existing && !existing.closed) {
      return Response.json({
        code: existing.code,
        createdAt: existing.createdAt,
        expiresAtAbsolute: existing.expiresAtAbsolute,
        closed: false,
      });
    }
    const now = Date.now();
    const createdAt = body.createdAt ?? now;
    const meta: RoomMeta = {
      code,
      createdAt,
      expiresAtAbsolute: createdAt + ABSOLUTE_TTL_MS,
      closed: false,
      lastActivityAt: now,
      senderId: null,
      creatorId: null,
    };
    await this.ctx.storage.put(META_KEY, meta);
    await this.rescheduleAlarms(meta);
    return Response.json({
      code: meta.code,
      createdAt: meta.createdAt,
      expiresAtAbsolute: meta.expiresAtAbsolute,
      closed: false,
    });
  }

  private async handleStatus(): Promise<Response> {
    const meta = await this.getMeta();
    if (!meta) {
      return Response.json({ exists: false }, { status: 404 });
    }
    if (meta.closed || Date.now() >= meta.expiresAtAbsolute) {
      return Response.json(
        {
          exists: true,
          closed: true,
          code: meta.code,
          expiresAtAbsolute: meta.expiresAtAbsolute,
        },
        { status: 410 },
      );
    }
    return Response.json({
      exists: true,
      closed: false,
      code: meta.code,
      createdAt: meta.createdAt,
      expiresAtAbsolute: meta.expiresAtAbsolute,
      lastActivityAt: meta.lastActivityAt,
      connections: this.sessions.size,
    });
  }

  private async handleCloseApi(reason: string): Promise<Response> {
    await this.closeRoom(reason);
    return Response.json({ ok: true, closed: true });
  }

  private async handleWebSocket(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const room = (url.searchParams.get("room") ?? "").toUpperCase();
    if (!isValidRoomCode(room)) {
      return new Response("Invalid room code", { status: 400 });
    }

    const meta = await this.ensureOpenMeta(room);
    if (!meta) {
      return new Response("Room closed or expired", { status: 410 });
    }
    if (this.sessions.size >= MAX_CONNECTIONS) {
      return new Response("Room full", { status: 503 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket];

    const roleParam = (url.searchParams.get("role") ?? "receiver").toLowerCase();
    const initialRole: SessionRole =
      roleParam === "sender" ? "sender" : "receiver";

    // Hibernation path — DO NOT call server.accept()
    this.ctx.acceptWebSocket(server, [`room:${room}`, `role:${initialRole}`]);

    // Attachment filled on hello; placeholder until then
    const placeholder: SessionAttachment = {
      clientId: "",
      role: initialRole,
    };
    server.serializeAttachment(placeholder);
    this.sessions.set(server, placeholder);

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string") {
      this.sendError(ws, "invalid_frame", "Binary frames not supported");
      return;
    }
    const msg = parseClientMessage(message);
    if (!msg) {
      this.sendError(ws, "invalid_json", "Could not parse message");
      return;
    }

    // Log type + length only — never payload contents
    console.log(
      JSON.stringify({
        evt: "ws_msg",
        type: msg.type,
        bytes: new TextEncoder().encode(message).byteLength,
      }),
    );

    switch (msg.type) {
      case "hello":
        await this.onHello(ws, msg as ClientHello);
        break;
      case "scan":
        await this.onScan(ws, msg as ClientScan);
        break;
      case "role_claim":
        await this.onRoleClaim(ws, msg as { type: "role_claim"; role: SessionRole });
        break;
      default:
        this.sendError(ws, "unknown_type", `Unknown type: ${msg.type}`);
    }
  }

  async webSocketClose(
    ws: WebSocket,
    _code: number,
    _reason: string,
    _wasClean: boolean,
  ): Promise<void> {
    const att = this.sessions.get(ws);
    this.sessions.delete(ws);
    if (att?.clientId) {
      this.broadcastExcept(ws, {
        type: "peer_leave",
        clientId: att.clientId,
      });
      const meta = await this.getMeta();
      if (meta && meta.senderId === att.clientId) {
        meta.senderId = null;
        await this.ctx.storage.put(META_KEY, meta);
      }
    }
    await this.touchActivity();
  }

  async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
    this.sessions.delete(ws);
    try {
      ws.close(1011, "error");
    } catch {
      /* already closed */
    }
  }

  async alarm(): Promise<void> {
    const meta = await this.getMeta();
    if (!meta || meta.closed) return;
    const now = Date.now();
    if (now >= meta.expiresAtAbsolute) {
      await this.closeRoom("absolute_ttl");
      return;
    }
    if (now - meta.lastActivityAt >= IDLE_TTL_MS) {
      await this.closeRoom("idle_ttl");
      return;
    }
    // Reschedule remaining absolute / idle
    await this.rescheduleAlarms(meta);
  }

  private async onHello(ws: WebSocket, msg: ClientHello): Promise<void> {
    if (!msg.clientId || typeof msg.clientId !== "string") {
      this.sendError(ws, "bad_hello", "clientId required");
      return;
    }
    const role: SessionRole = msg.role === "sender" ? "sender" : "receiver";
    const att: SessionAttachment = {
      clientId: msg.clientId,
      role,
      name: typeof msg.name === "string" ? msg.name.slice(0, 64) : undefined,
    };

    let meta = await this.getMeta();
    if (!meta || meta.closed) {
      jsonSend(ws, { type: "room_closed", reason: "closed" });
      ws.close(1000, "closed");
      return;
    }

    // Single active sender: creator / first hello-as-sender gets it (CAS)
    if (role === "sender") {
      if (meta.senderId && meta.senderId !== att.clientId) {
        att.role = "receiver";
        jsonSend(ws, {
          type: "role_deny",
          role: "sender",
          reason: "sender_taken",
        });
      } else {
        meta.senderId = att.clientId;
        if (!meta.creatorId) meta.creatorId = att.clientId;
        await this.ctx.storage.put(META_KEY, meta);
        jsonSend(ws, {
          type: "role_grant",
          role: "sender",
          clientId: att.clientId,
        });
      }
    } else if (!meta.creatorId) {
      // First joiner without claiming sender still records creator if empty
      meta.creatorId = att.clientId;
      await this.ctx.storage.put(META_KEY, meta);
    }

    ws.serializeAttachment(att);
    this.sessions.set(ws, att);

    const lastPayload =
      (await this.ctx.storage.get<LastPayload>(LAST_PAYLOAD_KEY)) ?? null;

    const peers = this.listPeers();
    jsonSend(ws, {
      type: "welcome",
      roomCode: meta.code,
      role: att.role,
      peers: peers.filter((p) => p.clientId !== att.clientId),
      lastPayload,
    });

    this.broadcastExcept(ws, {
      type: "peer_join",
      peer: {
        clientId: att.clientId,
        role: att.role,
        name: att.name,
      },
    });

    await this.touchActivity();
  }

  private async onScan(ws: WebSocket, msg: ClientScan): Promise<void> {
    const att = this.sessions.get(ws);
    if (!att?.clientId) {
      this.sendError(ws, "not_ready", "Send hello first");
      return;
    }
    if (att.role !== "sender") {
      this.sendError(ws, "not_sender", "Only sender can scan");
      return;
    }
    const meta = await this.getMeta();
    if (!meta || meta.closed) {
      jsonSend(ws, { type: "room_closed", reason: "closed" });
      return;
    }
    if (typeof msg.payload !== "string") {
      this.sendError(ws, "bad_scan", "payload required");
      return;
    }
    const size = assertPayloadSize(msg.payload);
    if (!size.ok) {
      this.sendError(
        ws,
        "payload_too_large",
        `Payload ${size.bytes} bytes exceeds ${2048}`,
      );
      return;
    }

    const hash = await sha256Hex(msg.payload);
    const dedupe =
      (await this.ctx.storage.get<DedupeState>(DEDUPE_KEY)) ?? null;
    const now = Date.now();
    if (
      !msg.force &&
      dedupe &&
      dedupe.hash === hash &&
      now - dedupe.at < DEDUPE_WINDOW_MS
    ) {
      jsonSend(ws, {
        type: "scan_dup",
        clientMsgId: msg.clientMsgId ?? "",
      });
      return;
    }

    const qr: LastPayload = {
      payload: msg.payload,
      from: att.clientId,
      msgId: msg.clientMsgId || crypto.randomUUID(),
      ts: now,
    };
    await this.ctx.storage.put(LAST_PAYLOAD_KEY, qr);
    await this.ctx.storage.put(DEDUPE_KEY, { hash, at: now } satisfies DedupeState);

    // Broadcast to everyone including sender (receivers need it; sender may ignore)
    this.broadcastAll({
      type: "qr",
      payload: qr.payload,
      from: qr.from,
      msgId: qr.msgId,
      ts: qr.ts,
    });

    console.log(
      JSON.stringify({
        evt: "scan_broadcast",
        bytes: size.ok ? new TextEncoder().encode(msg.payload).byteLength : 0,
        msgId: qr.msgId,
      }),
    );

    await this.touchActivity();
  }

  private async onRoleClaim(
    ws: WebSocket,
    msg: { type: "role_claim"; role: SessionRole },
  ): Promise<void> {
    const att = this.sessions.get(ws);
    if (!att?.clientId) {
      this.sendError(ws, "not_ready", "Send hello first");
      return;
    }
    const meta = await this.getMeta();
    if (!meta || meta.closed) {
      jsonSend(ws, { type: "room_closed", reason: "closed" });
      return;
    }
    if (msg.role === "sender") {
      if (meta.senderId && meta.senderId !== att.clientId) {
        jsonSend(ws, {
          type: "role_deny",
          role: "sender",
          reason: "sender_taken",
        });
        return;
      }
      meta.senderId = att.clientId;
      att.role = "sender";
      ws.serializeAttachment(att);
      this.sessions.set(ws, att);
      await this.ctx.storage.put(META_KEY, meta);
      jsonSend(ws, {
        type: "role_grant",
        role: "sender",
        clientId: att.clientId,
      });
      this.broadcastExcept(ws, {
        type: "peer_join",
        peer: { clientId: att.clientId, role: "sender", name: att.name },
      });
    } else {
      if (meta.senderId === att.clientId) meta.senderId = null;
      att.role = "receiver";
      ws.serializeAttachment(att);
      this.sessions.set(ws, att);
      await this.ctx.storage.put(META_KEY, meta);
      jsonSend(ws, {
        type: "role_grant",
        role: "receiver",
        clientId: att.clientId,
      });
    }
    await this.touchActivity();
  }

  private async closeRoom(reason: string): Promise<void> {
    const meta = await this.getMeta();
    if (meta) {
      meta.closed = true;
      meta.lastActivityAt = Date.now();
      await this.ctx.storage.put(META_KEY, meta);
    }
    await this.ctx.storage.delete(LAST_PAYLOAD_KEY);
    await this.ctx.storage.delete(DEDUPE_KEY);
    await this.ctx.storage.deleteAlarm();

    const closedMsg: ServerMessage = { type: "room_closed", reason };
    for (const ws of this.sessions.keys()) {
      try {
        jsonSend(ws, closedMsg);
        ws.close(1000, reason);
      } catch {
        /* ignore */
      }
    }
    this.sessions.clear();
    console.log(JSON.stringify({ evt: "room_closed", reason }));
  }

  private async ensureOpenMeta(code: string): Promise<RoomMeta | null> {
    let meta = await this.getMeta();
    if (!meta) {
      // Lazy init if WS arrives without prior POST (still set absolute TTL)
      const now = Date.now();
      meta = {
        code,
        createdAt: now,
        expiresAtAbsolute: now + ABSOLUTE_TTL_MS,
        closed: false,
        lastActivityAt: now,
        senderId: null,
        creatorId: null,
      };
      await this.ctx.storage.put(META_KEY, meta);
      await this.rescheduleAlarms(meta);
      return meta;
    }
    if (meta.closed || Date.now() >= meta.expiresAtAbsolute) {
      return null;
    }
    return meta;
  }

  private async getMeta(): Promise<RoomMeta | null> {
    return (await this.ctx.storage.get<RoomMeta>(META_KEY)) ?? null;
  }

  private async touchActivity(): Promise<void> {
    const meta = await this.getMeta();
    if (!meta || meta.closed) return;
    meta.lastActivityAt = Date.now();
    await this.ctx.storage.put(META_KEY, meta);
    await this.rescheduleAlarms(meta);
  }

  /** Schedule the sooner of idle-deadline and absolute expiry via setAlarm only. */
  private async rescheduleAlarms(meta: RoomMeta): Promise<void> {
    const idleAt = meta.lastActivityAt + IDLE_TTL_MS;
    const absoluteAt = meta.expiresAtAbsolute;
    const next = Math.min(idleAt, absoluteAt);
    if (next <= Date.now()) {
      await this.ctx.storage.setAlarm(Date.now() + 1000);
    } else {
      await this.ctx.storage.setAlarm(next);
    }
  }

  private listPeers(): PeerInfo[] {
    const peers: PeerInfo[] = [];
    for (const att of this.sessions.values()) {
      if (!att.clientId) continue;
      peers.push({
        clientId: att.clientId,
        role: att.role,
        name: att.name,
      });
    }
    return peers;
  }

  private broadcastExcept(except: WebSocket, msg: ServerMessage): void {
    const raw = JSON.stringify(msg);
    for (const ws of this.sessions.keys()) {
      if (ws === except) continue;
      try {
        ws.send(raw);
      } catch {
        /* ignore broken socket */
      }
    }
  }

  private broadcastAll(msg: ServerMessage): void {
    const raw = JSON.stringify(msg);
    for (const ws of this.sessions.keys()) {
      try {
        ws.send(raw);
      } catch {
        /* ignore */
      }
    }
  }

  private sendError(ws: WebSocket, code: string, message: string): void {
    jsonSend(ws, { type: "error", code, message });
  }
}

async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(buf)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
