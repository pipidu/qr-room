/** Crockford Base32 alphabet (no I, L, O, U). */
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export const ROOM_CODE_LEN = 10;

const CODE_RE = /^[0-9A-HJKMNP-TV-Z]{10}$/;

/** Generate a 10-char Crockford Base32 room code via crypto.getRandomValues. */
export function generateRoomCode(): string {
  const bytes = new Uint8Array(ROOM_CODE_LEN);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < ROOM_CODE_LEN; i++) {
    out += CROCKFORD[bytes[i]! % 32];
  }
  return out;
}

/** Normalize user input (uppercase, strip separators) then validate charset+length. */
export function normalizeRoomCode(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[ILOU*\-\s]/g, (ch) => {
      if (ch === "I" || ch === "L") return "1";
      if (ch === "O") return "0";
      return "";
    });
}

export function isValidRoomCode(code: string): boolean {
  return CODE_RE.test(code);
}
