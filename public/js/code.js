// Room code helpers: 10-char Crockford Base32, displayed 4-4-2.
export const CODE_RE = /^[0-9A-HJKMNP-TV-Z]{10}$/;

/** Accept a raw code or a full invite link (…/r/CODE…). Tolerates O→0, I/L→1, spaces, hyphens. */
export function normalizeCode(raw) {
  const s = String(raw || "").trim();
  // Invite link, case-insensitive (/r/ or /R/; copied links may be upper-cased by some apps).
  const m = s.match(/\/r\/([0-9A-Za-z\s\-]+)(?:[/?#]|$)/i);
  let code = m ? m[1] : s;
  if (!m) {
    // Pasted share text like「房间码 6JNQ4QZ533」: pick a standalone 10-char code token.
    const t = s.match(/(?:^|[^0-9A-Za-z])([0-9A-HJKMNP-TV-Z]{4}[\s\-]?[0-9A-HJKMNP-TV-Z]{4}[\s\-]?[0-9A-HJKMNP-TV-Z]{2})(?![0-9A-Za-z])/i);
    if (t && /[^0-9A-Za-z\s\-]/.test(s)) code = t[1];
  }
  return code
    .toUpperCase()
    .replace(/[IL]/g, "1")
    .replace(/O/g, "0")
    .replace(/[\s\-*]/g, "");
}

export function isValidCode(code) {
  return CODE_RE.test(code);
}

export function groupCode(code) {
  const c = String(code || "");
  return [c.slice(0, 4), c.slice(4, 8), c.slice(8, 10)].filter(Boolean).join(" ");
}
