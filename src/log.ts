/**
 * Whitelisted logger. Only the fields below are ever emitted, so payload
 * contents and full room codes cannot leak into logs by accident.
 */
export type LogFields = {
  event: string;
  /** Short, non-reversible room tag from `roomTag()` — never the full roomCode. */
  roomPrefix?: string;
  msgType?: string;
  bytes?: number;
  code?: string;
};

export function logEvent(fields: LogFields): void {
  const out: LogFields = { event: fields.event };
  if (fields.roomPrefix !== undefined) out.roomPrefix = fields.roomPrefix;
  if (fields.msgType !== undefined) out.msgType = fields.msgType.slice(0, 32);
  if (fields.bytes !== undefined) out.bytes = fields.bytes;
  if (fields.code !== undefined) out.code = fields.code;
  console.log(JSON.stringify(out));
}

const tagCache = new Map<string, string>();

/** `ABCD-1a2b3c4d`: first 4 chars of the code + 8 hex of sha256(code). */
export async function roomTag(code: string | undefined | null): Promise<string> {
  if (!code) return "----";
  const cached = tagCache.get(code);
  if (cached) return cached;
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(code),
  );
  const hex = [...new Uint8Array(digest)]
    .slice(0, 4)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const tag = `${code.slice(0, 4)}-${hex}`;
  if (tagCache.size > 1000) tagCache.clear();
  tagCache.set(code, tag);
  return tag;
}
