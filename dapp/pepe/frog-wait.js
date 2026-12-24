/* ============================================================================================================================
   FROG WAIT: the PEPE page's waiting animation, self-contained (CSS + DOM + logic), with the same API as the SPX page's
   (spx/luna-wait.js), which the Tide Pool panel calls: window.lunaWait = { show(stage, opts), stop(), mount(el, opts) }.
   A frog hops along five lily pads, one per step (SENT, LEADER, PROOF, LANDING, DONE), and does something on each while it waits.
   Original art, drawn here as SVG and CSS; nothing is fetched. The words of each stage are what the stage is, and nothing more.
   ============================================================================================================================ */
(() => {
'use strict';
if (window.lunaWait && window.lunaWait.version) return;
const VERSION = '1.0-pepe';

const STEPS = ['SENT', 'LEADER', 'PROOF', 'LANDING', 'DONE'];
// each stage: the lily pad the frog sits on (the step), the scene it plays there, and the status line
const STAGE = {
  fee:      { pad: 0, scene: 'prep', say: 'Working out the fee…' },
  sending:  { pad: 0, scene: 'prep', say: 'Proving it on this device…' },
  approve:  { pad: 0, scene: 'prep', say: 'Approve in your wallet…' },
  sign:     { pad: 0, scene: 'prep', say: 'Sign in your wallet…' },
  proof:    { pad: 0, scene: 'prep', say: 'Proved here. Handing it to the leader…' },
  wallet:   { pad: 0, scene: 'prep', say: 'Confirm in your wallet…' },
  sent:     { pad: 0, scene: 'sent', say: 'Sent. Waiting for Ethereum…' },
  accepted: { pad: 1, scene: 'wait', say: 'The leader has it.' },
  waiting:  { pad: 1, scene: 'wait', say: 'Waiting for the leader to pick it up.' },
  proving:  { pad: 2, scene: 'prove', say: 'The leader is proving the block that takes it in.' },
  landing:  { pad: 3, scene: 'land', say: 'The block is landing on Ethereum.' },
  done:     { pad: 4, scene: 'done', say: 'Landed on Ethereum.' },
};
const ALIAS = { queue: 'waiting', queued: 'waiting', pending: 'waiting', leader: 'waiting', wait: 'waiting', prove: 'proving', land: 'landing', submitting: 'landing', landed: 'done', complete: 'done' };
// what the frog says, by scene (a scene that waits a while cycles its lines)
const LINES = {
  prep: ['Warming up the legs.', 'Ready to hop.'],
  sent: ['Hop!', 'Off the bank.'],
  wait: ['Waiting on the leader.', 'Frogs are patient.', 'Catching flies meanwhile.'],
  prove: ['Ribbit. Proving.', 'Big brain frog at work.', 'Still proving. Still a frog.'],
  land: ['Coming in to land.', 'Almost on the pad.'],
  done: ['Landed. Ribbit!'],
};
const ETA = 'Usually 5 to 40 minutes.';
const LONG = 45 * 60e3, LONGER = 'Longer than usual. Your funds stay yours the whole time.';

/* ---------- the art ------------------------------------------------------------------------------------------------------------ */
const K = '#0d1f0f';
const FROG = `<svg class="frw-f" viewBox="0 0 200 200" aria-hidden="true" focusable="false">
<g stroke="${K}" stroke-width="6" stroke-linejoin="round">
<ellipse cx="44" cy="158" rx="36" ry="26" fill="#4ea63a"/><ellipse cx="156" cy="158" rx="36" ry="26" fill="#4ea63a"/>
<ellipse cx="100" cy="142" rx="60" ry="46" fill="#5db443"/><ellipse cx="100" cy="152" rx="36" ry="28" fill="#cdefa8" stroke-width="5"/>
<ellipse cx="100" cy="94" rx="76" ry="46" fill="#5db443"/><circle cx="64" cy="56" r="28" fill="#5db443"/><circle cx="136" cy="56" r="28" fill="#5db443"/>
<circle cx="64" cy="59" r="19" fill="#fff" stroke-width="5"/><circle cx="136" cy="59" r="19" fill="#fff" stroke-width="5"/></g>
<g class="frw-pu" fill="${K}"><circle cx="71" cy="64" r="8"/><circle cx="143" cy="64" r="8"/></g>
<g class="frw-lid" fill="#5db443" stroke="${K}" stroke-width="5"><path d="M45 59 A19 19 0 0 1 83 59 Z"/><path d="M117 59 A19 19 0 0 1 155 59 Z"/></g>
<ellipse cx="44" cy="100" rx="9" ry="5.5" fill="#ff8fa3" opacity=".8"/><ellipse cx="156" cy="100" rx="9" ry="5.5" fill="#ff8fa3" opacity=".8"/>
<path d="M38 104 Q100 150 162 104 Q100 128 38 104Z" fill="#e2492f" stroke="${K}" stroke-width="6" stroke-linejoin="round"/>
<path class="frw-sw" d="M170 40 q10 16 0 22 q-10 -6 0 -22z" fill="#8fd8ff" stroke="${K}" stroke-width="4"/>
</svg>`;
const PAD = `<svg viewBox="0 0 100 34" aria-hidden="true" focusable="false"><path d="M50 17 L74 9 A48 15 0 1 1 64 5 Z" fill="#2e9a47" stroke="${K}" stroke-width="3.5" stroke-linejoin="round"/><path d="M50 18 L22 14 M50 18 L34 28 M50 18 L70 28" stroke="#7fd36b" stroke-width="2.5" stroke-linecap="round"/></svg>`;
const FLY = `<svg viewBox="0 0 30 24" aria-hidden="true" focusable="false"><ellipse class="frw-w" cx="10" cy="7" rx="6" ry="7" fill="#fff" stroke="${K}" stroke-width="2"/><ellipse class="frw-w" cx="20" cy="7" rx="6" ry="7" fill="#fff" stroke="${K}" stroke-width="2"/><circle cx="15" cy="15" r="7" fill="${K}"/></svg>`;
const SPARK = `<svg viewBox="0 0 20 20" aria-hidden="true" focusable="false"><path d="M10 0 l3 7 7 3 -7 3 -3 7 -3 -7 -7 -3 7 -3z" fill="#ffd43b" stroke="${K}" stroke-width="2" stroke-linejoin="round"/></svg>`;

/* ---------- CSS ------------------------------------------------------------------------------------------------------------- */
const CSS = `
.frw{--frw-k:#0d1f0f;--frw-frog:#5db443;--frw-yolk:#ffd43b;--frw-lip:#e2492f;--frw-font:var(--chunk,var(--mono,system-ui,sans-serif));
  display:grid;gap:10px;width:100%;max-width:440px;margin-inline:auto;color:var(--ink,#0d1f0f);font:500 13px/1.5 var(--frw-font)}
.frw[hidden]{display:none}
.frw *{box-sizing:border-box}
.frw-pond{position:relative;aspect-ratio:2/1;overflow:hidden;border:3px solid var(--frw-k);box-shadow:5px 5px 0 var(--frw-k);
  background:radial-gradient(9% 11% at 16% 26%,#fff 96%,transparent),radial-gradient(7% 9% at 23% 20%,#fff 96%,transparent),radial-gradient(10% 11% at 80% 22%,#fff 96%,transparent),radial-gradient(6% 8% at 87% 17%,#fff 96%,transparent),
  radial-gradient(14% 28% at 50% 0,#ffe36e 60%,transparent 62%),linear-gradient(180deg,#dff7c8 0,#f4ffe6 48%,#3fb6a8 48% 100%);isolation:isolate;container-type:inline-size}
.frw-pond::before{content:'';position:absolute;left:-2%;right:-2%;top:45%;height:7%;background:radial-gradient(circle at 10px -4px,transparent 11px,#3fb6a8 12px) 0 0/24px 100% repeat-x;z-index:1}
.frw-pond::after{content:'';position:absolute;inset:0;pointer-events:none;background:radial-gradient(circle,rgba(13,31,15,.08) 1.4px,transparent 1.6px) 0 0/12px 12px;z-index:0}
.frw-pads{position:absolute;left:0;right:0;bottom:16%;margin:0;padding:0;list-style:none;z-index:2}
.frw-pads li{position:absolute;bottom:0;width:17%;transform:translateX(-50%)}
.frw-pads li svg{display:block;width:100%;height:auto}
.frw-pads li span{position:absolute;left:50%;top:100%;transform:translate(-50%,2px);font:900 2.4cqw/1 var(--frw-font);letter-spacing:.06em;color:#e9fffb;white-space:nowrap}
.frw-pads li[data-s="done"] span{color:var(--frw-yolk)}
.frw-pads li[data-s="now"] span{color:#fff;text-decoration:underline;text-underline-offset:2px}
.frw-frog{position:absolute;bottom:calc(16% + 2.2cqw);width:17%;transform:translateX(-50%);z-index:4;transition:left .7s cubic-bezier(.3,.1,.3,1)}
.frw-hop{transform-origin:50% 100%}
.frw-hop.go{animation:frw-hop .7s ease-out}
.frw-f{display:block;width:100%;height:auto;overflow:visible}
.frw-f .frw-lid path{transform-box:fill-box;transform-origin:center top}
.frw-f .frw-sw{opacity:0}
.frw-tongue{position:absolute;left:62%;top:58%;width:0;height:1cqw;background:#ff6f91;border:.3cqw solid var(--frw-k);border-radius:1cqw;transform-origin:0 50%;transform:rotate(-28deg) scaleX(0);z-index:5}
.frw-say{position:absolute;bottom:calc(16% + 20cqw);min-width:14cqw;max-width:44cqw;padding:1.2cqw 2cqw;background:#fff;border:.6cqw solid var(--frw-k);box-shadow:.8cqw .8cqw 0 var(--frw-k);
  font:800 2.9cqw/1.2 var(--frw-font);text-align:center;transform:translateX(-50%);z-index:6;transition:left .7s cubic-bezier(.3,.1,.3,1)}
.frw-say::after{content:'';position:absolute;left:44%;top:100%;border:1.6cqw solid transparent;border-top-color:var(--frw-k)}
.frw-fly{position:absolute;width:5.5%;left:40%;top:18%;z-index:6;opacity:0}
.frw-fly svg{display:block;width:100%;height:auto}
.frw-think{position:absolute;bottom:calc(16% + 11cqw);padding:.6cqw 1.2cqw;background:#fff;border:.5cqw solid var(--frw-k);border-radius:3cqw;font:900 2.8cqw/1 ui-monospace,Menlo,monospace;color:var(--frw-k);opacity:0;z-index:6;transform:translateX(-50%)}
.frw-spark{position:absolute;inset:0;z-index:7;pointer-events:none;display:none}
.frw-spark i{position:absolute;width:5cqw}
.frw-spark i svg{display:block;width:100%;height:auto}
.frw-pond[data-scene="done"] .frw-spark{display:block}
.frw-stamp{position:absolute;left:4%;top:8%;padding:1cqw 2cqw;background:var(--frw-lip);color:#fff;border:.6cqw solid var(--frw-k);box-shadow:.8cqw .8cqw 0 var(--frw-k);font:900 4cqw/1 var(--frw-font);letter-spacing:.04em;transform:rotate(-6deg) scale(0);z-index:8}
.frw-pond[data-scene="done"] .frw-stamp{transform:rotate(-6deg) scale(1)}
.frw-ripple{position:absolute;bottom:13%;width:20%;aspect-ratio:3/1;border:.5cqw solid #e9fffb;border-radius:50%;transform:translateX(-50%);opacity:0;z-index:1}
/* the steps, under the pond */
.frw-steps{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;margin:0;padding:8px 6px;list-style:none;background:var(--frw-k);border:3px solid var(--frw-k)}
.frw-steps li{position:relative;display:grid;justify-items:center;gap:4px;text-align:center;font:900 10px/1.1 var(--frw-font);letter-spacing:.06em;color:#a8bfa9}
.frw-steps li::before{content:'';position:absolute;top:10px;left:-50%;width:100%;height:3px;background:#3c5a40}
.frw-steps li:first-child::before{display:none}
.frw-steps i{position:relative;z-index:1;display:grid;place-items:center;width:22px;height:22px;background:var(--frw-k);border:2px solid #a8bfa9;border-radius:50%;color:#a8bfa9;font:900 11px/1 var(--frw-font);font-style:normal}
.frw-steps li[data-s="done"]{color:var(--frw-frog)}
.frw-steps li[data-s="done"]::before,.frw-steps li[data-s="now"]::before{background:var(--frw-frog)}
.frw-steps li[data-s="done"] i{background:var(--frw-frog);border-color:var(--frw-frog);color:var(--frw-k)}
.frw-steps li[data-s="now"]{color:var(--frw-yolk)}
.frw-steps li[data-s="now"] i{background:var(--frw-yolk);border-color:#fff;color:var(--frw-k)}
.frw-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.frw-status{margin:0;padding:9px 12px;color:var(--frw-k);background:#fff;border:3px solid var(--frw-k);border-left-width:10px;border-left-color:var(--frw-frog);box-shadow:4px 4px 0 var(--frw-k);font:500 13px/1.5 var(--frw-font);overflow-wrap:anywhere}
.frw-status b{font:900 10.5px/1.2 var(--frw-font);letter-spacing:.14em;color:#1f6b26;margin-right:8px;white-space:nowrap}
.frw-status .frw-line2{font-weight:800}
.frw-status .frw-eta{display:block;margin-top:2px;color:var(--mute,#33473a)}
.frw-hint{display:flex;justify-content:space-between;gap:4px 12px;flex-wrap:wrap;margin:0;color:var(--mute,#33473a);font:500 12px/1.4 var(--frw-font)}
.frw-el{font-variant-numeric:tabular-nums}
/* what the frog does on each pad */
.frw-pond[data-scene="prep"] .frw-hop{animation:frw-crouch .9s ease-in-out infinite}
.frw-pond[data-scene="wait"] .frw-fly{opacity:1;animation:frw-buzz 3.2s ease-in-out infinite}
.frw-pond[data-scene="wait"] .frw-w{transform-box:fill-box;transform-origin:center bottom;animation:frw-flap .12s steps(2,jump-none) infinite}
.frw-pond[data-scene="wait"] .frw-tongue{width:15cqw;animation:frw-lick 3.2s ease-in-out infinite}
.frw-pond[data-scene="wait"] .frw-pu{animation:frw-look 3.2s ease-in-out infinite}
.frw-pond[data-scene="prove"] .frw-lid path{transform:scaleY(1.7)}
.frw-pond[data-scene="prove"] .frw-sw{animation:frw-sweat 2.4s ease-in infinite}
.frw-pond[data-scene="prove"] .frw-think{opacity:1;animation:frw-float 1.6s ease-in-out infinite}
.frw-pond[data-scene="prove"] .frw-pads li[data-s="now"] svg{animation:frw-wob 1.6s ease-in-out infinite}
.frw-pond[data-scene="land"] .frw-hop{animation:frw-bob 1.2s ease-in-out infinite}
.frw-pond[data-scene="land"] .frw-ripple{animation:frw-ring 1.6s ease-out infinite}
.frw-pond[data-scene="done"] .frw-hop{animation:frw-joy .8s ease-in-out infinite}
.frw-pond[data-scene="done"] .frw-spark i{animation:frw-twk .9s ease-in-out infinite}
.frw-pond:not([data-scene="wait"]) .frw-fly{animation:none}
.frw-f .frw-lid path{animation:frw-blink 4.5s steps(1,end) infinite}
.frw-pond[data-scene="prove"] .frw-lid path{animation:none}
@keyframes frw-hop{0%{transform:translateY(0) scale(1.08,.9)}35%{transform:translateY(-55%) scale(.95,1.08)}70%{transform:translateY(0) scale(1.1,.88)}100%{transform:none}}
@keyframes frw-crouch{50%{transform:scale(1.06,.9)}}
@keyframes frw-buzz{0%,100%{transform:translate(0,0)}25%{transform:translate(60%,-40%)}50%{transform:translate(120%,10%)}75%{transform:translate(40%,30%)}}
@keyframes frw-flap{50%{transform:scaleY(.3)}}
@keyframes frw-lick{0%,70%,86%,100%{transform:rotate(-28deg) scaleX(0)}76%,80%{transform:rotate(-28deg) scaleX(1)}}
@keyframes frw-look{0%,100%{transform:translate(0,0)}50%{transform:translate(-4px,-3px)}}
@keyframes frw-sweat{0%{opacity:0;transform:translateY(0)}20%{opacity:1}100%{opacity:0;transform:translateY(24px)}}
@keyframes frw-float{50%{transform:translate(-50%,-30%)}}
@keyframes frw-wob{0%,100%{transform:rotate(-4deg)}50%{transform:rotate(4deg)}}
@keyframes frw-bob{50%{transform:translateY(-12%)}}
@keyframes frw-ring{0%{opacity:.9;transform:translateX(-50%) scale(.6)}100%{opacity:0;transform:translateX(-50%) scale(1.5)}}
@keyframes frw-joy{0%,100%{transform:translateY(0) rotate(0)}30%{transform:translateY(-30%) rotate(-8deg)}60%{transform:translateY(0) rotate(6deg)}}
@keyframes frw-twk{50%{transform:scale(.5) rotate(30deg);opacity:.5}}
@keyframes frw-blink{0%,93%,100%{transform:scaleY(1)}95%,98%{transform:scaleY(2.05)}}
.frw[data-rm] *,.frw[data-rm] *::before,.frw[data-rm] *::after{animation:none!important;transition:none!important}
.frw[data-rm] .frw-fly,.frw[data-rm] .frw-tongue{display:none}
.frw[data-paused] *{animation-play-state:paused!important}
@media (prefers-reduced-motion: reduce){.frw *,.frw *::before,.frw *::after{animation:none!important;transition:none!important}.frw .frw-fly,.frw .frw-tongue{display:none}}
`;

/* ---------- the widget ------------------------------------------------------------------------------------------------------- */
let S = null;
const warned = new Set();
const mq = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
const make = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
const mmss = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const padX = (i) => 10 + i * 20;   // the pads' centres, in % of the pond's width
function css() { if (!document.getElementById('frw-css')) { const st = document.createElement('style'); st.id = 'frw-css'; st.textContent = CSS; document.head.append(st); } }

function build(host, opts = {}) {
  css();
  const sparks = [[8, 12], [86, 30], [20, 40], [70, 8], [50, 22], [92, 60]].map(([x, y], i) => `<i style="left:${x}%;top:${y}%;animation-delay:${(i * .15).toFixed(2)}s">${SPARK}</i>`).join('');
  const root = make(`<div class="frw" role="group" hidden aria-label="Waiting for your block">
    <div class="frw-pond" data-scene="prep">
      <ol class="frw-pads" aria-hidden="true">${STEPS.map((n, i) => `<li data-s="todo" style="left:${padX(i)}%">${PAD}<span>${n}</span></li>`).join('')}</ol>
      <div class="frw-ripple" aria-hidden="true"></div>
      <div class="frw-frog" aria-hidden="true"><div class="frw-hop">${FROG}<i class="frw-tongue"></i></div></div>
      <div class="frw-fly" aria-hidden="true">${FLY}</div>
      <div class="frw-say" aria-hidden="true"></div>
      <div class="frw-think" aria-hidden="true"></div>
      <div class="frw-spark" aria-hidden="true">${sparks}</div>
      <div class="frw-stamp" aria-hidden="true">FEELS GOOD</div>
    </div>
    <ol class="frw-steps" aria-label="Steps">${STEPS.map((n, i) => `<li data-s="todo"><i aria-hidden="true">${i + 1}</i><span>${n}<span class="frw-sr"></span></span></li>`).join('')}</ol>
    <p class="frw-status" role="status" aria-live="polite" aria-atomic="true"></p>
    <p class="frw-hint" aria-hidden="true"><span class="frw-note"></span><span class="frw-el"></span></p>
  </div>`);
  host.append(root);
  const q = (s) => root.querySelector(s);
  const inst = { root, host, opts, stage: null, pad: -1, t0: 0, end: 0, clock: 0, lineTm: 0, thinkTm: 0, n: 0, paused: false, rm: false,
    pond: q('.frw-pond'), frog: q('.frw-frog'), hop: q('.frw-hop'), say: q('.frw-say'), think: q('.frw-think'), ripple: q('.frw-ripple'), status: q('.frw-status'), note: q('.frw-note'), elapsed: q('.frw-el'),
    pads: [...root.querySelectorAll('.frw-pads li')], steps: [...root.querySelectorAll('.frw-steps li')] };
  inst.hop.addEventListener('animationend', (e) => { if (e.animationName === 'frw-hop') inst.hop.classList.remove('go'); });
  const syncRm = () => { inst.rm = !!(opts.reduceMotion || (mq && mq.matches)); if (inst.rm) root.dataset.rm = '1'; else delete root.dataset.rm; };
  syncRm(); inst.syncRm = syncRm;
  const onRm = () => syncRm(), onVis = () => setPaused(inst, document.hidden || inst.offscreen);
  if (mq && mq.addEventListener) mq.addEventListener('change', onRm);
  document.addEventListener('visibilitychange', onVis);
  if ('IntersectionObserver' in window) {
    inst.io = new IntersectionObserver((es) => { if (root.hidden) return; inst.offscreen = !es[es.length - 1].isIntersecting; setPaused(inst, document.hidden || inst.offscreen); });
    inst.io.observe(root);
  }
  inst.destroy = () => { clearInterval(inst.clock); clearInterval(inst.lineTm); clearInterval(inst.thinkTm); document.removeEventListener('visibilitychange', onVis); if (mq && mq.removeEventListener) mq.removeEventListener('change', onRm); if (inst.io) inst.io.disconnect(); root.remove(); };
  return inst;
}
function setPaused(inst, p) { if (inst.paused === p) return; inst.paused = p; if (p) inst.root.dataset.paused = '1'; else delete inst.root.dataset.paused; }
function lines(inst, scene) {
  clearInterval(inst.lineTm); clearInterval(inst.thinkTm);
  const ls = LINES[scene] || [''];
  inst.n = 0; inst.say.textContent = ls[0];
  if (ls.length > 1 && !inst.rm) inst.lineTm = setInterval(() => { if (!inst.paused) inst.say.textContent = ls[++inst.n % ls.length]; }, 4200);
  inst.think.textContent = '';
  if (scene === 'prove' && !inst.rm) { const g = ['0x', '…', '1 0 1', '?!', 'hash', '…']; let k = 0; inst.think.textContent = g[0]; inst.thinkTm = setInterval(() => { if (!inst.paused) inst.think.textContent = g[++k % g.length]; }, 700); }
}
function render(inst, key) {
  const st = STAGE[key], pad = st.pad, total = STEPS.length;
  inst.pond.dataset.scene = st.scene;
  inst.root.dataset.stage = key;
  const x = `${padX(pad)}%`;
  inst.frog.style.left = x; inst.say.style.left = `${Math.min(Math.max(padX(pad), 22), 74)}%`; inst.think.style.left = `calc(${x} + ${pad === 4 ? -12 : 12}%)`; inst.ripple.style.left = x;
  if (pad !== inst.pad && inst.pad >= 0 && !inst.rm) { inst.hop.classList.remove('go'); void inst.hop.offsetWidth; inst.hop.classList.add('go'); }
  inst.pad = pad;
  const mark = (li, i) => { li.dataset.s = i < pad ? 'done' : i === pad ? (st.scene === 'done' ? 'done' : 'now') : 'todo'; };
  inst.pads.forEach(mark);
  inst.steps.forEach((li, i) => { mark(li, i); li.querySelector('.frw-sr').textContent = li.dataset.s === 'done' ? ', done' : li.dataset.s === 'now' ? ', current step' : ', not yet'; if (i === pad) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current'); });
  const eta = st.scene === 'wait' || st.scene === 'prove' ? ETA : '';
  inst.status.innerHTML = '<b></b><span class="frw-line2"></span><span class="frw-eta"></span>';
  inst.status.querySelector('b').textContent = `STEP ${pad + 1} OF ${total}`;
  inst.status.querySelector('.frw-line2').textContent = st.say;
  inst.status.querySelector('.frw-eta').textContent = eta;
  inst.note.textContent = st.scene === 'done' ? 'Landed with its block, settled on Ethereum.' : 'It lands with the next block, settled on Ethereum.';
  lines(inst, st.scene);
}
function tickClock(inst) {
  clearInterval(inst.clock);
  const done = STAGE[inst.stage].scene === 'done';
  const paint = () => {
    inst.elapsed.textContent = inst.t0 ? (done ? `took ${mmss(inst.end - inst.t0)}` : `${mmss(Date.now() - inst.t0)} so far`) : '';
    const eta = inst.status.querySelector('.frw-eta'), sc = STAGE[inst.stage].scene;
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
    if (!inst.t0 || prev === 'done' || !prev) { inst.t0 = opts.since > 0 && opts.since < Date.now() ? Number(opts.since) : Date.now(); inst.end = 0; inst.pad = -1; }
    if (inst.root.hidden) { inst.offscreen = false; setPaused(inst, !!document.hidden); if (inst.io) { inst.io.unobserve(inst.root); inst.io.observe(inst.root); } }
    inst.root.hidden = false; inst.syncRm();
    inst.stage = key;
    render(inst, key);
    tickClock(inst);
    return true;
  },
  /** Stops the clock and the lines and hides the widget. */
  stop() {
    if (!S) return;
    clearInterval(S.clock); clearInterval(S.lineTm); clearInterval(S.thinkTm);
    S.root.hidden = true; S.stage = null; S.t0 = 0; S.pad = -1; S.status.textContent = '';
  },
  get stage() { return S && S.stage; },
  get pad() { return S ? S.pad : -1; },
};
window.lunaWait = api;
})();
