/*
 * Contrast for pages the platform draws in a customer's colours (the chat
 * widget, the video-call page). WCAG 2.1 AA asks text to stand 4.5:1 against
 * its background. The customer picks the colours, so when theirs do not
 * read, the page keeps their colour and changes the words on it to white or
 * ink; when neither is enough, it darkens the colour just as far as white
 * words need. Colours come in as #rgb, #rgba, #rrggbb or #rrggbbaa (alpha is
 * ignored); anything else should have been replaced by a default already.
 */

function channels(hex) {
  let h = String(hex || '').replace('#', '');
  if (h.length <= 4) h = h.split('').map((c) => c + c).join('');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) || 0);
}

export function luminance(hex) {
  const c = channels(hex).map((v) => v / 255)
    .map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

export function contrast(a, b) {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

function darken(hex, t) {
  return '#' + channels(hex).map((v) => Math.round(v * (1 - t)).toString(16).padStart(2, '0')).join('');
}

const WHITE = '#ffffff';
const INK = '#0d0f14';

/* A background and the words on it: the customer's own pair when it reads, the nearest pair that does when not. */
export function readablePair(bg, fg, min = 4.5) {
  if (contrast(bg, fg) >= min) return { bg, fg };
  const best = contrast(bg, WHITE) >= contrast(bg, INK) ? WHITE : INK;
  if (contrast(bg, best) >= min) return { bg, fg: best };
  let t = 0;
  let out = bg;
  while (contrast(out, WHITE) < min && t < 1) { t += 0.04; out = darken(bg, t); }
  return { bg: out, fg: WHITE };
}
