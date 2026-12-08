import type { LastPayload, PeerInfo, SessionRole } from "./types";
import { MAX_ID_LEN, MAX_NAME_LEN, MAX_PAYLOAD_BYTES } from "./types";

export type ClientHello = {
  type: "hello";
  clientId: string;
  role: SessionRole;
  name?: string;
};

export type ClientScan = {
  type: "scan";
  payload: string;
  clientMsgId: string;
  scannedAt?: number;
  force?: boolean;
};

export type ClientRoleClaim = {
  type: "role_claim";
  role: SessionRole;
};

export type ClientMessage = ClientHello | ClientScan | ClientRoleClaim;

export type ServerWelcome = {
  type: "welcome";
  roomCode: string;
  role: SessionRole;
  peers: PeerInfo[];
  lastPayload?: LastPayload | null;
};

export type ServerPeerJoin = { type: "peer_join"; peer: PeerInfo };
export type ServerPeerLeave = { type: "peer_leave"; clientId: string };
export type ServerRoleGrant = { type: "role_grant"; role: SessionRole; clientId: string };
export type ServerRoleDeny = { type: "role_deny"; role: SessionRole; reason: string };
export type ServerQr = {
  type: "qr";
  payload: string;
  from: string;
  msgId: string;
  ts: number;
};
export type ServerScanDup = { type: "scan_dup"; clientMsgId: string };
export type ServerError = { type: "error"; code: string; message: string };
export type ServerRoomClosed = { type: "room_closed"; reason: string };

export type ServerMessage =
  | ServerWelcome
  | ServerPeerJoin
  | ServerPeerLeave
  | ServerRoleGrant
  | ServerRoleDeny
  | ServerQr
  | ServerScanDup
  | ServerError
  | ServerRoomClosed;

const utf8 = new TextEncoder();

export function utf8ByteLength(s: string): number {
  return utf8.encode(s).byteLength;
}

/** Raw frame size in UTF-8 bytes (text) or bytes (binary). */
export function frameByteLength(frame: string | ArrayBuffer): number {
  return typeof frame === "string" ? utf8ByteLength(frame) : frame.byteLength;
}

export function assertPayloadSize(payload: string): { ok: true; bytes: number } | { ok: false; bytes: number } {
  const bytes = utf8ByteLength(payload);
  if (bytes > MAX_PAYLOAD_BYTES) return { ok: false, bytes };
  return { ok: true, bytes };
}

export type ParseResult =
  | { ok: true; msg: ClientMessage }
  | { ok: false; message: string };

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isRole(v: unknown): v is SessionRole {
  return v === "sender" || v === "receiver";
}

/** Non-empty string within max length, no control characters. */
function isId(v: unknown): v is string {
  return (
    typeof v === "string" &&
    v.length >= 1 &&
    v.length <= MAX_ID_LEN &&
    !/[\u0000-\u001f\u007f]/.test(v)
  );
}

function bad(message: string): ParseResult {
  return { ok: false, message };
}

/**
 * Strict validation of a client → server JSON text frame.
 * Returns `bad_message`-worthy errors without echoing client-supplied values.
 */
export function parseClientMessage(raw: string): ParseResult {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return bad("Invalid JSON");
  }
  if (!isPlainObject(data) || typeof data.type !== "string") {
    return bad("Message must be a JSON object with a string type");
  }

  switch (data.type) {
    case "hello": {
      if (!isId(data.clientId)) {
        return bad(`hello.clientId must be a non-empty string ≤${MAX_ID_LEN} chars`);
      }
      if (!isRole(data.role)) {
        return bad("hello.role must be sender or receiver");
      }
      let name: string | undefined;
      if (data.name !== undefined) {
        if (typeof data.name !== "string") return bad("hello.name must be a string");
        name = data.name.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, MAX_NAME_LEN);
      }
      return { ok: true, msg: { type: "hello", clientId: data.clientId, role: data.role, name } };
    }
    case "scan": {
      if (typeof data.payload !== "string") return bad("scan.payload must be a string");
      if (!isId(data.clientMsgId)) {
        return bad(`scan.clientMsgId must be a non-empty string ≤${MAX_ID_LEN} chars`);
      }
      let scannedAt: number | undefined;
      if (data.scannedAt !== undefined) {
        if (typeof data.scannedAt !== "number" || !Number.isFinite(data.scannedAt)) {
          return bad("scan.scannedAt must be a finite number");
        }
        scannedAt = data.scannedAt;
      }
      let force: boolean | undefined;
      if (data.force !== undefined) {
        if (typeof data.force !== "boolean") return bad("scan.force must be a boolean");
        force = data.force;
      }
      return {
        ok: true,
        msg: { type: "scan", payload: data.payload, clientMsgId: data.clientMsgId, scannedAt, force },
      };
    }
    case "role_claim": {
      if (!isRole(data.role)) return bad("role_claim.role must be sender or receiver");
      return { ok: true, msg: { type: "role_claim", role: data.role } };
    }
    default:
      return bad("Unknown message type");
  }
}

export function jsonSend(ws: WebSocket, msg: ServerMessage): void {
  ws.send(JSON.stringify(msg));
}

export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", utf8.encode(text));
  return [...new Uint8Array(buf)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
