/* ============================================================================================================================
   AEON WAIT WIDGET v2: self-contained (CSS + DOM + logic). Public API: window.lunaWait = { show(stage, opts), stop(), mount(el, opts) }
   (also window.waitScene). The art is a random pull from the Project AEON gallery, stored same-origin in art/gallery/ (manifest in
   art/gallery/manifest.json, mirrored in manifest.js so the preview also works from file://). The page never contacts OpenSea, IPFS
   or any third party. Animation is generic (works on any piece, no per-piece rigging) and stepped (8 to 12 fps feel, CSS steps()).
   ============================================================================================================================ */
(() => {
'use strict';
if (window.lunaWait && window.lunaWait.version) return;
const VERSION = '0.4-spx';

const STAGE = {
  fee:      { scene: 'send',  sub: 'prep', say: 'Working out the fee…' },
  sending:  { scene: 'send',  sub: 'prep', say: 'Preparing your deposit on this device…' },
  approve:  { scene: 'send',  sub: 'prep', say: 'Approve in your wallet…' },
  sign:     { scene: 'send',  sub: 'prep', say: 'Sign in your wallet…' },
  proof:    { scene: 'send',  sub: 'prep', say: 'Deposit proved here. Handing it to the leader…' },
  wallet:   { scene: 'send',  sub: 'prep', say: 'Confirm the deposit in your wallet…' },
  sent:     { scene: 'send',  sub: 'sent', say: 'Deposit sent. Waiting for Ethereum…' },
  accepted: { scene: 'send',  sub: 'acc',  say: 'Ethereum has your deposit.' },
  waiting:  { scene: 'wait',  say: 'Waiting for the leader to pick your deposit up.' },
  proving:  { scene: 'prove', say: 'The leader is proving your block.' },
  landing:  { scene: 'land',  say: 'Your block is landing on Ethereum.' },
  done:     { scene: 'done',  say: 'Done. Your note is in the pool.' },
};
// what is in flight says its own words: an exit and a send are spends inside the pool (no Ethereum transaction of the reader's, no deposit),
// so only their own lines replace the deposit's; a move ends as a deposit and keeps the deposit's words
const WORDS = {
  exit: { sending: 'Preparing your exit on this device…', proof: 'Exit proved here. Handing it to the leader…', sent: 'The leader has your exit.', accepted: 'The leader has your exit.',
    waiting: 'Waiting for the leader to take your exit into a block.', done: 'Done. Your exit is in its payout box: press SETTLE to be paid.' },
  send: { sending: 'Preparing your send on this device…', proof: 'Send proved here. Handing it to the leader…', sent: 'The leader has your send.', accepted: 'The leader has your send.',
    waiting: 'Waiting for the leader to take your send into a block.', done: 'Done. It has reached that address inside the pool.' },
};
const TAGS = { exit: ['EXIT.SENT>>OK', 'EXIT.IN.BOX>>OK'], send: ['SEND.SENT>>OK', 'NOTE.SENT>>OK'], move: ['MOVE.SENT>>OK', 'NOTE.IN.POOL>>OK'] };
const NOTES = { exit: 'Your exit is in its payout box.', send: 'It is at that address inside the pool.' };
const sayOf = (inst, key) => (WORDS[inst.kind] && WORDS[inst.kind][key]) || STAGE[key].say;
const ALIAS = { queue: 'waiting', queued: 'waiting', pending: 'waiting', leader: 'waiting', wait: 'waiting', prove: 'proving', land: 'landing', submitting: 'landing', landed: 'done', complete: 'done' };
const SCENE = { send: { panels: ['send'] }, wait: { panels: ['wait'] }, prove: { panels: ['cook', 'stat', 'stk'], loop: true }, land: { panels: ['land'] }, done: { panels: ['done'] } };
const ORDER = ['send', 'wait', 'cook', 'stat', 'stk', 'land', 'done'];
const DWELL = { cook: 4200, stat: 3800, stk: 4000 };
const RM_PANEL = { send: 'send', wait: 'wait', prove: 'cook', land: 'land', done: 'done' };
const FULL = [['SENT', 'send'], ['LEADER', 'wait'], ['PROOF', 'prove'], ['LANDING', 'land'], ['DONE', 'done']];
const BASIC = [['SENT', 'send'], ['BLOCK', 'wait', 'prove', 'land'], ['DONE', 'done']];
const ETA = 'Usually 5 to 40 minutes.';
const LONG = 45 * 60e3, LONGER = 'Longer than usual. Your funds stay yours the whole time.';
const PANEL = {
  send: { n: 1, file: 'tide.exe',  tag: 'DEPOSIT.SENT>>OK',     lines: [''] },
  wait: { n: 2, file: 'leader.sys', tag: 'LEADER>>NOT.YET',      lines: ['Waiting for the leader to pick it up.', 'The leader has not looked yet.', 'Queue: nice.'] },
  cook: { n: 3, file: 'proof.exe', tag: 'PROOF>>THINKING',      lines: ['proof.exe is thinking. That is normal.', 'Still thinking. Still normal.', 'Not responding, just busy.'] },
  stat: { n: 4, file: 'proof.exe', tag: 'PROOF>>STATS',         lines: ['The numbers are mostly 69 and 6900.', 'Stats are for show. The work is real.', 'Brain: loaded.'] },
  stk:  { n: 5, file: 'proof.exe', tag: 'PROOF>>STILL.COOKING', lines: ['Still cooking. No timer, no promise.', 'Cooking. Hold the line.', 'Wait. Blink. Wait.'] },
  land: { n: 6, file: 'block.exe', tag: 'BLOCK>>LANDING',       lines: ['Landing on Ethereum.', 'Almost on L1. Hold the line.'] },
  done: { n: 7, file: 'note.exe',  tag: 'NOTE.IN.POOL>>OK',     lines: ['Your note is in the pool.'] },
};
const BASE = '/spx/art/gallery/';

/* ---------- tiny original pixel glyphs --------------------------------------------------------------------------------------- */
const spinner = (() => { let s = ''; for (let i = 0; i < 8; i++) { const a = (i * Math.PI) / 4; s += `<rect x="${(10 + 8 * Math.sin(a)).toFixed(1)}" y="${(10 - 8 * Math.cos(a)).toFixed(1)}" width="4" height="4" fill="${['#0a0a0a', '#3d3d3d', '#6a6a6a', '#8a8a8a', '#a9a9a9', '#c4c4c4', '#dcdcdc', '#efefef'][i]}"/>`; } return `<svg class="aw-spin" viewBox="0 0 24 24" shape-rendering="crispEdges" aria-hidden="true" focusable="false"><g>${s}</g></svg>`; })();
const volume = `<svg class="aw-vol" viewBox="0 0 18 12" shape-rendering="crispEdges" aria-hidden="true" focusable="false"><path d="M1 4h3l4-3v10l-4-3H1z" fill="#ff1a66" stroke="#0a0a0a" stroke-width="1"/><g class="aw-wv"><rect x="11" y="4" width="1.5" height="4" fill="#0a0a0a"/><rect x="13.5" y="2.5" width="1.5" height="7" fill="#0a0a0a"/><rect x="16" y="1" width="1.5" height="10" fill="#0a0a0a"/></g></svg>`;
const starPx = '<svg viewBox="0 0 7 7" shape-rendering="crispEdges" aria-hidden="true" focusable="false"><path d="M3 0h1v2h2v1H4v1h2v1H4v2H3V5H1V4h2V3H1V2h2z" fill="#fff"/><path d="M3 2h1v1h1v1H4v1H3V4H2V3h1z" fill="#e5ff1a"/></svg>';

/* ---------- CSS ------------------------------------------------------------------------------------------------------------- */
const CSS = `
.lw{--lw-k:#0a0a0a;--lw-lime:var(--lime,#e5ff1a);--lw-mag:var(--magenta,#ff1a66);--lw-magink:var(--magenta-ink,#d4004f);--lw-cy:var(--cyan,#00e5ff);--lw-mute:var(--mute,#3d3d3d);
  --lw-mono:var(--mono,'Space Mono',ui-monospace,SFMono-Regular,Menlo,monospace);--lw-disp:var(--disp,'Orbitron','Space Mono',ui-monospace,sans-serif);
  display:grid;gap:10px;width:100%;max-width:420px;margin-inline:auto;color:var(--ink,#0a0a0a);font:400 13px/1.5 var(--lw-mono)}
.lw[hidden]{display:none}
.lw *{box-sizing:border-box}
/* the window: XP-style frame around the art (title bar, status bar) with corner-bracket stickers at its corners */
.aw-win{position:relative;background:#ece9d8;border:3px solid #0a246a;box-shadow:6px 6px 0 var(--lw-k);margin:0 6px 6px 0;padding:0}
.aw-tb{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:3px 4px 3px 8px;background:linear-gradient(90deg,#0a246a 0 38%,#1d4fc4 38% 68%,#3a7ae0 68%);color:#fff;font:700 11px/1.2 var(--lw-mono);letter-spacing:.04em}
.aw-tb span:first-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.aw-tb small{font:400 10px/1 var(--lw-mono);opacity:.85;margin-left:6px}
.aw-tbb{display:flex;gap:3px;flex:none}
.aw-tbb i{display:grid;place-items:center;width:15px;height:15px;background:#3a6ea5;border:1.5px solid #fff;font:700 10px/1 var(--lw-mono);font-style:normal;color:#fff}
.aw-tbb i:last-child{background:#d4004f}
.lw-screen{position:relative;aspect-ratio:1000/1363;overflow:hidden;background:#15151c;isolation:isolate;container-type:inline-size;margin:4px;border:2px solid #0a0a0a}
.aw-sb{display:flex;align-items:center;gap:8px;margin:0 4px 4px;padding:5px 8px;background:#0a0a0a;color:#fff;min-height:40px}
.aw-sb .aw-spin{flex:none;width:20px;height:20px}
.aw-sb .aw-vol{flex:none;width:24px;height:16px;margin-left:auto;animation:aw-blink 1.2s steps(1,end) infinite}
.lw-cap{display:flex;flex-wrap:wrap;align-items:center;gap:1px 10px;min-width:0;font:400 11.5px/1.35 var(--lw-mono)}
.lw-cap b{color:var(--lw-lime);font:700 10.5px/1.3 var(--lw-mono);letter-spacing:.12em;white-space:nowrap}
.lw-cap span{text-wrap:pretty;min-width:0}
.lw-num{position:absolute;z-index:6;left:0;top:0;padding:2px 6px;background:rgba(10,10,10,.72);color:var(--lw-lime);font:700 9.5px/1.2 var(--lw-mono);letter-spacing:.12em}
/* the stepper reads as an item tooltip: dark panel, pale text, ornate corners */
.lw-steps{position:relative;display:grid;grid-auto-flow:column;grid-auto-columns:1fr;margin:6px 0 0;padding:12px 8px 8px;list-style:none;background:rgba(10,10,10,.92);border:2px solid #cfcab8;box-shadow:0 0 0 3px rgba(10,10,10,.5)}
.lw-steps::before,.lw-steps::after{content:'\\25C6';position:absolute;top:-8px;color:var(--lw-lime);font-size:11px;line-height:1;background:#0a0a0a;padding:0 2px}
.lw-steps::before{left:12px}.lw-steps::after{right:12px}
.lw-steps li{position:relative;display:grid;justify-items:center;align-content:start;gap:5px;text-align:center;font:900 9.5px/1.1 var(--lw-disp);letter-spacing:.08em;color:#9c9886}
.lw-steps li::before{content:'';position:absolute;top:10px;left:-50%;width:100%;height:2px;background:#cfcab8}
.lw-steps li:first-child::before{display:none}
.lw-steps li[data-s="todo"]::before{background:repeating-linear-gradient(90deg,#6c6a5e 0 4px,transparent 4px 8px)}
.lw-steps i{position:relative;z-index:1;display:grid;place-items:center;width:22px;height:22px;background:#0a0a0a;border:2px solid #cfcab8;color:#cfcab8;font:700 11px/1 var(--lw-mono);font-style:normal}
.lw-steps li[data-s="done"] i{background:var(--lw-lime);border-color:var(--lw-lime);color:#0a0a0a;font-size:0}
.lw-steps li[data-s="done"] i::after{content:'\\2713';font:700 12px/1 var(--lw-mono)}
.lw-steps li[data-s="now"]{color:var(--lw-lime)}
.lw-steps li[data-s="now"] i{background:var(--lw-mag);border-color:#fff;color:#fff;animation:aw-pulse 1s steps(2,jump-none) infinite}
.lw-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.lw-pips{display:flex;gap:3px;height:6px}
.lw-pips u{display:block;width:6px;height:6px;border:1.5px solid #cfcab8;background:transparent;text-decoration:none}
.lw-pips u.on{background:var(--lw-mag);border-color:var(--lw-mag)}
/* the stage message reads as an XP dialog line */
.lw-status{margin:0;padding:9px 12px;color:#0a0a0a;background:#ece9d8;border:2px solid #0a246a;border-left-width:8px;box-shadow:4px 4px 0 rgba(10,10,10,.55);font:400 12.5px/1.5 var(--lw-mono);overflow-wrap:anywhere}
.lw-status b{font:700 10px/1.2 var(--lw-mono);letter-spacing:.14em;color:#0a246a;margin-right:8px;white-space:nowrap}
.lw-status .lw-say{font-weight:700}
.lw-status .lw-eta{display:block;margin-top:2px;color:#3d3d3d}
.lw-hint{display:flex;justify-content:space-between;gap:4px 12px;flex-wrap:wrap;margin:0;color:var(--lw-mute);font:400 11.5px/1.4 var(--lw-mono)}
.lw-el{font-variant-numeric:tabular-nums}

/* the art: crisp, full, front and centre. Layers are copies of the same image (decoded once). */
.aw-world,.aw-bgw{position:absolute;inset:0}
.aw-ly{position:absolute;inset:0;background-image:var(--art);background-size:100% 100%;background-repeat:no-repeat}
.aw-ly.base{background-color:#15151c}
.aw-bgw{animation:aw-drift calc(6s * var(--spd,1)) steps(12,end) infinite;transform:scale(1.025)}
.aw-st{animation:aw-boil calc(.375s * var(--spd,1)) steps(1,end) infinite}
.aw-subj{clip-path:ellipse(36% 41% at 50% 47%);transform-origin:50% 100%;animation:aw-breath calc(3.2s * var(--spd,1)) steps(12,end) infinite}
.aw-head{clip-path:ellipse(27% 22% at 50% 36%);transform-origin:50% 54%;animation:aw-nod calc(2.4s * var(--spd,1)) steps(10,end) infinite}
.aw-sl{opacity:0}
.aw-sl.s1{clip-path:inset(22% 0 62% 0);animation:aw-s1 4.4s steps(1,end) infinite}
.aw-sl.s2{clip-path:inset(54% 0 30% 0);animation:aw-s2 4.4s steps(1,end) infinite}
.aw-sl.s3{clip-path:inset(78% 0 8% 0);animation:aw-s3 4.4s steps(1,end) infinite}
.aw-world{animation:aw-hue 4.4s steps(1,end) infinite}
.lw:not([data-ready]) .aw-world{visibility:hidden}
.aw-lines{position:absolute;inset:0;z-index:2;pointer-events:none;background:repeating-linear-gradient(0deg,rgba(0,0,0,.12) 0 1px,transparent 1px 3px)}
.aw-sweep{position:absolute;left:0;right:0;top:0;height:14%;z-index:2;pointer-events:none;background:linear-gradient(180deg,transparent,rgba(255,255,255,.14) 60%,rgba(255,255,255,.28) 62%,transparent 64%);animation:aw-sweep calc(3.6s * var(--spd,1)) steps(24,end) infinite}
.aw-leak{position:absolute;inset:0;z-index:2;pointer-events:none;mix-blend-mode:screen;background:radial-gradient(circle at 0% 8%,rgba(255,120,70,.6),transparent 52%),radial-gradient(circle at 100% 96%,rgba(0,229,255,.5),transparent 48%);opacity:0;animation:aw-leak 5.2s steps(1,end) infinite}
.aw-flick{position:absolute;inset:0;z-index:2;pointer-events:none;background:#fff;opacity:0;animation:aw-flick 2.6s steps(1,end) infinite}
.aw-flash{position:absolute;inset:0;z-index:5;pointer-events:none;background:#fff;opacity:0}
.lw-screen.cut .aw-flash{animation:aw-flash .25s steps(2,end)}
.aw-spark{position:absolute;inset:0;z-index:4;pointer-events:none;display:none}
.lw-screen[data-scene="done"] .aw-spark{display:block}
.aw-spark i{position:absolute;width:5cqw;height:5cqw;animation:aw-twk .75s steps(1,end) infinite}
.aw-spark i svg{width:100%;height:100%;display:block}
.aw-corner{position:absolute;inset:0;z-index:7;pointer-events:none;--k:14px;--c:var(--lw-mag);background:
  linear-gradient(var(--c),var(--c)) 0 0/var(--k) 3px no-repeat,linear-gradient(var(--c),var(--c)) 0 0/3px var(--k) no-repeat,
  linear-gradient(var(--c),var(--c)) 100% 0/var(--k) 3px no-repeat,linear-gradient(var(--c),var(--c)) 100% 0/3px var(--k) no-repeat,
  linear-gradient(var(--c),var(--c)) 0 100%/var(--k) 3px no-repeat,linear-gradient(var(--c),var(--c)) 0 100%/3px var(--k) no-repeat,
  linear-gradient(var(--c),var(--c)) 100% 100%/var(--k) 3px no-repeat,linear-gradient(var(--c),var(--c)) 100% 100%/3px var(--k) no-repeat}
.lw-screen[data-scene="land"]{--spd:.75}.lw-screen[data-scene="prove"]{--spd:.9}.lw-screen[data-scene="send"]{--spd:1.1}
.lw-screen[data-scene="done"]{--spd:.8}
.aw-spin g{transform-origin:12px 12px;animation:aw-rot .8s steps(8,end) infinite}
.aw-wv{animation:aw-wave .6s steps(1,end) infinite}

@keyframes aw-boil{0%{transform:translateX(var(--a))}34%{transform:translateX(var(--b))}67%{transform:translateX(var(--c))}}
@keyframes aw-breath{0%,100%{transform:translateY(0) rotate(0) scale(1)}25%{transform:translateY(-1cqw) rotate(.6deg) scale(1.006)}50%{transform:translateY(-2cqw) rotate(0) scale(1.014)}75%{transform:translateY(-1cqw) rotate(-.6deg) scale(1.006)}}
@keyframes aw-nod{0%,100%{transform:rotate(0) translateY(0)}20%{transform:rotate(1.3deg) translateY(-.5cqw)}40%{transform:rotate(.4deg) translateY(.6cqw)}60%{transform:rotate(-1.3deg) translateY(-.4cqw)}80%{transform:rotate(-.4deg) translateY(.5cqw)}}
@keyframes aw-drift{0%,100%{transform:scale(1.025) translateX(-.7cqw)}50%{transform:scale(1.025) translateX(.7cqw)}}
@keyframes aw-s1{0%,30%,34%,100%{opacity:0}31%{opacity:1;transform:translateX(5cqw)}32%{opacity:1;transform:translateX(-3cqw)}33%{opacity:1;transform:translateX(7cqw)}}
@keyframes aw-s2{0%,70%,76%,100%{opacity:0}71%{opacity:1;transform:translateX(-6cqw)}73%{opacity:1;transform:translateX(4cqw)}74%{opacity:1;transform:translateX(-2cqw)}}
@keyframes aw-s3{0%,50%,56%,100%{opacity:0}51%{opacity:1;transform:translateX(4cqw)}53%{opacity:1;transform:translateX(-7cqw)}54%{opacity:1;transform:translateX(3cqw)}}
@keyframes aw-hue{0%,71%,77%,100%{filter:none}72%{filter:hue-rotate(35deg) saturate(1.5)}74%{filter:hue-rotate(-40deg) contrast(1.15)}}
@keyframes aw-sweep{0%{transform:translateY(-110%)}100%{transform:translateY(720%)}}
@keyframes aw-leak{0%,18%{opacity:0}19%{opacity:.5}22%{opacity:.2}26%{opacity:0}58%{opacity:0}59%{opacity:.35}61%{opacity:.6}64%{opacity:.15}68%,100%{opacity:0}}
@keyframes aw-flick{0%,40%,44%,80%,83%,100%{opacity:0}41%{opacity:.07}42%{opacity:.03}81%{opacity:.09}}
@keyframes aw-flash{0%{opacity:.85}50%{opacity:.4}100%{opacity:0}}
@keyframes aw-twk{0%,100%{opacity:1;transform:scale(1)}34%{opacity:.2;transform:scale(.6)}67%{opacity:1;transform:scale(1.3)}}
@keyframes aw-rot{to{transform:rotate(360deg)}}
@keyframes aw-blink{0%,100%{opacity:1}50%{opacity:.15}}
@keyframes aw-wave{0%{opacity:1}34%{opacity:.4}67%{opacity:.15}}
@keyframes aw-pulse{50%{transform:scale(1.14)}}
.lw[data-rm] *,.lw[data-rm] *::before,.lw[data-rm] *::after{animation:none!important;transition:none!important}
.lw[data-rm] .aw-sweep,.lw[data-rm] .aw-sl,.lw[data-rm] .aw-spark,.lw[data-rm] .aw-leak,.lw[data-rm] .aw-flick,.lw[data-rm] .aw-lines{display:none!important}
.lw[data-rm] .aw-bgw{transform:none}
.lw[data-paused] *{animation-play-state:paused!important}
`;
const HERO_CSS = '.lw-hero{position:absolute;inset:0;z-index:0;display:block;max-width:none;margin:0;pointer-events:none}.lw-hero .lw-screen{position:absolute;inset:0;margin:0;border:0;aspect-ratio:auto;background:transparent}';
const MQ_CSS = '@media (prefers-reduced-motion: reduce){.lw *,.lw *::before,.lw *::after{animation:none!important;transition:none!important}.lw .aw-sweep,.lw .aw-sl,.lw .aw-spark,.lw .aw-leak,.lw .aw-flick,.lw .aw-lines{display:none!important}.lw .aw-bgw{transform:none}}';

/* ---------- gallery ---------------------------------------------------------------------------------------------------------- */
let GAL = null, galWait = [];
function loadGallery(base, cb) {
  if (GAL) return cb(GAL);
  if (window.AEON_GALLERY) { GAL = window.AEON_GALLERY; return cb(GAL); }
  galWait.push(cb); if (galWait.length > 1) return;
  fetch(base + 'manifest.json').then((r) => r.json()).then((j) => { GAL = j; }).catch(() => { GAL = { tokens: [] }; }).then(() => { const w = galWait; galWait = []; w.forEach((f) => f(GAL)); });
}
const rng = (seed) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);

/* ---------- the widget ------------------------------------------------------------------------------------------------------- */
let S = null;
const warned = new Set();
const mq = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
const el = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
const mmss = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

function randToken(inst, not) {
  const t = (GAL && GAL.tokens) || []; if (!t.length) return null;
  let p; do { p = t[Math.floor(Math.random() * t.length)]; } while (t.length > 1 && p.id === not);
  return p.id;
}
function pick(inst, id) {   // chooses the piece: sets the image, the title, the accessible name; the strips get a fresh wobble pattern
  const tok = ((GAL && GAL.tokens) || []).find((x) => x.id === id); if (!tok) return false;
  inst.piece = id; inst.root.dataset.piece = String(id);
  const url = `${inst.base}${id}.webp`;
  inst.root.style.setProperty('--art', `url("${url}")`);
  inst.art.setAttribute('aria-label', `Project AEON artwork, token number ${id} (lightly animated)`);
  inst.title.textContent = `AEON #${id}`;
  const r = rng(id * 7919 + 13), L = [-.9, -.45, 0, .45, .9];
  inst.strips.forEach((s) => { s.style.setProperty('--a', L[Math.floor(r() * 5)] + 'cqw'); s.style.setProperty('--b', L[Math.floor(r() * 5)] + 'cqw'); s.style.setProperty('--c', L[Math.floor(r() * 5)] + 'cqw'); });
  delete inst.root.dataset.ready;
  const im = new Image(); im.onload = im.onerror = () => { if (inst.piece === id) inst.root.dataset.ready = '1'; }; im.src = url;
  return true;
}
function css() { if (!document.getElementById('lw-css')) { const st = document.createElement('style'); st.id = 'lw-css'; st.textContent = CSS + MQ_CSS + HERO_CSS; document.head.append(st); } }
function build(host, opts = {}) {
  css();
  const base = typeof opts.art === 'string' ? (opts.art.endsWith('/') ? opts.art : opts.art + '/') : BASE;
  const steps = opts.steps === 'basic' ? BASIC : FULL;
  const N = 12, strips = Array.from({ length: N }, (_, i) => `<div class="aw-ly aw-st" aria-hidden="true" style="clip-path:inset(${(i * 100 / N).toFixed(2)}% 0 ${(100 - (i + 1) * 100 / N).toFixed(2)}% 0)"></div>`).join('');
  const sparks = [[8, 10], [84, 7], [90, 46], [5, 52], [78, 80], [14, 88]].map(([x, y], i) => `<i style="left:${x}%;top:${y}%;animation-delay:${(i * .13).toFixed(2)}s">${starPx}</i>`).join('');
  const root = el(`<div class="lw" role="group" hidden aria-label="Waiting for your block">
    <div class="aw-win">
      <div class="aw-tb" aria-hidden="true"><span><span class="aw-ttl"></span><small class="aw-file"></small></span><span class="aw-tbb"><i>_</i><i>&#9633;</i><i>&times;</i></span></div>
      <div class="lw-screen" data-scene="send">
        <div class="aw-world">
          <div class="aw-bgw"><div class="aw-ly base aw-art" role="img"></div>${strips}</div>
          <div class="aw-ly aw-subj" aria-hidden="true"><div class="aw-ly aw-head"></div></div>
          <div class="aw-ly aw-sl s1" aria-hidden="true"></div><div class="aw-ly aw-sl s2" aria-hidden="true"></div><div class="aw-ly aw-sl s3" aria-hidden="true"></div>
        </div>
        <div class="aw-lines" aria-hidden="true"></div><div class="aw-sweep" aria-hidden="true"></div><div class="aw-leak" aria-hidden="true"></div><div class="aw-flick" aria-hidden="true"></div>
        <div class="aw-spark" aria-hidden="true">${sparks}</div>
        <div class="aw-flash" aria-hidden="true"></div><span class="lw-num" aria-hidden="true"></span>
      </div>
      <div class="aw-sb" aria-hidden="true">${spinner}<div class="lw-cap"><b class="lw-tag"></b><span class="lw-line"></span></div>${volume}</div>
      <div class="aw-corner" aria-hidden="true"></div>
    </div>
    <ol class="lw-steps" aria-label="Deposit steps">${steps.map(([name], i) => `<li data-s="todo"><i aria-hidden="true">${i + 1}</i><span>${name}<span class="lw-sr"></span></span><em class="lw-pips" aria-hidden="true"></em></li>`).join('')}</ol>
    <p class="lw-status" role="status" aria-live="polite" aria-atomic="true"></p>
    <p class="lw-hint" aria-hidden="true"><span class="lw-note"></span><span class="lw-el"></span></p>
  </div>`);
  host.append(root);
  const q = (s) => root.querySelector(s);
  const inst = { root, host, base, steps, opts, stage: null, scene: null, panel: null, idx: 0, tm: 0, clock: 0, t0: 0, hold: false, seen: {}, paused: false, rm: false, piece: 0, fixed: !!opts.token,
    screen: q('.lw-screen'), art: q('.aw-art'), strips: [...root.querySelectorAll('.aw-st')], title: q('.aw-ttl'), file: q('.aw-file'), tag: q('.lw-tag'), line: q('.lw-line'), num: q('.lw-num'), status: q('.lw-status'), note: q('.lw-note'), elapsed: q('.lw-el'), panels: {} };
  ORDER.forEach((id) => { inst.panels[id] = true; });
  loadGallery(base, () => { if (inst.dead) return; const id = opts.token && ((GAL.tokens || []).some((x) => x.id === opts.token)) ? opts.token : randToken(inst, 0); if (id) pick(inst, id); });
  const syncRm = () => { inst.rm = !!(opts.reduceMotion || (mq && mq.matches)); if (inst.rm) root.dataset.rm = '1'; else delete root.dataset.rm; };
  syncRm(); inst.syncRm = syncRm;
  const onRm = () => { syncRm(); if (inst.stage) render(inst); }, onVis = () => setPaused(inst, document.hidden || inst.offscreen);
  if (mq && mq.addEventListener) mq.addEventListener('change', onRm);
  document.addEventListener('visibilitychange', onVis);
  inst.destroy = () => { inst.dead = true; clearTimeout(inst.tm); clearTimeout(inst.sayTm); clearInterval(inst.clock); document.removeEventListener('visibilitychange', onVis); if (mq && mq.removeEventListener) mq.removeEventListener('change', onRm); if (inst.io) inst.io.disconnect(); inst.root.remove(); };
  if ('IntersectionObserver' in window) {
    inst.io = new IntersectionObserver((es) => { if (inst.root.hidden) return; inst.offscreen = !es[es.length - 1].isIntersecting; setPaused(inst, document.hidden || inst.offscreen); });
    inst.io.observe(root);
  }
  return inst;
}
function setPaused(inst, p) {
  if (inst.paused === p) return;
  inst.paused = p; if (p) inst.root.dataset.paused = '1'; else delete inst.root.dataset.paused;
  if (p) clearTimeout(inst.tm); else schedule(inst);
}
function schedule(inst) {
  clearTimeout(inst.tm);
  const sc = SCENE[inst.scene];
  if (!sc || !sc.loop || inst.hold || inst.rm || inst.paused) return;
  inst.tm = setTimeout(() => { go(inst, sc.panels[(inst.idx + 1) % sc.panels.length], true); }, DWELL[inst.panel] || 4000);
}
function go(inst, id, cut) {
  const sc = SCENE[inst.scene], first = !inst.panel;
  inst.panel = id; inst.idx = Math.max(0, (sc ? sc.panels : []).indexOf(id));
  const meta = PANEL[id], n = (inst.seen[id] = (inst.seen[id] ?? -1) + 1);
  const tags = TAGS[inst.kind];
  inst.tag.textContent = tags && id === 'send' ? tags[0] : tags && id === 'done' ? tags[1] : meta.tag;
  inst.line.textContent = id === 'send' ? sayOf(inst, inst.stage) : id === 'done' && NOTES[inst.kind] ? NOTES[inst.kind] : meta.lines[n % meta.lines.length];
  inst.file.textContent = meta.file;
  inst.num.textContent = `${meta.n}/${ORDER.length}`;
  inst.screen.dataset.scene = inst.scene;
  inst.root.dataset.panel = id;
  if (cut && !inst.rm && !first) { inst.screen.classList.remove('cut'); void inst.screen.offsetWidth; inst.screen.classList.add('cut'); }
  pips(inst);
  schedule(inst);
}
function pips(inst) {
  const sc = SCENE[inst.scene], on = inst.root.querySelector('li[data-s="now"] .lw-pips');
  inst.root.querySelectorAll('.lw-pips').forEach((p) => { p.textContent = ''; });
  if (on && sc && sc.panels.length > 1 && !inst.rm) { on.innerHTML = sc.panels.map((p) => `<u class="${p === inst.panel ? 'on' : ''}"></u>`).join(''); }
}
function render(inst) {
  const st = STAGE[inst.stage], sc = st.scene, basic = inst.opts.steps === 'basic';
  const stepIdx = inst.steps.findIndex(([, ...scenes]) => scenes.includes(sc)), total = inst.steps.length;
  inst.root.querySelectorAll('.lw-steps li').forEach((li, i) => { li.dataset.s = i < stepIdx ? 'done' : i === stepIdx ? 'now' : 'todo'; li.querySelector('.lw-sr').textContent = i < stepIdx ? ', done' : i === stepIdx ? ', current step' : ', not yet'; if (i === stepIdx) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current'); });
  const waiting = sc === 'wait' || sc === 'prove' || sc === 'land';
  const say = basic && waiting ? 'Waiting for your block to be proved and land on Ethereum.' : sayOf(inst, inst.stage);
  const eta = (basic ? waiting : (sc === 'wait' || sc === 'prove')) ? ETA : '';
  const paintStatus = () => { inst.status.innerHTML = `<b>STEP ${stepIdx + 1} OF ${total}</b><span class="lw-say"></span><span class="lw-eta"></span>`; inst.status.querySelector('.lw-say').textContent = say; inst.status.querySelector('.lw-eta').textContent = eta; };
  clearTimeout(inst.sayTm);
  if (inst.justShown) { inst.justShown = false; inst.sayTm = setTimeout(paintStatus, 120); } else paintStatus();
  inst.note.textContent = sc === 'done' ? (NOTES[inst.kind] || 'Your note is in the pool.') : 'It lands with the next block, proven and settled on Ethereum.';
  const panel = inst.forcePanel || (inst.rm ? RM_PANEL[sc] : SCENE[sc].panels[0]);
  go(inst, panel, inst.panel !== panel);
}
function tickClock(inst) {
  clearInterval(inst.clock);
  const paint = () => {
    inst.elapsed.textContent = inst.t0 ? (STAGE[inst.stage].scene === 'done' ? `took ${mmss(inst.end - inst.t0)}` : `${mmss(Date.now() - inst.t0)} so far`) : '';
    // past the usual time the line says so, and that the funds are not at risk
    const eta = inst.status.querySelector('.lw-eta'), sc = STAGE[inst.stage].scene;
    if (eta && inst.t0 && (sc === 'wait' || sc === 'prove' || sc === 'land') && Date.now() - inst.t0 > LONG) eta.textContent = LONGER;
  };
  paint();
  if (STAGE[inst.stage].scene === 'done') { inst.end = inst.end || Date.now(); paint(); return; }
  inst.end = 0; inst.clock = setInterval(paint, 1000);
}

/* ---------- the hero: the same piece, moving, over its still (no window, no steps, no words) ---------------------------------------- */
let HERO = null;
function hero(host, { id, src } = {}) {
  if (!host || !/^\d+$/.test(String(id)) || typeof src !== 'string' || !src.startsWith('/') || src.startsWith('//')) return null;
  css();
  if (HERO) { HERO.destroy(); HERO = null; }
  const N = 12, strips = Array.from({ length: N }, (_, i) => `<div class="aw-ly aw-st" aria-hidden="true" style="clip-path:inset(${(i * 100 / N).toFixed(2)}% 0 ${(100 - (i + 1) * 100 / N).toFixed(2)}% 0)"></div>`).join('');
  const root = el(`<div class="lw lw-hero" aria-hidden="true"><div class="lw-screen" data-scene="idle">
    <div class="aw-world"><div class="aw-bgw"><div class="aw-ly base aw-art"></div>${strips}</div>
    <div class="aw-ly aw-subj"><div class="aw-ly aw-head"></div></div><div class="aw-ly aw-sl s1"></div><div class="aw-ly aw-sl s2"></div><div class="aw-ly aw-sl s3"></div></div>
    <div class="aw-lines"></div><div class="aw-sweep"></div><div class="aw-leak"></div><div class="aw-flick"></div></div></div>`);
  root.style.setProperty('--art', `url("${src}")`);
  const r = rng(Number(id) * 7919 + 13), L = [-.9, -.45, 0, .45, .9];
  root.querySelectorAll('.aw-st').forEach((x) => { x.style.setProperty('--a', L[Math.floor(r() * 5)] + 'cqw'); x.style.setProperty('--b', L[Math.floor(r() * 5)] + 'cqw'); x.style.setProperty('--c', L[Math.floor(r() * 5)] + 'cqw'); });
  const rm = () => { if (mq && mq.matches) root.dataset.rm = '1'; else delete root.dataset.rm; };
  rm();
  const pause = (p) => { if (p) root.dataset.paused = '1'; else delete root.dataset.paused; };
  let off = false;
  const onVis = () => pause(document.hidden || off);
  document.addEventListener('visibilitychange', onVis);
  if (mq && mq.addEventListener) mq.addEventListener('change', rm);
  let io = null;
  if ('IntersectionObserver' in window) { io = new IntersectionObserver((es) => { off = !es[es.length - 1].isIntersecting; onVis(); }); io.observe(root); }
  host.append(root);
  const im = new Image(); im.onload = () => { if (HERO && HERO.root === root) root.dataset.ready = '1'; }; im.src = src;   // until it has loaded the still shows alone
  HERO = { host, root, id: String(id), destroy() { document.removeEventListener('visibilitychange', onVis); if (mq && mq.removeEventListener) mq.removeEventListener('change', rm); if (io) io.disconnect(); root.remove(); } };
  return root;
}

const api = {
  version: VERSION,
  /** Animates the still piece (`{ id, src }`, a same-origin path) inside `host`, a box the size of the art. A second call replaces the first. */
  hero,
  stages: Object.keys(STAGE),
  panels: ORDER.slice(),
  get pieces() { return GAL && GAL.tokens ? GAL.tokens.length : 0; },
  /** Puts the widget into `el`. opts: { art: folder of art/gallery/ ('art/gallery/'), token: a token id from the manifest (default: random per wait), steps: 'full' | 'basic', reduceMotion: bool } */
  mount(host, opts = {}) {
    host = host || document.querySelector('[data-luna-wait]') || document.querySelector('[data-wait-scene]') || document.getElementById('luna-wait');
    if (!host) { console.warn('lunaWait.mount: no element to mount into'); return null; }
    const tok = opts.token ?? opts.piece;
    const want = { art: opts.art ?? (S && S.opts.art) ?? BASE, token: tok, steps: opts.steps ?? (S && S.opts.steps) ?? 'full', reduceMotion: opts.reduceMotion ?? (S && S.opts.reduceMotion) ?? false };
    if (S && S.host === host && (S.opts.art ?? BASE) === want.art && (S.opts.steps || 'full') === want.steps) {
      if (!!S.opts.reduceMotion !== !!want.reduceMotion) { S.opts.reduceMotion = want.reduceMotion; S.syncRm(); if (S.stage) render(S); }
      if (tok && GAL && GAL.tokens.some((x) => x.id === tok)) { S.fixed = true; if (tok !== S.piece) pick(S, tok); }
      else if (!tok && 'token' in opts || 'piece' in opts && !tok) { S.fixed = false; }
      return S.root;
    }
    const was = S && S.stage, wasPanel = S && S.forcePanel, hold = S && S.hold, wasPiece = S && S.piece, wasFixed = S && S.fixed;
    if (S) { S.destroy(); S = null; }
    if (!want.token && wasPiece && wasFixed) want.token = wasPiece;
    S = build(host, want);
    if (!want.token && wasPiece && !wasFixed) { /* a fresh random piece is fine */ }
    if (was) api.show(was, { panel: wasPanel, hold });
    return S.root;
  },
  /** Shows a stage: the wallet's (fee, sending, approve, sign, proof, wallet, sent, accepted) or the wait's own (waiting, proving, landing, done; aliases: queued, prove, land, landed). opts: { panel, hold } pins one caption panel (review). */
  show(stage, opts = {}) {
    const key = ALIAS[stage] || stage;
    if (!STAGE[key]) { if (!warned.has(stage)) { warned.add(stage); console.warn('lunaWait.show: unknown stage (ignored)', stage); } return false; }
    if (!S) api.mount();
    if (!S) return false;
    const inst = S, st = STAGE[key], prevScene = inst.stage ? STAGE[inst.stage].scene : null;
    const same = inst.stage === key && !opts.panel && !inst.forcePanel && (!opts.kind || opts.kind === inst.kind);
    if (same) return true;
    if (!inst.t0 || prevScene === 'done' || !prevScene) {   // a new wait starts: a new random piece (unless the page fixed one)
      inst.t0 = opts.since > 0 && opts.since < Date.now() ? Number(opts.since) : Date.now(); inst.end = 0; inst.seen = {};   // `since`: when the wait really began (a reload)
      if (inst.started && !inst.fixed) { const id = randToken(inst, inst.piece); if (id) pick(inst, id); }
      inst.started = true;
      inst.kind = opts.kind || 'join';   // a new wait is what the caller says it is (a deposit when it does not say)
    }
    if (opts.kind) inst.kind = opts.kind;
    if (inst.root.hidden) {
      inst.justShown = true; inst.offscreen = false; inst.paused = !!document.hidden; if (inst.paused) inst.root.dataset.paused = '1'; else delete inst.root.dataset.paused;
      if (inst.io) { inst.io.unobserve(inst.root); inst.io.observe(inst.root); }
    }
    inst.root.hidden = false; inst.syncRm();
    inst.stage = key; inst.scene = st.scene; inst.sub = st.sub || inst.sub; inst.hold = !!opts.hold;
    inst.forcePanel = opts.panel && inst.panels[opts.panel] ? opts.panel : null;
    clearTimeout(inst.tm);
    render(inst);
    tickClock(inst);
    return true;
  },
  /** Stops the loop and the clock and hides the widget. */
  stop() {
    if (!S) return;
    clearTimeout(S.tm); clearTimeout(S.sayTm); clearInterval(S.clock);
    S.root.hidden = true; S.stage = null; S.scene = null; S.panel = null; S.t0 = 0; S.forcePanel = null; S.hold = false;
    S.status.textContent = '';
  },
  get stage() { return S && S.stage; },
  get panel() { return S && S.panel; },
  get piece() { return S && S.piece; },
};
window.lunaWait = api;
window.waitScene = api;
// the hero of /spx/: the piece aeon-pick.js chose is animated in place (it fires `aeon:pick` on #aeon-stage; one that fired before this loaded is read from the stage)
const stage = document.getElementById('aeon-stage');
if (stage) {
  const on = (id, src) => hero(stage, { id, src });
  stage.addEventListener('aeon:pick', (e) => on(e.detail?.id, e.detail?.src));
  const img = stage.querySelector('img');
  if (stage.dataset.aeonId && img) on(stage.dataset.aeonId, new URL(img.currentSrc || img.src, location.href).pathname);
}
})();
