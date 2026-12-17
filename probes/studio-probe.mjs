/**
 * 8Legs Studio: renders every screen of it, draws every kind of video scene
 * into a stand-in canvas, and checks the parts of the server that need no
 * model: skill zips and SKILL.md, prices, file sniffing, brand kits, the
 * PowerPoint, and the MCP tools.
 *
 *   node --import ./probes/stub-db.mjs probes/studio-probe.mjs
 */
import fs from 'fs';
import vm from 'vm';
import zlib from 'zlib';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const babel = require('@babel/standalone');
const React = require('react');
const ReactDOMServer = require('react-dom/server');

let failed = 0;
let passed = 0;
const check = (label, ok, extra = '') => {
  if (ok) { passed++; console.log(`✓ ${label}`); }
  else { failed++; console.log(`✗ ${label}${extra ? ` — ${extra}` : ''}`); }
};

globalThis.__db = async () => [];

/* ─────────────────── the screens ─────────────────── */

const src = fs.readFileSync(new URL('../agentforge.html', import.meta.url).pathname, 'utf8');
const body = src.match(/<script type="text\/babel"[^>]*>([\s\S]*?)<\/script>/)[1];
const exposed = ['StudioSlide', 'StudioThumb', 'StudioHomeCard', 'StudioView', 'StudioCreate', 'StudioReview', 'StudioMaking', 'StudioImageEditor', 'StudioDeckEditor',
  'StudioVideoEditor', 'StudioTimeline', 'StudioKits', 'StudioKitEditor', 'StudioKitStart', 'StudioSkills', 'StudioSkillEditor', 'StudioImport', 'StudioDescribeSkill',
  'StudioCreations', 'StudioModelPanel', 'StudioAboutPicker', 'drawVideoFrame', 'themeFromKit', 'contrastRatio', 'hasHebrew', 'vCount', 'sceneStarts', 'highlightAdded', 'HomeChatView', 'StudioIcons',
  'SlideExtra', 'StudioMicButton', 'StudioSlider', 'applyAdjust', 'adjustFilter'];
const code = babel.transform(
  body + `\n;globalThis.__probe = { ${exposed.map(n => `${n}: typeof ${n} !== 'undefined' ? ${n} : null`).join(', ')} };`,
  { presets: ['react'] }).code;
const store = () => ({ getItem: () => null, setItem() {}, removeItem() {} });
const sandbox = {
  React, ReactDOM: { createRoot: () => ({ render() {} }) }, console,
  window: { location: { origin: 'https://www.8legs.world', hash: '', pathname: '/app', search: '' },
            matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
            addEventListener() {}, removeEventListener() {}, dispatchEvent() {} },
  document: { getElementById: () => ({}), documentElement: { setAttribute() {}, style: {} }, head: { appendChild() {} },
              addEventListener() {}, removeEventListener() {}, createElement: () => ({ style: {}, getContext: () => null }) },
  localStorage: store(), sessionStorage: store(), history: { replaceState() {} },
  navigator: { clipboard: { writeText: () => Promise.resolve() } },
  fetch: () => Promise.resolve({ ok: true, status: 200, json: async () => ({}) }),
  setTimeout, clearTimeout, setInterval, clearInterval, crypto: globalThis.crypto, Date, Math, JSON,
  URLSearchParams, URL, TextEncoder, TextDecoder, Intl, performance,
};
sandbox.globalThis = sandbox;
sandbox.window.localStorage = sandbox.localStorage;
sandbox.window.sessionStorage = sandbox.sessionStorage;
vm.createContext(sandbox);
vm.runInContext(code, sandbox, { filename: 'agentforge.html' });
const P = sandbox.__probe;
for (const n of exposed) check(`${n} is defined`, !!P[n]);

const h = React.createElement;
const render = (label, el) => {
  try {
    const html = ReactDOMServer.renderToString(el);
    check(`${label} renders (${html.length} chars)`, html.length > 0);
    const emoji = html.match(/\p{Extended_Pictographic}/u);
    if (emoji) check(`${label} has no emoji`, false, emoji[0]);
    return html;
  } catch (e) { check(`${label} renders`, false, e.stack.split('\n').slice(0, 3).join(' | ')); return ''; }
};

const theme = { name: 'Shen Tova', kitId: 'bk1', colors: { primary: '#0EA5E9', ink: '#0B1220', page: '#FFFFFF', card: '#F1F5F9', quiet: '#64748B', accent: '#F59E0B', live: '#16A34A' }, fonts: { heading: 'Rubik', body: 'Rubik', hebrew: 'Heebo', mono: 'JetBrains Mono' }, logoId: 'as_logo', logoDarkId: null, look: '' };
const assets = { as_logo: { id: 'as_logo', url: '/api/studio?file=as_logo', width: 400, height: 120 }, as_pic: { id: 'as_pic', url: '/api/studio?file=as_pic', width: 1024, height: 1024 }, as_v: { id: 'as_v', url: '/api/studio?file=as_v', seconds: 4.2 } };
const slides = [
  { id: 's1', layout: 'title', title: 'דוח חודשי — נובמבר', subtitle: 'מה הסוכנים עשו החודש', bullets: [], notes: 'פתיחה' },
  { id: 's2', layout: 'bullets', title: 'What happened', bullets: ['1,284 conversations', 'Answers in 3 seconds', 'Fewer calls to the desk'], notes: '', image: { prompt: 'a calm clinic desk', assetId: 'as_pic' } },
  { id: 's3', layout: 'stats', title: 'The numbers', stats: [{ value: '1,284', label: 'conversations', note: '30 days' }, { value: '+18%', label: 'on October', note: '' }, { value: '6.2', label: 'messages each', note: '' }], bullets: [] },
  { id: 's4', layout: 'chart', title: 'By week', chart: { type: 'bar', labels: ['W1', 'W2', 'W3', 'W4'], values: [210, 280, 330, 464], caption: 'Conversations a week', source: 'interactions' }, bullets: [] },
  { id: 's5', layout: 'chart', title: 'Trend', chart: { type: 'line', labels: ['A', 'B', 'C'], values: [1, 3, 2], caption: '', source: '' }, bullets: [] },
  { id: 's6', layout: 'quote', title: 'In their words', quote: { text: 'It answered before I finished typing.', who: 'A patient' }, bullets: [] },
  { id: 's7', layout: 'two', title: 'Before and after', columns: [{ title: 'Before', bullets: ['Calls on hold', 'Missed bookings'] }, { title: 'After', bullets: ['Instant answers'] }], bullets: [] },
  { id: 's8', layout: 'image', title: 'The desk', bullets: [], image: { prompt: 'x', assetId: 'as_pic' } },
  { id: 's9', layout: 'closing', title: 'תודה', subtitle: 'שן טובה', bullets: [] },
];
for (const s of slides) render(`StudioSlide ${s.layout} (${s.id})`, h(P.StudioSlide, { slide: s, theme, assets, width: 480 }));
const editSlide = render('StudioSlide (editable)', h(P.StudioSlide, { slide: slides[1], theme, assets, width: 960, editable: true, onChange() {} }));
check('an editable slide can be typed into', editSlide.includes('contenteditable'));
check('a slide in Hebrew is right to left', render('StudioSlide (Hebrew)', h(P.StudioSlide, { slide: slides[0], theme, assets })).includes('dir="rtl"'));
render('StudioSlide (no theme)', h(P.StudioSlide, { slide: slides[2] }));
const extrasSlide = { ...slides[1], hideLogo: true, extras: [{ id: 'e1', type: 'text', text: 'Book now', x: 0.1, y: 0.7, w: 0.4, size: 36, color: '#0EA5E9', bg: '#FFFFFF', weight: 800 }, { id: 'e2', type: 'image', assetId: 'as_pic', x: 0.6, y: 0.1, w: 0.3, ar: 1, opacity: 0.8, round: true }, { id: 'e3', type: 'text', text: 'hidden', hidden: true, x: 0, y: 0, w: 0.2 }] };
const ex = render('StudioSlide (text box and picture placed by hand)', h(P.StudioSlide, { slide: extrasSlide, theme, assets, width: 960 }));
check('a text box and a picture are placed where they were put', ex.includes('Book now') && ex.includes('left:576px') && !ex.includes('hidden<'));
check('a slide can leave the logo out', !ex.includes('file=as_logo'));
const exEd = render('StudioSlide (editable, a box chosen)', h(P.StudioSlide, { slide: extrasSlide, theme, assets, width: 960, editable: true, onChange() {}, selExtra: 'e1', onSelectExtra() {} }));
check('a chosen box shows its resize corner', exEd.includes('nwse-resize'));
render('StudioSlide (two columns, editable)', h(P.StudioSlide, { slide: slides[6], theme, assets, width: 960, editable: true, onChange() {} }));
render('StudioMicButton', h(P.StudioMicButton, { onDone() {}, onError() {} }));
render('StudioSlider', h(P.StudioSlider, { label: 'Size', min: 0, max: 1, step: 0.1, value: 0.5, onChange() {}, format: v => `${v}` }));
check('a picture adjusted is drawn with its filter', P.adjustFilter({ brightness: 1.2 }).includes('brightness(1.2)') && P.adjustFilter(null) === 'none' && P.adjustFilter({ brightness: 1, contrast: 1, saturation: 1 }) === 'none');
check('adjusting pixels: brighter is brighter, no colour is grey', (() => {
  const px = new Uint8ClampedArray([100, 150, 200, 255]);
  const g = { getImageData: () => ({ data: px }), putImageData() {} };
  P.applyAdjust(g, 1, 1, { brightness: 1.2 });
  const bright = px[0] === 120 && px[1] === 180 && px[2] === 240;
  const px2 = new Uint8ClampedArray([200, 50, 50, 255]);
  P.applyAdjust({ getImageData: () => ({ data: px2 }), putImageData() {} }, 1, 1, { saturation: 0 });
  return bright && Math.abs(px2[0] - px2[1]) <= 1 && Math.abs(px2[1] - px2[2]) <= 1;
})());

const creations = [
  { id: 'cr1', kind: 'presentation', title: 'November report', status: 'ready', costUsd: 0.31, updatedAt: new Date().toISOString(), preview: { aspect: '16:9', slide: slides[0], theme, imageUrl: null, logoUrl: '/x' } },
  { id: 'cr2', kind: 'image', title: 'Launch post', status: 'ready', costUsd: 0.12, updatedAt: new Date().toISOString(), preview: { aspect: '1:1', url: '/api/studio?file=as_pic', layers: [] } },
  { id: 'cr3', kind: 'video', title: 'Maya demo', status: 'making', costUsd: 1.9, updatedAt: new Date().toISOString(), preview: { aspect: '9:16', scene: { kind: 'title', text: 'Meet Maya' }, theme, clipUrl: null, imageUrl: null, seconds: 30 } },
  { id: 'cr4', kind: 'video', title: 'Planned one', status: 'planned', costUsd: 0, updatedAt: new Date().toISOString(), preview: { aspect: '9:16', scene: null, theme: null } },
];
for (const c of creations) render(`StudioThumb ${c.kind} ${c.status}`, h(P.StudioThumb, { c, width: 200 }));
const card = render('StudioHomeCard', h(P.StudioHomeCard));
check('the Home card says what the Studio makes', card.includes('8Legs Studio') && card.includes('Presentations'));
check('the Home card is scaled down and in the corner', card.includes('scale(.72)') && card.includes('left:22px'));
const home = render('HomeChatView (with the Studio card)', h(P.HomeChatView, { agents: [], user: { username: 'ori' }, onAgentsChanged() {}, language: 'en', onOpenAgent() {}, onTestAgent() {}, onSaved() {}, onSessionChange() {}, onHandoffUsed() {} }));
check('Home shows the Studio card', home.includes('8Legs Studio'));

render('StudioView', h(P.StudioView));
const kits = [{ id: 'bk1', name: 'Shen Tova', isDefault: true, colors: [{ name: 'Sky', hex: '#0EA5E9', role: 'primary' }, { name: 'Night', hex: '#0B1220', role: 'ink' }], fonts: [{ role: 'heading', family: 'Rubik' }, { role: 'hebrew', family: 'Heebo' }], logos: [{ role: 'main', assetId: 'as_logo' }], logoUrls: { as_logo: '/x' }, look: 'clean', voice: 'warm' }];
const skills = [{ id: 'sk1', name: 'Monthly report', kind: 'presentation', description: 'For the management', autoPick: true, source: { from: 'claude' }, fileCount: 3, scriptsOn: false }];
const info = { canMake: true, isAdmin: true, media: { ok: false, why: 'Buy 8Legs tokens to make pictures and videos.', code: 'STUDIO_NEEDS_TOKENS' }, kits, skills, recent: creations, counts: { presentation: 1, image: 1, video: 2 } };
render('StudioCreate', h(P.StudioCreate, { info, seed: null, onPlanned() {}, onOpen() {}, onAll() {} }));
render('StudioCreate (a skill to try)', h(P.StudioCreate, { info, seed: { kind: 'presentation', skillId: 'sk1', n: 1 }, onPlanned() {}, onOpen() {}, onAll() {} }));
const models = {
  image: [{ id: 'google/gemini-nano-banana-3', name: 'Nano Banana 3', maker: 'Google', price: 0.04, aspects: ['1:1'], resolutions: ['1K'], takesImages: true, created: 2 }, { id: 'recraft/v4-vector', name: 'Recraft vector', maker: 'Recraft', price: 0.08, vector: true, created: 1 }],
  video: [{ id: 'google/veo-3.1-fast', name: 'Veo 3.1 Fast', maker: 'Google', durations: [4, 6, 8], resolutions: ['720p', '1080p'], audio: true, perSecond: 0.15, created: 3 }],
  music: [], voices: [{ id: 'elevenlabs/eleven-v4', name: 'Eleven v4', voices: [{ id: 'rachel', gender: 'female' }] }], preferred: { image: 'google/gemini-nano-banana-3', video: 'google/veo-3.1-fast', voice: 'elevenlabs/eleven-v4' },
};
for (const kind of ['presentation', 'video', 'image']) render(`StudioModelPanel ${kind}`, h(P.StudioModelPanel, { kind, models, value: 'auto', onChange() {} }));
render('StudioModelPanel (loading)', h(P.StudioModelPanel, { kind: 'video', models: null, value: 'auto', onChange() {} }));
render('StudioAboutPicker', h(P.StudioAboutPicker, { value: [{ kind: 'agent', id: 'a1', name: 'Maya', avatar: '#EF9F27' }, { kind: 'table', id: 't1', name: 'Leads' }], onChange() {} }));
render('StudioCreations', h(P.StudioCreations, { onOpen() {} }));

const spec = { words: 'A 30 second demo of Maya', improve: true, about: [{ kind: 'agent', id: 'a1' }], brandKitId: 'bk1', brandKitName: 'Shen Tova', skillId: 'sk1', skillName: 'Monthly report', skillAuto: true, model: 'google/veo-3.1-fast', modelAuto: true, modelWhy: 'Fast, sharp people, sound.', settings: { aspect: '9:16', seconds: 30, voiceover: true, music: true }, read: [{ kind: 'agent', id: 'a1', name: 'Maya', found: true, what: 'Books dental appointments on WhatsApp' }] };
const est = { usd: 2.4, minutes: 4, parts: [{ what: '3 AI clips, 18s · Veo 3.1 Fast', usd: 2.1 }, { what: 'Voiceover', usd: 0.2 }] };
const vPlan = { title: 'Maya demo', improved: 'A 30 second vertical demo of Maya, warm and bright', added: ['warm and bright'], skill: { id: 'sk1', name: 'Monthly report', why: 'fits', auto: true }, model: { id: 'google/veo-3.1-fast', why: 'fast', auto: true }, aspect: '9:16', language: 'en', estimate: est,
  scenes: [{ id: 'v1', kind: 'title', seconds: 3, what: 'Open', text: 'Meet Maya', voice: 'Meet Maya.' }, { id: 'v2', kind: 'chat', seconds: 8, what: 'A booking', text: '', voice: 'She books in seconds.' }, { id: 'v3', kind: 'ai', seconds: 6, what: 'A clinic', prompt: 'a bright dental clinic', text: '', voice: '' }], music: 'warm piano' };
const base = { costUsd: 0, updatedAt: new Date().toISOString(), assets, clips: {}, canEdit: true };
render('StudioReview video', h(P.StudioReview, { c: { ...base, id: 'cv', kind: 'video', title: 'Maya demo', status: 'planned', spec, plan: vPlan, doc: {} }, setC() {}, onClose() {}, info }));
render('StudioReview presentation', h(P.StudioReview, { c: { ...base, id: 'cp', kind: 'presentation', title: 'Report', status: 'planned', spec: { ...spec, model: 'google/gemini-nano-banana-3', settings: { slides: 8 } }, plan: { ...vPlan, scenes: undefined, slides: [{ id: 'o1', layout: 'title', title: 'Nov', point: 'x' }, { id: 'o2', layout: 'stats', title: 'Numbers', point: 'y' }] }, doc: {} }, setC() {}, onClose() {}, info }));
render('StudioReview image', h(P.StudioReview, { c: { ...base, id: 'ci', kind: 'image', title: 'Post', status: 'failed', error: 'The model said no.', spec: { ...spec, improve: false }, plan: { ...vPlan, scenes: undefined, imagePrompt: 'a phone with a chat', textLayers: [{ text: 'Order on WhatsApp', role: 'headline', position: 'bottom' }], count: 4 }, doc: {} }, setC() {}, onClose() {}, info }));
check('the review marks what was added to the words', ReactDOMServer.renderToString(h('div', null, P.highlightAdded('a warm and bright one', ['warm and bright']))).includes('<mark'));
render('StudioMaking', h(P.StudioMaking, { c: { kind: 'presentation', title: 'Report', updatedAt: new Date().toISOString() }, minutes: 2 }));

const imgDoc = { aspect: '1:1', prompt: 'a phone', model: 'google/gemini-nano-banana-3', base: 'as_pic', history: [], variations: ['as_pic', 'as_logo'], theme,
  layers: [{ id: 'l1', type: 'text', text: 'הזמינו בוואטסאפ', role: 'headline', x: 0.08, y: 0.78, w: 0.84, size: 0.075, color: '#fff', bg: '', font: 'Heebo', weight: 800, align: 'right', shadow: true }, { id: 'l2', type: 'logo', assetId: 'as_logo', x: 0.78, y: 0.05, w: 0.16 }] };
render('StudioImageEditor', h(P.StudioImageEditor, { c: { ...base, id: 'ci', kind: 'image', title: 'Post', status: 'ready', spec, doc: imgDoc }, setC() {}, onClose() {} }));
const imgEd = render('StudioImageEditor (a picture on top, adjusted)', h(P.StudioImageEditor, { c: { ...base, id: 'ci', kind: 'image', title: 'Post', status: 'ready', spec, doc: { ...imgDoc, adjust: { brightness: 1.1, contrast: 1, saturation: 0.8 }, history: ['as_logo'], layers: [...imgDoc.layers, { id: 'l3', type: 'image', assetId: 'as_pic', x: 0.3, y: 0.3, w: 0.4, opacity: 0.6 }] } }, setC() {}, onClose() {} }));
check('the picture editor shows the earlier versions', imgEd.includes('>Before<'));
render('StudioDeckEditor', h(P.StudioDeckEditor, { c: { ...base, id: 'cp', kind: 'presentation', title: 'Report', status: 'ready', spec, doc: { aspect: '16:9', theme, slides, picturesSkipped: 'Buy 8Legs tokens' } }, setC() {}, onClose() {}, info }));
const vDoc = { aspect: '9:16', theme, captions: true, language: 'he', voice: { model: 'elevenlabs/eleven-v4', voice: '' }, music: { assetId: 'as_v', prompt: 'warm piano', volume: 0.22 },
  scenes: [
    { id: 'v1', kind: 'title', seconds: 3, what: 'Open', text: 'הכירו את מאיה', voice: 'הכירו את מאיה.' },
    { id: 'v2', kind: 'chat', seconds: 8, what: 'A booking', text: 'תור בשניות', voice: 'היא קובעת תור בשניות.', voiceAsset: { id: 'as_v', seconds: 9.1 }, chat: { agent: 'מאיה', avatar: '#EF9F27', real: true, lines: [{ from: 'user', text: 'היי, אפשר תור למחר?' }, { from: 'bot', text: 'בטח! יש 10:30 או 14:00.' }, { from: 'user', text: '10:30' }, { from: 'bot', text: 'קבעתי. נתראה מחר!' }] } },
    { id: 'v3', kind: 'ai', seconds: 6, what: 'A clinic', prompt: 'a bright dental clinic', text: 'Bright and calm', voice: 'Calm, bright, ready.', stale: true },
    { id: 'v4', kind: 'stats', seconds: 5, what: 'Numbers', text: 'החודש', voice: '', stats: { live: true, items: [{ value: '1,284', label: 'שיחות ב-30 יום' }, { value: '+18%', label: 'לעומת החודש הקודם' }, { value: '6.2', label: 'הודעות בשיחה' }] } },
    { id: 'v5', kind: 'image', seconds: 4, what: 'Smile', prompt: 'a smile', imageId: 'as_pic', text: '', voice: 'Smile.' },
    { id: 'v6', kind: 'brand', seconds: 3, what: 'End', text: 'שן טובה', voice: '' },
  ] };
const clips = { v3: { jobId: 'j1', status: 'running', progress: 42, assetId: null, url: null, error: null, model: 'google/veo-3.1-fast' } };
render('StudioVideoEditor', h(P.StudioVideoEditor, { c: { ...base, id: 'cv', kind: 'video', title: 'Maya demo', status: 'making', spec, doc: vDoc, clips }, setC() {}, onClose() {}, reload() {} }));
render('StudioTimeline', h(P.StudioTimeline, { scenes: vDoc.scenes, starts: P.sceneStarts(vDoc.scenes), total: 29, time: 4, selId: 'v2', clips, doc: vDoc, assets, onSeek() {}, onSelect() {}, onAdd() {} }));
const ownDoc = { ...vDoc, clipSound: true, music: { assetId: 'as_v', own: 'My track', volume: 0.3 },
  scenes: [
    { id: 'o1', kind: 'ai', videoId: 'as_v', clipStart: 1.5, seconds: 2, what: 'My clip', text: 'Look', textPos: 'bottom', textSize: 1.4, voice: 'Mine', voiceAsset: { id: 'as_v', seconds: 1.4, own: true } },
    { id: 'o2', kind: 'ai', videoId: 'as_v', clipStart: 3.5, seconds: 3, what: 'My clip', text: 'Centre', textPos: 'middle', transition: 'cut' },
    { id: 'o3', kind: 'image', imageId: 'as_pic', motion: 'still', seconds: 3, what: 'Still', text: '', transition: 'cut' },
  ] };
const vEd = render('StudioVideoEditor (own clips, cut, own music)', h(P.StudioVideoEditor, { c: { ...base, id: 'cv', kind: 'video', title: 'Mine', status: 'ready', spec, doc: ownDoc, clips: {} }, setC() {}, onClose() {}, reload() {} }));
check('the video editor offers cutting, adding and its own music', vEd.includes('Cut here') && vEd.includes('My own music') && vEd.includes('My track') && vEd.includes('Starts at'));
const tl = render('StudioTimeline (trim and move)', h(P.StudioTimeline, { scenes: ownDoc.scenes, starts: P.sceneStarts(ownDoc.scenes), total: 8, time: 1, selId: 'o1', clips: {}, doc: ownDoc, assets, onSeek() {}, onSelect() {}, onAdd() {}, onTrim() {}, onTrimStart() {}, onMove() {} }));
check('timeline scenes have a trim edge', tl.includes('ew-resize'));

render('StudioKits', h(P.StudioKits, { info, onChanged() {} }));
render('StudioKits (none)', h(P.StudioKits, { info: { ...info, kits: [] }, onChanged() {} }));
const kitEd = render('StudioKitEditor', h(P.StudioKitEditor, { start: { kit: { ...kits[0], colors: [{ name: '', hex: '#FAFAFA', role: 'ink' }, { name: '', hex: '#FFFFFF', role: 'page' }], fonts: [{ role: 'hebrew', family: 'Inter' }] }, logoUrls: { as_logo: '/x' }, found: { colors: ['#0EA5E9'], fonts: ['Rubik'] } }, onClose() {}, onSaved() {} }));
check('a brand kit warns about unreadable text', kitEd.includes('hard to read'));
check('a brand kit warns about a font without Hebrew', kitEd.includes('may not have Hebrew letters'));
render('StudioKitStart', h(P.StudioKitStart, { onClose() {}, onReady() {} }));
render('StudioSkills', h(P.StudioSkills, { info, onChanged() {}, onTry() {} }));
render('StudioSkills (none)', h(P.StudioSkills, { info: { ...info, skills: [] }, onChanged() {}, onTry() {} }));
const skEd = render('StudioSkillEditor', h(P.StudioSkillEditor, { start: { ...skills[0], instructions: '# Rules\n- one idea a slide', files: [{ path: 'scripts/build.py', kind: 'script', size: 120, text: 'print(1)' }, { path: 'reference/brand.md', kind: 'reference', size: 50, text: 'x' }], brandKitId: 'bk1' }, info, onClose() {}, onSaved() {}, onTry() {} }));
check('a skill with scripts says they wait for the admin', skEd.includes('only if your admin allows it'));
render('StudioImport', h(P.StudioImport, { info, onClose() {}, onDone() {} }));
render('StudioDescribeSkill', h(P.StudioDescribeSkill, { onClose() {}, onReady() {} }));

check('themeFromKit takes the kit\'s colours and fonts', (() => { const t = P.themeFromKit(kits[0]); return t.colors.primary === '#0EA5E9' && t.fonts.heading === 'Rubik' && t.fonts.body === 'Rubik' && t.logoId === 'as_logo'; })());
check('contrast: black on white is 21', P.contrastRatio('#000000', '#FFFFFF') === 21);
check('Heebo has Hebrew, Inter does not', P.hasHebrew('Heebo') && !P.hasHebrew('Inter'));
check('numbers count up with what is around them', P.vCount('+18%', 0.5) === '+9%' && P.vCount('1,284', 1) === '1,284' && P.vCount('6.2', 0.5) === '3.1');

/* ─────────────────── the video, drawn ─────────────────── */

const ops = [];
const fakeCtx = () => {
  const g = {
    globalAlpha: 1, fillStyle: '', strokeStyle: '', font: '10px x', textAlign: 'left', textBaseline: 'top', direction: 'ltr', lineWidth: 1, shadowColor: '', shadowBlur: 0, shadowOffsetY: 0, lineCap: '', lineJoin: '',
    save() {}, restore() {}, fillRect() { ops.push('fillRect'); }, beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, arcTo() {}, arc() {}, rect() {}, fill() { ops.push('fill'); }, stroke() {}, clip() {},
    roundRect() {}, drawImage(src) { ops.push(`drawImage:${src && src.tag}`); },
    fillText(t) { if (typeof t !== 'string') throw new Error(`fillText got ${typeof t}`); ops.push(`text:${t}`); },
    measureText(t) { const size = Number((g.font.match(/(\d+(?:\.\d+)?)px/) || [])[1]) || 10; return { width: String(t).length * size * 0.5 }; },
    createLinearGradient: () => ({ addColorStop() {} }), createRadialGradient: () => ({ addColorStop() {} }),
  };
  return g;
};
const media = {
  images: { as_pic: { tag: 'pic', complete: true, naturalWidth: 1024, naturalHeight: 1024 } },
  videos: {}, logo: { tag: 'logo', complete: true, naturalWidth: 400, naturalHeight: 120 }, spiders: { '#EF9F27': { tag: 'spider', complete: true } },
};
const total = vDoc.scenes.reduce((t, s) => t + s.seconds, 0);
try {
  for (let t = 0; t <= total + 1; t += 0.37) P.drawVideoFrame(fakeCtx(), 720, 1280, vDoc, t, media, clips);
  for (let t = 0; t <= total; t += 1.1) P.drawVideoFrame(fakeCtx(), 1280, 720, { ...vDoc, aspect: '16:9', captions: false }, t, media, {});
  P.drawVideoFrame(fakeCtx(), 720, 1280, { scenes: [] }, 0, media, {});
  check('every kind of scene draws, tall and wide, at every moment', true);
} catch (e) { check('every kind of scene draws', false, e.stack.split('\n').slice(0, 3).join(' | ')); }
check('the chat scene draws its messages and the spider', ops.includes('text:היי, אפשר תור למחר?') && ops.includes('drawImage:spider'));
check('the numbers scene counts up to the real number', ops.includes('text:1,284'));
check('a still picture and the logo are drawn', ops.includes('drawImage:pic') && ops.includes('drawImage:logo'));
check('a clip still being made says how far it is', ops.some(o => /Making the AI clip · 42%/.test(o)));
check('captions show the voiceover', ops.includes('text:Calm, bright, ready.'));
const withClip = { ...media, videos: { v3: { tag: 'clip', readyState: 4, videoWidth: 1280, videoHeight: 720 } } };
ops.length = 0;
P.drawVideoFrame(fakeCtx(), 720, 1280, vDoc, 12.5, withClip, { v3: { status: 'done', url: '/x' } });
check('a made clip is drawn into its scene', ops.includes('drawImage:clip'));
try {
  const own = { ...media, videos: { as_v: { tag: 'own', readyState: 4, videoWidth: 720, videoHeight: 1280 } } };
  for (let t = 0; t <= 8; t += 0.25) P.drawVideoFrame(fakeCtx(), 720, 1280, ownDoc, t, own, {});
  check('own clips, words at the bottom and middle, cuts and stills draw', true);
} catch (e) { check('own clips draw', false, e.stack.split('\n').slice(0, 3).join(' | ')); }
ops.length = 0;
P.drawVideoFrame(fakeCtx(), 720, 1280, ownDoc, 2.1, { ...media, videos: { as_v: { tag: 'own', readyState: 4, videoWidth: 720, videoHeight: 1280 } } }, {});
check('a hard cut does not fade in the scene before', ops.filter(o => o === 'drawImage:own').length === 1);

/* ─────────────────── the server ─────────────────── */

const { readZip, writeZip, parseSkillMd, skillMd, skillFromFiles, skillFromText, fontsNamed, guessKind } = await import('../api/_studioSkills.js');
const files = [
  { path: 'brand-guidelines/SKILL.md', bytes: Buffer.from('---\nname: brand-guidelines\ndescription: Applies the brand colours and type\n  to any artifact.\n---\n# Brand\nUse Poppins for headings and Lora for body.\n- Primary #D97757\n') },
  { path: 'brand-guidelines/reference/colors.md', bytes: Buffer.from('# Colours\n#D97757 orange') },
  { path: 'brand-guidelines/scripts/apply.py', bytes: Buffer.from('print("hi")') },
  { path: 'brand-guidelines/assets/logo.png', bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]) },
  { path: '__MACOSX/._SKILL.md', bytes: Buffer.from('junk') },
];
const zip = writeZip(files);
const back = readZip(zip);
check('a zip written is read back the same', back.length === 4 && back.every(f => files.find(x => x.path === f.path).bytes.equals(f.bytes)), back.map(f => f.path).join(','));
/* A deflated zip, like the ones Claude and macOS make. */
const deflated = (() => {
  const name = Buffer.from('SKILL.md');
  const data = Buffer.from('---\nname: deflated\ndescription: d\n---\nbody text here, body text here, body text here');
  const comp = zlib.deflateRawSync(data);
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8); local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(8, 10); central.writeUInt32LE(comp.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(name.length, 28); central.writeUInt32LE(0, 42);
  const cdOff = 30 + name.length + comp.length;
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + name.length, 12); end.writeUInt32LE(cdOff, 16);
  return Buffer.concat([local, name, comp, central, name, end]);
})();
const df = readZip(deflated);
check('a deflated zip is read', df.length === 1 && df[0].bytes.toString().includes('name: deflated'));
check('a zip that climbs out of its folder is refused', (() => { try { const z = writeZip([{ path: '../evil.md', bytes: Buffer.from('x') }]); return !readZip(z).some(f => f.path.includes('..')); } catch { return true; } })());
const md = parseSkillMd(files[0].bytes.toString());
check('SKILL.md: its name and a description over two lines', md.meta.name === 'brand-guidelines' && md.meta.description === 'Applies the brand colours and type to any artifact.' && md.body.startsWith('# Brand'));
check('SKILL.md is written back the same', parseSkillMd(skillMd({ name: 'x', description: 'y: z', instructions: 'body' })).meta.description === 'y: z');
const sk = skillFromFiles(back, { from: 'claude' });
check('a Claude skill: its name, files by kind, fonts and scripts', /^brand[- ]guidelines$/i.test(sk.name) && sk.files.some(f => f.kind === 'script') && sk.files.some(f => f.kind === 'reference') && sk.scripts.length === 1 && sk.fonts.includes('Poppins') && sk.fonts.includes('Lora'), JSON.stringify({ name: sk.name, fonts: sk.fonts, kinds: sk.files.map(f => f.kind) }));
const gpt = skillFromText('You are a designer for slide decks. Always use 16:9, one idea per slide, the font Montserrat.', { from: 'chatgpt', name: 'Deck GPT' });
check('ChatGPT instructions become a skill', gpt.name === 'Deck GPT' && gpt.kind === 'presentation' && gpt.fonts.includes('Montserrat'), JSON.stringify({ kind: gpt.kind, fonts: gpt.fonts }));
check('fonts are found by name', fontsNamed('font-family: "Inter", sans-serif; headings in Playfair Display').includes('Inter'));
check('the kind is guessed', guessKind('Instagram reel scripts and video storyboards') === 'video' && guessKind('poster and social image') === 'image');

const { imagePrice, videoPerSecond, estimatePlan } = await import('../api/_studioModels.js');
check('a picture priced per picture', imagePrice({ id: 'x/y', pricing: { image: '0.04' } }) === 0.04);
check('a 4K picture costs more', imagePrice({ id: 'x/y', pricing: { image: '0.04' } }, { resolution: '4K' }) > 0.04);
check('a clip priced in cents a second', videoPerSecond({ pricingSkus: { cents_per_second_720p: '10', cents_per_second_1080p: '20' } }, { resolution: '1080p' }) === 0.2);
check('a clip priced with and without sound', videoPerSecond({ pricingSkus: { duration_seconds_with_audio: '0.4', duration_seconds_without_audio: '0.2' } }, { audio: false }) === 0.2
  && videoPerSecond({ pricingSkus: { duration_seconds_with_audio: '0.4', duration_seconds_without_audio: '0.2' } }, { audio: true }) === 0.4);
check('a clip priced by the token', Math.abs(videoPerSecond({ pricingSkus: { video_tokens: '0.0000012' } }, { resolution: '720p' }) - 0.0259) < 0.001);
const deckEst = estimatePlan({ kind: 'presentation', plan: { slides: [{ layout: 'title' }, { layout: 'bullets' }, { layout: 'stats' }, { layout: 'chart' }, { layout: 'closing' }] }, models: { image: [{ id: 'm', name: 'M', pricing: { image: '0.05' } }], video: [], music: [] }, spec: { model: 'm', settings: { pictures: true } } });
check('a deck\'s estimate counts its pictures before they are written', deckEst.parts.length === 2 && deckEst.usd > 0.1, JSON.stringify(deckEst));
const noPics = estimatePlan({ kind: 'presentation', plan: { slides: [{ layout: 'bullets' }] }, models: { image: [], video: [], music: [] }, spec: { settings: { pictures: false } } });
check('a deck without pictures costs only the writing', noPics.parts.length === 1);

/* The craft: strong models first, the best settings, words in the picture, keyframes, a voice. */
const craft = await import('../api/_studioCraft.js');
const vRow = (id, extra = {}) => ({ id, name: id, created: 1, durations: [4, 6, 8], resolutions: ['720p', '1080p'], aspects: ['16:9', '9:16'], frames: ['first_frame'], audio: true, about: '', ...extra });
const vids = [vRow('x-ai/grok-imagine-video-1.5-lite', { created: 9 }), vRow('bytedance/seedance-2.0-mini', { created: 8 }), vRow('google/veo-3.1-lite'), vRow('google/veo-3.1-fast'), vRow('bytedance/seedance-2.5', { durations: [4, 30] }), vRow('tbc/mischief-1', { resolutions: ['480p', '720p'] }), vRow('alibaba/wan-3.0-prime', { created: 5 })];
const vShelf = craft.shelf(vids, 'video');
check('video: the strongest model is offered first, light ones are left out', vShelf[0].id === 'google/veo-3.1-fast' && vShelf[1].id === 'bytedance/seedance-2.5' && !vShelf.some(m => /lite|mini|mischief/.test(m.id)), vShelf.map(m => m.id).join(', '));
check('video: asking for cheap brings the light ones back', craft.shelf(vids, 'video', { all: true }).length === vids.length && craft.wantsCheap('a cheap draft video') && craft.wantsCheap('סרטון זול') && !craft.wantsCheap('an amazing ad'));
const imgs = [{ id: 'black-forest-labs/flux-3-image-klein', created: 9 }, { id: 'openai/gpt-image-2.6-flare', created: 5 }, { id: 'google/gemini-nano-banana-3', created: 4 }, { id: 'recraft/recraft-v4.1-flash', created: 8 }, { id: 'krea/krea-2-large', created: 3 }];
const iShelf = craft.shelf(imgs, 'image');
check('pictures: Nano Banana 3 and GPT Image first, Klein and Flash left out', iShelf[0].id === 'google/gemini-nano-banana-3' && iShelf[1].id === 'openai/gpt-image-2.6-flare' && !iShelf.some(m => /klein|flash/.test(m.id)), iShelf.map(m => m.id).join(', '));
check('the planner is told what a model is known for', craft.modelNote('openai/gpt-image-2.6-flare', 'image').includes('typography') && craft.modelNote('google/veo-3.1-fast', 'video').includes('cinematic') && craft.modelNote('nobody/new-model', 'image') === '');
check('a picture is made at 2K, in high quality', JSON.stringify(craft.bestImageSettings({ resolutions: ['1K', '2K', '4K', '8K'] })) === '{"resolution":"2K"}' && JSON.stringify(craft.bestImageSettings({ resolutions: [], quality: ['auto', 'low', 'high', 'max'] })) === '{"quality":"high"}' && craft.bestImageSettings({ resolutions: ['1K'] }).resolution === '1K' && craft.bestImageSettings({ resolutions: ['1K', '2K'] }, { resolution: '1K' }).resolution === '1K');
check('a clip is made at 1080p, never 4K by default', craft.bestVideoResolution({ resolutions: ['720p', '1080p', '4K'] }) === '1080p' && craft.bestVideoResolution({ resolutions: ['480p', '720p'] }) === '720p' && craft.bestVideoResolution({ resolutions: ['2K'] }) === '2K' && craft.bestVideoResolution({ resolutions: [] }) === '');
const eleven = { voices: [{ id: 'george', gender: 'male' }, { id: 'sarah', gender: 'female' }, { id: 'roger', gender: 'male' }] };
check('a voiceover always has a voice', craft.pickVoice(eleven, {}) === 'sarah' && craft.pickVoice(eleven, { gender: 'male' }) === 'george' && craft.pickVoice(eleven, { want: 'roger' }) === 'roger' && craft.pickVoice(eleven, { want: 'nobody' }) === 'sarah' && craft.pickVoice({ voices: [{ id: 'v1' }] }, {}) === 'v1');

const st = await import('../api/_studio.js');
const heWords = [{ text: 'מאיה מתקשרת', role: 'headline' }, { text: 'נסו עכשיו', role: 'cta' }];
const noKit = { ...theme, kitId: null };
const pp = st.picturePrompt({ imagePrompt: 'A bold square poster of a plush toy on the phone.', words: heWords, textLayers: [] }, noKit);
check('a picture\'s words are written into it, exactly, right to left', pp.includes('"מאיה מתקשרת"') && pp.includes('"נסו עכשיו"') && pp.includes('right to left') && pp.includes('No other words'), pp);
check('without a brand kit the picture keeps its own colours', !/palette/i.test(pp) && st.lookLine(noKit) === '');
check('with a brand kit its palette and look go in', /Brand palette: primary #/.test(st.picturePrompt({ imagePrompt: 'x', words: [] }, { ...theme, kitId: 'bk1', look: 'Calm' })));
check('words asked for as layers stay out of the picture', st.picturePrompt({ imagePrompt: 'x', words: heWords, textLayers: [{ text: 'מאיה', role: 'headline' }] }, noKit).includes('No words, letters or text of any kind'));
const kp1 = st.keyframePrompt({ keyframe: 'A tired man in a grey shirt answers a ringing phone at midnight.' }, { theme: noKit });
const kp2 = st.keyframePrompt({ keyframe: 'The same man stares at a tower of toy boxes.' }, { theme: noKit, sameAs: true });
check('a keyframe is a film still; later ones match the first', kp1.includes('film still') && !kp1.includes('reference picture') && kp2.includes('same people') && kp2.includes('reference picture') && kp1.includes('No words'));
check('a shot under a score and a narrator keeps only its own sound', st.soundLine({ music: true, narrated: true }).includes('no music') && st.soundLine({ music: true, narrated: true }).includes('nobody on camera speaks') && !st.soundLine({ music: false, narrated: false }).includes('no music'));
check('slides\' pictures have no words in them', st.stillPrompt('A sunrise over a clinic.', noKit).includes('No words'));

const { cleanWords } = await import('../api/_studioPlan.js');
check('the words in a picture: at most three, each short', cleanWords(['a', { text: 'b', role: 'cta' }, { text: '' }, { text: 'c', role: 'weird' }, { text: 'd' }]).length === 3 && cleanWords(['a'])[0].role === 'headline' && cleanWords([{ text: 'c', role: 'weird' }])[0].role === 'headline' && cleanWords(null).length === 0);
const planSrc = (await import('node:fs')).readFileSync(new URL('../api/_studioPlan.js', import.meta.url), 'utf8');
check('the planner no longer forbids words in a picture', !planSrc.includes('Never ask the picture model to write words') && planSrc.includes('${IMAGE_CRAFT}') && planSrc.includes('${VIDEO_CRAFT}'));

const vEst = estimatePlan({ kind: 'video', plan: { scenes: [{ kind: 'ai', seconds: 8, keyframe: 'a man' }, { kind: 'ai', seconds: 6, keyframe: 'a box' }, { kind: 'brand', seconds: 3 }] }, models: { image: [{ id: 'google/gemini-nano-banana-3', name: 'Nano Banana 3', pricing: { image: '0.04' }, resolutions: ['1K', '2K'] }], video: [{ ...vRow('google/veo-3.1-fast'), name: 'Veo 3.1 Fast', pricingSkus: { duration_seconds_with_audio_1080p: '0.15', duration_seconds_without_audio_1080p: '0.1' } }], music: [] }, spec: { model: 'google/veo-3.1-fast', settings: { voiceover: false } } });
check('a video\'s estimate: clips at 1080p with sound, and the keyframes they start from', vEst.parts.some(x => /1080p, with sound/.test(x.what) && Math.abs(x.usd - 0.15 * 14) < 1e-6) && vEst.parts.some(x => /2 keyframes/.test(x.what)), JSON.stringify(vEst.parts));

const { sniffMedia, imageSize, wavOf } = await import('../api/_studioGen.js');
const png = Buffer.alloc(33); Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png); png.write('IHDR', 12); png.writeUInt32BE(640, 16); png.writeUInt32BE(480, 20);
check('a PNG is known, with its size', sniffMedia(png).mime === 'image/png' && imageSize(png).width === 640 && imageSize(png).height === 480);
check('a WAV made from PCM is a WAV', sniffMedia(wavOf(Buffer.alloc(4800), 24000, 1)).mime === 'audio/wav');
const mp4 = Buffer.alloc(16); mp4.write('ftypisom', 4);
check('an MP4 is known', sniffMedia(mp4).kind === 'video');
check('a script is not a picture', !sniffMedia(Buffer.from('<script>alert(1)</script>')) || sniffMedia(Buffer.from('<script>alert(1)</script>')).kind !== 'image');

const { uploadType } = await import('../api/_studio.js');
const webmHead = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
check('a recording made in the browser is audio when sent as audio', uploadType('audio', webmHead).mime === 'audio/webm' && uploadType('video', webmHead).kind === 'video');
check('a video is not taken as a picture', (() => { try { uploadType('image', mp4); return false; } catch (e) { return e.status === 415; } })());

/* A file in parts, against a database that remembers. */
const { startUpload, putUploadPart, finishUpload, PART_BYTES } = await import('../api/_studioStore.js');
{
  const rows = new Map(); const parts = new Map();
  globalThis.__db = async (text, params) => {
    if (/insert into studio_assets/.test(text)) { rows.set(params[0], { id: params[0], org_id: params[1], kind: params[3], mime: params[4], size: 0, parts: 0, source: JSON.parse(params[9]) }); return []; }
    if (/from studio_assets where id = \? and org_id = \?/.test(text)) { const r = rows.get(params[0]); return r && r.org_id === params[1] ? [r] : []; }
    if (/insert into studio_asset_parts/.test(text)) { parts.set(`${params[0]}:${params[1]}`, params[2]); return []; }
    if (/count\(\*\)/.test(text)) return [{ count: [...parts.keys()].filter(k => k.startsWith(`${params[0]}:`)).length }];
    if (/select data from studio_asset_parts/.test(text)) return [{ data: parts.get(`${params[0]}:${params[1]}`) }];
    if (/update studio_assets set size/.test(text)) { const r = rows.get(params[3]); Object.assign(r, { size: params[0], parts: params[1], source: JSON.parse(params[2]) }); return []; }
    return [];
  };
  const id = await startUpload({ orgId: 'o1', kind: 'video', mime: 'video/mp4', name: 'clip.mp4', total: 3 });
  await putUploadPart(id, 'o1', 0, Buffer.alloc(PART_BYTES, 1));
  const short = await putUploadPart(id, 'o1', 1, Buffer.alloc(100, 1)).then(() => false, e => /exactly 2 MB/.test(e.message));
  check('a part in the middle must be whole', short);
  const otherOrg = await putUploadPart(id, 'o2', 1, Buffer.alloc(PART_BYTES, 1)).then(() => false, e => e.status === 404);
  check('another organization cannot add to an upload', otherOrg);
  const early = await finishUpload(id, 'o1').then(() => false, e => /did not arrive/.test(e.message));
  check('an upload with a part missing does not finish', early);
  await putUploadPart(id, 'o1', 1, Buffer.alloc(PART_BYTES, 2));
  await putUploadPart(id, 'o1', 2, Buffer.alloc(1234, 3));
  const done = await finishUpload(id, 'o1');
  check('a file in three parts is put together, its size exact', done.size === PART_BYTES * 2 + 1234 && done.parts === 3 && !done.source.uploading);
  const beyond = await startUpload({ orgId: 'o1', kind: 'video', mime: 'video/mp4', total: 1 }).then(nid => putUploadPart(nid, 'o1', 1, Buffer.alloc(10))).then(() => false, e => e.status === 400);
  check('a part past the end is refused', beyond);

  /* A file over one part, asked for whole (a picture in a page, a download), arrives whole; a range still gets one part. */
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'probe-secret';
  const { sendFile, fileUrl: urlOf } = await import('../api/_studioStore.js');
  const inner = globalThis.__db;
  globalThis.__db = async (text, params) => {
    if (/from studio_assets where id = \?$/.test(text.trim())) { const r = rows.get(params[0]); return r ? [r] : []; }
    if (/n between \? and \?/.test(text)) return [...parts.entries()].filter(([k]) => k.startsWith(`${params[0]}:`)).map(([k, data]) => ({ n: Number(k.split(':')[1]), data })).filter(p => p.n >= params[1] && p.n <= params[2]).sort((a, b) => a.n - b.n);
    return inner(text, params);
  };
  const q = Object.fromEntries(new URL(urlOf(id), 'https://x').searchParams);
  const fakeRes = () => { const r = { chunks: [], status: 0, headers: {}, writeHead(s, h) { r.status = s; r.headers = h; return r; }, write(b) { r.chunks.push(Buffer.from(b)); return true; }, end(b) { if (b) r.chunks.push(Buffer.from(b)); r.ended = true; }, once() {}, json(x) { r.body = x; return r; } }; r.statusFn = r.status; return r; };
  const whole = fakeRes();
  await sendFile({ query: q, headers: {} }, whole);
  const got = Buffer.concat(whole.chunks);
  check('a picture over 2 MB asked for whole arrives whole', whole.status === 200 && got.length === PART_BYTES * 2 + 1234 && whole.headers['Content-Length'] === String(got.length) && got[0] === 1 && got[PART_BYTES] === 2 && got[got.length - 1] === 3, `${whole.status} ${got.length}`);
  const ranged = fakeRes();
  await sendFile({ query: q, headers: { range: 'bytes=0-' } }, ranged);
  check('a range still gets one part at a time', ranged.status === 206 && Buffer.concat(ranged.chunks).length === PART_BYTES && /^bytes 0-\d+\/\d+$/.test(ranged.headers['Content-Range']));
  globalThis.__db = async () => [];
}

const { cleanKit, fileUrl, fileAllowed } = await import('../api/_studioStore.js');
const ck = cleanKit({ colors: [{ hex: '#abcdef', role: 'primary' }, { hex: 'red', role: 'ink' }, { hex: '#000000', role: 'evil' }], fonts: [{ role: 'heading', family: 'Inter<script>' }], logos: [{ role: 'main', assetId: 'a' }, { role: 'x' }] });
check('a brand kit keeps only real colours, fonts and logos', ck.colors.length === 2 && ck.colors[0].hex === '#ABCDEF' && ck.colors[1].role === 'other' && ck.fonts[0].family === 'Interscript' && ck.logos.length === 1, JSON.stringify(ck));
process.env.JWT_SECRET = process.env.JWT_SECRET || 'probe-secret';
const u = new URL(fileUrl('as_abc'), 'https://x');
check('a file link is signed and checked', fileAllowed(u.searchParams.get('file'), u.searchParams.get('exp'), u.searchParams.get('sig')) && !fileAllowed('as_other', u.searchParams.get('exp'), u.searchParams.get('sig')));

const { deckToPptx } = await import('../api/_studioPptx.js');
try {
  const buf = await deckToPptx({ creation: { id: 'cp', title: 'דוח', kind: 'presentation', doc: { theme, slides, language: 'he' } }, orgId: 'o1' });
  const names = readZip(buf).map(f => f.path);
  check(`a PowerPoint is made (${Math.round(buf.length / 1024)} KB, ${names.filter(n => /slides\/slide\d+\.xml$/.test(n)).length} slides)`, buf.slice(0, 2).toString() === 'PK' && names.filter(n => /slides\/slide\d+\.xml$/.test(n)).length === slides.length);
  check('its charts are real charts', names.some(n => /charts\/chart\d+\.xml$/.test(n)));
  const notes = readZip(buf).find(f => /notesSlide1\.xml$/.test(f.path));
  check('its speaker notes are there', !!notes && notes.bytes.toString().includes('פתיחה'));
  const withBox = await deckToPptx({ creation: { id: 'cp', title: 'x', kind: 'presentation', doc: { theme, slides: [extrasSlide] } }, orgId: 'o1' });
  const slideXml = readZip(withBox).find(f => /slides\/slide1\.xml$/.test(f.path)).bytes.toString();
  check('a text box placed by hand is in the PowerPoint', slideXml.includes('Book now') && !slideXml.includes('>hidden<'));
} catch (e) { check('a PowerPoint is made', false, e.stack.split('\n').slice(0, 3).join(' | ')); }

const { MCP_TOOLS: list } = await import('../api/_mcpTools.js');
const studioTools = list.filter(t => /^studio_/.test(t.name));
check(`MCP has the Studio's tools (${studioTools.length})`, studioTools.length >= 17);
for (const name of ['studio_create', 'studio_generate', 'studio_change', 'studio_edit', 'studio_add_file', 'studio_export', 'studio_import_skill', 'studio_save_brand_kit']) check(`MCP: ${name}`, studioTools.some(t => t.name === name));
check('studio_add_file reaches outside, so a personal agent asks first', (studioTools.find(t => t.name === 'studio_add_file').annotations || {}).openWorldHint === true);
check('studio_get can hand over the whole document', JSON.stringify(studioTools.find(t => t.name === 'studio_get').inputSchema).includes('full'));
const outward = studioTools.filter(t => /generate|change|save_brand_kit|import_skill/.test(t.name));
check('making and spending tools ask first on a personal agent', outward.every(t => t.annotations && (t.annotations.openWorldHint || t.annotations.destructiveHint)), outward.map(t => `${t.name}:${JSON.stringify(t.annotations)}`).join(' '));

console.log(`\nstudio-probe: ${passed} passed${failed ? `, ${failed} FAILED` : ''}`);
process.exit(failed ? 1 : 0);
