const MAX_LENGTH = 160;

const URL_CREDENTIALS = /(\w+:\/\/)[^\s/@:]+:[^\s/@]*@/gi;
const SECRET_ASSIGNMENT = /\b(api[-_]?key|token|password|passwd|secret|authorization|bearer)\b\s*[:=]\s*\S+/gi;
const LONG_HEX = /\b[a-f0-9]{32,}\b/gi;
const LONG_B64 = /\b[A-Za-z0-9+/]{40,}={0,2}\b/g;

export function sanitizeError(err) {
  let msg = err instanceof Error ? err.message : String(err ?? '');
  msg = msg.replace(URL_CREDENTIALS, '$1[redacted]@');
  msg = msg.replace(SECRET_ASSIGNMENT, (m, key) => `${key}=[redacted]`);
  msg = msg.replace(LONG_HEX, '[redacted]');
  msg = msg.replace(LONG_B64, '[redacted]');
  msg = msg.replace(/\s+/g, ' ').trim();
  if (msg.length > MAX_LENGTH) msg = `${msg.slice(0, MAX_LENGTH - 1)}…`;
  return msg;
}
