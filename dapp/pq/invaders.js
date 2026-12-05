// Q-Day: the zorgs and zombis of the tacit crowd, marching on Ethereum. Two parts, both loaded only after the page is up:
// - sky(): a faint formation stepping down behind the page. It draws only on each step, stops while a phrase is on screen
//   (the page sets <html data-quiet>), in a hidden tab, and for anyone whose system asks for reduced motion.
// - play(): the game, in its own dialog. The ETH ship holds the bottom behind lattice shields. Sound stays off until it is turned on,
//   and is made here with Web Audio (bell chimes), so nothing else is downloaded.
// The art is the crowd's own: the zorg SVGs are read rectangle by rectangle, the zombi pictures have their frame and background cut away.

const ZORGS = [7, 42, 100, 1337, 2500, 0, 69, 420, 777, 1000, 3000, 6969, 9999].map((n) => `/crowd/art/zorg-${n}.svg`);
const ZOMBIS = ['era-1', 'era-500', 'era-2500', 'era-7777', 'era-10000', 'zorg-1', 'zorg-5', 'zorg-11', 'zorg-14', 'zorg-15', 'zorg-57', 'zorgified'].map((n) => `/zombi/assets/nft/${n}.png`);
import { LW, LH, STEP, newSim, step, at, mult, limiter } from '/pq/sim.js?cb=a51dc947';
import { walletAvatarSrc, walletMasked } from '/wallet-avatar.js?cb=434041ab';
import { watchPfps } from '/pfp.js?cb=2d28dd31';
const HI = 'pq-qday-hi', RUNS = 'pq-qday-runs', NAME = 'pq-qday-name';
// Where the daily board lives. The run's seed is the day's date, so everyone plays the same waves; the server replays a posted run before it lists it.
const BOARD = 'https://api.tacit.finance/qday';
const DAY = ((d) => d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate())(new Date());
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
// (also while words are typed into any box: a phrase being checked)
const quiet = () => document.documentElement.dataset.quiet === '1' || document.hidden || document.activeElement?.tagName === 'TEXTAREA';
const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });

// ── art ──
async function zorg(url) {
  const svg = await (await fetch(url)).text();
  const c = canvas(64, 64), g = c.getContext('2d');
  // this token's own background colour(s), whatever they are: a cut filled with one of them is a hole, not a solid box, however this zOrg's background trait happens to roll
  const bg = new Set([...svg.matchAll(/<linearGradient[^>]*id="bg"[^>]*>[\s\S]*?<\/linearGradient>/g)]
    .flatMap((m) => [...m[0].matchAll(/stop-color="(#[0-9a-f]{3,6})"/gi)].map((s) => s[1].toLowerCase())));
  for (const [, attrs] of svg.matchAll(/<rect\b([^>]*)\/>/g)) {
    const a = Object.fromEntries([...attrs.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
    if (a.width === '64' && a.height === '64') continue; // the tile's background and its tints
    g.globalAlpha = a.opacity ? Number(a.opacity) : 1;
    g.globalCompositeOperation = bg.has(String(a.fill || '').toLowerCase()) ? 'destination-out' : 'source-over';
    g.fillStyle = a.fill;
    g.fillRect(+(a.x || 0), +(a.y || 0), +a.width, +a.height);
  }
  return c;
}
// A zombi picture without its octagon frame, its black and its stray specks, cropped to the creature.
async function zombi(url) {
  const img = new Image();
  img.src = url;
  await img.decode();
  // Cut at 192 px a side, however big the picture is: the creatures are drawn at 34 to 60 px, and the cut touches every pixel several times.
  const N = Math.min(img.naturalWidth, 192), c = canvas(N, N), g = c.getContext('2d');
  g.drawImage(img, 0, 0, N, N);
  const d = g.getImageData(0, 0, N, N), p = d.data, mid = N / 2;
  const keep = new Uint8Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x, dx = Math.abs(x - mid), dy = Math.abs(y - mid);
    keep[i] = dx <= N * 0.385 && dy <= N * 0.385 && dx + dy <= N * 0.6 && p[i * 4] + p[i * 4 + 1] + p[i * 4 + 2] > 70 ? 1 : 0;
  }
  // drop thin lines (some pictures have a faint grid): keep only what a square of side ~N/40 fits inside (erode, then grow back)
  const r = Math.max(2, Math.round(N / 80));
  const pass = (src, grow, horiz) => {
    const out = new Uint8Array(N * N);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      let v = grow ? 0 : 1;
      for (let t = -r; t <= r; t++) {
        const xx = horiz ? x + t : x, yy = horiz ? y : y + t;
        const on = xx >= 0 && yy >= 0 && xx < N && yy < N && src[yy * N + xx];
        if (grow ? on : !on) { v = grow ? 1 : 0; break; }
      }
      out[y * N + x] = v;
    }
    return out;
  };
  const opened = pass(pass(pass(pass(keep, false, true), false, false), true, true), true, false);
  for (let i = 0; i < N * N; i++) keep[i] &= opened[i];
  // drop specks: any lit patch smaller than a block of the creature's own pixels
  const seen = new Uint8Array(N * N), stack = [];
  for (let s = 0; s < N * N; s++) {
    if (!keep[s] || seen[s]) continue;
    const patch = [];
    stack.push(s); seen[s] = 1;
    while (stack.length) {
      const i = stack.pop(); patch.push(i);
      const x = i % N;
      for (const j of [i - 1, i + 1, i - N, i + N]) if (j >= 0 && j < N * N && Math.abs((j % N) - x) <= 1 && keep[j] && !seen[j]) { seen[j] = 1; stack.push(j); }
    }
    if (patch.length < (N / 18) ** 2) for (const i of patch) keep[i] = 0;
  }
  let x0 = N, y0 = N, x1 = 0, y1 = 0;
  for (let i = 0; i < N * N; i++) {
    if (!keep[i]) { p[i * 4 + 3] = 0; continue; }
    const x = i % N, y = (i / N) | 0;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  g.putImageData(d, 0, 0);
  const out = canvas(x1 - x0 + 1, y1 - y0 + 1);
  out.getContext('2d').drawImage(c, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  return out;
}
let ART = null;
const art = () => (ART ||= Promise.all([Promise.all(ZORGS.map(zorg)), Promise.all(ZOMBIS.map((u) => zombi(u).catch(() => null)))])
  .then(([z, m]) => ({ zorgs: z, zombis: m.filter(Boolean) })));
// One colour, keeping the sprite's shape (the sky draws silhouettes in the page's ink).
function tint(src, color) {
  const c = canvas(src.width, src.height), g = c.getContext('2d');
  g.drawImage(src, 0, 0);
  g.globalCompositeOperation = 'source-in';
  g.fillStyle = color;
  g.fillRect(0, 0, c.width, c.height);
  return c;
}
const ETH = (() => {
  const c = canvas(64, 64), g = c.getContext('2d');
  g.scale(2, 2);
  g.fillStyle = '#627EEA'; g.beginPath(); g.arc(16, 16, 16, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#fff';
  for (const [d, a] of [['M16.498 4v8.87l7.497 3.35z', 0.602], ['M16.498 4L9 16.22l7.498-3.35z', 1], ['M16.498 21.968v6.027L24 17.616z', 0.602], ['M16.498 27.995v-6.028L9 17.616z', 1], ['M16.498 20.573l7.497-4.353-7.497-3.348z', 0.2], ['M9 16.22l7.498 4.353v-7.701z', 0.602]]) {
    g.globalAlpha = a; g.fill(new Path2D(d));
  }
  return c;
})();

// ── the score picture: 1200×630, the size X shows whole ──
async function poster({ score, wave }) {
  const { zorgs, zombis } = await art();
  const serif = css('--serif') || 'serif', mono = css('--mono') || 'monospace';
  await Promise.all([`400 100px ${serif}`, `italic 400 100px ${serif}`, `500 20px ${mono}`].map((f) => document.fonts.load(f).catch(() => {})));
  const c = canvas(1200, 630), g = c.getContext('2d');
  g.imageSmoothingEnabled = false;
  let seed = score * 31 + wave + 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  g.fillStyle = '#07090c'; g.fillRect(0, 0, 1200, 630);
  g.fillStyle = '#EDE5CF';
  for (let i = 0; i < 140; i++) { const z = rnd() * 1.6 + 0.4; g.globalAlpha = 0.2 + rnd() * 0.5; g.fillRect(rnd() * 1200, rnd() * 630, z, z); }
  g.globalAlpha = 1;
  const u = 52, gap = 70;
  for (let r = 0; r < 4; r++) for (let k = 0; k < 7; k++) {
    if (rnd() < 0.18) continue;
    const a = r === 0 && zombis.length ? zombis[(k + wave) % zombis.length] : zorgs[(r + k) % zorgs.length];
    const h = Math.min(u, (u * a.height) / a.width), w = (h * a.width) / a.height;
    g.drawImage(a, 600 + k * gap + (u - w) / 2, 70 + r * gap * 0.85 + (k % 2) * 3 + (u - h) / 2, w, h);
  }
  g.fillStyle = '#8fcf9a';
  for (const sx of [640, 830, 1020]) for (let y = 0; y < 6; y++) for (let x = 0; x < 10; x++) {
    if ((y === 0 && (x === 0 || x === 9)) || (y >= 4 && x >= 3 && x <= 6)) continue;
    g.fillRect(sx + x * 8 + 0.5, 450 + y * 8 + 0.5, 7, 7);
  }
  g.fillStyle = '#9fb3ff'; g.fillRect(908, 300, 4, 18);
  g.drawImage(ETH, 885, 530, 50, 50);
  g.fillStyle = 'rgba(143,207,154,.35)'; g.fillRect(560, 600, 640, 1);
  g.fillStyle = '#EDE5CF'; g.font = `400 120px ${serif}`; g.fillText('Q-', 66, 170);
  const qw = g.measureText('Q-').width;
  g.fillStyle = '#A39B85'; g.font = `italic 400 120px ${serif}`; g.fillText('Day', 66 + qw, 170);
  g.fillStyle = '#EDE5CF'; g.font = `500 96px ${mono}`; g.fillText(score.toLocaleString('en-US'), 66, 330);
  g.fillStyle = '#A39B85'; g.font = `500 22px ${mono}`; g.fillText(`POINTS · WAVE ${wave}`, 70, 372);
  g.fillStyle = '#EDE5CF'; g.font = `500 28px ${mono}`; g.fillText('back up your keys,', 70, 458); g.fillText('play qday, and chill', 70, 496);
  g.font = `500 20px ${mono}`; g.fillText('tacit.finance/pq', 70, 570);
  return c;
}

// ── the sky behind the page ──
export async function sky() {
  if (reduced() || document.getElementById('pq-sky')) return;
  const { zorgs, zombis } = await art();
  const c = Object.assign(canvas(1, 1), { id: 'pq-sky' });
  c.setAttribute('aria-hidden', 'true');
  document.body.prepend(c);
  document.documentElement.classList.add('sky');
  const g = c.getContext('2d');
  let W = 0, H = 0, ink = '', marks = [], boss = [];
  const S = { x: 0, y: 0, dir: 1, frame: 0, zombi: null, last: 0 };
  function size() {
    const r = Math.min(devicePixelRatio || 1, 2);
    W = innerWidth; H = innerHeight;
    c.width = W * r; c.height = H * r;
    g.setTransform(r, 0, 0, r, 0, 0);
    g.imageSmoothingEnabled = false;
    const now = css('--ink');
    if (now !== ink) { ink = now; marks = zorgs.map((z) => tint(z, ink)); boss = zombis.map((z) => tint(z, ink)); }
    draw();
  }
  const cols = () => Math.max(4, Math.min(9, Math.floor(W / 130)));
  const R = 3, GAP = 78, SZ = 34;
  function draw() {
    g.clearRect(0, 0, W, H);
    const n = cols(), w = (n - 1) * GAP + SZ;
    for (let r = 0; r < R; r++) for (let k = 0; k < n; k++) {
      const m = r === 0 && boss.length ? boss[k % boss.length] : marks[(r + k) % marks.length];
      g.drawImage(m, S.x + k * GAP, S.y + r * GAP * 0.8 + ((k + S.frame) % 2) * 2, SZ, SZ);
    }
    if (S.zombi) g.drawImage(S.zombi.m, S.zombi.x, 64, 34, 34 * (S.zombi.m.height / S.zombi.m.width));
    return w;
  }
  function step() {
    c.style.opacity = quiet() ? '0' : '';
    if (quiet()) return;
    const w = (cols() - 1) * GAP + SZ;
    S.frame++;
    S.x += 14 * S.dir;
    if (S.x + w > W - 12 || S.x < 12) { S.dir *= -1; S.x = Math.max(12, Math.min(S.x, W - 12 - w)); S.y += 22; }
    if (S.y > H) S.y = -GAP * R;
    if (!S.zombi && boss.length && Math.random() < 0.02) S.zombi = { m: boss[(Math.random() * boss.length) | 0], x: -40 };
    draw();
  }
  function glide(t) {
    if (!S.zombi) return;
    requestAnimationFrame(glide);
    if (quiet()) return;
    if (t - S.last < 33) return;
    S.last = t;
    S.zombi.x += 2.2;
    if (S.zombi.x > W + 40) S.zombi = null;
    draw();
  }
  S.x = 12; S.y = 90;
  size();
  addEventListener('resize', size);
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', size);
  setInterval(() => { const had = !!S.zombi; step(); if (!had && S.zombi) requestAnimationFrame(glide); }, 760);
}

// ── sound ──
// A bell: a few sine partials that ring out. The formation's march plays a pentatonic line whose tempo is the formation's.
const NOTES = [440, 523.25, 659.25, 783.99, 880, 783.99, 659.25, 523.25];
const PENTA = [523.25, 587.33, 659.25, 783.99, 880, 1046.5, 1174.66, 1318.5];
const soundWanted = () => { try { return localStorage.getItem('pq-qday-sound') !== '0'; } catch { return true; } };
const keepSoundWanted = (v) => { try { localStorage.setItem('pq-qday-sound', v ? '1' : '0'); } catch { } };
function sound() {
  let ac = null, master = null, on = soundWanted(); // on by default, the way this arcade plays best, and kept once a player turns it off
  const ensure = () => {
    if (ac) return ac.state === 'suspended' ? ac.resume() : null;
    ac = new (window.AudioContext || window.webkitAudioContext)();
    master = ac.createGain(); master.gain.value = 0.22; master.connect(ac.destination);
  };
  const bell = (f, vol = 0.5, dur = 0.9, at = 0) => {
    if (!on || !ac) return;
    const t = ac.currentTime + at;
    for (const [mul, v] of [[1, 1], [2.01, 0.32], [3.02, 0.12]]) {
      const o = ac.createOscillator(), e = ac.createGain();
      o.type = 'sine'; o.frequency.value = f * mul;
      e.gain.setValueAtTime(0.0001, t); e.gain.exponentialRampToValueAtTime(vol * v, t + 0.006); e.gain.exponentialRampToValueAtTime(0.0001, t + dur / mul);
      o.connect(e).connect(master); o.start(t); o.stop(t + dur / mul + 0.05);
    }
  };
  const sweep = (f0, f1, dur, type = 'triangle', vol = 0.18) => {
    if (!on || !ac) return;
    const t = ac.currentTime, o = ac.createOscillator(), e = ac.createGain();
    o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    e.gain.setValueAtTime(vol, t); e.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(e).connect(master); o.start(t); o.stop(t + dur + 0.02);
  };
  let n = 0;
  return {
    get on() { return on; },
    arm() { if (on) ensure(); },
    toggle() { on = !on; keepSoundWanted(on); if (on) ensure(); return on; },
    march() { bell(NOTES[n++ % NOTES.length] / 2, 0.28, 0.5); },
    shot() { sweep(1400, 700, 0.07, 'triangle', 0.08); },
    hit() { bell(PENTA[(Math.random() * PENTA.length) | 0], 0.4, 0.8); },
    boss() { [0, 2, 4, 7].forEach((k, i) => bell(PENTA[k % PENTA.length] * (k > 5 ? 2 : 1), 0.35, 0.9, i * 0.07)); },
    power() { [3, 5, 7].forEach((k, i) => bell(PENTA[k], 0.3, 0.7, i * 0.06)); },
    hurt() { sweep(320, 60, 0.5, 'sawtooth', 0.12); },
    wave() { [0, 1, 2, 3, 4, 5].forEach((k, i) => bell(PENTA[k], 0.32, 1.1, i * 0.09)); },
    over() { [4, 3, 2, 0].forEach((k, i) => bell(PENTA[k] / 2, 0.35, 1.3, i * 0.22)); },
  };
}

// ── the game ──
const STYLE = `
.qd { width: min(720px, 100vw); height: min(860px, 100dvh); max-width: 100vw; max-height: 100dvh; padding: 0; border: 1px solid var(--hair-2); border-radius: 22px; background: #07090c; color: #EDE5CF; overflow: hidden; box-shadow: var(--float); }
.qd::backdrop { background: rgba(0,0,0,.72); }
.qd-in { position: relative; display: flex; flex-direction: column; height: 100%; }
.qd-top { display: flex; align-items: center; gap: 12px; padding: 12px 14px 10px 18px; font: 500 12px/1 var(--mono); letter-spacing: .08em; text-transform: uppercase; color: #A39B85; }
.qd-top b { color: #EDE5CF; font-weight: 500; }
.qd-top .sp { flex: 1; }
.qd-top button { display: grid; place-items: center; width: 40px; height: 40px; border: 1px solid rgba(237,229,207,.2); border-radius: 12px; background: none; color: #EDE5CF; cursor: pointer; font: 20px/1 var(--mono); }
.qd-top button svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.qd canvas { flex: 1; width: 100%; min-height: 0; touch-action: none; cursor: crosshair; display: block; }
.qd-card { position: absolute; inset: 56px 0 0; display: grid; place-content: center; justify-items: center; gap: 14px; padding: 24px; text-align: center; background: rgba(7,9,12,.84); overflow-y: auto; }
.qd-card img { width: min(300px, 70vw); aspect-ratio: 1200 / 630; border: 1px solid rgba(237,229,207,.2); border-radius: 12px; }
.qd-card .save { color: #A39B85; font: 13px/1 var(--mono); text-underline-offset: 3px; }
.qd-card[hidden] { display: none; }
.qd-card h2 { margin: 0; font: 400 clamp(56px, 12vw, 92px)/.9 var(--serif); letter-spacing: -.03em; }
.qd-card h2 em { color: #A39B85; }
.qd-card p { margin: 0; max-width: 26em; color: #A39B85; font: 14px/1.5 var(--mono); }
.qd-card .go { min-width: 200px; min-height: 52px; margin-top: 8px; padding: 0 22px; border: 0; border-radius: 14px; background: #EDE5CF; color: #07090c; font: 500 15px/1 var(--sans, var(--mono)); cursor: pointer; }
.qd-card .tabs { display: flex; gap: 6px; }
.qd-card .tab { padding: 5px 13px; border: 1px solid rgba(237,229,207,.25); border-radius: 999px; background: none; color: #A39B85; font: 500 11px/1 var(--mono); letter-spacing: .06em; text-transform: uppercase; cursor: pointer; }
.qd-card .tab[aria-pressed="true"] { color: #07090c; background: #EDE5CF; border-color: #EDE5CF; }
.qd-card .post { display: flex; flex-direction: column; align-items: center; gap: 8px; }
.qd-card .posted-as { margin: 0; color: #A39B85; font: 13px/1.5 var(--mono); }
.qd-card .posted-as b { color: #EDE5CF; font-weight: 500; }
.qd-card .posted-as img.avatar { width: 16px; height: 16px; margin-right: 5px; border-radius: 4px; image-rendering: pixelated; vertical-align: -3px; }
.qd-card .linklike { padding: 0; border: 0; background: none; color: inherit; font: inherit; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
.qd-card .post-form { display: flex; gap: 8px; flex-wrap: wrap; justify-content: center; }
.qd-card .post-form input { min-width: 0; width: 190px; min-height: 44px; padding: 0 12px; border: 1px solid rgba(237,229,207,.3); border-radius: 12px; background: none; color: #EDE5CF; font: 14px/1 var(--mono); }
.qd-card .post-form button { min-height: 44px; padding: 0 16px; border: 1px solid rgba(237,229,207,.3); border-radius: 12px; background: none; color: #EDE5CF; font: 500 14px/1 var(--sans, var(--mono)); cursor: pointer; }
.qd-card .post-form button:disabled { opacity: .6; cursor: default; }
.qd-card .runs { margin: 0; padding: 0; list-style: none; color: #A39B85; font: 13px/1.7 var(--mono); }
.qd-card .runs li { display: flex; align-items: center; justify-content: center; gap: 6px; }
.qd-card .runs li.me { color: #EDE5CF; }
.qd-card .runs .avatar { flex: none; width: 15px; height: 15px; border-radius: 4px; image-rendering: pixelated; }
.qd-card .back { color: #EDE5CF; font: 500 13px/1 var(--mono); text-underline-offset: 3px; }
.qd-card .keys { font-size: 12px; opacity: .8; }
.qd-card .share { display: inline-flex; align-items: center; justify-content: center; gap: 9px; min-width: 200px; min-height: 48px; padding: 0 20px; border: 1px solid rgba(237,229,207,.3); border-radius: 14px; color: #EDE5CF; font: 500 14px/1 var(--sans, var(--mono)); text-decoration: none; }
.qd-card .share:hover { border-color: #EDE5CF; }
.qd-card .share svg { width: 15px; height: 15px; fill: currentColor; }
@media (max-width: 560px) { .qd { border-radius: 0; border: 0; width: 100vw; height: 100dvh; } }
`;
const ICON = {
  off: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M17 9l4 6M21 9l-4 6"/></svg>',
  on: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/></svg>',
};

let open = null, acct = null, weiNameOf = () => '';
const SHARE_URL = `${location.origin}/pq/#qday`;
// A shared score carries a challenge in the link's own hash, read only the first time the game opens on a page load: `#qday?beat=1234`.
const beatHash = /^#qday\?(.+)/.exec(location.hash);
const beatScore = beatHash ? Number(new URLSearchParams(beatHash[1]).get('beat')) || 0 : 0;
// account: the connected address, if any (its pfp is the same invader the rest of the site draws for it, nothing fetched over the network).
// nameOf: () => its .wei name once resolved, or '' (a first-time player's default name, never typed for them again after they keep or change it).
export async function play(account = null, nameOf = null) {
  acct = account || null;
  weiNameOf = typeof nameOf === 'function' ? nameOf : () => '';
  if (open) { open.showModal(); open.dispatchEvent(new Event('qd-open')); return; }
  if (!document.getElementById('qd-style')) document.head.append(Object.assign(document.createElement('style'), { id: 'qd-style', textContent: STYLE }));
  const d = document.createElement('dialog');
  d.className = 'qd';
  d.setAttribute('aria-label', 'Q-Day, a game');
  d.innerHTML = `<div class="qd-in">
    <div class="qd-top"><span>Score <b data-score>0</b></span><span>Wave <b data-wave>1</b></span><span class="sp"></span><span>Best <b data-hi>0</b></span>
      <button type="button" data-sound aria-label="Sound off" aria-pressed="true">${ICON.on}</button><button type="button" data-close aria-label="Close">×</button></div>
    <canvas></canvas>
    <div class="qd-card" data-card><h2>Q-<em>Day</em></h2><p data-say>Hold the line for Ethereum.</p>
      <div class="tabs" data-tabs hidden><button type="button" class="tab" data-tab="today" aria-pressed="true">Today</button><button type="button" class="tab" data-tab="all" aria-pressed="false">All-time</button></div>
      <ol class="runs" data-runs hidden></ol>
      <div class="post" data-posting hidden>
        <p class="posted-as" data-posted-as hidden><img class="avatar" data-posted-avatar alt="" hidden>Posted as <b data-posted-name></b><span data-posted-rank></span> · <button type="button" class="linklike" data-change>change name</button></p>
        <div class="post-form" data-post-form><input data-name maxlength="16" autocomplete="off" placeholder="Your name" aria-label="Your name for the board"><button type="button" data-post>Post to today’s board</button></div>
      </div>
      <img data-shot alt="" hidden>
      <button class="go" type="button" data-go>Start</button>
      <a class="share" data-share target="_blank" rel="noopener noreferrer" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z"/></svg>Share your score</a>
      <a class="save" data-save download="qday-score.png" hidden>Save the picture</a>
      <p class="keys" data-keys></p>
      <a class="back" href="#p-make" data-back>Create your quantum-safe key →</a>
      <a class="back" href="/shop/" target="_blank" rel="noopener noreferrer">Own a zOrg or Zombi →</a></div></div>`;
  document.body.append(d);
  open = d;
  const $ = (s) => d.querySelector(s);
  const cv = $('canvas'), g = cv.getContext('2d');
  const sfx = sound();
  const sb = $('[data-sound]');
  sb.innerHTML = sfx.on ? ICON.on : ICON.off;
  sb.setAttribute('aria-pressed', String(sfx.on));
  sb.setAttribute('aria-label', sfx.on ? 'Sound off' : 'Sound on');
  const touch = matchMedia('(pointer: coarse)').matches;
  $('[data-keys]').textContent = touch ? 'Drag to move. Hold to fire.' : '← → to move · Space to fire · P to pause';
  const { zorgs, zombis } = await art();
  watchPfps(); // a connected wallet's board picture is the same Zombi, Zorgified Zombi or zOrg it has chosen everywhere else on the site, once it resolves
  // (a browser that blocks storage plays on, without a saved best)
  const saved = () => { try { const n = Number(localStorage.getItem(HI)); return Number.isFinite(n) && n > 0 ? n : 0; } catch { return 0; } };
  let best = saved();
  $('[data-hi]').textContent = best;

  let W = LW, H = LH;
  let S = newSim(DAY), bits = [], stars = [], banner = null, keys = new Set(), aim = null, firing = false, last = 0, raf = 0, acc = 0, ox = 0, oy = 0, k = 1, log = [], lastIn = '', held = { dir: 0, aim: -1, fire: 0 }, hold = limiter();
  const now0 = new Date(), DAYS = now0.toISOString().slice(0, 10);
  $('[data-say]').textContent = beatScore
    ? `Today's to beat: ${beatScore.toLocaleString('en-US')}. Same waves for everyone.`
    : `Daily run ${DAYS}: the same waves for everyone. Chain hits for a bigger multiplier, catch the drops.`;
  const loadRuns = () => { try { const a = JSON.parse(localStorage.getItem(RUNS) || '[]'); return Array.isArray(a) ? a.filter((r) => r && Number.isFinite(r.s)).slice(0, 5) : []; } catch { return []; } };
  const saveRuns = (a) => { try { localStorage.setItem(RUNS, JSON.stringify(a)); } catch { } };
  const savedName = () => { try { return String(localStorage.getItem(NAME) || '').slice(0, 16); } catch { return ''; } };
  const keepName = (v) => { try { localStorage.setItem(NAME, v); } catch { } };
  const cleanName = (v) => String(v || '').trim().replace(/[^\w .-]/g, '').slice(0, 16);
  const fmtDay = (d) => (/^\d{8}$/.test(String(d)) ? String(d).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3') : d);
  // every alien its own pick, by its row and column (not just its row: a whole row used to show one repeated sprite) and the wave, so one screen already shows most of the cast
  const artFor = (a) => (a.top ? zombis[(a.k + a.wave - 1) % zombis.length] : zorgs[(a.r * 6 + a.k + a.wave - 1) % zorgs.length]);

  function size() {
    const r = Math.min(devicePixelRatio || 1, 2), b = cv.getBoundingClientRect();
    cv.width = b.width * r; cv.height = b.height * r;
    k = Math.min(b.width / LW, b.height / LH) || 1;
    ox = (b.width - LW * k) / 2; oy = (b.height - LH * k) / 2;
    g.setTransform(r * k, 0, 0, r * k, r * ox, r * oy);
    g.imageSmoothingEnabled = false;
    stars = Array.from({ length: 70 }, () => ({ x: Math.random() * W, y: Math.random() * H, s: Math.random() * 1.4 + 0.3, v: Math.random() * 14 + 4 }));
  }
  function reset() {
    S = newSim(DAY); bits = []; banner = null; acc = 0; log = []; lastIn = ''; held = { dir: 0, aim: -1, fire: 0 }; hold = limiter();
    hud();
  }
  function hud() {
    $('[data-score]').textContent = S.score;
    $('[data-wave]').textContent = S.wave;
    if (S.score > best) { best = S.score; $('[data-hi]').textContent = best; }
  }
  function burst(x, y, src, n = 22) {
    const pal = src ? palette(src) : ['#EDE5CF'];
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, v = 60 + Math.random() * 180;
      bits.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0.6 + Math.random() * 0.5, c: pal[(Math.random() * pal.length) | 0] });
    }
  }
  const pals = new WeakMap();
  function palette(src) {
    if (pals.has(src)) return pals.get(src);
    const s = canvas(16, 16), sg = s.getContext('2d');
    sg.drawImage(src, 0, 0, 16, 16);
    const p = sg.getImageData(0, 0, 16, 16).data, set = new Set();
    for (let i = 0; i < p.length; i += 4) if (p[i + 3] > 200) set.add(`rgb(${p[i]},${p[i + 1]},${p[i + 2]})`);
    const out = [...set].slice(0, 6);
    pals.set(src, out.length ? out : ['#EDE5CF']);
    return pals.get(src);
  }
  // pic: the score picture, a PNG File (shared from a phone's share sheet, or saved on a computer to attach to the post)
  let pic = null, state = 'title';
  function say(title, line, button, share = null, shot = null, challenge = null) {
    const a = $('[data-share]');
    a.hidden = !share;
    if (share) a.href = `https://x.com/intent/post?${new URLSearchParams({ text: share, url: challenge ? `${SHARE_URL}?beat=${challenge}` : SHARE_URL })}`;
    a.dataset.text = share || '';
    $('[data-shot]').hidden = !shot;
    $('[data-save]').hidden = !shot || touch;
    if (shot) { $('[data-shot]').src = shot; $('[data-save]').href = shot; }
    $('[data-card] h2').innerHTML = title;
    $('[data-say]').textContent = line;
    $('[data-go]').textContent = button;
    $('[data-card]').hidden = false;
    $('[data-go]').focus();
  }
  // ── the boards (the server replays the run, so only a score the rules really give is listed): today's, and the best ever, one per name ──
  let tab = 'today', todayCache = null, allCache = null, postedName = null, currentRun = null;
  // The address a run is posted under, when a wallet is connected and the site's own balance-masking choice for it is not on (the same
  // choice the rest of the site already honours): never required, only a label next to the name, exactly as the site draws it elsewhere.
  const addrFor = () => (acct && !walletMasked(acct) ? acct.toLowerCase() : null);
  const rows = (list, mine, withDate = false) => {
    const ol = $('[data-runs]');
    ol.replaceChildren(...list.map((r, i) => {
      const li = document.createElement('li');
      li.className = i === mine ? 'me' : '';
      if (r.addr) { const av = Object.assign(document.createElement('img'), { className: 'avatar', alt: '', src: walletAvatarSrc(r.addr) }); av.dataset.pfp = r.addr; li.append(av); }
      li.append(document.createTextNode(r.n
        ? `${i + 1}. ${r.n} · ${r.s.toLocaleString('en-US')} · wave ${r.w}${withDate && r.d ? ` · ${fmtDay(r.d)}` : ''}`
        : `${i + 1}. ${r.s.toLocaleString('en-US')} · wave ${r.w} · ${r.d}`));
      return li;
    }));
    ol.hidden = !list.length;
  };
  const paintTabs = () => { for (const b of d.querySelectorAll('[data-tab]')) b.setAttribute('aria-pressed', String(b.dataset.tab === tab)); };
  const mineIn = (list) => (postedName ? (list || []).findIndex((e) => e.n.toLowerCase() === postedName.toLowerCase()) : -1);
  const showTab = () => rows(tab === 'today' ? todayCache || [] : allCache || [], mineIn(tab === 'today' ? todayCache : allCache), tab === 'all');
  async function board() {
    try {
      const r = await fetch(`${BOARD}/top?seed=${DAY}`, { cache: 'no-store' });
      if (!r.ok) return null;
      const j = await r.json();
      return Array.isArray(j.top) ? j.top.filter((e) => e && Number.isFinite(e.s)).slice(0, 10) : null;
    } catch { return null; }
  }
  async function boardAll() {
    try {
      const r = await fetch(`${BOARD}/alltime`, { cache: 'no-store' });
      if (!r.ok) return null;
      const j = await r.json();
      return Array.isArray(j.top) ? j.top.filter((e) => e && Number.isFinite(e.s)).slice(0, 10) : null;
    } catch { return null; }
  }
  async function post(run, name) {
    const form = $('[data-post-form]'), posted = $('[data-posted-as]'), b = $('[data-post]'), addr = addrFor();
    keepName(name);
    form.hidden = true; posted.hidden = false;
    const av = $('[data-posted-avatar]');
    if (addr) { av.src = walletAvatarSrc(addr); av.dataset.pfp = addr; av.hidden = false; } else { av.hidden = true; delete av.dataset.pfp; }
    $('[data-posted-name]').textContent = name;
    $('[data-posted-rank]').textContent = ' · posting…';
    try {
      const r = await fetch(`${BOARD}/score`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ seed: DAY, name, log: run.log, ...(addr ? { addr } : {}) }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !Array.isArray(j.top)) throw new Error(j.error || 'no');
      postedName = name;
      todayCache = j.top; if (Array.isArray(j.allTop)) allCache = j.allTop;
      $('[data-posted-rank]').textContent = j.rank ? ` · rank ${j.rank} today` : ' · posted';
      $('[data-tabs]').hidden = false;
      tab = 'today'; paintTabs(); showTab();
    } catch {
      posted.hidden = true; form.hidden = false;
      b.disabled = false; b.textContent = 'Could not post: try again';
    }
  }
  function start() {
    sfx.arm(); // a real user gesture (this click), so the browser lets sound on by default actually begin
    if (state === 'over' || state === 'title') reset();
    state = 'run';
    $('[data-card]').hidden = true;
    last = performance.now(); acc = 0;
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(tick);
  }
  function pause() {
    if (state !== 'run') return;
    state = 'paused';
    say('Paused', 'Your game is paused.', 'Resume');
  }
  async function over() {
    state = 'over';
    pic = null;
    sfx.over();
    try { if (S.score >= best) localStorage.setItem(HI, String(best)); } catch { }
    const top = S.score && S.score >= best;
    const n = S.score.toLocaleString('en-US');
    const combo = S.maxMult > 1 ? `, ×${S.maxMult} combo` : '';
    const line = `${top ? 'New best' : 'Score'}: ${n} · wave ${S.wave}${combo}`;
    const text = S.score ? `${top ? 'New best' : 'Score'}: ${n} on Q-Day (wave ${S.wave}${combo}).\n\nBack up your keys, play qday, and chill:` : null;
    const runs = S.score ? [...loadRuns(), { s: S.score, w: S.wave, d: DAYS }].sort((a, b) => b.s - a.s).slice(0, 5) : loadRuns();
    if (S.score) saveRuns(runs);
    currentRun = { score: S.score, wave: S.wave, log };
    $('[data-tabs]').hidden = true;
    rows(runs, runs.findIndex((r) => r.s === S.score && r.d === DAYS));
    $('[data-posting]').hidden = !S.score;
    // a saved profile is sticky and comes first; a first-time player with a connected .wei name gets that as their profile instead of typing one
    const nm = S.score ? savedName() || weiNameOf() || '' : '';
    if (nm) {
      // a known name (saved, or the connected account's .wei name): post this run under it straight away, nothing to type
      post(currentRun, nm);
    } else if (S.score) {
      $('[data-post-form]').hidden = false;
      $('[data-posted-as]').hidden = true;
      $('[data-name]').value = '';
      Object.assign($('[data-post]'), { disabled: false, textContent: 'Post to today’s board' });
    }
    say(`Q-<em>Day</em>`, line, 'Play again', text, null, S.score || null);
    if (!S.score) return;
    const c = await poster({ score: S.score, wave: S.wave }).catch(() => null);
    if (!c || state !== 'over' || S.score !== currentRun.score) return;
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    if (blob) pic = new File([blob], 'qday-score.png', { type: 'image/png' });
    say(`Q-<em>Day</em>`, line, 'Play again', text, c.toDataURL('image/png'), S.score || null);
  }

  // The player's inputs for one step, recorded (when they change) so the server can replay the run. The aim is rounded to 6 px: what the ship follows is what is recorded.
  function inputs() {
    const dir = (keys.has('ArrowLeft') || keys.has('a') ? -1 : 0) + (keys.has('ArrowRight') || keys.has('d') ? 1 : 0);
    const a = aim === null ? -1 : Math.max(0, Math.min(LW, Math.round(aim / 6) * 6));
    const fire = firing || keys.has(' ') || keys.has('ArrowUp') || keys.has('w') ? 1 : 0;
    const got = hold(S.steps, held, { dir, aim: a, fire });
    const sig = `${got.dir},${got.aim},${got.fire}`;
    if (sig !== lastIn) { lastIn = sig; log.push([S.steps, got.dir, got.aim, got.fire]); }
    held = got;
    S.dir = got.dir; S.aim = got.aim < 0 ? null : got.aim; S.fire = !!got.fire;
  }
  function frame() {
    inputs();
    step(S);
    for (const e of S.ev) {
      if (e.t === 'march') sfx.march();
      else if (e.t === 'shot') sfx.shot();
      else if (e.t === 'hit') { sfx.hit(); burst(e.x, e.y, artFor(e.a)); hud(); }
      else if (e.t === 'bossKill') { sfx.boss(); burst(e.x, e.y, zombis[e.m % zombis.length], 40); hud(); }
      else if (e.t === 'hurt') sfx.hurt();
      else if (e.t === 'power') sfx.power();
      else if (e.t === 'wave') { sfx.wave(); hud(); }
      else if (e.t === 'burst') burst(e.x, e.y, ETH, e.n);
      else if (e.t === 'banner') banner = { x: e.x, y: e.y, t: e.ttl, text: e.text };
    }
    if (S.over) over();
  }
  const KINDS = { rapid: ['R', '#ffd166'], spread: ['S', '#9fb3ff'], life: ['+', '#ff7a8a'] };
  function draw(now, dt) {
    g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, cv.width, cv.height); g.restore();
    g.fillStyle = '#0b0e13'; g.fillRect(0, 0, W, H);
    g.save(); g.beginPath(); g.rect(0, 0, W, H); g.clip();
    g.fillStyle = '#EDE5CF';
    for (const s of stars) { s.y += s.v * dt; if (s.y > H) s.y = 0; g.globalAlpha = 0.25 + s.s * 0.25; g.fillRect(s.x, s.y, s.s, s.s); }
    g.globalAlpha = 1;
    const u = S.u, f = S.fleet;
    for (const a of S.aliens) if (a.alive) {
      const p = at(S, a), art = artFor(a), bob = (f.frame + a.k) % 2 ? 2 : 0, h = Math.min(u, u * (art.height / art.width)), w = h * (art.width / art.height);
      g.drawImage(art, p.x + (u - w) / 2, p.y + bob + (u - h) / 2, w, h);
    }
    const B = S.boss;
    if (B) { const m = zombis[B.m % zombis.length], h = Math.min(B.w, B.w * (m.height / m.width)), w = h * (m.width / m.height); g.drawImage(m, B.x + (B.w - w) / 2, B.y + (B.h - h) / 2, w, h); }
    for (const s of S.shields) if (s.hp > 0) { g.fillStyle = s.hp > 1 ? '#8fcf9a' : 'rgba(143,207,154,.45)'; g.fillRect(s.x + 0.5, s.y + 0.5, s.c - 1, s.c - 1); }
    g.fillStyle = '#ff5a4a';
    for (const b of S.bombs) { g.fillRect(b.x - 2, b.y, 4, 4); g.fillRect(b.x, b.y + 4, 2, 3); g.fillRect(b.x - 2, b.y + 7, 4, 3); }
    g.fillStyle = '#9fb3ff';
    for (const s of S.shots) g.fillRect(s.x - 1.5, s.y, 3, 12);
    for (const d of S.drops) {
      const [ch, col] = KINDS[d.kind];
      g.fillStyle = col; g.fillRect(d.x - 9, d.y - 9, 18, 18);
      g.fillStyle = '#07090c'; g.font = `600 13px ${css('--mono') || 'monospace'}`; g.textAlign = 'center'; g.fillText(ch, d.x, d.y + 4.5);
    }
    const sh = S.ship;
    if (state === 'run' || state === 'paused') {
      if (!(S.t < S.hurtUntil && ((S.t * 11) | 0) % 2)) g.drawImage(ETH, sh.x - sh.w / 2, sh.y - sh.w / 2, sh.w, sh.w);
      for (let i = 0; i < S.lives - 1; i++) g.drawImage(ETH, 10 + i * 22, H - 26, 18, 18);
    }
    for (const b of bits) { b.x += b.vx * dt; b.y += b.vy * dt; b.vy += 220 * dt; b.life -= dt; g.globalAlpha = Math.max(0, Math.min(1, b.life * 2)); g.fillStyle = b.c; g.fillRect(b.x, b.y, 3, 3); }
    g.globalAlpha = 1;
    bits = bits.filter((b) => b.life > 0);
    if (banner) {
      banner.t -= dt;
      g.globalAlpha = Math.max(0, Math.min(1, banner.t * 2)); g.fillStyle = '#EDE5CF'; g.textAlign = 'center';
      g.font = `400 ${banner.text.startsWith('Wave') ? 46 : 26}px ${css('--serif') || 'serif'}`;
      g.fillText(banner.text, banner.x, banner.y); g.globalAlpha = 1;
      if (banner.t <= 0) banner = null;
    }
    g.fillStyle = 'rgba(143,207,154,.35)'; g.fillRect(0, H - 6, W, 1);
    if (state === 'run' || state === 'paused') {
      g.textAlign = 'left'; g.font = `500 13px ${css('--mono') || 'monospace'}`;
      let ty = 18;
      if (mult(S) > 1) { g.fillStyle = '#EDE5CF'; g.fillText(`×${mult(S)} combo`, 10, ty); ty += 17; }
      for (const [t, n, col] of [['Rapid', S.rapid, '#ffd166'], ['Triple', S.spread, '#9fb3ff']]) if (n > 0) { g.fillStyle = col; g.fillRect(10, ty - 8, Math.min(1, n / 9) * 54, 4); g.fillText(t, 70, ty - 3); ty += 17; }
    }
    g.restore();
  }
  function tick(now) {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (state === 'run') {
      acc += dt;
      while (acc >= STEP && state === 'run') { acc -= STEP; frame(); }
    } else acc = 0;
    draw(now, state === 'run' || state === 'over' ? Math.min(0.05, dt) : 0);
    if (state === 'run' || bits.length || banner) raf = requestAnimationFrame(tick);
  }

  $('[data-go]').addEventListener('click', start);
  // On a phone the share sheet takes the picture too (pick X, and the post has it); elsewhere the link opens X with the words.
  $('[data-share]').addEventListener('click', (e) => {
    const a = e.currentTarget;
    if (!touch || !pic || !navigator.canShare?.({ files: [pic] })) return;
    e.preventDefault();
    navigator.share({ files: [pic], text: `${a.dataset.text} ${SHARE_URL}` }).catch((err) => { if (err?.name !== 'AbortError') window.open(a.href, '_blank', 'noopener'); });
  });
  $('[data-close]').addEventListener('click', () => d.close());
  $('[data-back]').addEventListener('click', (e) => { e.preventDefault(); d.close(); document.getElementById('p-make')?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' }); });
  $('[data-post]').addEventListener('click', () => {
    const name = cleanName($('[data-name]').value);
    if (!name) { $('[data-name]').focus(); return; }
    if (currentRun) post(currentRun, name);
  });
  $('[data-change]').addEventListener('click', () => {
    $('[data-posted-as]').hidden = true;
    $('[data-post-form]').hidden = false;
    $('[data-name]').value = postedName || savedName();
    $('[data-name]').focus();
    Object.assign($('[data-post]'), { disabled: false, textContent: 'Post to today’s board' });
  });
  for (const b of d.querySelectorAll('[data-tab]')) b.addEventListener('click', async () => {
    const kind = b.dataset.tab;
    if (kind === tab) return;
    if (kind === 'all' && allCache === null) { b.disabled = true; allCache = (await boardAll()) || []; b.disabled = false; }
    tab = kind; paintTabs(); showTab();
  });
  $('[data-sound]').addEventListener('click', (e) => {
    const on = sfx.toggle(), b = e.currentTarget;
    b.innerHTML = on ? ICON.on : ICON.off;
    b.setAttribute('aria-pressed', String(on));
    b.setAttribute('aria-label', on ? 'Sound off' : 'Sound on');
  });
  d.addEventListener('close', () => { pause(); keys.clear(); firing = false; });
  // (the window may have changed size while it was closed)
  d.addEventListener('qd-open', () => { size(); draw(performance.now(), 0); });
  d.addEventListener('keydown', (e) => {
    if (e.target.closest('input')) return;
    if (e.target.closest('button') && (e.key === ' ' || e.key === 'Enter')) return;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (k === 'p') { state === 'run' ? pause() : state === 'paused' && start(); return; }
    if ((k === ' ' || k === 'Enter') && state !== 'run') { e.preventDefault(); start(); return; }
    if ([' ', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'a', 'd', 'w'].includes(k)) { e.preventDefault(); keys.add(k); }
  });
  d.addEventListener('keyup', (e) => keys.delete(e.key.length === 1 ? e.key.toLowerCase() : e.key));
  const point = (e) => { const b = cv.getBoundingClientRect(); aim = (e.clientX - b.left - ox) / k; };
  cv.addEventListener('pointerdown', (e) => { cv.setPointerCapture(e.pointerId); point(e); firing = true; });
  cv.addEventListener('pointermove', (e) => { if (firing || e.pointerType === 'mouse') point(e); });
  for (const t of ['pointerup', 'pointercancel']) cv.addEventListener(t, () => { firing = false; if (touch) aim = null; });
  cv.addEventListener('pointerleave', () => { if (!firing) aim = null; });
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
  addEventListener('resize', () => { if (d.open) { size(); if (state !== 'run') draw(performance.now(), 0); } });

  d.showModal();
  size();
  reset();
  draw(performance.now(), 0);
  $('[data-go]').focus();
  board().then((list) => { if (list?.length && state === 'title') { todayCache = list; tab = 'today'; paintTabs(); $('[data-tabs]').hidden = false; rows(list, -1); } });
}
