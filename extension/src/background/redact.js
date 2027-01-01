/**
 * Redaction for everything that goes into the log store or the console.
 * The rules are deliberately blunt: a log line that is kept but useless is
 * better than a secret that leaks to the support team.
 */

const MAX_LENGTH = 1900;
export const REDACTED = '[redacted]';

// A key whose value is a secret or a person's detail, in JSON-ish text.
// Quotes may be escaped: a log line can hold JSON inside JSON.
const KEY_VALUE_RE =
  /(\\*"?\b(?:\w*(?:password|token|secret|cookie)|authorization|otp|email|phone|mobile|(?:user|first|last|full|friendly|display|account)?name)\b\\*"?\s*[:=]\s*)(\\+"(?:(?!\\+").)*\\+"|"(?:\\.|[^"\\])*"|'[^']*'|[^\s,}\]]+)/gi;

const JWT_RE = /ey[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// Indian mobile numbers, with or without +91/91/0, written together or in
// groups. Letters or digits on either side mean it is part of an id or a
// timestamp, which must survive.
const PHONE_RE =
  /(?<![0-9A-Za-z])(?:\+?91[\s-]?|0)?[6-9](?:\d{9}|\d{4}[\s-]\d{5}|\d{2}[\s-]\d{3}[\s-]\d{4}|\d{3}[\s-]\d{3}[\s-]\d{3})(?![0-9A-Za-z])/g;
// 32+ characters of hex or base64 that look like a key (letters + digits), so
// a 24-character Mongo id and ordinary long words survive.
const HEX_RE = /\b[0-9a-fA-F]{32,}\b/g;
const BASE64_RE =
  /(?=[A-Za-z0-9+/_-]*\d)(?=[A-Za-z0-9+/_-]*[A-Za-z])[A-Za-z0-9+/_-]{32,}={0,2}/g;

export function redactText(value) {
  if (typeof value !== 'string') return '';
  let out = value;
  // Tokens first: a key rule would otherwise eat the word "Bearer" and leave
  // the token itself standing.
  out = out.replace(JWT_RE, REDACTED);
  out = out.replace(BEARER_RE, `Bearer ${REDACTED}`);
  out = out.replace(KEY_VALUE_RE, (_m, prefix) => `${prefix}"${REDACTED}"`);
  out = out.replace(EMAIL_RE, REDACTED);
  out = out.replace(PHONE_RE, REDACTED);
  out = out.replace(HEX_RE, REDACTED);
  out = out.replace(BASE64_RE, REDACTED);
  if (out.length > MAX_LENGTH) out = `${out.slice(0, MAX_LENGTH)}…`;
  return out;
}
