// The chime (dapp/reward-pop.js) must not make the page stand still. A page's first AudioContext opens the sound device on the main thread (0.2 to 0.4 s in Chrome on a
// computer), so there the module first plays a moment of silence through a sound element, which opens the device off the main thread, and makes the context only when that
// clip has played to its end. These cases hold the order of those steps, with a browser made of stand-ins: when the context is made, how often the chime rings, and that
// every other browser is left on the old road.
//   node --test tests/starfish-chime.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const FILE = new URL('../dapp/reward-pop.js', import.meta.url).href;
let n = 0;
// -> a fresh copy of the module in a browser of the given kind, and what it did there
async function page({ agent = { mobile: false, platform: 'macOS' }, off = false } = {}) {
  const seen = { clips: [], contexts: 0, notes: 0, resumed: 0 };
  class Clip {
    constructor(src) { this.src = src; this.on = {}; seen.clips.push(this); this.played = new Promise((ok, no) => { this.allow = ok; this.refuse = (name) => no(Object.assign(new Error(name), { name })); }); this.played.catch(() => {}); }
    addEventListener(name, f) { this.on[name] = f; }
    play() { this.asked = true; return this.played; }
    fire(name) { this.on[name]?.(); }
  }
  class Context {
    constructor() { seen.contexts++; this.state = 'running'; this.currentTime = 0; this.destination = {}; }
    resume() { seen.resumed++; }
    createGain() { return { gain: { value: 1, setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
    createOscillator() { seen.notes++; return { frequency: {}, connect() {}, start() {}, stop() {} }; }
  }
  Object.defineProperty(globalThis, 'navigator', { value: agent ? { userAgentData: agent } : {}, configurable: true, writable: true });
  globalThis.Audio = Clip;
  globalThis.window = { AudioContext: Context };
  globalThis.localStorage = { getItem: (k) => (off && k === 'tacit-chime' ? 'off' : null) };
  const m = await import(`${FILE}?page=${++n}`);
  return { ...m, seen };
}
const settle = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

test('a first chime waits for the silence to play to its end: no context is made while the sound opens, and the chime then rings once', async () => {
  const { chime, seen } = await page();
  chime();
  assert.equal(seen.clips.length, 1);
  assert.equal(seen.clips[0].src, '/silence.wav');
  assert.equal(seen.clips[0].asked, true, 'the silence is played, not only loaded');
  seen.clips[0].allow(); await settle();
  assert.equal(seen.contexts, 0, 'a clip that has only started is too soon: the context still blocks then');
  chime(); chime(); await settle();
  assert.equal(seen.contexts, 0);
  seen.clips[0].fire('ended'); await settle();
  assert.equal(seen.contexts, 1);
  assert.equal(seen.notes, 2, 'three chimes asked for while the sound opened ring once');
  chime();
  assert.equal(seen.notes, 4, 'from then on a chime rings at once');
  assert.equal(seen.contexts, 1);
  assert.equal(seen.clips.length, 1, 'the silence is played once');
});

test('asked for ahead of the coins, the sound is open when the chime comes: the context is made with no note, and the chime rings at once', async () => {
  const { chime, warmChime, seen } = await page();
  warmChime(); warmChime();
  assert.equal(seen.clips.length, 1);
  seen.clips[0].allow(); seen.clips[0].fire('ended'); await settle();
  assert.deepEqual([seen.contexts, seen.notes], [1, 0]);
  warmChime();
  chime();
  assert.deepEqual([seen.contexts, seen.notes, seen.clips.length], [1, 2, 1]);
});

test('before any press the browser plays no sound: no context is made for a chime nobody would hear, and the next chime asks again', async () => {
  const { chime, seen } = await page();
  chime();
  seen.clips[0].refuse('NotAllowedError'); await settle();
  assert.deepEqual([seen.contexts, seen.notes], [0, 0]);
  chime();
  assert.equal(seen.clips.length, 2);
  seen.clips[1].allow(); seen.clips[1].fire('ended'); await settle();
  assert.deepEqual([seen.contexts, seen.notes], [1, 2]);
});

test('where the silence cannot be played (a page whose policy loads no media, a missing file), the chime makes the context itself, as before', async () => {
  for (const fail of [(c) => c.fire('error'), (c) => c.refuse('NotSupportedError')]) {
    const { chime, seen } = await page();
    chime();
    fail(seen.clips[0]); await settle();
    assert.deepEqual([seen.contexts, seen.notes], [1, 2]);
    chime();
    assert.deepEqual([seen.contexts, seen.notes, seen.clips.length], [1, 4, 1]);
  }
});

test('a slow clip (a slow line, a busy machine) never brings the old block back: no context is made while the sound opens, however long, and a chime that waited over 3 s is left out', async () => {
  const real = [Date.now, globalThis.setTimeout], timers = [];
  let now = 1_000_000;
  Date.now = () => now;
  globalThis.setTimeout = (f, ms) => { timers.push(ms); return real[1](f, ms); };
  try {
    const { chime, warmChime, seen } = await page();
    warmChime();
    seen.clips[0].allow(); await settle();
    now += 2600; chime(); await settle();                       // the coins fly while the sound is still opening
    now += 60_000; await settle();
    assert.deepEqual([seen.contexts, seen.notes, seen.clips.length], [0, 0, 1], 'a minute on, still nothing made: a context made while the device opens blocks longer than one made cold');
    assert.deepEqual(timers, [], 'the module sets no time limit');
    seen.clips[0].fire('ended'); await settle();
    assert.deepEqual([seen.contexts, seen.notes], [1, 0], 'the sound is open for the next chime; the one from a minute ago does not ring now');
    chime();
    assert.deepEqual([seen.contexts, seen.notes], [1, 2]);
  } finally { [Date.now, globalThis.setTimeout] = real; }
});

test('a chime whose sound opens within 3 s of being asked for still rings', async () => {
  const real = Date.now; let now = 1_000_000; Date.now = () => now;
  try {
    const { chime, seen } = await page();
    chime(); seen.clips[0].allow(); await settle();
    now += 2900; seen.clips[0].fire('ended'); await settle();
    assert.deepEqual([seen.contexts, seen.notes], [1, 2]);
  } finally { Date.now = real; }
});

test('every other browser is left as it was: a phone, a tablet on Android, Firefox and Safari make the context when the chime rings and play no silence', async () => {
  for (const agent of [{ mobile: true, platform: 'Android' }, { mobile: false, platform: 'Android' }, null]) {
    const { chime, warmChime, seen } = await page({ agent });
    warmChime(); await settle();
    assert.deepEqual([seen.clips.length, seen.contexts], [0, 0], 'asked ahead, nothing is opened: there the context would block at the press instead');
    chime();
    assert.deepEqual([seen.clips.length, seen.contexts, seen.notes], [0, 1, 2]);
  }
});

test('with the chime turned off nothing is opened', async () => {
  const { chime, warmChime, seen } = await page({ off: true });
  warmChime(); chime(); await settle();
  assert.deepEqual([seen.clips.length, seen.contexts, seen.notes], [0, 0, 0]);
});

test('/silence.wav is what the module says it is: 0.02 s of 16-bit mono at 44.1 kHz, every sample zero', () => {
  const b = readFileSync(new URL('../dapp/silence.wav', import.meta.url));
  assert.equal(b.toString('latin1', 0, 4) + b.toString('latin1', 8, 16), 'RIFFWAVEfmt ');
  assert.deepEqual([b.readUInt16LE(20), b.readUInt16LE(22), b.readUInt32LE(24), b.readUInt16LE(34)], [1, 1, 44100, 16], 'plain PCM, one channel, 44.1 kHz, 16 bits');
  assert.equal(b.toString('latin1', 36, 40), 'data');
  assert.equal(b.readUInt32LE(40), b.length - 44);
  assert.equal(b.readUInt32LE(4), b.length - 8);
  assert.equal((b.length - 44) / 2 / 44100, 0.02);
  assert.ok(b.subarray(44).every((x) => x === 0), 'silence');
});
