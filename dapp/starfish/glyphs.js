// The page's glyph pictures and its live strip.
//
// Two pictures. The starfish at the top plays by itself, round and round. Under it, "How Starfish is
// built" is one story (glyph/story.js: the film, carried on), and the scroll is its clock: it runs
// forward as the parts pass up the screen, back when the page is scrolled back, and holds still with
// the page. glyph/player.js draws them, exactly as in the film; where the browser lets a canvas be
// drawn off the page it runs in workers, one for each picture, so drawing never holds up scrolling
// or the tracker; elsewhere it runs here. This file owns the canvases: it says how big they are,
// which are near the screen, where the story is, and when the tab is hidden. Under reduced motion
// the starfish is one still frame and the story shows one frame for each part.
import { ageText } from '/starfish/tracker-core.js?cb=aae28498';
import { CHAPTERS, STILLS } from '/starfish/glyph/chapters.js?cb=b73306a4';

const WORKER = '/starfish/glyph/worker.js?cb=01b2c5e7', PLAYER = '/starfish/glyph/player.js?cb=1bba459d';
const STILL = matchMedia('(prefers-reduced-motion: reduce)').matches;
const DAY = matchMedia('(prefers-color-scheme: light)');   // the starfish at the top stands on the page itself, so it is drawn in the page's own light or dark; the story's band is dark in both
const tracker = document.getElementById('sf-tracker');
const offPage = typeof Worker === 'function' && typeof OffscreenCanvas === 'function' && 'transferControlToOffscreen' in HTMLCanvasElement.prototype;

/* ---- where the pictures are drawn ---- */
/** The player on this page: for a browser that cannot draw a canvas in a worker. One for all. */
let here = null;
const onPage = () => (here ||= import(PLAYER).then((m) => { m.handle({ type: 'set', still: STILL }); return { send: (msg) => m.handle(msg), surface: (canvas) => canvas }; }));
/** A worker with the player in it, once it has said it is ready; this page if it never does. */
function offThread() {
  if (!offPage) return onPage();
  return new Promise((done) => {
    let worker = null, over = false;
    const fail = () => { if (over) return; over = true; clearTimeout(timer); if (worker) worker.terminate(); done(onPage()); };
    const timer = setTimeout(fail, 5000);
    try { worker = new Worker(WORKER, { type: 'module' }); } catch { return fail(); }
    worker.onerror = fail;
    worker.onmessage = (e) => {
      if (e.data !== 'ready' || over) return;
      over = true; clearTimeout(timer); worker.onerror = null;
      worker.postMessage({ type: 'set', still: STILL });
      done({ send: (msg, moved) => worker.postMessage(msg, moved || []), surface: (canvas) => canvas.transferControlToOffscreen() });
    };
  });
}
// up to three workers, one fewer than the machine has cores; a picture's place is fixed when it is first near
const places = Array.from({ length: offPage ? Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 4) - 1)) : 1 }, () => null);
const placeOf = (i) => (places[i % places.length] ||= offThread());
// The starfish at the top is on the first screen: its worker and files are asked for now, not once a drawn frame has said the picture is near.
if (offPage && document.getElementById('sf-hero') && !document.hidden) placeOf(0);

/* ---- the pictures ---- */
const pics = [];
const heroCanvas = document.getElementById('sf-hero'), storyCanvas = document.getElementById('sf-story');
if (heroCanvas) pics.push({ id: 'hero', canvas: heroCanvas, clip: 'feed', slot: 0, auto: true });
if (storyCanvas) pics.push({ id: 'story', canvas: storyCanvas, clip: 'story', slot: 1 });
for (const pic of pics) Object.assign(pic, { near: false, added: false, place: null, at: 0 });
const widthOf = (canvas) => Math.round(canvas.getBoundingClientRect().width * 100) / 100;
const wideOf = (canvas) => canvas.clientWidth > canvas.clientHeight * 1.5;
const ratio = () => window.devicePixelRatio || 1;
let blockNumber = '';
const tell = (pic, msg) => { if (pic.place) pic.place.then((p) => p.send({ id: pic.id, ...msg })); };
/** Hands a picture's canvas to a player, the first time it nears the screen. */
function add(pic) {
  if (pic.added) return;
  pic.added = true;
  pic.place = placeOf(pic.slot);
  pic.place.then((p) => {
    const surface = p.surface(pic.canvas);
    if (pic.clip === 'story') p.send({ type: 'opts', clip: 'story', opts: { n: blockNumber } });
    p.send({ type: 'add', id: pic.id, canvas: surface, clip: pic.clip, auto: !!pic.auto, light: !!pic.auto && DAY.matches, at: pic.at, width: widthOf(pic.canvas), ratio: ratio(), wide: wideOf(pic.canvas) }, surface === pic.canvas ? [] : [surface]);
  });
}
const of = (target) => pics.find((pic) => pic.canvas === target);
const nearby = new IntersectionObserver((entries) => {
  for (const e of entries) {
    const pic = of(e.target);
    if (!pic) continue;
    pic.near = e.isIntersecting;
    if (pic.near) add(pic);
    tell(pic, { type: 'near', near: pic.near });
  }
  onScroll();
}, { rootMargin: '300px 0px' });
const sized = () => { for (const pic of pics) if (pic.added) tell(pic, { type: 'size', width: widthOf(pic.canvas), ratio: ratio(), wide: wideOf(pic.canvas) }); };
const resized = new ResizeObserver(sized);
for (const pic of pics) { nearby.observe(pic.canvas); resized.observe(pic.canvas); }
addEventListener('resize', sized);
DAY.addEventListener('change', () => { for (const pic of pics) if (pic.auto && pic.added) tell(pic, { type: 'light', light: DAY.matches }); });
document.addEventListener('visibilitychange', () => { for (const place of places) if (place) place.then((p) => p.send({ type: 'hidden', hidden: document.hidden })); });

/* ---- the story: the scroll is its clock ---- */
// Each part of "How Starfish is built" is given a stretch of the story (CHAPTERS), and is as tall as
// that stretch is long. The line across the middle of the screen is where the reader is: inside a
// part, the story is that far through the part's stretch, so it runs on without a break from one
// part into the next. Under reduced motion it shows the frame that says each part best.
const story = pics.find((pic) => pic.id === 'story');
const band = document.querySelector('.story');
const parts = band ? [...band.querySelectorAll('.part[data-chapter]')] : [];
const LONG = CHAPTERS[CHAPTERS.length - 1][1];
parts.forEach((part) => { const [a, b] = CHAPTERS[+part.dataset.chapter]; part.style.minHeight = `${Math.max(70, (b - a) * 8.5).toFixed(1)}vh`; });
// Every letter of a part gets its place in the part (--i). A screen reader is given each line whole,
// in a hidden copy; the letters themselves are hidden from it.
const lettered = [];
const FORM = 14;                             // how many letters are forming at once, out of their dust
if (!STILL) for (const part of parts) {
  let i = 0;
  const spans = [];
  for (const el of part.querySelectorAll('h2, p, dt, dd')) {
    if (el.tagName === 'DT') el.parentElement.style.setProperty('--i', i);   // a row's line comes in with its first letter
    const text = el.textContent.replace(/\s+/g, ' ').trim(), shown = document.createElement('span'), heard = document.createElement('span');
    heard.className = 'vh'; heard.textContent = text;
    shown.setAttribute('aria-hidden', 'true');
    for (const word of text.split(/(\s+)/)) {
      if (!word) continue;
      if (/^\s+$/.test(word)) { shown.append(word); continue; }
      const w = document.createElement('span');
      w.style.whiteSpace = 'nowrap';
      for (const c of word) { const ch = document.createElement('span'); ch.className = 'ch'; ch.style.setProperty('--i', i++); ch.textContent = c; w.append(ch); spans.push(ch); }
      shown.append(w);
    }
    el.replaceChildren(heard, shown);
  }
  lettered.push({ part, inner: part.querySelector('.part-in'), spans, at: [], count: i, r: -1, out: -1 });
}
/** How far a part's words are in, and whether they are going: from how far through its scene the reader is.
    They come in a letter at a time over the first quarter of it, and go all at once over its last tenth. */
function letters() {
  const line = innerHeight / 2;
  for (const L of lettered) {
    const box = L.part.getBoundingClientRect();
    if (box.bottom < -innerHeight || box.top > innerHeight * 2) continue;
    const through = (line - box.top) / box.height;
    const r = Math.round(Math.min(1, Math.max(0, (through + 0.04) / 0.26)) * (L.count + FORM) * 4) / 4;
    const out = Math.round(Math.min(1, Math.max(0, (1 - through) / 0.1)) * 100) / 100;
    if (r !== L.r) { L.r = r; L.part.style.setProperty('--r', r); }
    if (out !== L.out) { L.out = out; L.part.style.setProperty('--out', out); }
  }
}
// The dust: while a letter forms, specks drift in from round it and gather into its shape, and the letter
// itself comes as they arrive. One canvas over the page, drawn only while letters are forming.
const dust = lettered.length ? document.body.appendChild(Object.assign(document.createElement('canvas'), { className: 'dust' })) : null;
const dctx = dust && dust.getContext('2d');
const hash = (a, b) => { let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35); h ^= h >>> 13; h = Math.imul(h, 0x27d4eb2f); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
/** Where each letter sits in its part's words, and in what colour: measured once, and again when the page changes size. */
function place() {
  if (!dust) return;
  const r = Math.min(2, devicePixelRatio || 1);
  dust.width = Math.round(innerWidth * r); dust.height = Math.round(innerHeight * r);
  dctx.setTransform(r, 0, 0, r, 0, 0);
  for (const L of lettered) {
    const box = L.inner.getBoundingClientRect(), colour = new Map();
    L.at = L.spans.map((ch, i) => {
      const b = ch.getBoundingClientRect(), host = ch.closest('h2, p, dt, dd');
      if (!colour.has(host)) colour.set(host, (getComputedStyle(host).color.match(/\d+(\.\d+)?/g) || [238, 241, 237]).slice(0, 3).join(','));
      return { x: b.left - box.left + b.width / 2, y: b.top - box.top + b.height / 2, size: b.height, colour: colour.get(host), seed: i * 7 + lettered.indexOf(L) * 1009 };
    });
  }
}
let dusting = 0;
function drawDust(now) {
  dusting = 0;
  if (!dust) return;
  dctx.clearRect(0, 0, innerWidth, innerHeight);
  let forming = false;
  for (const L of lettered) {
    if (L.r <= 0 || L.out <= 0 || L.r >= L.count + FORM) continue;
    const box = L.inner.getBoundingClientRect();
    if (box.bottom < 0 || box.top > innerHeight) continue;
    for (let i = Math.max(0, Math.floor(L.r - FORM)); i < Math.min(L.count, Math.ceil(L.r)); i++) {
      const p = (L.r - i) / FORM, c = L.at[i];
      if (!c || p <= 0 || p >= 1) continue;
      forming = true;
      const e = 1 - Math.pow(1 - p, 3), fade = Math.sin(Math.PI * Math.min(1, p * 1.15)) * L.out;
      for (let j = 0; j < 9; j++) {
        const a = hash(c.seed, j) * 6.283, far = (18 + hash(c.seed, j + 9) * 46) * (1 - e);
        const drift = Math.sin(now / 420 + c.seed + j) * 2.2 * (1 - e);
        const x = box.left + c.x + Math.cos(a) * far + drift + (hash(c.seed, j + 20) - 0.5) * c.size * 0.45 * e;
        const y = box.top + c.y + Math.sin(a) * far * 0.7 + drift * 0.6 + (hash(c.seed, j + 30) - 0.5) * c.size * 0.6 * e;
        dctx.fillStyle = `rgba(${c.colour},${(0.35 + 0.6 * hash(c.seed, j + 40)) * fade})`;
        const d = 1.1 + hash(c.seed, j + 50) * 1.4;
        dctx.fillRect(x - d / 2, y - d / 2, d, d);
      }
    }
  }
  if (forming) dusting = requestAnimationFrame(drawDust);   // it shimmers a little while it is there
}
const dustNow = () => { if (dust && !dusting) dusting = requestAnimationFrame(drawDust); };
if (dust) { (document.fonts ? document.fonts.ready : Promise.resolve()).then(() => { place(); dustNow(); }); addEventListener('resize', () => { place(); dustNow(); }); }
if (band && parts.length) band.classList.add('reading');
let reading = null, queued = false;
function scrolled() {
  queued = false;
  letters();
  dustNow();
  if (!story || !parts.length) return;
  const line = innerHeight / 2;
  let time = 0, on = null;
  const first = parts[0].getBoundingClientRect(), last = parts[parts.length - 1].getBoundingClientRect();
  if (line >= last.bottom) { time = LONG; on = parts[parts.length - 1]; }
  else if (line >= first.top) {
    for (const part of parts) {
      const r = part.getBoundingClientRect();
      if (line < r.top || line >= r.bottom) continue;
      const i = +part.dataset.chapter, [a, b] = CHAPTERS[i];
      time = STILL ? STILLS[i] : a + (b - a) * ((line - r.top) / r.height);
      on = part;
      break;
    }
  } else on = parts[0];
  if (on !== reading) { reading = on; for (const part of parts) part.classList.toggle('on', part === on); }
  const v = Math.min(1, Math.max(0, time / LONG));
  if (Math.abs(v - story.at) < 0.00002) return;
  story.at = v;
  if (story.added) tell(story, { type: 'at', at: v });
}
function onScroll() { if (!queued) { queued = true; requestAnimationFrame(scrolled); } }
addEventListener('scroll', onScroll, { passive: true });
addEventListener('resize', onScroll);
scrolled();

/* ---- the live strip, and the number on the block clip: both read what the tracker last drew ---- */
const $ = (id) => document.getElementById(id);
const strip = $('sf-live');
function sync() {
  const d = tracker ? tracker.dataset : {};
  const height = d.height || '', since = Number(d.landed) || 0;
  const avail = $('sf-avail');
  if (avail) { avail.dataset.state = height ? 'ok' : 'soon'; avail.title = height ? `Live on Ethereum: block #${height}` : 'Coming soon to Ethereum'; avail.querySelector('.say').textContent = height ? 'live' : 'soon'; }
  if (strip) {
    strip.dataset.state = height ? 'ok' : 'soon';
    $('sfl-height').textContent = height ? '#' + height : '--';
    $('sfl-notes').textContent = d.notes || (height ? '\u2026' : '--');
    // the note count takes the whole history, which is read once the tracker is near the screen: on a first visit, until then, the strip shows the two figures it has
    // (the height and the last landing, read at once) and no third one standing at "\u2026"
    $('sfl-notes').parentElement.hidden = !!height && !d.notes && !tracker.classList.contains('sft-near');
    const age = $('sfl-age');
    if (since) age.dataset.since = since; else delete age.dataset.since;
    tick();
  }
  if (height !== blockNumber) {
    blockNumber = height;
    for (const pic of pics) if (pic.clip === 'story') tell(pic, { type: 'opts', clip: 'story', opts: { n: blockNumber } });
  }
}
function tick() {
  const age = $('sfl-age');
  if (!age || document.hidden) return;
  age.textContent = age.dataset.since ? ageText(Math.floor(Date.now() / 1000) - Number(age.dataset.since)) + ' ago' : '--';
}
if (tracker) { tracker.addEventListener('sf-view', sync); sync(); }
if (strip) setInterval(tick, 1000);

