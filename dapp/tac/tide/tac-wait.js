/* ============================================================================================================================
   TAC WAIT: the TAC Tide Pool page's waiting animation, self-contained (CSS + DOM + logic), with the same API as the SPX and PEPE
   pages' (spx/luna-wait.js, pepe/frog-wait.js), which the Tide Pool panel calls: window.lunaWait = { show(stage, opts), stop(), mount(el, opts) }.
   The TAC coin (the page's own #tk-tac mark) rolls along five steps (SENT, LEADER, PROOF, LANDING, DONE) over a field of glyphs that
   stirs while the leader works. Drawn here as SVG, CSS and text; nothing is fetched. The words of each stage are what the stage is, and nothing more.
   ============================================================================================================================ */
(() => {
'use strict';
if (window.lunaWait && window.lunaWait.version) return;
const VERSION = '1.0-tac';

const STEPS = ['SENT', 'LEADER', 'PROOF', 'LANDING', 'DONE'];
// each stage: the step the coin sits on, the scene the glyphs play there, and the status line
const STAGE = {
  fee:      { step: 0, scene: 'prep', say: 'Working out the fee…' },
  sending:  { step: 0, scene: 'prep', say: 'Proving it on this device…' },
  approve:  { step: 0, scene: 'prep', say: 'Approve in your wallet…' },
  sign:     { step: 0, scene: 'prep', say: 'Sign in your wallet…' },
  proof:    { step: 0, scene: 'prep', say: 'Proved here. Handing it to the leader…' },
  wallet:   { step: 0, scene: 'prep', say: 'Confirm in your wallet…' },
  sent:     { step: 0, scene: 'sent', say: 'Sent. Waiting for Ethereum…' },
  accepted: { step: 1, scene: 'wait', say: 'The leader has it.' },
  waiting:  { step: 1, scene: 'wait', say: 'Waiting for the leader to pick it up.' },
  proving:  { step: 2, scene: 'prove', say: 'The leader is proving the block that takes it in.' },
  landing:  { step: 3, scene: 'land', say: 'The block is landing on Ethereum.' },
  done:     { step: 4, scene: 'done', say: 'Landed on Ethereum.' },
};
const ALIAS = { queue: 'waiting', queued: 'waiting', pending: 'waiting', leader: 'waiting', wait: 'waiting', prove: 'proving', land: 'landing', submitting: 'landing', landed: 'done', complete: 'done' };
const ETA = 'Usually 5 to 40 minutes.';
const LONG = 45 * 60e3, LONGER = 'Longer than usual. Your funds stay yours the whole time.';
// the glyph field: light to dense, as the page's glyph art ramps; how much of it stirs and how dense it runs, by scene
const RAMP = ' .:-=+*#%@';
const STIR = { prep: [0.04, 3], sent: [0.08, 4], wait: [0.06, 4], prove: [0.22, 9], land: [0.1, 6], done: [0, 2] };
const COLS = 44, ROWS = 5;

/* ---------- CSS ------------------------------------------------------------------------------------------------------------- */
const CSS = `
.ttw{--ttw-tac:var(--orange,#f7931a);--ttw-ink:var(--ink,#17181b);--ttw-mute:var(--mute,#5c5d62);--ttw-card:var(--card,#f1f1ef);--ttw-hair:var(--hair-2,rgba(23,24,27,.24));
  display:grid;gap:10px;width:100%;max-width:460px;margin-inline:auto;color:var(--ttw-ink);font:400 13px/1.5 var(--sans,system-ui,sans-serif)}
.ttw[hidden]{display:none}
.ttw *{box-sizing:border-box}
.ttw-stage{position:relative;padding:14px 14px 10px;background:var(--ttw-card);border:1px solid var(--ttw-hair);border-radius:16px;overflow:hidden;isolation:isolate}
.ttw-field{position:absolute;inset:0 0 40px;margin:0;padding:8px 10px;font:500 11px/1.25 var(--mono,ui-monospace,monospace);letter-spacing:.12em;color:var(--ttw-mute);opacity:.38;white-space:pre;overflow:hidden;pointer-events:none;z-index:0}
.ttw-stage[data-scene="prove"] .ttw-field{color:var(--ttw-tac);opacity:.55}
.ttw-stage[data-scene="done"] .ttw-field{opacity:.18}
.ttw-track{position:relative;z-index:1;display:grid;grid-template-columns:repeat(5,minmax(0,1fr));align-items:end;margin:0;padding:52px 0 0;list-style:none}
.ttw-track::before{content:'';position:absolute;left:10%;right:10%;bottom:31px;border-top:1.5px dashed var(--ttw-hair)}
.ttw-track li{position:relative;display:grid;justify-items:center;gap:7px;font:600 10px/1 var(--mono,ui-monospace,monospace);letter-spacing:.1em;color:var(--ttw-mute)}
.ttw-track li i{display:block;width:12px;height:12px;border-radius:50%;background:var(--ttw-card);border:1.5px solid var(--ttw-hair)}
.ttw-track li[data-s="done"] i{background:var(--ttw-ink);border-color:var(--ttw-ink)}
.ttw-track li[data-s="now"]{color:var(--ttw-ink)}
.ttw-track li[data-s="now"] i{background:var(--ttw-tac);border-color:var(--ttw-tac);box-shadow:0 0 0 4px color-mix(in srgb,var(--ttw-tac) 24%,transparent)}
.ttw-coin{position:absolute;z-index:2;bottom:46px;width:42px;height:42px;transform:translateX(-50%);transition:left .8s cubic-bezier(.3,.1,.3,1)}
.ttw-coin svg{display:block;width:100%;height:100%;filter:drop-shadow(0 6px 8px rgba(0,0,0,.18))}
.ttw-roll{width:100%;height:100%}
.ttw-roll.go{animation:ttw-roll .8s cubic-bezier(.3,.1,.3,1)}
.ttw-stage[data-scene="prep"] .ttw-roll{animation:ttw-breathe 1.6s ease-in-out infinite}
.ttw-stage[data-scene="wait"] .ttw-roll{animation:ttw-bob 2.4s ease-in-out infinite}
.ttw-stage[data-scene="prove"] .ttw-roll{animation:ttw-spin 2.6s linear infinite}
.ttw-stage[data-scene="land"] .ttw-roll{animation:ttw-bob 1.2s ease-in-out infinite}
.ttw-stage[data-scene="done"] .ttw-roll{animation:ttw-pop .7s cubic-bezier(.34,1.56,.64,1)}
.ttw-stamp{position:absolute;left:12px;top:10px;z-index:3;padding:3px 9px;border-radius:999px;background:var(--ttw-ink);color:var(--ttw-card);font:600 10px/1.6 var(--mono,ui-monospace,monospace);letter-spacing:.12em;opacity:0;transform:scale(.6);transition:opacity .3s,transform .3s}
.ttw-stage[data-scene="done"] .ttw-stamp{opacity:1;transform:none}
.ttw-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.ttw-steps{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);margin:0;padding:0}
.ttw-status{margin:0;padding:10px 12px;background:var(--ttw-card);border:1px solid var(--ttw-hair);border-left:3px solid var(--ttw-tac);border-radius:12px;overflow-wrap:anywhere}
.ttw-status b{display:block;margin-bottom:2px;font:600 10px/1.3 var(--mono,ui-monospace,monospace);letter-spacing:.14em;color:var(--ttw-mute)}
.ttw-status .ttw-line2{font-weight:500}
.ttw-status .ttw-eta{display:block;margin-top:2px;color:var(--ttw-mute)}
.ttw-hint{display:flex;justify-content:space-between;gap:4px 12px;flex-wrap:wrap;margin:0;color:var(--ttw-mute);font-size:12px}
.ttw-el{font:500 12px var(--mono,ui-monospace,monospace);font-variant-numeric:tabular-nums}
@keyframes ttw-roll{0%{transform:rotate(0)}100%{transform:rotate(360deg)}}
@keyframes ttw-breathe{50%{transform:scale(.92)}}
@keyframes ttw-bob{50%{transform:translateY(-6px)}}
@keyframes ttw-spin{to{transform:rotateY(360deg)}}
@keyframes ttw-pop{0%{transform:scale(.7)}100%{transform:none}}
.ttw[data-rm] *,.ttw[data-rm] *::before,.ttw[data-rm] *::after{animation:none!important;transition:none!important}
.ttw[data-paused] *{animation-play-state:paused!important}
@media (prefers-reduced-motion: reduce){.ttw *,.ttw *::before,.ttw *::after{animation:none!important;transition:none!important}}
`;

/* ---------- the widget ------------------------------------------------------------------------------------------------------- */
let S = null;
const warned = new Set();
const mq = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
const make = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
const mmss = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const stepX = (i) => 10 + i * 20;   // the steps' centres, in % of the track's width
function css() { if (!document.getElementById('ttw-css')) { const st = document.createElement('style'); st.id = 'ttw-css'; st.textContent = CSS; document.head.append(st); } }
// the coin: the page's own TAC mark when it has one (the front page's #tk-tac symbol), else a plain disc with the T
const COIN = () => (document.getElementById('tk-tac')
  ? '<svg viewBox="0 0 32 32" aria-hidden="true" focusable="false"><use href="#tk-tac"/></svg>'
  : '<svg viewBox="0 0 32 32" aria-hidden="true" focusable="false"><circle cx="16" cy="16" r="16" fill="#0a0a0a"/><path d="M17.5 7L13 22.5Q13 25 18 24M10 11L21 11" fill="none" stroke="#f7931a" stroke-width="2.6" stroke-linecap="round"/></svg>');

function build(host, opts = {}) {
  css();
  const root = make(`<div class="ttw" role="group" hidden aria-label="Waiting for your block">
    <div class="ttw-stage" data-scene="prep">
      <pre class="ttw-field" aria-hidden="true"></pre>
      <ol class="ttw-track" aria-hidden="true">${STEPS.map((n) => `<li data-s="todo"><i></i><span>${n}</span></li>`).join('')}</ol>
      <div class="ttw-coin" aria-hidden="true"><div class="ttw-roll">${COIN()}</div></div>
      <span class="ttw-stamp" aria-hidden="true">IN THE POOL</span>
    </div>
    <ol class="ttw-steps" aria-label="Steps">${STEPS.map((n, i) => `<li data-s="todo"><span>${i + 1}. ${n}<span class="ttw-sr"></span></span></li>`).join('')}</ol>
    <p class="ttw-status" role="status" aria-live="polite" aria-atomic="true"></p>
    <p class="ttw-hint" aria-hidden="true"><span class="ttw-note"></span><span class="ttw-el"></span></p>
  </div>`);
  host.append(root);
  const q = (s) => root.querySelector(s);
  const inst = { root, host, opts, stage: null, step: -1, t0: 0, end: 0, clock: 0, fieldTm: 0, cells: [], paused: false, rm: false,
    box: q('.ttw-stage'), field: q('.ttw-field'), coin: q('.ttw-coin'), roll: q('.ttw-roll'), status: q('.ttw-status'), note: q('.ttw-note'), elapsed: q('.ttw-el'),
    track: [...root.querySelectorAll('.ttw-track li')], steps: [...root.querySelectorAll('.ttw-steps li')] };
  inst.roll.addEventListener('animationend', (e) => { if (e.animationName === 'ttw-roll') inst.roll.classList.remove('go'); });
  const syncRm = () => { inst.rm = !!(opts.reduceMotion || (mq && mq.matches)); if (inst.rm) root.dataset.rm = '1'; else delete root.dataset.rm; };
  syncRm(); inst.syncRm = syncRm;
  const onRm = () => syncRm(), onVis = () => setPaused(inst, document.hidden || inst.offscreen);
  if (mq && mq.addEventListener) mq.addEventListener('change', onRm);
  document.addEventListener('visibilitychange', onVis);
  if ('IntersectionObserver' in window) {
    inst.io = new IntersectionObserver((es) => { if (root.hidden) return; inst.offscreen = !es[es.length - 1].isIntersecting; setPaused(inst, document.hidden || inst.offscreen); });
    inst.io.observe(root);
  }
  inst.destroy = () => { clearInterval(inst.clock); clearInterval(inst.fieldTm); document.removeEventListener('visibilitychange', onVis); if (mq && mq.removeEventListener) mq.removeEventListener('change', onRm); if (inst.io) inst.io.disconnect(); root.remove(); };
  return inst;
}
function setPaused(inst, p) { if (inst.paused === p) return; inst.paused = p; if (p) inst.root.dataset.paused = '1'; else delete inst.root.dataset.paused; }
// the field: each cell a glyph of the ramp; a share of them steps up or down a little each beat, under a ceiling the scene sets
function field(inst, scene) {
  clearInterval(inst.fieldTm);
  const [stir, top] = STIR[scene] || STIR.prep;
  if (!inst.cells.length) inst.cells = Array.from({ length: COLS * ROWS }, () => (Math.random() * 3) | 0);
  const paint = () => { let s = ''; for (let r = 0; r < ROWS; r++) { for (let c = 0; c < COLS; c++) s += RAMP[Math.min(inst.cells[r * COLS + c], top)]; s += '\n'; } inst.field.textContent = s; };
  const beat = () => { if (inst.paused) return; for (let n = Math.ceil(inst.cells.length * stir); n > 0; n--) { const i = (Math.random() * inst.cells.length) | 0; inst.cells[i] = Math.max(0, Math.min(top, inst.cells[i] + ((Math.random() * 3) | 0) - 1)); } paint(); };
  paint();
  if (stir > 0 && !inst.rm) inst.fieldTm = setInterval(beat, 140);
}
function render(inst, key) {
  const st = STAGE[key], step = st.step, total = STEPS.length;
  inst.box.dataset.scene = st.scene;
  inst.root.dataset.stage = key;
  inst.coin.style.left = `${stepX(step)}%`;
  if (step !== inst.step && inst.step >= 0 && !inst.rm) { inst.roll.classList.remove('go'); void inst.roll.offsetWidth; inst.roll.classList.add('go'); }
  inst.step = step;
  const mark = (li, i) => { li.dataset.s = i < step ? 'done' : i === step ? (st.scene === 'done' ? 'done' : 'now') : 'todo'; };
  inst.track.forEach(mark);
  inst.steps.forEach((li, i) => { mark(li, i); li.querySelector('.ttw-sr').textContent = li.dataset.s === 'done' ? ', done' : li.dataset.s === 'now' ? ', current step' : ', not yet'; if (i === step) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current'); });
  const eta = st.scene === 'wait' || st.scene === 'prove' ? ETA : '';
  inst.status.innerHTML = '<b></b><span class="ttw-line2"></span><span class="ttw-eta"></span>';
  inst.status.querySelector('b').textContent = `STEP ${step + 1} OF ${total}`;
  inst.status.querySelector('.ttw-line2').textContent = st.say;
  inst.status.querySelector('.ttw-eta').textContent = eta;
  inst.note.textContent = st.scene === 'done' ? 'Landed with its block, settled on Ethereum.' : 'It lands with the next block, settled on Ethereum.';
  field(inst, st.scene);
}
function tickClock(inst) {
  clearInterval(inst.clock);
  const done = STAGE[inst.stage].scene === 'done';
  const paint = () => {
    inst.elapsed.textContent = inst.t0 ? (done ? `took ${mmss(inst.end - inst.t0)}` : `${mmss(Date.now() - inst.t0)} so far`) : '';
    const eta = inst.status.querySelector('.ttw-eta'), sc = STAGE[inst.stage].scene;
    if (eta && inst.t0 && (sc === 'wait' || sc === 'prove' || sc === 'land') && Date.now() - inst.t0 > LONG) eta.textContent = LONGER;
  };
  if (done) { inst.end = inst.end || Date.now(); paint(); return; }
  inst.end = 0; paint(); inst.clock = setInterval(paint, 1000);
}

const api = {
  version: VERSION,
  stages: Object.keys(STAGE),
  steps: STEPS.slice(),
  /** Puts the widget into `host` (default: the page's [data-luna-wait] box). opts: { reduceMotion: bool } */
  mount(host, opts = {}) {
    host = host || document.querySelector('[data-luna-wait]') || document.getElementById('luna-wait');
    if (!host) return null;
    if (S && S.host === host && host.contains(S.root)) return S.root;
    const was = S && S.stage, t0 = S && S.t0;
    if (S) { S.destroy(); S = null; }
    S = build(host, opts);
    if (was) api.show(was, { since: t0 });
    return S.root;
  },
  /** Shows a stage: the wallet's (fee, sending, approve, sign, proof, wallet, sent, accepted) or the wait's own (waiting, proving, landing, done). opts: { since } (ms: when the wait began) */
  show(stage, opts = {}) {
    const key = ALIAS[stage] || stage;
    if (!STAGE[key]) { if (!warned.has(stage)) { warned.add(stage); console.warn('lunaWait.show: unknown stage (ignored)', stage); } return false; }
    if (!S || !document.contains(S.root)) api.mount();
    if (!S) return false;
    const inst = S, prev = inst.stage ? STAGE[inst.stage].scene : null;
    if (inst.stage === key) return true;
    if (!inst.t0 || prev === 'done' || !prev) { inst.t0 = opts.since > 0 && opts.since < Date.now() ? Number(opts.since) : Date.now(); inst.end = 0; inst.step = -1; }
    if (inst.root.hidden) { inst.offscreen = false; setPaused(inst, !!document.hidden); if (inst.io) { inst.io.unobserve(inst.root); inst.io.observe(inst.root); } }
    inst.root.hidden = false; inst.syncRm();
    inst.stage = key;
    render(inst, key);
    tickClock(inst);
    return true;
  },
  /** Stops the clock and the field and hides the widget. */
  stop() {
    if (!S) return;
    clearInterval(S.clock); clearInterval(S.fieldTm);
    S.root.hidden = true; S.stage = null; S.t0 = 0; S.step = -1; S.status.textContent = '';
  },
  get stage() { return S && S.stage; },
  get pad() { return S ? S.step : -1; },
};
window.lunaWait = api;
})();
