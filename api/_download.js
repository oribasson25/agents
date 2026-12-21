/**
 * A file to keep rather than to play: what a recording is sent as when it is
 * asked for with ?download=1 (api/phone/calls.js, api/analyzer.js). The name
 * comes from the screen (the AI Agent, the date, the conversation's ref), so
 * the marks a file name cannot hold are taken out before it is used (the
 * same ones agentforge.html's fileSafe takes out, so a transcript and a
 * recording of one conversation share a name).
 */

/** A file name made safe: no \\ / : * ? " < > |, control characters or hidden direction marks, no leading dot; `fallback` when nothing is left; always ending in .ext. */
export function downloadName(raw, fallback, ext) {
  const cleaned = String(raw == null ? '' : raw).normalize('NFC')
    .replace(/[\\/:*?"<>|\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+/, '')
    .slice(0, 120)
    .trim();
  const name = cleaned || fallback;
  const end = `.${ext}`;
  return name.toLowerCase().endsWith(end) ? name : `${name.replace(/\.+$/, '')}${end}`;
}

/** The Content-Disposition of a download named `name`: a plain-ASCII name for old clients, and the real one (RFC 5987). */
export function attachmentHeader(name) {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const exact = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${exact}`;
}
