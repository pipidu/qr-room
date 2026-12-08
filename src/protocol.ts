import type { LastPayload, PeerInfo, SessionRole } from "./types";
import { MAX_PAYLOAD_BYTES } from "./types";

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

export type ClientMessage = ClientHello | ClientScan | ClientRoleClaim | { type: string; [k: string]: unknown };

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

export function utf8ByteLength(s: string): number {
  return new TextEncoder().encode(s).byteLength;
}

export function assertPayloadSize(payload: string): { ok: true } | { ok: false; bytes: number } {
  const bytes = utf8ByteLength(payload);
  if (bytes > MAX_PAYLOAD_BYTES) return { ok: false, bytes };
  return { ok: true };
}

export function parseClientMessage(raw: string): ClientMessage | null {
  try {
    const data = JSON.parse(raw) as ClientMessage;
    if (!data || typeof data !== "object" || typeof data.type !== "string") return null;
    return data;
  } catch {
    return null;
  }
}

export function jsonSend(ws: WebSocket, msg: ServerMessage): void {
  ws.send(JSON.stringify(msg));
}
