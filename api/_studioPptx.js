/**
 * A Studio presentation as a PowerPoint file (.pptx): its slides as real,
 * editable text, native charts, its pictures, the brand's logo, colours and
 * fonts, and the speaker notes. Hebrew slides are right to left.
 */
import PptxGenJS from 'pptxgenjs';
import { assetBytes } from './_studioStore.js';

const hex = (c, fallback = '000000') => String(c || '').replace('#', '').toUpperCase().match(/^[0-9A-F]{6}$/) ? String(c).replace('#', '').toUpperCase() : fallback;
const he = (t) => /[֐-׿]/.test(String(t || ''));

export async function deckToPptx({ creation, orgId }) {
  const doc = creation.doc || {};
  const theme = doc.theme || {};
  const colors = theme.colors || {};
  const fonts = theme.fonts || {};
  const slides = doc.slides || [];
  const rtl = (doc.language === 'he') || slides.some((s) => he(s.title));
  const headFont = rtl ? (fonts.hebrew || 'Heebo') : (fonts.heading || 'Arial');
  const bodyFont = rtl ? (fonts.hebrew || 'Heebo') : (fonts.body || fonts.heading || 'Arial');
  const ink = hex(colors.ink, '0F172A');
  const page = hex(colors.page, 'FFFFFF');
  const primary = hex(colors.primary, '2F6FEB');
  const quiet = hex(colors.quiet, '64748B');
  const card = hex(colors.card, 'F1F5F9');

  const pics = new Map();
  const dataUrl = async (id) => {
    if (!id) return null;
    if (pics.has(id)) return pics.get(id);
    const got = await assetBytes(id, orgId).catch(() => null);
    const url = got ? `data:${got.row.mime || 'image/png'};base64,${got.bytes.toString('base64')}` : null;
    pics.set(id, url);
    return url;
  };
  const logo = await dataUrl(theme.logoId);

  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.title = creation.title || 'Presentation';
  pptx.company = theme.name || '';
  if (rtl) pptx.rtlMode = true;
  const W = 13.333;
  const H = 7.5;
  const M = 0.7;
  const align = rtl ? 'right' : 'left';
  const t = (opts) => ({ fontFace: bodyFont, color: ink, align, rtlMode: rtl, lang: rtl ? 'he-IL' : 'en-US', valign: 'top', margin: 0, ...opts });

  for (const s of slides) {
    const slide = pptx.addSlide();
    const dark = s.layout === 'title' || s.layout === 'closing';
    slide.background = { color: dark ? ink : page };
    const fg = dark ? page : ink;
    if (logo && !s.hideLogo) slide.addImage({ data: logo, x: rtl ? M : W - M - 1.4, y: 0.35, w: 1.4, h: 0.5, sizing: { type: 'contain', w: 1.4, h: 0.5 } });
    if (dark) {
      slide.addShape(pptx.ShapeType.rect, { x: rtl ? W - M - 1.2 : M, y: 2.35, w: 1.2, h: 0.09, fill: { color: primary }, line: { color: primary } });
      slide.addText(s.title || '', t({ x: M, y: 2.6, w: W - 2 * M, h: 1.7, fontFace: headFont, fontSize: 44, bold: true, color: fg }));
      if (s.subtitle) slide.addText(s.subtitle, t({ x: M, y: 4.35, w: W - 2 * M, h: 1, fontSize: 20, color: hex(colors.card, 'CBD5E1') }));
    } else {
      slide.addText(s.title || '', t({ x: M, y: 0.95, w: W - 2 * M, h: 1.1, fontFace: headFont, fontSize: 30, bold: true, color: fg }));
      const top = 2.25;
      const bottom = H - 0.6;
      const pic = s.image && s.image.assetId ? await dataUrl(s.image.assetId) : null;
      const half = (W - 2 * M - 0.5) / 2;
      const textX = pic && rtl ? M + half + 0.5 : M;
      const textW = pic ? half : W - 2 * M;
      if (pic) slide.addImage({ data: pic, x: rtl ? M : M + half + 0.5, y: top, w: half, h: bottom - top, sizing: { type: 'cover', w: half, h: bottom - top }, rounding: false });
      if (s.layout === 'stats' && (s.stats || []).length) {
        const n = s.stats.length;
        const gap = 0.3;
        const w = (textW - gap * (n - 1)) / n;
        s.stats.forEach((x, i) => {
          const xi = rtl ? textX + textW - (i + 1) * w - i * gap : textX + i * (w + gap);
          slide.addShape(pptx.ShapeType.roundRect, { x: xi, y: top, w, h: 2.6, fill: { color: card }, line: { color: card }, rectRadius: 0.12 });
          slide.addText(String(x.value || ''), t({ x: xi + 0.25, y: top + 0.35, w: w - 0.5, h: 1.1, fontFace: headFont, fontSize: 40, bold: true, color: primary }));
          slide.addText(String(x.label || ''), t({ x: xi + 0.25, y: top + 1.5, w: w - 0.5, h: 0.5, fontSize: 15, color: ink }));
          if (x.note) slide.addText(String(x.note), t({ x: xi + 0.25, y: top + 1.95, w: w - 0.5, h: 0.5, fontSize: 12, color: quiet }));
        });
        if ((s.bullets || []).length) slide.addText(s.bullets.map((b) => ({ text: b, options: { bullet: { indent: 18 }, breakLine: true } })), t({ x: textX, y: top + 3, w: textW, h: bottom - top - 3, fontSize: 16 }));
      } else if (s.layout === 'chart' && s.chart && (s.chart.values || []).length) {
        const type = s.chart.type === 'line' ? pptx.ChartType.line : pptx.ChartType.bar;
        slide.addChart(type, [{ name: s.chart.caption || s.title || '', labels: s.chart.labels || [], values: s.chart.values }], {
          x: textX, y: top, w: textW, h: bottom - top - 0.4, chartColors: [primary], showLegend: false, catAxisLabelColor: quiet, valAxisLabelColor: quiet,
          catAxisLabelFontFace: bodyFont, valAxisLabelFontFace: bodyFont, valGridLine: { color: 'E2E8F0', size: 0.5 }, barGapWidthPct: 60, lineSize: 3,
        });
        if (s.chart.caption) slide.addText(s.chart.caption + (s.chart.source === 'interactions' ? (rtl ? ' · מתוך Interactions' : ' · from Interactions') : ''), t({ x: textX, y: bottom - 0.35, w: textW, h: 0.35, fontSize: 11, color: quiet }));
      } else if (s.layout === 'quote' && s.quote) {
        slide.addText(`“${s.quote.text}”`, t({ x: textX, y: top, w: textW, h: 2.6, fontFace: headFont, fontSize: 28, italic: true }));
        if (s.quote.who) slide.addText(`— ${s.quote.who}`, t({ x: textX, y: top + 2.7, w: textW, h: 0.5, fontSize: 16, color: quiet }));
      } else if (s.layout === 'two' && (s.columns || []).length) {
        const cw = (textW - 0.5) / 2;
        s.columns.slice(0, 2).forEach((c, i) => {
          const cx = rtl ? textX + textW - (i + 1) * cw - i * 0.5 : textX + i * (cw + 0.5);
          slide.addText(c.title || '', t({ x: cx, y: top, w: cw, h: 0.5, fontFace: headFont, fontSize: 18, bold: true, color: primary }));
          slide.addText((c.bullets || []).map((b) => ({ text: b, options: { bullet: { indent: 18 }, breakLine: true } })), t({ x: cx, y: top + 0.65, w: cw, h: bottom - top - 0.7, fontSize: 16, paraSpaceAfter: 6 }));
        });
      } else if ((s.bullets || []).length) {
        slide.addText(s.bullets.map((b) => ({ text: b, options: { bullet: { indent: 20 }, breakLine: true } })), t({ x: textX, y: top, w: textW, h: bottom - top, fontSize: 20, paraSpaceAfter: 10 }));
      } else if (s.subtitle) {
        slide.addText(s.subtitle, t({ x: textX, y: top, w: textW, h: 1.5, fontSize: 22, color: quiet }));
      }
    }
    /* Text boxes and pictures placed by hand: fractions of the slide, sizes in points (the slide is 960 wide). */
    for (const x of Array.isArray(s.extras) ? s.extras.slice(0, 20) : []) {
      if (!x || x.hidden) continue;
      const ex = Math.max(-0.5, Math.min(1, Number(x.x) || 0)) * W;
      const ey = Math.max(-0.5, Math.min(1, Number(x.y) || 0)) * H;
      const ew = Math.max(0.02, Math.min(1.5, Number(x.w) || 0.3)) * W;
      if (x.type === 'image') {
        const pic = await dataUrl(x.assetId);
        if (!pic) continue;
        const ar = Number(x.ar) > 0 ? Number(x.ar) : 1;
        slide.addImage({ data: pic, x: ex, y: ey, w: ew, h: ew / ar, transparency: x.opacity != null && x.opacity < 1 ? Math.round((1 - x.opacity) * 100) : undefined });
      } else if (x.text) {
        const size = Math.max(8, Math.min(140, Number(x.size) || 24));
        const perLine = Math.max(1, Math.floor((ew * 72) / (size * 0.55)));
        const lines = String(x.text).split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / perLine)), 0);
        const xr = he(x.text);
        slide.addText(String(x.text), t({
          x: ex, y: ey, w: ew, h: Math.min(H, (lines * size * 1.25) / 72 + 0.1), fontSize: size, bold: (Number(x.weight) || 700) >= 650,
          fontFace: xr ? (fonts.hebrew || 'Heebo') : (x.role === 'body' ? bodyFont : headFont),
          color: hex(x.color, dark ? page : ink), align: x.align || (xr ? 'right' : 'left'), rtlMode: xr, lang: xr ? 'he-IL' : 'en-US',
          fill: x.bg ? { color: hex(x.bg, 'FFFFFF') } : undefined,
        }));
      }
    }
    if (s.notes) slide.addNotes(s.notes);
  }
  return pptx.write({ outputType: 'nodebuffer' });
}
