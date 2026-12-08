/** Room metadata persisted in DO storage. */
export type RoomMeta = {
  code: string;
  createdAt: number;
  expiresAtAbsolute: number;
  closed: boolean;
  lastActivityAt: number;
  /** clientId of the active sender, if any */
  senderId: string | null;
  /** creator clientId once known from first hello with role sender */
  creatorId: string | null;
};

export type SessionRole = "sender" | "receiver";

export type SessionAttachment = {
  clientId: string;
  role: SessionRole;
  name?: string;
};

export type PeerInfo = {
  clientId: string;
  role: SessionRole;
  name?: string;
};

export type LastPayload = {
  payload: string;
  from: string;
  msgId: string;
  ts: number;
};

/** Absolute room lifetime from create. */
export const ABSOLUTE_TTL_MS = 2 * 60 * 60 * 1000; // 2h
/** Idle without business activity. */
export const IDLE_TTL_MS = 30 * 60 * 1000; // 30m
/** Soft max WebSocket connections per room. */
export const MAX_CONNECTIONS = 32;
/** Max UTF-8 payload bytes for scan/qr. */
export const MAX_PAYLOAD_BYTES = 2048;
// Dedupe (C7 #7): a scan equal to the room's latest broadcast is not re-broadcast (no time
// window); only a content change or scan{force:true} broadcasts again.
/** Reject raw WS text frames larger than this (UTF-8 bytes) before parsing. */
export const MAX_FRAME_BYTES = 8 * 1024;
/** Max length (UTF-16 code units) of clientId / clientMsgId. */
export const MAX_ID_LEN = 128;
/** Max length of optional display name. */
export const MAX_NAME_LEN = 64;
/** Per-room business messages (scan + role_claim) allowed per second. */
export const ROOM_RATE_LIMIT = 5;
export const ROOM_RATE_WINDOW_MS = 1000;
/** Per-IP join / WS-upgrade attempts allowed per minute (Worker isolate memory). */
export const IP_RATE_LIMIT = 30;
export const IP_RATE_WINDOW_MS = 60 * 1000;
