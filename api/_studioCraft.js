/**
 * What 8Legs Studio knows about making things look great: how an art director
 * writes for a picture model and a director for a video model, what each
 * family of models is best at, which models are good enough to reach for by
 * default, the best settings a model offers, and a voice for a voiceover.
 *
 * The planner reads the craft text; the makers use the settings. A model's
 * own description from OpenRouter is read beside the notes here, so a model
 * the notes do not know is still described.
 */

/* ─────────────────── how to write for the models ─────────────────── */

export const IMAGE_CRAFT = `How to write "imagePrompt" — as a senior art director briefing the best picture model there is, in English, 120-260 words:
- Open with what it is and where it lives: "A bold Instagram launch poster", "A premium product hero shot for a landing page", "A playful square flyer".
- The subject in concrete detail (who or what, doing what, wearing or made of what), then composition and framing (camera angle, lens such as 35mm or 85mm, depth of field, where the eye goes first), then light (golden-hour rim light, soft studio key light, neon practicals), then palette (the brand's hex colours by name), materials and textures, the style (editorial photography, 3D render with soft subsurface light, Swiss-style poster design, hand-drawn risograph…) and the mood.
- Design it as a finished piece, not a background: real typography, hierarchy and layout belong in the picture. Never ask for empty space "for text", never say "clean and uncluttered" by habit, never describe a stock-photo cliché.
- Words: the picture model writes them. Quote every word exactly, in its own language and script, and say for each one its role, size, typeface style (heavy condensed sans, rounded display, elegant serif…), colour and place ("the headline \\"…\\" in huge heavy white Hebrew sans-serif letters across the top, right-aligned"). Two or three text elements at most, short ones; long sentences come out garbled. Hebrew and Arabic are written right to left: say so.
- No logos drawn by the model (the Studio places the real one) and no made-up brand names, watermarks or UI chrome unless asked.
- End with the quality bar: "award-winning, high detail, sharp focus, professional colour grading".`;

export const VIDEO_CRAFT = `How to write a video scene — as a film director briefing the best video model there is, in English:
- "keyframe": the first frame as a still photograph, 60-140 words: subject, wardrobe, setting, composition, lens, light, colour grade, style. Every scene's keyframe repeats the same character descriptions word for word (face, hair, age, clothes) and the same look, so the people and the world stay the same from scene to scene.
- "prompt": what happens from that frame on, 60-160 words, in beats with times ("0-3s: … 3-6s: …"): the action, the camera move (slow dolly-in, handheld follow, orbit, crane up, whip pan), how people move and react, and the sound: ambience and sound effects ("rain on the window, a phone vibrating on wood"), and any spoken line in quotes with who says it, how, and in which language. Keep a line short enough to say comfortably in its beat.
- Video models speak English well. For Hebrew and other languages put the spoken words in "voice" (a narrator the Studio records in that language) and keep the people on camera from talking, unless the person asked for on-camera speech.
- Never ask a video model for written words, logos, screens with readable UI, or charts: those garble. Words on screen go in "text"; the product's screens are shown with "chat" and "stats" scenes.
- Make it cinematic: motivated light, depth, texture, real physical motion, one clear idea a scene, a strong first second. A scene is as long as its action needs (usually 5-10 seconds, up to what the model can make); fewer, longer, better scenes beat many short ones.`;

/* ─────────────────── what each family of models is good at ─────────────────── */

const IMAGE_NOTES = [
  [/^openai\/gpt-image|^openai\/gpt-5.*image/, 'best-in-class typography and layout: posters, flyers, ads and infographics with exact words, including Hebrew; follows long briefs precisely'],
  [/^google\/gemini-nano-banana|^google\/gemini-3.*image|^google\/gemini-2\.5-flash-image/, 'follows complex briefs, renders words well in many scripts, keeps characters consistent across reference pictures; strong at photo-real and illustration alike; high resolution'],
  [/^bytedance-seed\/seedream/, 'striking photo-real and poster images at high resolution, strong colour and composition, good text'],
  [/^black-forest-labs\/flux/, 'photo-real people, products and textures with great detail; cinematic lighting'],
  [/^recraft\//, 'graphic design, vector illustration, icons and brand-style artwork; clean shapes and flat colour'],
  [/^krea\//, 'aesthetic, editorial photography looks'],
  [/^qwen\/qwen-image/, 'renders text well (Latin and Chinese), good layouts'],
  [/^microsoft\/mai-image/, 'photo-real scenes and people'],
  [/^x-ai\/grok-imagine-image/, 'bold, vivid imagery'],
];

const VIDEO_NOTES = [
  [/^google\/veo-3\.1(-fast)?$/, 'the most cinematic realism, natural physics and faces, native sound with dialogue and lip sync; 4-8 second shots'],
  [/^google\/gemini-omni/, 'good realism with native sound, up to 15 seconds'],
  [/^bytedance\/seedance-2\.5$|^bytedance\/seedance-2\.0$/, 'storytelling with several shots in one clip, consistent characters, native sound, long clips (up to 15-30 seconds)'],
  [/^alibaba\/(wan-3\.0|happywan)/, 'long clips (up to 30-45 seconds) with native sound, good motion'],
  [/^alibaba\/happyhorse/, 'lively motion and characters, native sound'],
  [/^black-forest-labs\/flux-3/, 'very sharp, detailed images in motion, up to 4K, native sound'],
  [/^minimax\/hailuo/, 'dynamic, energetic motion and action'],
  [/^runway\//, 'cinematic look, no sound'],
  [/^x-ai\/grok-imagine-video/, 'fast and vivid, native sound'],
  [/^meta\/muse-video/, 'long clips with sound at 720p'],
  [/^heygen\//, 'talking presenters and avatars'],
];

/** What a model is known for, from the notes above, or ''. */
export function modelNote(id, kind) {
  const hit = (kind === 'video' ? VIDEO_NOTES : IMAGE_NOTES).find(([re]) => re.test(String(id || '')));
  return hit ? hit[1] : '';
}

/* The cheaper, lighter versions: good for drafts, not what a person wants by default. */
const LIGHT_IMAGE = /(lite|klein|turbo|highspeed|panorama|utility|-flash|flash-|preview)/i;
const LIGHT_VIDEO = /(lite|mini|-flash|turbo|mischief|-fast$|1\.5-lite)/i;
const KEEP_VIDEO = /^google\/veo-3\.1-fast$/;   // fast in name only: as good as most models' best

/** Whether a model is one the Studio reaches for when nobody asked for cheap. */
export function topShelf(m, kind) {
  const id = String((m && m.id) || '');
  if (kind === 'video') {
    if (KEEP_VIDEO.test(id)) return true;
    if (LIGHT_VIDEO.test(id)) return false;
    return !/^heygen\//.test(id) && !(m.resolutions || []).every((r) => /^(360p|480p)$/.test(r));
  }
  return !LIGHT_IMAGE.test(id);
}

/* The order the Studio prefers among good models when it has to pick alone. */
const RANK = {
  image: [/^google\/gemini-nano-banana-3$/, /^openai\/gpt-image-2\.6/, /^google\/gemini-3-pro-image$/, /^bytedance-seed\/seedream-5-5$/, /^black-forest-labs\/flux-3-1-image$/, /^openai\/gpt-image-2/, /^recraft\/recraft-v4\.1-pro$/],
  video: [/^google\/veo-3\.1-fast$/, /^bytedance\/seedance-2\.5$/, /^google\/veo-3\.1$/, /^alibaba\/wan-3\.0-prime$/, /^black-forest-labs\/flux-3-1-video$/, /^bytedance\/seedance-2\.0$/, /^alibaba\/happyhorse-1\.1$/],
};

/** The models the planner chooses from: the good ones first, the newest next. `all` keeps the light ones too. */
export function shelf(models, kind, { all = false } = {}) {
  const rank = (m) => { const i = RANK[kind].findIndex((re) => re.test(m.id)); return i < 0 ? 99 : i; };
  return models
    .filter((m) => all || topShelf(m, kind))
    .slice()
    .sort((a, b) => rank(a) - rank(b) || (b.created || 0) - (a.created || 0));
}

/** Whether someone's words ask for cheap or quick over best. */
export const wantsCheap = (words) => /\b(cheap|cheapest|budget|draft|quick|low[- ]cost)\b|זול|הכי זול|טיוטה|חסכוני|מהיר/i.test(String(words || ''));

/* ─────────────────── the best a model can do ─────────────────── */

/**
 * The settings that get the best picture out of a model: its highest quality,
 * and 2K (not more: 4K and 8K cost far more for little a screen shows).
 */
export function bestImageSettings(m, { resolution = '' } = {}) {
  const out = {};
  const rs = (m && m.resolutions) || [];
  if (resolution && rs.includes(resolution)) out.resolution = resolution;
  else if (rs.includes('2K')) out.resolution = '2K';
  else if (rs.length) out.resolution = rs[rs.length - 1] === '8K' ? (rs.includes('4K') ? '4K' : rs[rs.length - 1]) : rs[rs.length - 1];
  const q = (m && m.quality) || [];
  if (q.includes('high')) out.quality = 'high';
  return out;
}

/** The sharpest a video model makes up to 1080p (4K costs a great deal more and plays the same on a phone). */
export function bestVideoResolution(m, want = '1080p') {
  const rs = (m && m.resolutions) || [];
  if (!rs.length) return '';
  if (rs.includes(want)) return want;
  const order = ['360p', '480p', '720p', '768p', '1080p', '2K', '4K'];
  const cap = order.indexOf(want);
  const under = rs.filter((r) => order.indexOf(r) >= 0 && order.indexOf(r) <= cap).sort((a, b) => order.indexOf(b) - order.indexOf(a));
  return under[0] || rs.slice().sort((a, b) => order.indexOf(a) - order.indexOf(b))[0];
}

/* ─────────────────── a voice for the voiceover ─────────────────── */

const LIKED = {
  female: ['sarah', 'jessica', 'alice', 'laura', 'lily', 'matilda', 'bella'],
  male: ['george', 'brian', 'daniel', 'adam', 'eric', 'chris', 'liam'],
};

/**
 * A voice of the model's, never empty (some speech models refuse without
 * one): the one asked for when the model has it, else a good one of the
 * gender asked, else its first.
 */
export function pickVoice(model, { want = '', gender = '' } = {}) {
  const voices = (model && model.voices) || [];
  if (!voices.length) return want || '';
  if (want && voices.some((v) => v.id === want)) return want;
  const g = gender === 'male' ? 'male' : 'female';
  const liked = LIKED[g].find((id) => voices.some((v) => v.id === id));
  if (liked) return liked;
  const same = voices.find((v) => v.gender === g);
  return (same || voices[0]).id;
}
