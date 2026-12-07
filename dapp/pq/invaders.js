// Q-Day: the zorgs and zombis of the tacit crowd, marching on Ethereum. Two parts, both loaded only after the page is up:
// - sky(): a faint formation stepping down behind the page. It draws only on each step, stops while a phrase is on screen
//   (the page sets <html data-quiet>), in a hidden tab, and for anyone whose system asks for reduced motion.
// - play(): the game, in its own dialog. The ETH ship holds the bottom behind lattice shields. Sound is on by default (a button turns it off and
//   it stays off), and is made here with Web Audio (bell chimes), so nothing else is downloaded.
// The art is the crowd's own: the zorg SVGs are read rectangle by rectangle, the zombi pictures have their frame and background cut away.

const ZORGS = [7, 42, 100, 1337, 2500, 0, 69, 420, 777, 1000, 3000, 6969, 9999].map((n) => `/crowd/art/zorg-${n}.svg`);
const ZOMBIS = ['era-1', 'era-500', 'era-2500', 'era-7777', 'era-10000', 'zorg-1', 'zorg-5', 'zorg-11', 'zorg-14', 'zorg-15', 'zorg-57', 'zorgified'].map((n) => `/zombi/assets/nft/${n}.png`);
import { LW, LH, STEP, newSim, step, at, mult, limiter } from '/pq/sim.js?cb=545bcb37';
import { walletAvatarSrc, walletMasked } from '/wallet-avatar.js?cb=434041ab';
import { watchPfps } from '/pfp.js?cb=2d28dd31';
const HI = 'pq-qday-hi', RUNS = 'pq-qday-runs', NAME = 'pq-qday-name', DAYBEST = 'pq-qday-day';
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
// (a failed load is forgotten, so asking again tries again instead of handing back the same failure)
const art = () => (ART ||= Promise.all([Promise.all(ZORGS.map(zorg)), Promise.all(ZOMBIS.map((u) => zombi(u).catch(() => null)))])
  .then(([z, m]) => ({ zorgs: z, zombis: m.filter(Boolean) }))
  .catch((e) => { ART = null; throw e; }));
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
.qd { width: min(720px, 100vw); height: min(860px, 100dvh); max-width: 100vw; max-height: 100dvh; padding: 0; border: 1px solid var(--hair-2); border-radius: 22px; background: #07090c; color: #EDE5CF; overflow: hidden; box-shadow: var(--float); overscroll-behavior: contain; }
.qd::backdrop { background: rgba(0,0,0,.72); }
.qd [hidden] { display: none !important; }
html:has(dialog.qd[open]) { overflow: hidden; overscroll-behavior: none; }
.qd-in { position: relative; display: flex; flex-direction: column; height: 100%; }
.qd-top { display: flex; align-items: center; gap: 12px; padding: max(12px, env(safe-area-inset-top)) max(14px, env(safe-area-inset-right)) 10px max(18px, env(safe-area-inset-left)); font: 500 12px/1 var(--mono); letter-spacing: .08em; text-transform: uppercase; color: #A39B85; }
.qd-top i { font-style: normal; }
.qd-top b { color: #EDE5CF; font-weight: 500; font-variant-numeric: tabular-nums; }
.qd-top .sp { flex: 1; }
.qd-top button { display: grid; place-items: center; flex: none; width: 40px; height: 40px; border: 1px solid rgba(237,229,207,.2); border-radius: 12px; background: none; color: #EDE5CF; cursor: pointer; font: 20px/1 var(--mono); }
.qd-top button[hidden] { display: none; }
.qd-top button svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.qd-stage { position: relative; flex: 1; min-height: 0; }
.qd canvas { position: absolute; inset: 0; width: 100%; height: 100%; touch-action: none; cursor: crosshair; display: block; background: #0b0e13; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
.qd-card { position: absolute; inset: 0; display: flex; flex-direction: column; gap: 18px; padding: 14px 16px max(18px, env(safe-area-inset-bottom)); text-align: center; background: rgba(7,9,12,.9); overflow-y: auto; overscroll-behavior: contain; }
.qd-card[hidden] { display: none; }
.qd-hero { display: flex; flex: none; flex-direction: column; align-items: center; gap: 12px; min-width: 0; margin-block: auto; }
.qd-card.has-board .qd-hero { margin-block: 0; }
.qd-card [data-shot] { width: min(280px, 100%); aspect-ratio: 1200 / 630; border: 1px solid rgba(237,229,207,.2); border-radius: 12px; }
.qd-card [data-shot][hidden] { display: none; }
.qd-card .save { color: #A39B85; font: 13px/1 var(--mono); text-underline-offset: 3px; }
.qd-card h2 { margin: 0; font: 400 clamp(52px, 12vw, 88px)/.9 var(--serif); letter-spacing: -.03em; }
.qd-card h2 em { color: #A39B85; }
.qd-card p { margin: 0; max-width: 26em; color: #A39B85; font: 14px/1.5 var(--mono); }
.qd-card .btns { display: flex; flex-wrap: wrap; justify-content: center; gap: 10px; }
.qd-card .go { min-width: 170px; min-height: 52px; padding: 0 22px; border: 0; border-radius: 14px; background: #EDE5CF; color: #07090c; font: 500 15px/1 var(--sans, var(--mono)); cursor: pointer; }
.qd-card .go:disabled { opacity: .55; cursor: default; }
.qd-card .share { display: inline-flex; align-items: center; justify-content: center; gap: 9px; min-width: 150px; min-height: 52px; padding: 0 18px; border: 1px solid rgba(237,229,207,.3); border-radius: 14px; color: #EDE5CF; font: 500 14px/1 var(--sans, var(--mono)); text-decoration: none; }
.qd-card .share[hidden] { display: none; }
.qd-card .share:hover { border-color: #EDE5CF; }
.qd-card .share svg { width: 15px; height: 15px; fill: currentColor; }
.qd-card:not([data-mode="over"]) [data-posting] { display: none; }
.qd-card .post { display: flex; flex-direction: column; align-items: center; gap: 8px; }
.qd-card .posted-as { margin: 0; color: #A39B85; font: 13px/1.5 var(--mono); }
.qd-card .posted-as b { color: #EDE5CF; font-weight: 500; }
.qd-card .posted-as img.avatar { width: 16px; height: 16px; margin-right: 5px; border-radius: 4px; image-rendering: pixelated; vertical-align: -3px; }
.qd-card .linklike { padding: 0; border: 0; background: none; color: inherit; font: inherit; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
.qd-card .post-form { display: flex; gap: 8px; justify-content: center; width: 100%; max-width: 380px; }
.qd-card .post-form input { flex: 1 1 130px; min-width: 0; min-height: 44px; padding: 0 12px; border: 1px solid rgba(237,229,207,.3); border-radius: 12px; background: none; color: #EDE5CF; font: 16px/1 var(--mono); }
.qd-card .post-form button { flex: none; min-height: 44px; padding: 0 14px; border: 1px solid rgba(237,229,207,.3); border-radius: 12px; background: none; color: #EDE5CF; font: 500 14px/1 var(--sans, var(--mono)); cursor: pointer; }
.qd-card .post-form button:disabled { opacity: .6; cursor: default; }
.qd-card .poststatus { min-height: 0; color: #ff9a8a; font-size: 12px; }
.qd-card .poststatus:empty { display: none; }
.qd-board { display: flex; flex: 0 1 auto; flex-direction: column; gap: 8px; min-width: 0; text-align: left; }
.qd-board[hidden] { display: none; }
.qd-bh { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.qd-card .tabs { display: flex; gap: 6px; }
.qd-card .tabs[hidden] { display: none; }
.qd-card .tab { padding: 6px 13px; border: 1px solid rgba(237,229,207,.25); border-radius: 999px; background: none; color: #A39B85; font: 500 11px/1 var(--mono); letter-spacing: .06em; text-transform: uppercase; cursor: pointer; }
.qd-card .tab[aria-pressed="true"] { color: #07090c; background: #EDE5CF; border-color: #EDE5CF; }
.qd-card .qd-count { color: #A39B85; font: 11px/1 var(--mono); letter-spacing: .04em; }
.qd-list { position: relative; margin: 0; padding: 0; list-style: none; height: min(44dvh, 330px); min-height: 150px; overflow-y: auto; overscroll-behavior: contain; -webkit-overflow-scrolling: touch; border: 1px solid rgba(237,229,207,.14); border-radius: 12px; background: rgba(237,229,207,.025); scrollbar-width: thin; scrollbar-color: rgba(237,229,207,.3) transparent; }
.qd-list:focus-visible { outline: 2px solid rgba(159,179,255,.7); outline-offset: 2px; }
.qd-list li { display: grid; grid-template-columns: 2.6em 16px minmax(0, 1fr) auto 3.4em; align-items: center; gap: 8px; box-sizing: border-box; height: 34px; padding: 0 12px 0 8px; border-bottom: 1px solid rgba(237,229,207,.06); color: #A39B85; font: 13px/1 var(--mono); }
.qd-list li:last-child { border-bottom: 0; }
.qd-list .rk { text-align: right; font-variant-numeric: tabular-nums; opacity: .85; }
.qd-list .nm { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #EDE5CF; }
.qd-list .sc { color: #EDE5CF; text-align: right; font-variant-numeric: tabular-nums; }
.qd-list .wv { text-align: right; font-size: 11px; opacity: .7; }
.qd-list .avatar { width: 16px; height: 16px; border-radius: 4px; image-rendering: pixelated; }
.qd-list li.p1 .rk { color: #ffd166; opacity: 1; }
.qd-list li.p2 .rk { color: #d3dbea; opacity: 1; }
.qd-list li.p3 .rk { color: #e0a070; opacity: 1; }
.qd-list li.me { position: sticky; top: 0; bottom: 0; z-index: 1; background: #1a2231; box-shadow: inset 0 0 0 1px rgba(159,179,255,.5); }
.qd-list li.qd-note { display: block; height: auto; padding: 16px 12px; border: 0; text-align: center; line-height: 1.5; }
.qd-card .qd-nudge { min-height: 1.4em; max-width: none; color: #A39B85; font: 12px/1.4 var(--mono); text-align: center; }
.qd-foot { display: flex; flex: none; flex-direction: column; align-items: center; gap: 8px; }
.qd-card .back { color: #EDE5CF; font: 500 13px/1 var(--mono); text-underline-offset: 3px; }
.qd-card .keys { font-size: 12px; opacity: .8; }
.qd-card[data-mode="paused"] .qd-links { display: none; }
@media (min-width: 680px) {
  .qd-card { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); grid-template-rows: minmax(0, 1fr) auto; column-gap: 22px; row-gap: 14px; padding: 22px; }
  .qd-hero { min-height: 0; margin-block: 0; justify-content: flex-start; overflow-y: auto; }
  .qd-hero::before, .qd-hero::after { content: ''; flex: 1 0 0; }
  .qd-card:not(.has-board) .qd-hero { grid-column: 1 / -1; }
  .qd-board { grid-column: 2; min-height: 0; }
  .qd-list { flex: 1; height: auto; min-height: 0; }
  .qd-foot { grid-column: 1 / -1; }
}
@media (min-width: 680px) and (max-height: 560px) {
  .qd-card { padding: 12px 16px; row-gap: 8px; }
  .qd-card h2 { font-size: 52px; }
  .qd-card [data-shot] { width: min(200px, 100%); }
  .qd-links { display: none; }
}
@media (max-width: 440px) {
  .qd-top { gap: 8px; padding-left: max(12px, env(safe-area-inset-left)); font-size: 11px; letter-spacing: .03em; }
  .qd-top .qd-hw i, .qd-top .qd-hb i { display: none; }
  .qd-top .qd-hw b::before { content: 'W'; }
  .qd-top .qd-hb b::before { content: '★ '; }
  .qd-top button { width: 36px; height: 36px; border-radius: 10px; }
  .qd-list li { grid-template-columns: 2.4em 16px minmax(0, 1fr) auto 3em; gap: 6px; }
}
@media (max-width: 560px) { .qd { border-radius: 0; border: 0; width: 100vw; height: 100dvh; } .qd-card[data-mode="over"] h2, .qd-card[data-mode="paused"] h2 { font-size: 48px; } }
`;
const ICON = {
  off: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M17 9l4 6M21 9l-4 6"/></svg>',
  on: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/></svg>',
  pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 5v14M15.5 5v14"/></svg>',
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5l10 6.5-10 6.5z"/></svg>',
};

let open = null, acct = null, weiNameOf = () => '';
const SHARE_URL = `${location.origin}/pq/#qday`;
// A shared score carries a challenge in the link's own hash, read only the first time the game opens on a page load: `#qday?beat=1234`.
const beatHash = /^#qday\?(.+)/.exec(location.hash);
const beatScore = beatHash ? Number(new URLSearchParams(beatHash[1]).get('beat')) || 0 : 0;
const ROW = 34, SHOWN = 200, DRAG_GAIN = 1.5, COUNT_MS = 1800;
const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls, ...(text == null ? {} : { textContent: text }) });
const nf = (n) => Number(n).toLocaleString('en-US');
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
    <div class="qd-top"><span class="qd-hs"><i>Score</i> <b data-score>0</b></span><span class="qd-hw"><i>Wave</i> <b data-wave>1</b></span><span class="sp"></span><span class="qd-hb"><i>Best</i> <b data-hi>0</b></span>
      <button type="button" data-pause hidden aria-label="Pause">${ICON.pause}</button><button type="button" data-sound aria-label="Sound off" aria-pressed="true">${ICON.on}</button><button type="button" data-close aria-label="Close">×</button></div>
    <div class="qd-stage"><canvas></canvas>
    <div class="qd-card" data-card data-mode="title">
      <div class="qd-hero"><h2>Q-<em>Day</em></h2><p data-say>Hold the line for Ethereum.</p>
        <img data-shot alt="" hidden>
        <div class="post" data-posting hidden>
          <p class="posted-as" data-posted-as hidden><img class="avatar" data-posted-avatar alt="" hidden>Posted as <b data-posted-name></b><span data-posted-rank></span> · <button type="button" class="linklike" data-change>change name</button></p>
          <div class="post-form" data-post-form><input data-name maxlength="16" autocomplete="off" enterkeyhint="send" placeholder="Your name" aria-label="Your name for the board"><button type="button" data-post>Post to today’s board</button></div>
          <p class="poststatus" role="status" data-poststatus></p>
        </div>
        <div class="btns"><button class="go" type="button" data-go disabled>Loading…</button>
          <a class="share" data-share target="_blank" rel="noopener noreferrer" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z"/></svg>Share your score</a></div>
        <a class="save" data-save download="qday-score.png" hidden>Save the picture</a>
      </div>
      <section class="qd-board" data-boardbox hidden aria-label="Leaderboard">
        <div class="qd-bh"><div class="tabs" data-tabs><button type="button" class="tab" data-tab="today" aria-pressed="true">Today</button><button type="button" class="tab" data-tab="all" aria-pressed="false">All-time</button></div><span class="qd-count" data-count></span></div>
        <ol class="qd-list" data-runs tabindex="0" aria-label="Leaderboard, scroll for more players"></ol>
        <p class="qd-nudge" data-nudge aria-live="polite"></p>
      </section>
      <div class="qd-foot"><p class="keys" data-keys></p>
        <div class="qd-foot qd-links"><a class="back" href="#p-make" data-back>Create your quantum-safe key →</a>
        <a class="back" href="/shop/" target="_blank" rel="noopener noreferrer">Own a zOrg or Zombi →</a></div></div></div></div></div>`;
  document.body.append(d);
  open = d;
  d.showModal(); // up at once: the art loads behind it, and Start waits for it
  const $ = (s) => d.querySelector(s);
  const cv = $('canvas'), g = cv.getContext('2d'), go = $('[data-go]');
  const sfx = sound();
  const sb = $('[data-sound]');
  sb.innerHTML = sfx.on ? ICON.on : ICON.off;
  sb.setAttribute('aria-pressed', String(sfx.on));
  sb.setAttribute('aria-label', sfx.on ? 'Sound off' : 'Sound on');
  const touch = matchMedia('(pointer: coarse)').matches, calm = reduced();
  const MONO = css('--mono') || 'monospace', SERIF = css('--serif') || 'serif'; // read once: reading a style every frame makes the browser recalculate styles every frame
  $('[data-keys]').textContent = touch ? 'Drag anywhere to steer. Hold to fire.' : '← → to move · Space to fire · P to pause';
  const buzz = (ms) => { if (touch && !calm) try { navigator.vibrate?.(ms); } catch { } };
  watchPfps(); // a connected wallet's board picture is the same Zombi, Zorgified Zombi or zOrg it has chosen everywhere else on the site, once it resolves
  // (a browser that blocks storage plays on, without a saved best)
  const saved = () => { try { const n = Number(localStorage.getItem(HI)); return Number.isFinite(n) && n > 0 ? n : 0; } catch { return 0; } };
  let best = saved();
  $('[data-hi]').textContent = nf(best);

  let zorgs = [], zombis = [], zorgSet = new Set(), ready = false;
  let W = LW, H = LH;
  let S = newSim(DAY), bits = [], stars = [], banner = null, keys = new Set(), aim = null, firing = false, drag = null, last = 0, raf = 0, acc = 0, ox = 0, oy = 0, k = 1, devScale = 1;
  let log = [], lastIn = '', held = { dir: 0, aim: -1, fire: 0 }, hold = limiter(), cdUntil = 0, overAt = 0, sprites = new WeakMap();
  const now0 = new Date(), DAYS = now0.toISOString().slice(0, 10);
  $('[data-say]').textContent = beatScore
    ? `Today's to beat: ${nf(beatScore)}. Same waves for everyone.`
    : `Daily run ${DAYS}: the same waves for everyone. Chain hits for a bigger multiplier, catch the drops.`;
  const loadRuns = () => { try { const a = JSON.parse(localStorage.getItem(RUNS) || '[]'); return Array.isArray(a) ? a.filter((r) => r && Number.isFinite(r.s)).slice(0, 5) : []; } catch { return []; } };
  const saveRuns = (a) => { try { localStorage.setItem(RUNS, JSON.stringify(a)); } catch { } };
  const savedName = () => { try { return String(localStorage.getItem(NAME) || '').slice(0, 16); } catch { return ''; } };
  const keepName = (v) => { try { localStorage.setItem(NAME, v); } catch { } };
  // the best this device has had posted today under a name: a run that does not beat it cannot change the boards, so it is not sent
  const dayBest = (n) => { try { const v = JSON.parse(localStorage.getItem(DAYBEST) || '{}'); return v.d === DAY && String(v.n).toLowerCase() === String(n).toLowerCase() && Number.isFinite(v.s) ? v.s : 0; } catch { return 0; } };
  const keepDay = (n, s) => { try { localStorage.setItem(DAYBEST, JSON.stringify({ d: DAY, n, s: Math.max(s, dayBest(n)) })); } catch { } };
  const cleanName = (v) => String(v || '').trim().replace(/[^\w .-]/g, '').slice(0, 16);
  const fmtDay = (d) => (/^\d{8}$/.test(String(d)) ? String(d).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3') : String(d));
  // every alien its own pick, by its row and column (not just its row: a whole row used to show one repeated sprite) and the wave, so one screen already shows most of the cast
  const artFor = (a) => (a.top && zombis.length ? zombis[(a.k + a.wave - 1) % zombis.length] : zorgs[(a.r * 6 + a.k + a.wave - 1) % zorgs.length]);

  function size() {
    const r = Math.min(devicePixelRatio || 1, 2), b = cv.getBoundingClientRect();
    cv.width = Math.max(1, Math.round(b.width * r)); cv.height = Math.max(1, Math.round(b.height * r));
    k = Math.min(b.width / LW, b.height / LH) || 1;
    ox = (b.width - LW * k) / 2; oy = (b.height - LH * k) / 2;
    devScale = r * k; sprites = new WeakMap();
    g.setTransform(r * k, 0, 0, r * k, r * ox, r * oy);
    g.imageSmoothingEnabled = false;
    stars = Array.from({ length: 70 }, () => ({ x: Math.random() * W, y: Math.random() * H, s: Math.random() * 1.4 + 0.3, v: Math.random() * 14 + 4 }));
  }
  // A picture at the size it is drawn at, made once: a frame then copies pixels instead of shrinking a 192 px photo sixty times over.
  // The zorgs are 64 px pixel art and stay hard-edged; the zombis are cut from bigger pictures and are smoothed down.
  function sprite(src, w, h) {
    const pw = Math.max(1, Math.round(w * devScale)), ph = Math.max(1, Math.round(h * devScale)), key = `${pw}x${ph}`;
    let by = sprites.get(src);
    if (!by) sprites.set(src, (by = new Map()));
    let c = by.get(key);
    if (!c) {
      c = canvas(pw, ph);
      const cg = c.getContext('2d');
      cg.imageSmoothingEnabled = src === ETH ? false : !zorgSet.has(src);
      cg.imageSmoothingQuality = 'high';
      cg.drawImage(src, 0, 0, pw, ph);
      by.set(key, c);
    }
    return c;
  }
  function reset() {
    S = newSim(DAY); bits = []; banner = null; acc = 0; log = []; lastIn = ''; held = { dir: 0, aim: -1, fire: 0 }; hold = limiter();
    hud();
  }
  function hud() {
    $('[data-score]').textContent = nf(S.score);
    $('[data-wave]').textContent = S.wave;
    if (S.score > best) { best = S.score; $('[data-hi]').textContent = nf(best); }
  }
  function burst(x, y, src, n = 22) {
    const pal = src ? palette(src) : ['#EDE5CF'];
    if (calm) n = Math.ceil(n / 4);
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
  const setState = (s) => {
    state = s;
    const b = $('[data-pause]'), stopped = s === 'paused', live = s === 'run' || s === 'count';
    b.hidden = !(live || stopped);
    b.innerHTML = stopped ? ICON.play : ICON.pause;
    b.setAttribute('aria-label', stopped ? 'Resume' : 'Pause');
  };
  function say(mode, title, line, button, share = null, shot = null, challenge = null) {
    const a = $('[data-share]'), card = $('[data-card]');
    card.dataset.mode = mode;
    a.hidden = !share;
    if (share) a.href = `https://x.com/intent/post?${new URLSearchParams({ text: share, url: challenge ? `${SHARE_URL}?beat=${challenge}` : SHARE_URL })}`;
    a.dataset.text = share || '';
    $('[data-shot]').hidden = !shot;
    $('[data-save]').hidden = !shot || touch;
    if (shot) { $('[data-shot]').src = shot; $('[data-save]').href = shot; }
    card.querySelector('h2').innerHTML = title;
    $('[data-say]').textContent = line;
    go.textContent = button;
    card.hidden = false;
    go.focus({ preventScroll: true });
  }
  // ── the boards (the server replays the run, so only a score the rules really give is listed): today's, and the best ever, one per name ──
  // Up to 200 players each, scrolled in place: the player's own row is found and centred, and stays pinned to the edge of the list while it is out of view.
  let tab = 'today', postedName = null, currentRun = null, postSeq = 0;
  const boards = { today: null, all: null }, busy = { today: false, all: false }, fetched = { today: 0, all: 0 };
  // The address a run is posted under, when a wallet is connected and the site's own balance-masking choice for it is not on (the same
  // choice the rest of the site already honours): never required, only a label next to the name, exactly as the site draws it elsewhere.
  const addrFor = () => (acct && !walletMasked(acct) ? acct.toLowerCase() : null);
  const you = () => String(postedName || savedName() || weiNameOf() || '').toLowerCase();
  const mineIn = (list) => { const y = you(); return y ? (list || []).findIndex((e) => e.n && e.n.toLowerCase() === y) : -1; };
  const validRows = (a) => (Array.isArray(a) ? a.filter((e) => e && Number.isFinite(e.s) && typeof e.n === 'string').slice(0, SHOWN) : []);
  const asBoard = (j) => (Array.isArray(j?.top) ? { list: validRows(j.top), total: Math.max(Number(j.total) || 0, j.top.length) } : null);
  const paintTabs = () => { for (const b of d.querySelectorAll('[data-tab]')) b.setAttribute('aria-pressed', String(b.dataset.tab === tab)); };
  function row(r, i, me, all) {
    const li = el('li', `${i < 3 ? `p${i + 1}` : ''}${me ? ' me' : ''}`.trim());
    li.title = `Wave ${r.w}`;
    li.append(el('span', 'rk', i + 1));
    if (r.addr) { const av = Object.assign(el('img', 'avatar'), { alt: '', src: walletAvatarSrc(r.addr) }); av.dataset.pfp = r.addr; li.append(av); } else li.append(el('span'));
    li.append(el('span', 'nm', r.n || fmtDay(r.d)), el('span', 'sc', nf(r.s)), el('span', 'wv', all && r.d ? fmtDay(r.d).slice(5) : `W${r.w}`));
    return li;
  }
  function paintBoard() {
    const card = $('[data-card]'), box = $('[data-boardbox]'), ol = $('[data-runs]'), cur = boards[tab];
    const local = !cur && !busy[tab] ? loadRuns() : [];
    if (card.dataset.mode === 'paused' || (!cur && !busy[tab] && !local.length)) { box.hidden = true; card.classList.remove('has-board'); return; }
    box.hidden = false; card.classList.add('has-board');
    $('[data-tabs]').hidden = !cur && !busy[tab];
    const frag = document.createDocumentFragment();
    let at = -1;
    if (cur) {
      at = mineIn(cur.list);
      cur.list.forEach((r, i) => frag.append(row(r, i, i === at, tab === 'all')));
      if (!cur.list.length) frag.append(el('li', 'qd-note', tab === 'today' ? 'No scores yet today. Be the first on the board.' : 'No scores yet.'));
      $('[data-count]').textContent = `${nf(cur.total)} ${cur.total === 1 ? 'player' : 'players'}`;
    } else if (busy[tab]) {
      frag.append(el('li', 'qd-note', 'Loading the board…'));
      $('[data-count]').textContent = '';
    } else {
      local.forEach((r, i) => frag.append(row(r, i, false, false)));
      $('[data-count]').textContent = 'on this device';
    }
    ol.replaceChildren(frag);
    ol.scrollTop = 0;
    if (at >= 0) requestAnimationFrame(() => { ol.scrollTop = Math.max(0, at * ROW - (ol.clientHeight - ROW) / 2); });
    paintNudge();
  }
  function paintNudge() {
    const n = $('[data-nudge]'), cur = boards[tab], which = tab === 'today' ? 'today’s board' : 'the all-time board';
    if (!cur) { n.textContent = ''; return; }
    const at = mineIn(cur.list);
    if (at === 0) n.textContent = cur.total > 1 ? `You lead ${which} with ${nf(cur.list[0].s)}.` : `You are on ${which}.`;
    else if (at > 0) n.textContent = `You are #${at + 1} of ${nf(cur.total)} · ${nf(Math.max(0, cur.list[at - 1].s - cur.list[at].s))} behind ${cur.list[at - 1].n}.`;
    else if (cur.list.length >= SHOWN) n.textContent = `Score above ${nf(cur.list[cur.list.length - 1].s)} to make ${which}.`;
    else n.textContent = `Play a run to get on ${which}.`;
  }
  async function getBoard(kind) {
    try {
      const r = await fetch(kind === 'today' ? `${BOARD}/top?seed=${DAY}&limit=${SHOWN}` : `${BOARD}/alltime?limit=${SHOWN}`);
      return r.ok ? asBoard(await r.json()) : null;
    } catch { return null; }
  }
  async function loadBoard(kind, force = false) {
    if (busy[kind] || (!force && boards[kind] && Date.now() - fetched[kind] < 20000)) return;
    busy[kind] = true;
    if (!boards[kind] && tab === kind && (state === 'title' || state === 'over')) paintBoard();
    const b = await getBoard(kind);
    busy[kind] = false;
    if (b) { boards[kind] = b; fetched[kind] = Date.now(); }
    if (tab === kind && (state === 'title' || state === 'over')) paintBoard();
  }
  const nap = (ms) => new Promise((r) => setTimeout(r, ms));
  async function post(run, name, tries = 0) {
    const form = $('[data-post-form]'), posted = $('[data-posted-as]'), btn = $('[data-post]'), status = $('[data-poststatus]'), addr = addrFor(), mine = ++postSeq;
    form.hidden = true; posted.hidden = false; status.textContent = '';
    const av = $('[data-posted-avatar]');
    if (addr) { av.src = walletAvatarSrc(addr); av.dataset.pfp = addr; av.hidden = false; } else { av.hidden = true; delete av.dataset.pfp; }
    $('[data-posted-name]').textContent = name;
    $('[data-posted-rank]').textContent = ' · posting…';
    let r = null, j = {};
    try {
      r = await fetch(`${BOARD}/score`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ seed: DAY, name, log: run.log, limit: SHOWN, ...(addr ? { addr } : {}) }) });
      j = await r.json().catch(() => ({}));
    } catch { r = null; }
    if (r?.status === 503 && tries < 2) { await nap(1500 * (tries + 1)); return mine === postSeq ? post(run, name, tries + 1) : undefined; }
    const ok = r?.ok && Array.isArray(j.top);
    if (ok) {
      const t = asBoard(j), a = asBoard({ top: j.allTop, total: j.allTotal });
      if (t) { boards.today = t; fetched.today = Date.now(); }
      if (a) { boards.all = a; fetched.all = Date.now(); }
      keepName(name); keepDay(name, j.score);
    }
    if (mine !== postSeq) return; // a newer post (or run) has the card now
    if (ok) {
      postedName = name;
      $('[data-posted-rank]').textContent = j.rank ? ` · #${j.rank} today${j.allRank ? ` · #${j.allRank} all-time` : ''}` : ' · posted';
      tab = 'today'; paintTabs(); paintBoard();
      return;
    }
    // not posted: the form comes back with what went wrong, and the name that was refused is not kept
    const msg = r === null ? 'Could not reach the board. Try again.'
      : r.status === 429 ? 'Too many posts this hour. Try again a little later.'
      : r.status === 409 ? 'That run is already on the board under another name.'
      : r.status === 503 ? 'The board is busy. Try again in a moment.'
      : /another name/.test(j.error || '') ? 'Pick another name.' : 'Could not post. Try again.';
    if (/another name/.test(j.error || '') && savedName().toLowerCase() === name.toLowerCase()) keepName('');
    posted.hidden = true; form.hidden = false;
    $('[data-name]').value = name;
    btn.disabled = false; btn.textContent = 'Post to today’s board';
    status.textContent = msg;
  }
  function start() {
    if (!ready || state === 'run' || state === 'count') return;
    sfx.arm(); // a real user gesture (this click), so the browser lets sound on by default actually begin
    const fresh = state === 'over' || state === 'title';
    if (fresh) reset();
    $('[data-card]').hidden = true;
    if (fresh) setState('run'); else { setState('count'); cdUntil = performance.now() + COUNT_MS; } // a paused game comes back after 3, 2, 1
    last = performance.now(); acc = 0;
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(tick);
  }
  function pause() {
    if (state !== 'run' && state !== 'count') return;
    setState('paused');
    keys.clear(); firing = false; drag = null; if (touch) aim = null;
    say('paused', 'Paused', 'Your game is paused.', 'Resume');
    paintBoard();
    draw(performance.now(), 0);
  }
  async function over() {
    setState('over');
    overAt = performance.now();
    pic = null;
    sfx.over(); buzz(90);
    try { if (S.score >= best) localStorage.setItem(HI, String(best)); } catch { }
    const top = S.score && S.score >= best;
    const n = nf(S.score);
    const combo = S.maxMult > 1 ? `, ×${S.maxMult} combo` : '';
    const line = `${top ? 'New best' : 'Score'}: ${n} · wave ${S.wave}${combo}`;
    const text = S.score ? `${top ? 'New best' : 'Score'}: ${n} on Q-Day (wave ${S.wave}${combo}).\n\nBack up your keys, play qday, and chill:` : null;
    const runs = S.score ? [...loadRuns(), { s: S.score, w: S.wave, d: DAYS }].sort((a, b) => b.s - a.s).slice(0, 5) : loadRuns();
    if (S.score) saveRuns(runs);
    currentRun = { score: S.score, wave: S.wave, log };
    $('[data-posting]').hidden = !S.score;
    // a saved profile is sticky and comes first; a first-time player with a connected .wei name gets that as their profile instead of typing one
    const nm = S.score ? savedName() || weiNameOf() || '' : '';
    if (nm && S.score > dayBest(nm)) {
      // a known name (saved, or the connected account's .wei name) and a run that beats what it has today: post it straight away, nothing to type
      post(currentRun, nm);
    } else if (nm) {
      // a run that does not beat the best already posted today cannot move either board, so nothing is sent (and nothing to wait for)
      ++postSeq;
      $('[data-post-form]').hidden = true; $('[data-posted-as]').hidden = false; $('[data-poststatus]').textContent = '';
      $('[data-posted-avatar]').hidden = true;
      $('[data-posted-name]').textContent = nm;
      $('[data-posted-rank]').textContent = ` · best today ${nf(dayBest(nm))}`;
      loadBoard('today', true); if (boards.all) loadBoard('all', true);
    } else if (S.score) {
      $('[data-post-form]').hidden = false;
      $('[data-posted-as]').hidden = true;
      $('[data-poststatus]').textContent = '';
      $('[data-name]').value = '';
      Object.assign($('[data-post]'), { disabled: false, textContent: 'Post to today’s board' });
    }
    if (!S.score || !nm) loadBoard('today', true);
    say('over', `Q-<em>Day</em>`, line, 'Play again', text, null, S.score || null);
    paintBoard();
    if (!S.score) return;
    const c = await poster({ score: S.score, wave: S.wave }).catch(() => null);
    if (!c || state !== 'over' || S.score !== currentRun.score) return;
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    if (blob) pic = new File([blob], 'qday-score.png', { type: 'image/png' });
    say('over', `Q-<em>Day</em>`, line, 'Play again', text, c.toDataURL('image/png'), S.score || null);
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
      else if (e.t === 'bossKill') { sfx.boss(); burst(e.x, e.y, zombis.length ? zombis[e.m % zombis.length] : null, 40); hud(); }
      else if (e.t === 'hurt') { sfx.hurt(); buzz(40); }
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
    for (const s of stars) { if (!calm) { s.y += s.v * dt; if (s.y > H) s.y = 0; } g.globalAlpha = 0.25 + s.s * 0.25; g.fillRect(s.x, s.y, s.s, s.s); }
    g.globalAlpha = 1;
    const u = S.u, f = S.fleet;
    if (ready) for (const a of S.aliens) if (a.alive) {
      const p = at(S, a), art = artFor(a), bob = (f.frame + a.k) % 2 ? 2 : 0, h = Math.min(u, u * (art.height / art.width)), w = h * (art.width / art.height);
      g.drawImage(sprite(art, w, h), p.x + (u - w) / 2, p.y + bob + (u - h) / 2, w, h);
    }
    const B = S.boss;
    if (B && zombis.length) { const m = zombis[B.m % zombis.length], h = Math.min(B.w, B.w * (m.height / m.width)), w = h * (m.width / m.height); g.drawImage(sprite(m, w, h), B.x + (B.w - w) / 2, B.y + (B.h - h) / 2, w, h); }
    for (const s of S.shields) if (s.hp > 0) { g.fillStyle = s.hp > 1 ? '#8fcf9a' : 'rgba(143,207,154,.45)'; g.fillRect(s.x + 0.5, s.y + 0.5, s.c - 1, s.c - 1); }
    g.fillStyle = '#ff5a4a';
    for (const b of S.bombs) { g.fillRect(b.x - 2, b.y, 4, 4); g.fillRect(b.x, b.y + 4, 2, 3); g.fillRect(b.x - 2, b.y + 7, 4, 3); }
    g.fillStyle = '#9fb3ff';
    for (const s of S.shots) g.fillRect(s.x - 1.5, s.y, 3, 12);
    if (S.drops.length) {
      g.font = `600 13px ${MONO}`; g.textAlign = 'center';
      for (const d of S.drops) {
        const [ch, col] = KINDS[d.kind];
        g.fillStyle = col; g.fillRect(d.x - 9, d.y - 9, 18, 18);
        g.fillStyle = '#07090c'; g.fillText(ch, d.x, d.y + 4.5);
      }
    }
    const sh = S.ship, live = state === 'run' || state === 'paused' || state === 'count';
    if (live) {
      if (!(S.t < S.hurtUntil && ((S.t * 11) | 0) % 2)) g.drawImage(sprite(ETH, sh.w, sh.w), sh.x - sh.w / 2, sh.y - sh.w / 2, sh.w, sh.w);
      for (let i = 0; i < S.lives - 1; i++) g.drawImage(sprite(ETH, 18, 18), 10 + i * 22, H - 26, 18, 18);
    }
    let kept = 0;
    for (const b of bits) {
      b.x += b.vx * dt; b.y += b.vy * dt; b.vy += 220 * dt; b.life -= dt;
      if (b.life <= 0) continue;
      g.globalAlpha = Math.min(1, b.life * 2); g.fillStyle = b.c; g.fillRect(b.x, b.y, 3, 3);
      bits[kept++] = b;
    }
    bits.length = kept;
    g.globalAlpha = 1;
    if (banner) {
      banner.t -= dt;
      g.globalAlpha = Math.max(0, Math.min(1, banner.t * 2)); g.fillStyle = '#EDE5CF'; g.textAlign = 'center';
      g.font = `400 ${banner.text.startsWith('Wave') ? 46 : 26}px ${SERIF}`;
      g.fillText(banner.text, banner.x, banner.y); g.globalAlpha = 1;
      if (banner.t <= 0) banner = null;
    }
    g.fillStyle = 'rgba(143,207,154,.35)'; g.fillRect(0, H - 6, W, 1);
    if (live) {
      g.textAlign = 'left'; g.font = `500 13px ${MONO}`;
      let ty = 18;
      if (mult(S) > 1) { g.fillStyle = '#EDE5CF'; g.fillText(`×${mult(S)} combo`, 10, ty); ty += 17; }
      for (const [t, n, col] of [['Rapid', S.rapid, '#ffd166'], ['Triple', S.spread, '#9fb3ff']]) if (n > 0) { g.fillStyle = col; g.fillRect(10, ty - 8, Math.min(1, n / 9) * 54, 4); g.fillText(t, 70, ty - 3); ty += 17; }
    }
    if (state === 'count') {
      g.fillStyle = 'rgba(7,9,12,.55)'; g.fillRect(0, 0, W, H);
      g.fillStyle = '#EDE5CF'; g.textAlign = 'center'; g.font = `400 120px ${SERIF}`;
      g.fillText(String(Math.max(1, Math.min(3, Math.ceil((cdUntil - now) / (COUNT_MS / 3))))), W / 2, H / 2 + 36);
    }
    g.restore();
  }
  function tick(now) {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (state === 'count' && now >= cdUntil) { setState('run'); acc = 0; }
    if (state === 'run') {
      acc += dt;
      while (acc >= STEP && state === 'run') { acc -= STEP; frame(); }
    } else acc = 0;
    draw(now, state === 'run' || state === 'over' ? Math.min(0.05, dt) : 0);
    // a paused or waiting card draws nothing that moves, so the loop rests (it used to spin on for as long as a spark was on screen)
    if (state === 'run' || state === 'count' || (state === 'over' && (bits.length || banner))) raf = requestAnimationFrame(tick);
  }

  go.addEventListener('click', () => { if (ready) start(); else loadArt(); });
  // On a phone the share sheet takes the picture too (pick X, and the post has it); elsewhere the link opens X with the words.
  $('[data-share]').addEventListener('click', (e) => {
    const a = e.currentTarget;
    if (!touch || !pic || !navigator.canShare?.({ files: [pic] })) return;
    e.preventDefault();
    navigator.share({ files: [pic], text: `${a.dataset.text} ${SHARE_URL}` }).catch((err) => { if (err?.name !== 'AbortError') window.open(a.href, '_blank', 'noopener'); });
  });
  $('[data-close]').addEventListener('click', () => d.close());
  $('[data-pause]').addEventListener('click', () => (state === 'paused' ? start() : pause()));
  $('[data-back]').addEventListener('click', (e) => { e.preventDefault(); d.close(); document.getElementById('p-make')?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' }); });
  const submitName = () => {
    const name = cleanName($('[data-name]').value);
    if (!name) { $('[data-name]').focus(); return; }
    if (currentRun) post(currentRun, name);
  };
  $('[data-post]').addEventListener('click', submitName);
  $('[data-name]').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submitName(); } });
  $('[data-change]').addEventListener('click', () => {
    $('[data-posted-as]').hidden = true;
    $('[data-post-form]').hidden = false;
    $('[data-name]').value = postedName || savedName();
    $('[data-name]').focus();
    Object.assign($('[data-post]'), { disabled: false, textContent: 'Post to today’s board' });
  });
  for (const b of d.querySelectorAll('[data-tab]')) b.addEventListener('click', () => {
    const kind = b.dataset.tab;
    if (kind === tab) return;
    tab = kind; paintTabs(); paintBoard();
    loadBoard(kind, !boards[kind]);
  });
  $('[data-sound]').addEventListener('click', (e) => {
    const on = sfx.toggle(), b = e.currentTarget;
    b.innerHTML = on ? ICON.on : ICON.off;
    b.setAttribute('aria-pressed', String(on));
    b.setAttribute('aria-label', on ? 'Sound off' : 'Sound on');
  });
  d.addEventListener('close', () => { pause(); keys.clear(); firing = false; });
  // (the window may have changed size while it was closed, and the boards have moved on)
  d.addEventListener('qd-open', () => { size(); draw(performance.now(), 0); if (state === 'title' || state === 'over') loadBoard(tab); });
  d.addEventListener('keydown', (e) => {
    if (e.target.closest('input')) return;
    if (e.target.closest('button') && (e.key === ' ' || e.key === 'Enter')) return;
    if (e.target.closest('.qd-list') && ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(e.key)) return; // the list scrolls with the keys when it has focus
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (k === 'p') { if (state === 'run' || state === 'count') pause(); else if (state === 'paused') start(); return; }
    // not on a key held down since the run (holding fire as the last life goes would start the next run before its score was seen)
    if ((k === ' ' || k === 'Enter') && state !== 'run') { e.preventDefault(); if (!e.repeat && performance.now() - overAt > 600) start(); return; }
    if ([' ', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'a', 'd', 'w'].includes(k)) { e.preventDefault(); keys.add(k); }
  });
  d.addEventListener('keyup', (e) => keys.delete(e.key.length === 1 ? e.key.toLowerCase() : e.key));
  // A mouse aims where it points. A finger steers by how far it moves, so it never sits on the ship it is steering (the recorded aim is still the ship's own x).
  const point = (e) => { const b = cv.getBoundingClientRect(); aim = (e.clientX - b.left - ox) / k; };
  cv.addEventListener('pointerdown', (e) => {
    try { cv.setPointerCapture(e.pointerId); } catch { }
    firing = true;
    if (e.pointerType === 'touch') { drag = { id: e.pointerId, x: e.clientX }; aim = S.ship.x; } else point(e);
  });
  cv.addEventListener('pointermove', (e) => {
    if (drag) { if (e.pointerId === drag.id) { aim = Math.max(0, Math.min(LW, aim + ((e.clientX - drag.x) * DRAG_GAIN) / k)); drag.x = e.clientX; } }
    else if (firing || e.pointerType === 'mouse') point(e);
  });
  for (const t of ['pointerup', 'pointercancel']) cv.addEventListener(t, (e) => { if (drag && e.pointerId !== drag.id) return; firing = false; drag = null; if (touch) aim = null; });
  cv.addEventListener('pointerleave', () => { if (!firing) aim = null; });
  cv.addEventListener('contextmenu', (e) => e.preventDefault());
  const away = () => { if (state === 'run' || state === 'count') pause(); };
  document.addEventListener('visibilitychange', () => { if (document.hidden) away(); });
  addEventListener('blur', away);
  addEventListener('pagehide', away);
  addEventListener('resize', () => { if (d.open) { size(); if (state !== 'run') draw(performance.now(), 0); } });

  // The art loads behind the open dialog; Start is a spinner until it is in, and a failed load is a button to try again.
  function loadArt() {
    go.disabled = true; go.textContent = 'Loading…';
    return art().then((a) => {
      zorgs = a.zorgs; zombis = a.zombis; zorgSet = new Set(zorgs); sprites = new WeakMap(); ready = true;
      go.disabled = false; go.textContent = state === 'over' ? 'Play again' : state === 'paused' ? 'Resume' : 'Start';
      draw(performance.now(), 0);
    }).catch(() => { go.disabled = false; go.textContent = 'Could not load. Try again'; });
  }
  size();
  reset();
  draw(performance.now(), 0);
  go.focus({ preventScroll: true });
  loadArt();
  loadBoard('today');
}
