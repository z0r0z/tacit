// The /taxis/ page's parts, drawn into the page's own HTML: the tracker, the demo cards (from demos.json), the statement decoder, the step-through, the tabs and the
// copy buttons. Every function takes the document it draws into and its data, so the page's logic runs without a network (tests/taxis-page.test.mjs). Every string from the
// data file is written as text, never as markup, and a link is built only from an id that has the shape of one.

import { view as trackerView } from '/taxis/tracker.js?cb=fe8c3213';
import { watchRows, overlay } from '/taxis/btc-live.js?cb=2c31bae8';
import { STAGES, runView } from '/taxis/life.js?cb=fcd73c2c';
import { TAGS, EXAMPLES, parseHex, parseInput, decodeStatement, statementDigest } from '/taxis/decode.js?cb=9a831591';

// A link to the sources (the gate programs, the checker scripts and the rebuild script). Empty: nothing that names it is shown. Set it when they are published.
export const SOURCES_URL = '';

export function el(doc, tag, attrs = {}, ...kids) {
  const e = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null && v !== false) e.setAttribute(k, v === true ? '' : v);
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : doc.createTextNode(String(k)));
  return e;
}
const n = (x) => Number(x).toLocaleString('en-US');
export const short = (s, a = 8, b = 6) => (String(s).length > a + b + 1 ? `${String(s).slice(0, a)}\u2026${String(s).slice(-b)}` : String(s));
// "20 Dec 14:27 UTC": the day is shown because a lock's steps can fall on different days
const UTC = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? null : `${d.getUTCDate()} ${d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`; };

const SHAPES = {
  btcTx: /^[0-9a-f]{64}$/, btcBlock: /^\d{1,8}$/, ethBlock: /^\d{1,10}$/, ethAddress: /^0x[0-9a-fA-F]{40}$/, btcAddress: /^bc1[0-9a-z]{20,90}$/i,
};
// the explorer address of an id, or null when the template is not an https one or the id does not have the shape it should
export function explorer(links, kind, id) {
  const tpl = links?.[kind];
  if (typeof tpl !== 'string' || !tpl.startsWith('https://') || !tpl.includes('{id}') || !SHAPES[kind]?.test(String(id))) return null;
  return tpl.replace('{id}', String(id));
}
function ext(doc, href, text, attrs = {}) {
  return href ? el(doc, 'a', { href, target: '_blank', rel: 'noopener noreferrer', ...attrs }, text) : el(doc, 'span', {}, text);
}

// ---- the tracker ---------------------------------------------------------------------------------------------------------------------------------------------

const CTA = 'Add ETH on Starfish to help it cross';
// `opened` is set once the lock has been spent: the panel then says where the pool stands now, not what a proof could do
const stateTexts = (th, opened) => ({
  loading: 'Reading Ethereum', error: 'Cannot read Ethereum right now', below: `Below ${th} ETH`,
  reached: opened ? `${th} ETH or more` : `${th} ETH reached, not final yet`, final: opened ? `${th} ETH or more` : 'Final: a proof can be made',
});
export function mountTracker({ root, threshold, thresholdText, every = 45, read, opened = null, now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout, hidden = () => (root.ownerDocument || root).hidden }) {
  const doc = root.ownerDocument || root, $ = (id) => doc.getElementById(id);
  const S = { latest: null, finalized: null, read: null, error: false, busy: false, timer: null };
  const chip = $('tk-state'), msg = $('tk-msg'), bar = $('tk-bar'), panel = $('tk'), STATE_TEXT = stateTexts(thresholdText, !!opened);
  if (opened) { const h = $('tk-now'), tg = $('tk-togo')?.parentElement; if (h) h.hidden = false; if (tg) tg.hidden = true; }   // "to go" means nothing once the lock is spent
  const text = (id, t) => { const e = $(id); if (e && e.textContent !== t) e.textContent = t; };   // only a changed text is written: a live region is not read out again for the same figure
  const say = (t) => { if (msg.textContent !== t) msg.textContent = t; };
  const fill = (w) => { const e = $('st-fill'); if (e && e.style.width !== w) e.style.width = w; };   // the live tile in the hero shows the same bar
  text('tk-of', thresholdText); text('st-of', thresholdText); text('tk-of2', `${thresholdText} ETH`); text('tk-every', String(every));

  function paint() {
    const v = trackerView({ threshold, latest: S.latest, finalized: S.finalized, error: S.error });
    panel.dataset.state = v.state; panel.classList.toggle('skel', v.state === 'loading' || v.state === 'error');
    chip.textContent = v.stale && v.state !== 'error' ? `${STATE_TEXT[v.state]} \u00b7 last read` : STATE_TEXT[v.state];
    chip.classList.toggle('live', v.state === 'loading' || (!opened && (v.state === 'reached' || v.state === 'final')));
    msg.classList.toggle('err', v.state === 'error' || !!v.stale);
    if (v.state === 'loading' || v.state === 'error') {
      text('tk-eth', '\u2013'); text('tk-togo', '\u2013'); text('tk-final', '\u2013'); text('tk-upd', '\u2013'); text('tk-blk', '\u00a0'); text('tk-pct', '\u00a0');
      bar.setAttribute('aria-valuenow', '0'); bar.setAttribute('aria-valuetext', v.state === 'loading' ? 'Loading' : 'Not available'); $('tk-fill').style.width = '0'; text('st-eth', '\u2013'); fill('0');
      say(v.state === 'loading' ? '' : 'Ethereum could not be read just now. Trying again shortly; the Refresh button tries now.');
      return v;
    }
    text('tk-eth', v.latestText); text('tk-togo', v.toGoText); text('tk-final', v.finalText ?? 'not read'); text('tk-pct', v.pctText);
    text('tk-cta-t', opened || v.atLine ? 'See Starfish' : CTA);   // once the pool has crossed the line (or the lock is spent) there is nothing left to help it cross
    $('tk-fill').style.width = `${v.pct}%`; text('st-eth', v.latestText); fill(`${v.pct}%`);
    bar.setAttribute('aria-valuenow', String(Math.floor(v.pct))); bar.setAttribute('aria-valuetext', `${v.latestText} of ${thresholdText} ETH, ${v.pctText}`);
    const r = S.read;
    if (r) {
      const t = new Date(r.at);
      text('tk-upd', t.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
      text('tk-blk', r.block ? `Ethereum block ${n(r.block)}` : '\u00a0');
    }
    say(v.stale ? 'The last read failed; this is the previous figure.'
      : opened ? opened.line
      : v.state === 'below' ? `${v.toGoText} ETH more would reach ${thresholdText} ETH.`
      : v.state === 'reached' ? `The pool holds ${thresholdText} ETH or more. The lock counts a finalized balance, which takes about 13 minutes.`
      : `A finalized Ethereum state holds ${thresholdText} ETH or more: a proof of it can now be made.`);
    return v;
  }

  async function refresh() {
    if (S.busy) return;
    S.busy = true; $('tk-refresh')?.setAttribute('aria-busy', 'true');
    try { const r = await read(); S.read = r; S.latest = r.latest; S.finalized = r.finalized; S.error = false; }
    catch { S.error = true; }
    S.busy = false; $('tk-refresh')?.removeAttribute('aria-busy');
    paint();
  }
  function schedule() {
    clearTimer(S.timer);
    S.timer = setTimer(async () => { if (!hidden()) await refresh(); schedule(); }, every * 1000);
  }
  $('tk-refresh')?.addEventListener('click', refresh);
  doc.addEventListener?.('visibilitychange', () => { if (!doc.hidden && (!S.read || now() - S.read.at > every * 1000)) refresh(); });
  paint();
  return { refresh, start: async () => { await refresh(); schedule(); }, stop: () => clearTimer(S.timer), state: () => ({ ...S }) };
}

// ---- the demo cards ------------------------------------------------------------------------------------------------------------------------------------------

function stepLi(doc, s, links) {
  const refs = el(doc, 'span', { class: 'refs' });
  if (s.state !== 'pending') {
    if (s.btc?.block) refs.append(ext(doc, explorer(links, 'btcBlock', s.btc.block), `block ${n(s.btc.block)}`));
    if (s.btc?.tx) refs.append(ext(doc, explorer(links, 'btcTx', s.btc.tx), `tx ${short(s.btc.tx)}`, { title: s.btc.tx }));
    if (s.eth?.block) refs.append(ext(doc, explorer(links, 'ethBlock', s.eth.block), `Ethereum block ${n(s.eth.block)}`));
    if (s.eth?.address) refs.append(ext(doc, explorer(links, 'ethAddress', s.eth.address), short(s.eth.address, 6, 4), { title: s.eth.address }));
    const t = s.at && UTC(s.at); if (t) refs.append(el(doc, 'span', {}, t));
    if (s.dur) refs.append(el(doc, 'span', {}, durText(s.dur)));
    if (s.src === 'chain') refs.append(el(doc, 'span', { class: 'src', title: 'Read from the chain' }, s.live ? 'live chain' : 'chain'));
    else if (s.src === 'log') refs.append(el(doc, 'span', { class: 'src', title: 'From our run log, not from the chain' }, 'log'));
  }
  const word = { done: 'Done: ', active: 'Under way: ', pending: 'Not yet: ' }[s.state] || '';
  const li = el(doc, 'li', { class: `s ${['done', 'active', 'pending'].includes(s.state) ? s.state : 'pending'}` },
    el(doc, 'i', { 'aria-hidden': 'true' }),
    el(doc, 'div', {}, el(doc, 'b', {}, el(doc, 'span', { class: 'sr' }, word), s.label), s.note ? el(doc, 'span', { class: 'note' }, s.note) : null, refs.childNodes.length ? refs : null));
  return li;
}
const durText = (sec) => (sec < 60 ? `${Math.round(sec * 10) / 10} s` : sec < 600 ? `${Math.floor(sec / 60)} min ${Math.round(sec % 60)} s` : `${Math.round(sec / 60)} min`);

function factDd(doc, f, links) {
  const dd = el(doc, 'dd', {});
  const href = (f.eth && explorer(links, 'ethAddress', f.eth)) || (f.addr && explorer(links, 'btcAddress', f.addr)) || (f.btcTx && explorer(links, 'btcTx', f.btcTx))
    || (f.ethBlock && explorer(links, 'ethBlock', f.ethBlock)) || (f.btcBlock && explorer(links, 'btcBlock', f.btcBlock));
  dd.append(href ? ext(doc, href, f.v) : f.v);
  return dd;
}

export function demoCard(doc, d, links) {
  const steps = el(doc, 'ol', { class: 'steps' });
  const paintSteps = (list) => steps.replaceChildren(...list.map((s) => stepLi(doc, s, links)));
  paintSteps(d.steps || []);
  const status = ['done', 'running', 'planned'].includes(d.status) ? d.status : 'planned';
  const badge = el(doc, 'span', { class: `chip${status === 'running' ? ' live' : ''}` }, d.statusText || status);
  const facts = el(doc, 'dl', { class: 'facts' });
  for (const f of d.facts || []) facts.append(el(doc, 'dt', {}, f.k), factDd(doc, f, links));
  let live = null, liveRows = null, liveWhen = null, shown = '';
  if (d.watch && status !== 'done') {
    liveWhen = el(doc, 'span', {}, 'reading\u2026');
    liveRows = el(doc, 'div', { 'aria-live': 'polite' });
    live = el(doc, 'div', { class: 'live-box' }, el(doc, 'h4', {}, el(doc, 'span', {}, 'Live check on the Bitcoin chain'), liveWhen), liveRows);
  }
  const card = el(doc, 'article', { class: 'panel demo', id: `demo-${d.id}`, 'data-status': status, 'aria-labelledby': `demo-${d.id}-h` },
    el(doc, 'div', { class: 'demo-h' }, el(doc, 'span', { class: 'chip' }, d.route), badge),
    el(doc, 'h3', { id: `demo-${d.id}-h` }, d.title, d.tag ? ' ' : null, d.tag ? el(doc, 'em', {}, d.tag) : null),
    d.summary ? el(doc, 'p', { class: 'sum' }, d.summary) : null,
    live, steps,
    d.headline ? el(doc, 'p', { class: 'headline' }, d.headline) : null,
    el(doc, 'details', {}, el(doc, 'summary', {}, 'Details'), el(doc, 'div', { class: 'more-body' },
      d.shows ? el(doc, 'p', { class: 'shows' }, el(doc, 'b', {}, 'What it shows. '), d.shows) : null, facts)));
  return {
    card,
    // lay a live read over the steps and show it; `r` is btc-live.js checkWatch's answer
    setLive(r) {
      const steps = overlay(d.steps || [], r, d.watch), rows = watchRows(r, d.watch);
      // the card is drawn again only when what it says has changed (a check every minute that finds the same would be read out again and again)
      const key = JSON.stringify([rows.map((x) => [x.text, x.ref?.tx]), steps.map((s) => [s.state, s.note, s.btc?.tx, s.btc?.block])]);
      if (key !== shown) {
        shown = key;
        paintSteps(steps);
        if (live) liveRows.replaceChildren(...rows.map((row) => el(doc, 'div', { class: 'live-row' }, el(doc, 'span', {}, row.label),
          el(doc, 'span', {}, row.text, row.ref?.tx ? ' ' : null, row.ref?.tx ? ext(doc, explorer(links, 'btcTx', row.ref.tx), `${short(row.ref.tx, 6, 4)} \u2197`, { title: row.ref.tx }) : null))));
      }
      if (live) liveWhen.textContent = `checked ${new Date(r.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`;
    },
    setLiveDown() { if (live) liveWhen.textContent = 'cannot check right now'; },
    hasLive: !!live,
  };
}

export function renderDemos(root, data) {
  const doc = root.ownerDocument || root, list = root.id === 'demo-list' ? root : doc.getElementById('demo-list');
  const handles = {};
  list.replaceChildren();
  for (const d of data.demos || []) { const h = demoCard(doc, d, data.links); handles[d.id] = h; list.append(h.card); }
  if (!list.childNodes.length) list.append(el(doc, 'div', { class: 'panel' }, el(doc, 'p', { class: 'mute' }, 'No demos are listed yet.')));
  return handles;
}

// the strip under the hero: one tile per demo, drawn from the same data file as the cards (the live tile for the 75 ETH lock is in the page itself)
export function renderStrip(root, data) {
  if (!root) return;
  const doc = root.ownerDocument || root;
  for (const old of [...root.querySelectorAll('[data-demo]')]) old.remove();
  // the tile for the 75 ETH lock is in the page itself, with a live bar; once the lock is spent it says so, like the other tiles
  const res = data.tracker?.result, tile = root.querySelector('#st-live');
  if (tile && res?.status === 'done' && Array.isArray(res.steps) && res.steps.length) {
    const last = [...res.steps].reverse().find((s) => s.state === 'done' && s.btc?.block);
    const chip = tile.querySelector('.chip');
    tile.classList.remove('live');
    if (chip) { chip.classList.remove('live'); chip.textContent = 'Done'; }
    for (const part of tile.querySelectorAll('.fig, .bar')) part.hidden = true;
    for (const old of [...tile.querySelectorAll('.m')]) old.remove();
    if (last) tile.append(el(doc, 'span', { class: 'm' }, `${last.label} \u00b7 block ${n(last.btc.block)}`));
  }
  for (const d of data.demos || []) {
    const status = ['done', 'running', 'planned'].includes(d.status) ? d.status : 'planned';
    const last = [...(d.steps || [])].reverse().find((s) => s.state === 'done' && s.btc?.block);
    root.append(el(doc, 'a', { class: 'st', href: `#demo-${d.id}`, 'data-demo': d.id },
      el(doc, 'span', { class: 'r' }, el(doc, 'span', {}, d.route), el(doc, 'span', { class: `chip${status === 'running' ? ' live' : ''}` }, d.statusText || status)),
      el(doc, 'b', {}, d.short || d.title),
      last ? el(doc, 'span', { class: 'm' }, `${last.label} \u00b7 block ${n(last.btc.block)}`) : null));
  }
}

// the result block above the tracker, filled by the data file when the production lock has an outcome to show (a sentence, steps like a demo's, a headline and the facts); empty until then
export function renderResult(doc, host, result, links) {
  host.replaceChildren();
  if (!result || !Array.isArray(result.steps) || !result.steps.length) { host.hidden = true; return; }
  const ol = el(doc, 'ol', { class: 'steps' });
  ol.replaceChildren(...result.steps.map((s) => stepLi(doc, s, links)));
  const facts = el(doc, 'dl', { class: 'facts' });
  for (const f of result.facts || []) facts.append(el(doc, 'dt', {}, f.k), factDd(doc, f, links));
  host.append(
    el(doc, 'h3', { class: 'k' }, result.title || 'Result'),
    result.summary ? el(doc, 'p', { class: 'sum' }, result.summary) : null,
    ol,
    result.headline ? el(doc, 'p', { class: 'headline' }, result.headline) : null,
    facts.childNodes.length ? el(doc, 'details', {}, el(doc, 'summary', {}, 'Details'), el(doc, 'div', { class: 'more-body' }, facts)) : null);
  host.hidden = false;
}

// ---- the decoder ---------------------------------------------------------------------------------------------------------------------------------------------

function hexMap(doc, bytes, fields) {
  const code = el(doc, 'code', { class: 'hexmap', 'aria-label': 'The statement, byte by byte' });
  const h = (a, z) => Array.from(bytes.subarray(a, z), (x) => x.toString(16).padStart(2, '0')).join('');
  for (const f of fields) code.append(el(doc, 'span', { 'data-k': f.key, title: f.label }, h(f.start, f.end)));
  return code;
}

export function mountDecoder({ root, digest = statementDigest, examples = EXAMPLES }) {
  const doc = root.ownerDocument || root, $ = (id) => doc.getElementById(id);
  const ta = $('dec-s'), out = $('dec-out'), inp = $('dec-in'), res = $('dec-res'), pick = $('dec-ex');
  let seq = 0, last = null;

  const hot = (k, on) => {
    for (const e of out.querySelectorAll(`[data-k="${k}"]`)) e.classList.toggle('on', on);
  };
  out.addEventListener('mouseover', (e) => { const k = e.target.closest?.('[data-k]')?.dataset.k; if (k) hot(k, true); });
  out.addEventListener('mouseout', (e) => { const k = e.target.closest?.('[data-k]')?.dataset.k; if (k) hot(k, false); });
  out.addEventListener('focusin', (e) => { const k = e.target.closest?.('[data-k]')?.dataset.k; if (k) hot(k, true); });
  out.addEventListener('focusout', (e) => { const k = e.target.closest?.('[data-k]')?.dataset.k; if (k) hot(k, false); });

  async function compare() {
    res.replaceChildren();
    if (!last) return;
    const g = await digest(last.bytes);
    const mine = seq;
    const box = el(doc, 'div', { class: 'res' }, 'sha-256 of S with the top three bits cleared:', el(doc, 'span', { class: 'hex' }, `${g.hex} = ${g.decimal}`));
    const p = parseInput(inp.value);
    if (mine !== seq) return;
    if (p.error) { res.append(box, el(doc, 'p', { class: 'err-t' }, p.error)); return; }
    if (!p.empty) {
      const ok = p.value === g.value;
      box.classList.add(ok ? 'good' : 'bad');
      box.append(el(doc, 'span', {}, ok ? 'Matches: this is the statement that proof commits to.' : 'Does not match: this proof is not for this statement.'));
    }
    res.append(box);
  }

  async function run() {
    const mine = ++seq;
    out.replaceChildren(); res.replaceChildren(); last = null;
    if (!ta.value.trim()) return;
    const p = parseHex(ta.value);
    if (p.error) { out.append(el(doc, 'p', { class: 'err-t' }, p.error)); return; }
    const d = decodeStatement(p.bytes);
    if (d.error) { out.append(el(doc, 'p', { class: 'err-t' }, d.error)); return; }
    last = { bytes: p.bytes, d };
    const list = el(doc, 'ul', { class: 'fl' });
    for (const f of d.fields) {
      list.append(el(doc, 'li', { 'data-k': f.key, tabindex: '0' },
        el(doc, 'div', {}, el(doc, 'b', {}, f.label), f.note ? el(doc, 'small', {}, f.note) : null),
        el(doc, 'div', { class: 'hex v' }, f.value),
        el(doc, 'div', { class: 'rg' }, `bytes ${f.start}\u2013${f.end}`)));
    }
    out.append(el(doc, 'p', { class: 'kind' }, el(doc, 'b', {}, d.title), `: ${d.says}. ${d.size} bytes.`), hexMap(doc, p.bytes, d.fields), list);
    if (mine === seq) await compare();
  }
  for (const e of examples) {
    pick.append(el(doc, 'button', { type: 'button', class: 'btn ghost', 'data-ex': e.id }, e.label));
  }
  pick.addEventListener('click', (ev) => {
    const b = ev.target.closest?.('[data-ex]'); if (!b) return;
    const e = examples.find((x) => x.id === b.dataset.ex);
    ta.value = e.S; inp.value = e.input;
    for (const x of pick.querySelectorAll('button')) x.setAttribute('aria-pressed', String(x === b));
    run();
  });
  let t = null;
  const later = () => { clearTimeout(t); t = setTimeout(run, 120); };
  ta.addEventListener('input', () => { for (const x of pick.querySelectorAll('button')) x.removeAttribute('aria-pressed'); later(); });
  inp.addEventListener('input', () => { if (last) { seq++; compare(); } });
  return { run, load: (id) => pick.querySelector(`[data-ex="${id}"]`)?.click() };
}

// ---- the step-through ----------------------------------------------------------------------------------------------------------------------------------------

export function mountLife({ root, runs, setTimer = setInterval, clearTimer = clearInterval, stepMs = 2600 }) {
  const doc = root.ownerDocument || root;
  const S = { run: 0, at: 0, timer: null };
  const views = (runs || []).map(runView);
  if (!views.length) { root.append(el(doc, 'p', { class: 'mute' }, 'No runs to show yet.')); return null; }
  const pick = el(doc, 'div', { class: 'life-pick', role: 'group', 'aria-label': 'Which run' });
  const track = el(doc, 'ol', { class: 'track' });
  const body = el(doc, 'div', { class: 'life-body', 'aria-live': 'polite' });
  const scale = el(doc, 'div', { class: 'scale', 'aria-hidden': 'true' });
  const scaleL = el(doc, 'p', { class: 'scale-l' });
  const prev = el(doc, 'button', { type: 'button', class: 'btn ghost' }, '\u2190 Back');
  const play = el(doc, 'button', { type: 'button', class: 'btn' }, 'Play');
  const next = el(doc, 'button', { type: 'button', class: 'btn ghost' }, 'Next \u2192');
  const tot = el(doc, 'span', { class: 'tot' });
  root.append(pick, track, body, scale, scaleL, el(doc, 'div', { class: 'life-ctl' }, prev, play, next, tot));
  views.forEach((v, i) => pick.append(el(doc, 'button', { type: 'button', class: 'btn ghost', 'data-run': String(i), 'aria-pressed': String(i === 0) }, v.label)));
  STAGES.forEach((st, i) => track.append(el(doc, 'li', { 'data-i': String(i) }, el(doc, 'button', { type: 'button', 'aria-label': `Step ${i + 1}: ${st.title}` }, el(doc, 'span', { class: 'num' }, String(i + 1)), el(doc, 'b', {}, st.title), el(doc, 'small', {}, st.cap)))));

  function paint() {
    const v = views[S.run], st = v.steps[S.at];
    pick.querySelectorAll('button').forEach((b, i) => b.setAttribute('aria-pressed', String(i === S.run)));
    track.querySelectorAll('li').forEach((li, i) => { li.classList.toggle('now', i === S.at); li.classList.toggle('past', i < S.at); li.querySelector('button').setAttribute('aria-current', i === S.at ? 'step' : 'false'); const s = v.steps[i]; li.querySelector('small').textContent = s.time ? `${s.cap} \u00b7 ${s.time}` : s.cap; });
    const lines = [];
    if (v.pending) lines.push(el(doc, 'p', { class: 'tm' }, v.total));
    else {
      if (st.says) lines.push(el(doc, 'p', { class: 'tm' }, el(doc, 'b', {}, 'This run: '), st.says, st.src ? ` (${st.src === 'chain' ? 'from the chain' : 'from our run log'})` : ''));
      if (st.time) lines.push(el(doc, 'p', { class: 'tm' }, el(doc, 'b', {}, st.time), st.note ? ` \u2014 ${st.note}` : '', st.src ? ` (${st.src === 'log' ? 'from our run log' : 'from the chain'})` : ''));
    }
    body.replaceChildren(el(doc, 'h4', {}, `${S.at + 1}. ${st.title}`), el(doc, 'p', {}, st.text), ...lines);
    scale.replaceChildren(...v.timed.map((t) => el(doc, 'i', { class: t.id === st.id ? 'now' : '', style: `flex: ${Math.max(t.share, 0.04)} 1 0` })));
    scaleL.textContent = v.timed.length ? `Where the measured time went: ${v.timed.map((t) => `${STAGES.find((s) => s.id === t.id).title.toLowerCase()} ${v.steps.find((s) => s.id === t.id).time}`).join(', ')}.` : '';
    tot.textContent = v.pending ? '' : v.total;
    prev.disabled = S.at === 0; next.disabled = S.at === STAGES.length - 1;
    play.textContent = S.timer ? 'Pause' : S.at === STAGES.length - 1 ? 'Replay' : 'Play';
  }
  const stop = () => { if (S.timer) { clearTimer(S.timer); S.timer = null; } };
  const go = (i) => { S.at = Math.max(0, Math.min(STAGES.length - 1, i)); paint(); };
  const tick = () => { go(S.at + 1); if (S.at >= STAGES.length - 1) { stop(); paint(); } };
  pick.addEventListener('click', (e) => { const b = e.target.closest('[data-run]'); if (!b) return; stop(); S.run = Number(b.dataset.run); S.at = 0; paint(); });
  track.addEventListener('click', (e) => { const li = e.target.closest('li[data-i]'); if (!li) return; stop(); go(Number(li.dataset.i)); });
  prev.addEventListener('click', () => { stop(); go(S.at - 1); });
  next.addEventListener('click', () => { stop(); go(S.at + 1); });
  play.addEventListener('click', () => {
    if (S.timer) { stop(); paint(); return; }
    if (S.at >= STAGES.length - 1) S.at = 0;
    S.timer = setTimer(tick, stepMs); paint();
  });
  paint();
  return { go, stop, state: () => ({ ...S }) };
}

// ---- tabs, copy buttons, commands ---------------------------------------------------------------------------------------------------------------------------

export function mountTabs(root) {
  const doc = root.ownerDocument || root, tabs = [...root.querySelectorAll('[role="tab"]')];
  const select = (id, focus = false) => {
    for (const t of tabs) {
      const on = t.dataset.tab === id;
      t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1;
      const p = doc.getElementById(t.getAttribute('aria-controls')); if (p) p.hidden = !on;
      if (on && focus) t.focus();
    }
  };
  root.addEventListener('click', (e) => { const t = e.target.closest?.('[role="tab"]'); if (t) select(t.dataset.tab); });
  root.addEventListener('keydown', (e) => {
    const i = tabs.indexOf(doc.activeElement); if (i < 0) return;
    const to = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : null;
    if (to == null) return;
    e.preventDefault(); select(tabs[(to + tabs.length) % tabs.length].dataset.tab, true);
  });
  for (const a of doc.querySelectorAll('[data-tab-link]')) a.addEventListener('click', () => select(a.dataset.tabLink));
  return { select };
}

export const COMMANDS = [
  { title: 'The canary\u2019s Bitcoin output exists, is a Taproot output, and pays the lock\u2019s address.',
    cmd: 'curl -s https://mempool.space/api/tx/b1e7e497a20180d269fe8312b7c4a399aa6212415d0cdd2e2f41a5f0b50af44f \\\n | jq -c \'{block: .status.block_height, out0: (.vout[0] | {value, scriptpubkey_address, scriptpubkey_type})}\'',
    out: '{"block":980808,"out0":{"value":700,"scriptpubkey_address":"bc1pqswn9wmk8u93ywd92tpth0quk46w3avnmc92yqlyqug4gk96fvvq99ctwx","scriptpubkey_type":"v1_p2tr"}}' },
  { title: 'It was spent on the key path, by one 64-byte signature (a refund through the leaf would show three witness items).',
    cmd: 'curl -s https://mempool.space/api/tx/b23b3f6ce0b87d5ab373c2ec05a320c75f9cd748cc72393b17126ac6b13a4cea \\\n | jq -c \'{block: .status.block_height, spends: (.vin[0] | {txid, vout}), witness_item_bytes: [.vin[0].witness[] | length / 2], out0: (.vout[0] | {value})}\'',
    out: '{"block":980811,"spends":{"txid":"b1e7e497a20180d269fe8312b7c4a399aa6212415d0cdd2e2f41a5f0b50af44f","vout":0},"witness_item_bytes":[64],"out0":{"value":550}}' },
  { title: 'The vending lock was swept the same way.',
    cmd: 'curl -s https://mempool.space/api/tx/97a8239f9f32a3faae970305ed8a793e814d14e16d3ea9829c5490bfc6a1d175 \\\n | jq -c \'{block: .status.block_height, spends: (.vin[0] | {txid, vout}), witness_item_bytes: [.vin[0].witness[] | length / 2], out0: (.vout[0] | {value})}\'',
    out: '{"block":980826,"spends":{"txid":"915b3c597866513af42a954f9e91f8d2c939b5928c0e33a66d980521482c3664","vout":0},"witness_item_bytes":[64],"out0":{"value":850}}' },
  { title: 'The tripwire\u2019s trigger spend is on the chain, and its first input is the named coin.',
    cmd: 'curl -s https://mempool.space/api/tx/892cfaba1d5634c27e151218ded11389bee71dc3d532e733f0bdf09b83228da4 \\\n | jq -c \'{block: .status.block_height, spends: (.vin[0] | {txid, vout})}\'',
    out: '{"block":980835,"spends":{"txid":"5803b0e505a26f55772128925c6f5993798c5cb9b1971edd5408715c77eb25fa","vout":2}}' },
  { title: 'The tripwire lock was swept on the key path too.',
    cmd: 'curl -s https://mempool.space/api/tx/90a3666cd5084c87d5bb7f023b2892cee02cc762d92909b633828e7a1ba7c6e7 \\\n | jq -c \'{block: .status.block_height, spends: (.vin[0] | {txid, vout}), witness_item_bytes: [.vin[0].witness[] | length / 2], out0: (.vout[0] | {value})}\'',
    out: '{"block":980841,"spends":{"txid":"ec94eb663d7658deae341d67c03d2570a109a1d925f32fe6afb9ea6120ab97ef","vout":0},"witness_item_bytes":[64],"out0":{"value":850}}' },
  { title: 'The Ethereum condition holds: the canary account still holds the 0.003453 ETH (threshold 0.001).',
    cmd: 'cast balance 0x57b2632A0B312F584A4a00D7d404eF375afCe8b2 --rpc-url https://ethereum-rpc.publicnode.com',
    out: '3453000000000000' },
  { title: 'The light-client anchor is the real mainnet checkpoint: ask any beacon node for slot 15,900,448.',
    cmd: 'curl -s https://ethereum-beacon-api.publicnode.com/eth/v1/beacon/headers/15900448 \\\n | jq -c \'.data | {root, canonical, state_root: .header.message.state_root}\'',
    out: '{"root":"0xa3dafdce30c0ecfa1a49309fa350b94b25a2deb1438874e6e874a4dda8e653df","canonical":true,"state_root":"0x9f7774c7db11dbf262f2920493202820a027a28da7527f1d064b134507abc592"}' },
  { title: 'The ceremony chain is closed at 31 contributions.',
    cmd: 'curl -s https://tacit-p2-wrap.onrender.com/api/head',
    out: '{"closed":true,"index":31,"queue":0,"sha256":"903a3a298ec6029681c769fc760f59f793541995f55cd6eba7269cc450be8fb8","size":1562102779,"url":"/f/phase2-31"}' },
  { title: 'The seal\u2019s Bitcoin block is the one the ceremony named (height 980,451).',
    cmd: 'curl -s https://blockstream.info/api/block-height/980451',
    out: '000000000000000000004a1df58240e4930aa917d8476f58b83f078ab87ed1b5' },
];

export function mountCommands({ root, commands = COMMANDS, writeText = (t) => navigator.clipboard?.writeText(t) }) {
  const doc = root.ownerDocument || root;
  root.replaceChildren(...commands.map((c) => {
    const pre = el(doc, 'pre', {}, el(doc, 'code', { style: 'background:none;border:0;padding:0' }, c.cmd));
    const btn = el(doc, 'button', { type: 'button', class: 'btn ghost small copy', 'aria-label': 'Copy this command' }, 'Copy');
    btn.addEventListener('click', async () => {
      try { await writeText(c.cmd.replace(/ \\\n/g, ' ').replace(/\n/g, ' ')); btn.textContent = 'Copied'; } catch { btn.textContent = 'Select and copy'; }
      setTimeout(() => { btn.textContent = 'Copy'; }, 1600);
    });
    return el(doc, 'li', {}, el(doc, 'p', {}, c.title), el(doc, 'div', { class: 'cmd' }, btn, pre, c.out ? el(doc, 'pre', { class: 'exp' }, c.out) : null));
  }));
}

// reveal whatever names the sources, once there is somewhere to send the reader
export function showSources(doc, url = SOURCES_URL) {
  if (!/^https:\/\//.test(url)) return false;
  for (const e of doc.querySelectorAll('[data-sources]')) e.hidden = false;
  for (const a of doc.querySelectorAll('[data-sources-link]')) a.setAttribute('href', url);
  return true;
}

export { TAGS };
