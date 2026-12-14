/**
 * The caller's gender on a voice call (api/_callerGender.js) and a
 * conversation's details (api/_sessionMeta.js): the pitch of made-up voices,
 * Hebrew that speaks of oneself, the sixth-message stop, a browser's state
 * made safe, and the checks on keys and values. No network, no database.
 *
 *   node --import ./probes/stub-db.mjs probes/caller-probe.mjs
 */
import assert from 'node:assert/strict';
import { updateCaller, emptyCaller, cleanCaller, wordsSay, callerLine, callerDetails, TURNS } from '../api/_callerGender.js';
import { cleanMetaChange } from '../api/_sessionMeta.js';

let passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; } catch (err) { console.error(`✗ ${name}\n  ${err.stack || err.message}`); process.exitCode = 1; }
};

/* A voiced sound: harmonics from the third (as a phone line, which drops the lowest), a little vibrato, pauses. */
function voice(f0, rate = 8000, seconds = 2) {
  const n = Math.floor(rate * seconds);
  const b = Buffer.alloc(44 + n * 2);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    ph += (2 * Math.PI * f0 * (1 + 0.03 * Math.sin(2 * Math.PI * 5 * t))) / rate;
    let v = 0;
    for (let h = 3; h * f0 < Math.min(3400, rate / 2); h++) v += Math.sin(ph * h) / h;
    const on = Math.sin(2 * Math.PI * 2 * t) > -0.3 ? 1 : 0.02;
    b.writeInt16LE(Math.round(5000 * v * on), 44 + i * 2);
  }
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  return b;
}

await check('a low voice is taken as a man\'s and a high one as a woman\'s, at a phone\'s rate and a browser\'s', async () => {
  for (const [hz, rate, want] of [[110, 8000, 'male'], [130, 16000, 'male'], [200, 8000, 'female'], [225, 48000, 'female']]) {
    const c = updateCaller(emptyCaller(), { wav: voice(hz, rate), heard: 'כן', turn: 1 });
    assert.equal(c.gender, want, `${hz} Hz at ${rate}`);
    assert.equal(c.by, 'voice');
  }
});

await check('a voice in between, or too little of it, says nothing', async () => {
  assert.equal(updateCaller(emptyCaller(), { wav: voice(160), turn: 1 }).gender, '');
  assert.equal(updateCaller(emptyCaller(), { wav: voice(110, 8000, 0.15), turn: 1 }).gender, '');
});

await check('how they speak of themselves in Hebrew', async () => {
  assert.equal(wordsSay('אני ממש מעוניינת לשמוע עוד'), 'female');
  assert.equal(wordsSay('כן, אני צריך עזרה עם הבוט'), 'male');
  assert.equal(wordsSay('אני בעל עסק קטן'), 'male');
  assert.equal(wordsSay('אני רוצה לדעת כמה זה עולה'), '', '"רוצה" is the same for both');
  assert.equal(wordsSay('הוא צריך את זה'), '', 'not about themselves');
  assert.equal(wordsSay('אני צריך, כלומר אני צריכה'), '', 'both: nothing');
});

await check('their words win over the voice and settle it; the voice is tried until the sixth message', async () => {
  let c = updateCaller(emptyCaller(), { wav: voice(115), heard: 'שלום', turn: 1 });
  assert.equal(c.gender, 'male');
  c = updateCaller(c, { wav: voice(115), heard: 'אני מחפשת בוט לעסק', turn: 2 });
  assert.deepEqual([c.gender, c.by, c.done], ['female', 'words', true]);
  assert.equal(updateCaller(c, { wav: voice(115), heard: 'אני צריך', turn: 3 }).gender, 'female', 'settled stays settled');

  let v = emptyCaller();
  for (let t = 1; t <= TURNS; t++) v = updateCaller(v, { heard: 'כן', turn: t });
  assert.equal(v.done, true);
  assert.equal(updateCaller(v, { wav: voice(210), heard: 'אני צריכה', turn: TURNS + 1 }).gender, '', 'after the sixth, nothing changes');
});

await check('a state from a browser is made safe', async () => {
  const c = cleanCaller({ gender: 'robot', by: 'words', turn: '9e9', hist: [1, 2], done: 'yes', extra: 'x' });
  assert.deepEqual([c.gender, c.by, c.turn, c.done, c.hist.length, c.extra], ['', '', 9, false, 34, undefined]);
  assert.equal(cleanCaller({ gender: 'male', by: 'guess' }).gender, '', 'a gender with no source is dropped');
  assert.equal(cleanCaller(null).gender, '');
});

await check('what the agent is told, and what the details keep', async () => {
  assert.match(callerLine(emptyCaller()), /fit both/);
  assert.match(callerLine({ gender: 'female', by: 'voice' }), /a guess/);
  assert.match(callerLine({ gender: 'male', by: 'words' }), /masculine/);
  assert.deepEqual(callerDetails({ gender: '', by: '', turn: 3 }), { caller_gender: 'unknown', caller_gender_by: 'none', caller_gender_turn: 3 });
});

await check('conversation details: keys and values are checked, null takes a key off', async () => {
  assert.deepEqual(cleanMetaChange({ set: { name: 'דנה', order: 1182, vip: true, old: null }, remove: ['x'] }), { put: { name: 'דנה', order: 1182, vip: true }, drop: ['old', 'x'] });
  for (const bad of [{ set: { 'bad key': 1 } }, { set: { a: { b: 1 } } }, { set: { a: 'x'.repeat(2001) } }, { set: [] }, { remove: 'a' }, {}, { set: { a: Infinity } }]) {
    assert.throws(() => cleanMetaChange(bad), (e) => e.code === 'BAD_META', JSON.stringify(bad).slice(0, 60));
  }
});

console.log(`caller-probe: ${passed} passed${process.exitCode ? ', some failed' : ''}`);
