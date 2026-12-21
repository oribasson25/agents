/* The mark as a standalone SVG string, for the places that build HTML rather
   than JSX: the embed snippet and the widget the server renders. The browser
   has its own copy of this in agentforge.html, as JSX. */

/** The eight colours an AI Chatbot can wear, and how an older avatar maps in. */
export const MARK_COLORS = [
  '#EF9F27', '#0d9488', '#6d5ce0', '#2563eb',
  '#16a34a', '#dc2626', '#db2777', '#475569',
];

/**
 * Anything that is not a hex colour comes from before the mark replaced emoji
 * and uploaded pictures; it is turned into a colour by its own text, so it
 * stays the same colour every time rather than changing on each render.
 */
export function markColor(value) {
  const v = String(value || '').trim();
  if (/^#[0-9a-f]{6}$/i.test(v)) return v;
  if (!v) return MARK_COLORS[0];
  let h = 0;
  for (let i = 0; i < v.length; i++) h = (h * 31 + v.charCodeAt(i)) >>> 0;
  return MARK_COLORS[h % MARK_COLORS.length];
}

/* The mascot, a round spider on a headset: an AI Chatbot's avatar in the
   chatbot's colour, and in amber the platform's own logo (the OAuth consent
   page). The browser draws the same shape (mascotMarkPaths and markSvgString
   in agentforge.html). `ink` is the headset's colour; 'currentColor' lets a
   page that has a dark mode keep it visible. */
const AVATAR_LEGS = [
  'M50,56 C40,40 28,38 20,48', 'M48,64 C36,54 22,56 15,66', 'M48,72 C36,70 24,76 19,86', 'M51,80 C44,86 36,94 33,102',
  'M70,56 C80,40 92,38 100,48', 'M72,64 C84,54 98,56 105,66', 'M72,72 C84,70 96,76 101,86', 'M69,80 C76,86 84,94 87,102',
];
const AVATAR_FEET = [[20, 48], [15, 66], [19, 86], [33, 102], [100, 48], [105, 66], [101, 86], [87, 102]];

export function avatarSvg(color, size = 30, ink = '#2B1A06') {
  const c = /^#[0-9a-f]{6}$/i.test(String(color || '').trim()) ? String(color).trim() : '#EF9F27';
  size = Math.max(8, Math.min(512, Number(size) || 30));
  const face = '#2B1A06';
  ink = ink === 'currentColor' ? ink : /^#[0-9a-f]{6}$/i.test(String(ink)) ? ink : face;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="8 18 104 104" width="${size}" height="${size}">`
    + AVATAR_LEGS.map(d => `<path d="${d}" fill="none" stroke="${c}" stroke-width="6" stroke-linecap="round"/>`).join('')
    + AVATAR_FEET.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="4.4" fill="${c}"/>`).join('')
    + `<circle cx="60" cy="66" r="25" fill="${c}"/>`
    + `<ellipse cx="51" cy="60" rx="7.5" ry="9" fill="#fff"/><ellipse cx="69" cy="60" rx="7.5" ry="9" fill="#fff"/>`
    + `<circle cx="47.8" cy="58.5" r="4.2" fill="${face}"/><circle cx="72.2" cy="58.5" r="4.2" fill="${face}"/>`
    + `<path d="M52,71 Q60,82 68,71 Z" fill="${face}"/><ellipse cx="60" cy="75.4" rx="3.6" ry="2" fill="#D85A30"/>`
    + `<path d="M32,64 A28,28 0 0 1 88,64" fill="none" stroke="${ink}" stroke-width="4.5" stroke-linecap="round"/>`
    + `<rect x="27" y="56" width="10" height="17" rx="4" fill="${ink}"/><rect x="83" y="56" width="10" height="17" rx="4" fill="${ink}"/>`
    + `<path d="M32,72 Q34,86 46,84" fill="none" stroke="${ink}" stroke-width="3" stroke-linecap="round"/>`
    + `<circle cx="48.5" cy="83.5" r="3.6" fill="${ink}"/>`
    + `</svg>`;
}
