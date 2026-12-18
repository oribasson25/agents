/**
 * 8Legs Studio: renders every screen of it and checks the parts of the server
 * that need no model: skill zips and SKILL.md, prices, what a picture and a
 * video model is told, takes, what may be saved by hand, file sniffing, brand
 * kits, the PowerPoint, and the MCP tools.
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
const exposed = ['StudioSlide', 'StudioThumb', 'StudioHomeCard', 'StudioView', 'StudioCreate', 'StudioReview', 'StudioMaking', 'StudioPictureView', 'StudioDeckEditor',
  'StudioVideoView', 'takeState', 'StudioKits', 'StudioKitEditor', 'StudioKitStart', 'StudioSkills', 'StudioSkillEditor', 'StudioImport', 'StudioDescribeSkill',
  'StudioCreations', 'StudioModelPanel', 'StudioAboutPicker', 'themeFromKit', 'contrastRatio', 'hasHebrew', 'highlightAdded', 'HomeChatView', 'StudioIcons',
  'SlideExtra', 'StudioSlider'];
const gone = ['StudioImageEditor', 'StudioVideoEditor', 'StudioTimeline', 'drawVideoFrame', 'StudioMicButton', 'applyAdjust', 'adjustFilter', 'flattenPicture'];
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
check('the picture and video editors are gone (the model makes them whole)', gone.every(n => !new RegExp(`(function|const) ${n}\\b`).test(body)), gone.filter(n => new RegExp(`(function|const) ${n}\\b`).test(body)).join(', '));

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
render('StudioSlider', h(P.StudioSlider, { label: 'Size', min: 0, max: 1, step: 0.1, value: 0.5, onChange() {}, format: v => `${v}` }));

const creations = [
  { id: 'cr1', kind: 'presentation', title: 'November report', status: 'ready', costUsd: 0.31, updatedAt: new Date().toISOString(), preview: { aspect: '16:9', slide: slides[0], theme, imageUrl: null, logoUrl: '/x' } },
  { id: 'cr2', kind: 'image', title: 'Launch post', status: 'ready', costUsd: 0.12, updatedAt: new Date().toISOString(), preview: { aspect: '1:1', url: '/api/studio?file=as_pic' } },
  { id: 'cr3', kind: 'video', title: 'Maya demo', status: 'making', costUsd: 1.9, updatedAt: new Date().toISOString(), preview: { aspect: '9:16', clipUrl: null, imageUrl: null, seconds: 8 } },
  { id: 'cr4', kind: 'video', title: 'Planned one', status: 'planned', costUsd: 0, updatedAt: new Date().toISOString(), preview: { aspect: '9:16' } },
];
for (const c of creations) render(`StudioThumb ${c.kind} ${c.status}`, h(P.StudioThumb, { c, width: 200 }));
render('StudioThumb video made', h(P.StudioThumb, { c: { ...creations[2], status: 'ready', preview: { aspect: '9:16', clipUrl: '/api/studio?file=as_v', imageUrl: null, seconds: 8 } }, width: 200 }));
const card = render('StudioHomeCard', h(P.StudioHomeCard));
check('the Home card says what the Studio makes', card.includes('8Legs Studio') && card.includes('Presentations'));
check('the Home card is scaled down and in the corner', card.includes('scale(.72)') && card.includes('left:22px'));
const home = render('HomeChatView (with the Studio card)', h(P.HomeChatView, { agents: [], user: { username: 'ori' }, onAgentsChanged() {}, language: 'en', onOpenAgent() {}, onTestAgent() {}, onSaved() {}, onSessionChange() {}, onHandoffUsed() {} }));
check('Home shows the Studio card', home.includes('8Legs Studio'));

render('StudioView', h(P.StudioView));
const kits = [{ id: 'bk1', name: 'Shen Tova', isDefault: true, colors: [{ name: 'Sky', hex: '#0EA5E9', role: 'primary' }, { name: 'Night', hex: '#0B1220', role: 'ink' }], fonts: [{ role: 'heading', family: 'Rubik' }, { role: 'hebrew', family: 'Heebo' }], logos: [{ role: 'main', assetId: 'as_logo' }], logoUrls: { as_logo: '/x' }, look: 'clean', voice: 'warm' }];
const skills = [{ id: 'sk1', name: 'Monthly report', kind: 'presentation', description: 'For the management', autoPick: true, source: { from: 'claude' }, fileCount: 3, scriptsOn: false }];
const info = { canMake: true, isAdmin: true, media: { ok: false, why: 'Buy 8Legs tokens to make pictures and videos.', code: 'STUDIO_NEEDS_TOKENS' }, kits, skills, recent: creations, counts: { presentation: 1, image: 1, video: 2 } };
const create = render('StudioCreate', h(P.StudioCreate, { info, seed: null, onPlanned() {}, onOpen() {}, onAll() {} }));
const createVideo = render('StudioCreate (a video)', h(P.StudioCreate, { info, seed: { kind: 'video', n: 1 }, onPlanned() {}, onOpen() {}, onAll() {} }));
check('a video asks only its length: no voiceover, music or captions to set', createVideo.includes('Studio chooses') && !/Voiceover|Background music|Captions/.test(createVideo), (createVideo.match(/Voiceover|Background music|Captions/) || [''])[0]);
render('StudioCreate (a skill to try)', h(P.StudioCreate, { info, seed: { kind: 'presentation', skillId: 'sk1', n: 1 }, onPlanned() {}, onOpen() {}, onAll() {} }));
const models = {
  image: [{ id: 'google/gemini-nano-banana-3', name: 'Nano Banana 3', maker: 'Google', price: 0.04, aspects: ['1:1'], resolutions: ['1K'], takesImages: true, created: 2 }, { id: 'recraft/v4-vector', name: 'Recraft vector', maker: 'Recraft', price: 0.08, vector: true, created: 1 }],
  video: [{ id: 'google/veo-3.1-fast', name: 'Veo 3.1 Fast', maker: 'Google', durations: [4, 6, 8], resolutions: ['720p', '1080p'], audio: true, perSecond: 0.15, created: 3 }],
  preferred: { image: 'google/gemini-nano-banana-3', video: 'google/veo-3.1-fast' },
};
for (const kind of ['presentation', 'video', 'image']) render(`StudioModelPanel ${kind}`, h(P.StudioModelPanel, { kind, models, value: 'auto', onChange() {} }));
render('StudioModelPanel (loading)', h(P.StudioModelPanel, { kind: 'video', models: null, value: 'auto', onChange() {} }));
render('StudioAboutPicker', h(P.StudioAboutPicker, { value: [{ kind: 'agent', id: 'a1', name: 'Maya', avatar: '#EF9F27' }, { kind: 'table', id: 't1', name: 'Leads' }], onChange() {} }));
render('StudioCreations', h(P.StudioCreations, { onOpen() {} }));

const spec = { words: 'A 30 second demo of Maya', improve: true, about: [{ kind: 'agent', id: 'a1' }], brandKitId: 'bk1', brandKitName: 'Shen Tova', skillId: 'sk1', skillName: 'Monthly report', skillAuto: true, model: 'google/veo-3.1-fast', modelAuto: true, modelWhy: 'Fast, sharp people, sound.', settings: { aspect: '9:16', seconds: 8 }, read: [{ kind: 'agent', id: 'a1', name: 'Maya', found: true, what: 'Books dental appointments on WhatsApp' }] };
const est = { usd: 1.24, minutes: 3, parts: [{ what: 'The video, 8s, 1080p, with sound · Veo 3.1 Fast', usd: 1.2 }, { what: 'Planning and writing', usd: 0.04 }] };
const vPlan = { title: 'Maya demo', improved: 'A 30 second vertical demo of Maya, warm and bright', added: ['warm and bright'], skill: { id: 'sk1', name: 'Monthly report', why: 'fits', auto: true }, model: { id: 'google/veo-3.1-fast', why: 'fast', auto: true }, aspect: '9:16', language: 'en', estimate: est,
  seconds: 8, what: 'A receptionist at a bright clinic answers her phone and smiles; a patient is booked in seconds.',
  prompt: 'Vertical 9:16, 8 seconds, warm handheld documentary look. 0-3s: a bright dental clinic at morning... She says, in Hebrew: "שן טובה, איך אפשר לעזור?"' };
const base = { costUsd: 0, updatedAt: new Date().toISOString(), assets, clips: {}, canEdit: true };
const vRev = render('StudioReview video', h(P.StudioReview, { c: { ...base, id: 'cv', kind: 'video', title: 'Maya demo', status: 'planned', spec, plan: vPlan, doc: {} }, setC() {}, onClose() {}, info }));
check('a video\'s review shows the whole prompt the model gets, and its length', vRev.includes('שן טובה, איך אפשר לעזור?') && vRev.includes('8 seconds') && !/Scene|Voiceover/.test(vRev));
render('StudioReview presentation', h(P.StudioReview, { c: { ...base, id: 'cp', kind: 'presentation', title: 'Report', status: 'planned', spec: { ...spec, model: 'google/gemini-nano-banana-3', settings: { slides: 8 } }, plan: { ...vPlan, prompt: undefined, slides: [{ id: 'o1', layout: 'title', title: 'Nov', point: 'x' }, { id: 'o2', layout: 'stats', title: 'Numbers', point: 'y' }] }, doc: {} }, setC() {}, onClose() {}, info }));
const iRev = render('StudioReview image', h(P.StudioReview, { c: { ...base, id: 'ci', kind: 'image', title: 'Post', status: 'failed', error: 'The model said no.', spec: { ...spec, improve: false }, plan: { ...vPlan, prompt: undefined, imagePrompt: 'a phone with a chat', words: [{ text: 'הזמינו בוואטסאפ', role: 'headline' }], logo: true, count: 4 }, doc: {} }, setC() {}, onClose() {}, info }));
check('a picture\'s review: the brief, its words and the logo, nothing laid on top', iRev.includes('a phone with a chat') && iRev.includes('הזמינו בוואטסאפ') && /logo/i.test(iRev) && !/layer/i.test(iRev));
check('the review marks what was added to the words', ReactDOMServer.renderToString(h('div', null, P.highlightAdded('a warm and bright one', ['warm and bright']))).includes('<mark'));
render('StudioMaking', h(P.StudioMaking, { c: { kind: 'presentation', title: 'Report', updatedAt: new Date().toISOString() }, minutes: 2 }));

render('StudioDeckEditor', h(P.StudioDeckEditor, { c: { ...base, id: 'cp', kind: 'presentation', title: 'Report', status: 'ready', spec, doc: { aspect: '16:9', theme, slides, picturesSkipped: 'Buy 8Legs tokens' } }, setC() {}, onClose() {}, info }));
const imgDoc = { aspect: '1:1', prompt: 'a phone', model: 'google/gemini-nano-banana-3', base: 'as_pic', history: ['as_logo'], variations: ['as_pic'] };
const pv = render('StudioPictureView', h(P.StudioPictureView, { c: { ...base, id: 'ci', kind: 'image', title: 'Post', status: 'ready', spec, doc: imgDoc }, setC() {}, onClose() {} }));
/* The stage is drawn once its box is measured (in a browser); the panel is here. */
check('a picture is the model\'s, with its earlier versions and the model\'s tools', pv.includes('>Before<') && pv.includes('Download') && pv.includes('Remove the background') && pv.includes('Sharper and larger') && !/layer|Brightness/i.test(pv));
check('a picture\'s earlier version can be shown again', pv.includes('file=as_logo'));

const takes = [
  { id: 'tA', model: 'google/veo-3.1-fast', seconds: 8, prompt: 'first take', what: 'The first one', at: '2026-12-18T10:00:00Z' },
  { id: 'tB', model: 'google/veo-3.1-fast', seconds: 8, prompt: 'second take', what: 'Warmer light', at: '2026-12-18T10:10:00Z' },
];
const vDoc = { v: 2, aspect: '9:16', seconds: 8, prompt: 'second take', what: 'Warmer light', model: 'google/veo-3.1-fast', takes, pick: 'tB' };
const doneClips = { tA: { status: 'done', url: '/api/studio?file=as_a', assetId: 'as_a', model: 'google/veo-3.1-fast' }, tB: { status: 'done', url: '/api/studio?file=as_b', assetId: 'as_b', model: 'google/veo-3.1-fast' } };
const vv = render('StudioVideoView', h(P.StudioVideoView, { c: { ...base, id: 'cv', kind: 'video', title: 'Maya', status: 'ready', spec, doc: vDoc, clips: doneClips }, setC() {}, onClose() {} }));
check('a video lists every take and offers another', vv.includes('<video') && vv.includes('file=as_b') && vv.includes('file=as_a') && vv.includes('Takes') && vv.includes('Take 1') && vv.includes('Take 2') && vv.includes('Warmer light') && vv.includes('Make another take') && !/timeline|Scene/i.test(vv));
const vMaking = render('StudioVideoView (a take being made)', h(P.StudioVideoView, { c: { ...base, id: 'cv', kind: 'video', title: 'Maya', status: 'making', spec, doc: vDoc, clips: { ...doneClips, tB: { status: 'running', progress: 40, startedAt: new Date().toISOString() } } }, setC() {}, onClose() {} }));
check('a take being made says so, and nothing else can start meanwhile', vMaking.includes('Being made') && vMaking.includes('disabled'));
const vFailed = render('StudioVideoView (a take that failed)', h(P.StudioVideoView, { c: { ...base, id: 'cv', kind: 'video', title: 'Maya', status: 'ready', spec, doc: vDoc, clips: { ...doneClips, tB: { status: 'failed', error: 'The model refused the picture.' } } }, setC() {}, onClose() {} }));
check('a take that failed is marked so', vFailed.includes('Not made'));
const legacy = { aspect: '9:16', theme, scenes: [{ id: 'v1', kind: 'title', seconds: 3, text: 'Hi' }, { id: 'v3', kind: 'ai', seconds: 6, prompt: 'a clinic', what: 'A clinic' }] };
const vOld = render('StudioVideoView (made before videos were whole)', h(P.StudioVideoView, { c: { ...base, id: 'cv', kind: 'video', title: 'Old', status: 'ready', spec, doc: legacy, clips: { v3: { status: 'done', url: '/api/studio?file=as_v', model: 'google/veo-3.1-fast' } } }, setC() {}, onClose() {} }));
check('an old video still shows the clips it has', vOld.includes('file=as_v') && vOld.includes('Clips'));
render('StudioVideoView (nothing made)', h(P.StudioVideoView, { c: { ...base, id: 'cv', kind: 'video', title: 'New', status: 'planned', spec, doc: {}, clips: {} }, setC() {}, onClose() {} }));
check('a take\'s state: made, failed, being made, not started', P.takeState({ status: 'done', url: '/x' }) === 'done' && P.takeState({ status: 'failed' }) === 'failed' && P.takeState({ status: 'running' }) === 'making' && P.takeState({ status: 'done' }) === 'making' && P.takeState(null) === 'none');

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

/* The craft: strong models first, the best settings, words and a logo in the picture, a video made whole. */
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

check('a video is written for one generation: shots in time, sound in every beat, Hebrew speech in Hebrew letters, no words on screen',
  /one (go|generation)/i.test(craft.VIDEO_CRAFT) && /0-3s/.test(craft.VIDEO_CRAFT) && /Hebrew/.test(craft.VIDEO_CRAFT) && /sound/i.test(craft.VIDEO_CRAFT) && /captions/i.test(craft.VIDEO_CRAFT) && !/keyframe|voiceover|narrator/i.test(craft.VIDEO_CRAFT));
check('a picture brief never makes up a logo', /made-up logo/.test(craft.IMAGE_CRAFT));
check('a video fills its frame: no letterbox asked for, and every take is sent with a full-frame line', /never ask for letterbox/.test(craft.VIDEO_CRAFT) && /full-frame 9:16 vertical/.test(craft.frameLine('9:16')) && /no letterbox/.test(craft.frameLine('16:9'))
  && /frameLine\(aspect\)/.test(fs.readFileSync(new URL('../api/_studio.js', import.meta.url), 'utf8')));

const st = await import('../api/_studio.js');
const heWords = [{ text: 'מאיה מתקשרת', role: 'headline' }, { text: 'נסו עכשיו', role: 'cta' }];
const noKit = { ...theme, kitId: null };
const pp = st.picturePrompt({ imagePrompt: 'A bold square poster of a plush toy on the phone.', words: heWords }, noKit);
check('a picture\'s words are written into it, exactly, right to left', pp.includes('"מאיה מתקשרת"') && pp.includes('"נסו עכשיו"') && pp.includes('right to left') && pp.includes('No other words'), pp);
check('without a brand kit the picture keeps its own colours', !/palette/i.test(pp) && st.lookLine(noKit) === '');
check('with a brand kit its palette and look go in', /Brand palette: primary #/.test(st.picturePrompt({ imagePrompt: 'x', words: [] }, { ...theme, kitId: 'bk1', look: 'Calm' })));
check('a picture without a logo handed over says nothing of one', !/logo/i.test(pp));
const ppLogo = st.picturePrompt({ imagePrompt: 'x', words: [] }, { ...theme, kitId: 'bk1' }, { logo: true });
check('the brand\'s logo, handed over, is placed as it is', ppLogo.includes(st.LOGO_LINE) && /exactly as it is/.test(st.LOGO_LINE));
check('slides\' pictures have no words in them', st.stillPrompt('A sunrise over a clinic.', noKit).includes('No words'));

const { cleanWords } = await import('../api/_studioPlan.js');
check('the words in a picture: at most three, each short', cleanWords(['a', { text: 'b', role: 'cta' }, { text: '' }, { text: 'c', role: 'weird' }, { text: 'd' }]).length === 3 && cleanWords(['a'])[0].role === 'headline' && cleanWords([{ text: 'c', role: 'weird' }])[0].role === 'headline' && cleanWords(null).length === 0);
const planSrc = (await import('node:fs')).readFileSync(new URL('../api/_studioPlan.js', import.meta.url), 'utf8');
check('the planner no longer forbids words in a picture', !planSrc.includes('Never ask the picture model to write words') && planSrc.includes('${IMAGE_CRAFT}') && planSrc.includes('${VIDEO_CRAFT}'));

const veoRow = { ...vRow('google/veo-3.1-fast'), name: 'Veo 3.1 Fast', pricingSkus: { duration_seconds_with_audio_1080p: '0.15', duration_seconds_without_audio_1080p: '0.1' } };
const vEst = estimatePlan({ kind: 'video', plan: { seconds: 8 }, models: { image: [], video: [veoRow] }, spec: { model: 'google/veo-3.1-fast', settings: {} } });
check('a video\'s estimate: the whole video at 1080p with sound, and the writing', vEst.parts.length === 2 && /8s, 1080p, with sound/.test(vEst.parts[0].what) && Math.abs(vEst.parts[0].usd - 0.15 * 8) < 1e-6, JSON.stringify(vEst.parts));
const vLong = estimatePlan({ kind: 'video', plan: { seconds: 30 }, models: { image: [], video: [veoRow] }, spec: { model: 'google/veo-3.1-fast', settings: {} } });
check('a video is priced only as long as its model can make it', /^The video, 8s/.test(vLong.parts[0].what));
const { fitDuration } = await import('../api/_studioModels.js');
check('a length the model cannot make becomes the nearest it can', fitDuration({ durations: [4, 6, 8] }, 30) === 8 && fitDuration({ durations: [4, 6, 8] }, 5) <= 6 && fitDuration({ durations: [4, 30] }, 15) >= 4);

const { sniffMedia, imageSize } = await import('../api/_studioGen.js');
const png = Buffer.alloc(33); Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png); png.write('IHDR', 12); png.writeUInt32BE(640, 16); png.writeUInt32BE(480, 20);
check('a PNG is known, with its size', sniffMedia(png).mime === 'image/png' && imageSize(png).width === 640 && imageSize(png).height === 480);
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

/* What may be saved by hand: a deck's whole doc; of a picture or a video only which version is shown, and only one the model made. */
{
  const saved = [];
  let current = null;
  const row = (kind, doc, status = 'ready') => ({ id: 'c1', org_id: 'o1', kind, status, doc, spec: {}, plan: null });
  globalThis.__db = async (text, params) => {
    if (/from studio_creations c left join users/.test(text)) return current ? [current] : [];
    if (/update studio_creations set/.test(text)) { saved.push(params.filter((x) => typeof x === 'string' && x.startsWith('{')).map((x) => JSON.parse(x))); return []; }
    return [];
  };
  const me = { orgId: 'o1', userId: 'u1', orgRole: 'admin' };
  const lastDoc = () => (saved.pop() || []).find((d) => 'base' in d || 'takes' in d || 'slides' in d) || null;
  current = row('image', { aspect: '1:1', prompt: 'p', base: 'as_1', history: ['as_0'], variations: ['as_1', 'as_2'] });
  await st.saveDoc({}, me, { id: 'c1', doc: { base: 'as_2', layers: [{ type: 'text', text: 'x' }], prompt: 'changed by hand' } });
  let d = lastDoc();
  check('a picture: only which of its versions is shown can be saved', !!d && d.base === 'as_2' && d.history.includes('as_1') && d.prompt === 'p' && !d.layers, JSON.stringify(d));
  await st.saveDoc({}, me, { id: 'c1', doc: { base: 'as_somebody_elses' } });
  d = lastDoc();
  check('a picture cannot be pointed at a file that is not its own', !!d && d.base === 'as_1', JSON.stringify(d));
  current = row('video', { v: 2, aspect: '9:16', seconds: 8, prompt: 'p', takes: [{ id: 'tA' }, { id: 'tB' }], pick: 'tB' });
  await st.saveDoc({}, me, { id: 'c1', doc: { pick: 'tA', prompt: 'mine', scenes: [] } });
  d = lastDoc();
  check('a video: only which of its takes is shown can be saved', !!d && d.pick === 'tA' && d.prompt === 'p' && !d.scenes, JSON.stringify(d));
  await st.saveDoc({}, me, { id: 'c1', doc: { pick: 'tZ' } });
  d = lastDoc();
  check('a video cannot show a take it does not have', !!d && d.pick === 'tB');
  current = row('presentation', { aspect: '16:9', slides: [{ id: 's1', title: 'a' }] });
  await st.saveDoc({}, me, { id: 'c1', doc: { aspect: '16:9', slides: [{ id: 's1', title: 'b' }] } });
  d = lastDoc();
  check('a presentation is saved as edited', !!d && d.slides[0].title === 'b');
  current = row('video', { v: 2, takes: [{ id: 'tA' }], pick: 'tA' }, 'making');
  check('a video is not changed while a take is being made', await st.change({}, me, { id: 'c1', ask: 'warmer' }).then(() => false, (e) => e.status === 409));
  check('nor is another take started', await st.remake({}, me, { id: 'c1' }).then(() => false, (e) => e.status === 409));
  current = row('video', { aspect: '9:16', scenes: [{ id: 'v1', kind: 'ai' }] });
  check('an old video made of scenes is not made again', await st.change({}, me, { id: 'c1', ask: 'warmer' }).then(() => false, (e) => /before videos were made whole/.test(e.message)) && await st.remake({}, me, { id: 'c1' }).then(() => false, (e) => /before videos were made whole/.test(e.message)));
  globalThis.__db = async () => [];
}

/* The MCP tools, against a Studio that answers like the real one. */
{
  const posts = [];
  const vC = { id: 'cv1', kind: 'video', title: 'Maya film', status: 'ready', costUsd: 2.4, spec: {}, plan: { seconds: 8, what: 'A receptionist answers', prompt: 'Vertical 9:16...' }, assets: {},
    doc: { v: 2, aspect: '9:16', seconds: 8, what: 'Warmer light', takes: [{ id: 'tA', model: 'google/veo-3.1-fast', seconds: 8, what: 'First' }, { id: 'tB', model: 'google/veo-3.1-fast', seconds: 8, what: 'Warmer light' }], pick: 'tB' },
    clips: { tA: { status: 'done', url: '/api/studio?file=as_a' }, tB: { status: 'running', progress: 30 } } };
  const iC = { id: 'ci1', kind: 'image', title: 'Poster', status: 'ready', costUsd: 0.3, spec: {}, plan: null, assets: { as_p: { id: 'as_p', url: '/api/studio?file=as_p' } }, doc: { base: 'as_p', variations: ['as_p'] } };
  const all = [vC, iC];
  const ctx = {
    baseUrl: 'https://www.8legs.world',
    call: async (method, path, { query = {}, body } = {}) => {
      if (method === 'GET' && query.list) return { creations: all };
      if (method === 'GET' && query.id) return { creation: all.find((c) => c.id === query.id) };
      if (method === 'POST') { posts.push(body); return { creation: { ...all.find((c) => c.id === body.id), status: 'making' } }; }
      return {};
    },
  };
  const tool = (n) => list.find((t) => t.name === n);
  const got = JSON.parse(await tool('studio_get').run(ctx, { creation: 'Maya film' }));
  check('studio_get: a video\'s takes, the one shown, and one still being made', got.takes.length === 2 && got.takes[1].shown === true && /^running 30%/.test(got.the_video) && got.takes[0].video === 'https://www.8legs.world/api/studio?file=as_a' && got.plan.prompt_for_the_model === 'Vertical 9:16...', JSON.stringify(got));
  await tool('studio_generate').run(ctx, { creation: 'cv1', prompt: 'A new prompt' });
  check('studio_generate on a video made already makes another take', posts.at(-1).do === 'remake' && posts.at(-1).prompt === 'A new prompt');
  await tool('studio_generate').run(ctx, { creation: 'ci1' });
  check('studio_generate on a picture makes it', posts.at(-1).do === 'make');
  const refused = await tool('studio_edit').run(ctx, { creation: 'ci1', doc: { base: 'as_p', layers: [] } }).then(() => false, (e) => /Only a presentation is edited by hand/.test(e.message));
  check('studio_edit refuses a picture or a video (only a presentation is edited by hand)', refused);
  const addFile = JSON.stringify(tool('studio_add_file').inputSchema);
  check('studio_add_file brings in pictures only', !/video|audio|music/i.test(addFile));
  const { GUIDES } = await import('../api/_mcpGuide.js');
  const studioGuide = GUIDES.studio.text;
  check('the guide says only a presentation is edited by hand, and a new take costs a video', /Only (a\s+presentation is( also)?|presentations are) edited by hand/i.test(studioGuide) && /take/i.test(studioGuide) && !/text_layers|scenes\b.*voiceover/i.test(studioGuide));
}

console.log(`\nstudio-probe: ${passed} passed${failed ? `, ${failed} FAILED` : ''}`);
process.exit(failed ? 1 : 0);
