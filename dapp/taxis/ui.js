// The /taxis/ page's parts, drawn into the page's own HTML: the demo rows (from demos.json) and the pool line, the statement decoder, the step-through, the tabs and the
// copy buttons. Every function takes the document it draws into and its data, so the page's logic runs without a network (tests/taxis-page.test.mjs). Every string from the
// data file is written as text, never as markup, and a link is built only from an id that has the shape of one.

import { fmtEth } from '/taxis/tracker.js?cb=4fb79d22';
import { STAGES, runView } from '/taxis/life.js?cb=2e86a5e6';
import { TAGS, EXAMPLES, parseHex, parseInput, decodeStatement, statementDigest } from '/taxis/decode.js?cb=9978c37e';

// The public gist of the runs: the gate sources, the checker scripts, the lock tool, and every run's statement, proof, key and lock file. Empty: nothing that names it is shown.
export const SOURCES_URL = 'https://gist.github.com/z0r0z/4d9c615db3ae77c13b03dfc939e6df76';

export function el(doc, tag, attrs = {}, ...kids) {
  const e = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null && v !== false) e.setAttribute(k, v === true ? '' : v);
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : doc.createTextNode(String(k)));
  return e;
}
const n = (x) => Number(x).toLocaleString('en-US');
// the address of a part of the page is made from its name; a demo whose name could not be one has no link to itself
const slug = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
const SAFE_ID = /^[a-z0-9_-]{1,60}$/i;
export const short = (s, a = 8, b = 6) => (String(s).length > a + b + 1 ? `${String(s).slice(0, a)}\u2026${String(s).slice(-b)}` : String(s));
// "20 Dec 14:27 UTC": the day is shown because a lock's steps can fall on different days
const UTC = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? null : `${d.getUTCDate()} ${d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`; };

const SHAPES = {
  btcTx: /^[0-9a-f]{64}$/, btcTxScan: /^[0-9a-f]{64}$/, btcBlock: /^\d{1,8}$/, ethBlock: /^\d{1,10}$/, ethAddress: /^0x[0-9a-fA-F]{40}$/, ethTx: /^0x[0-9a-f]{64}$/, btcAddress: /^bc1[0-9a-z]{20,90}$/i,
  gist: /^[a-z0-9_-]{1,80}$/,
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

// ---- the demos --------------------------------------------------------------------------------------------------------------------------------------------

function stepLi(doc, s, links) {
  const refs = el(doc, 'span', { class: 'refs' });
  if (s.state !== 'pending') {
    if (s.btc?.block) refs.append(ext(doc, explorer(links, 'btcBlock', s.btc.block), `block ${n(s.btc.block)}`));
    if (s.btc?.tx) refs.append(ext(doc, explorer(links, 'btcTx', s.btc.tx), `tx ${short(s.btc.tx)}`, { title: s.btc.tx }));
    if (s.btc?.tx && s.scan !== false) { const scan = explorer(links, 'btcTxScan', s.btc.tx); if (scan) refs.append(ext(doc, scan, 'on tacitscan', { title: 'What this transaction did, explained on tacitscan' })); }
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
    || (f.ethBlock && explorer(links, 'ethBlock', f.ethBlock)) || (f.btcBlock && explorer(links, 'btcBlock', f.btcBlock)) || (f.gist && explorer(links, 'gist', f.gist));
  const here = typeof f.page === 'string' && SAFE_ID.test(f.page) ? `#${f.page}` : null;
  dd.append(href ? ext(doc, href, f.v) : here ? el(doc, 'a', { href: here }, f.v) : f.v);
  return dd;
}

// "2026-12-20" -> "20 Dec"
const DAY = (iso) => {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(String(iso)) ? new Date(`${iso}T00:00:00Z`) : null;
  return d && !Number.isNaN(d.getTime()) ? `${d.getUTCDate()} ${d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })}` : null;
};

// A logo or an icon from the page's own sprite, drawn as <svg><use href="#id"/></svg>: only an id the sprite has is ever used.
const LOGO = { btc: 'tk-btc', eth: 'tk-eth' };
const SPRITE = new Set(['tk-btc', 'tk-eth', 'i-lock', 'i-unlock', 'i-proof']);
const SVG_NS = 'http://www.w3.org/2000/svg';
function icon(doc, id, cls = 'tk') {
  const s = doc.createElementNS(SVG_NS, 'svg'), u = doc.createElementNS(SVG_NS, 'use');
  s.setAttribute('class', cls); s.setAttribute('aria-hidden', 'true');
  u.setAttribute('href', `#${SPRITE.has(id) ? id : 'i-proof'}`);
  s.append(u);
  return s;
}

// The link to a step's proof: its Bitcoin transaction, or the Ethereum block whose state it read. Nothing for a step that has not happened.
function proofLinks(doc, s, links) {
  if (!s || s.state === 'pending') return [];
  const out = [];
  const tx = s.btc?.tx && explorer(links, 'btcTx', s.btc.tx);
  if (tx) out.push(ext(doc, tx, 'Transaction \u2197', { title: s.btc.tx }));
  const blk = s.eth?.block && explorer(links, 'ethBlock', s.eth.block);
  if (blk) out.push(ext(doc, blk, 'Ethereum block \u2197'));
  return out;
}

// One of the three nodes of a demo: the chain's logo (with a lock or an unlock on the Bitcoin that moves), what happened, the figure, and the link to its proof.
function railNode(doc, n, steps, links, last) {
  const s = steps[n.step], state = s?.state === 'done' || s?.state === 'active' ? s.state : 'pending';
  const ic = el(doc, 'span', { class: 'ic' }, icon(doc, LOGO[n.chain === 'eth' ? 'eth' : 'btc']));
  if (n.badge === 'lock' || n.badge === 'unlock') ic.append(icon(doc, `i-${n.badge}`, 'badge line'));
  const pf = proofLinks(doc, s, links);
  return el(doc, 'li', { class: state === 'done' ? null : state },
    el(doc, 'div', { class: 'top' }, ic, last ? null : el(doc, 'span', { class: 'ln', 'aria-hidden': 'true' })),
    el(doc, 'div', { class: 'txt' },
      el(doc, 'b', { class: 'lbl' }, state === 'pending' ? el(doc, 'span', { class: 'sr' }, 'Not yet: ') : null, n.label),
      n.fig ? el(doc, 'span', { class: 'fig' }, n.fig) : null,
      pf.length ? el(doc, 'span', { class: 'pf' }, pf) : null));
}

// A demo that sits inside another's card as one quiet line (the balance gate's first run sits in the 75 ETH lock's): its story, and a link to the proof of each node.
function foldLine(doc, f, links) {
  const steps = Array.isArray(f.steps) ? f.steps : [], flow = (Array.isArray(f.flow) ? f.flow : []).slice(0, 3);
  const pf = el(doc, 'span', { class: 'pf' });
  for (const node of flow) {
    const word = node.badge === 'lock' ? 'Lock funded' : node.badge === 'unlock' ? 'Spent' : 'Ethereum block';
    for (const a of proofLinks(doc, steps[node.step], links)) { a.textContent = `${word} \u2197`; pf.append(a); }
  }
  return el(doc, 'p', { class: 'first', id: `demo-${f.id}` }, el(doc, 'b', {}, 'First run. '), f.summary || f.plain || '', pf.childNodes.length ? [' ', pf] : null);
}

// One demo: its route (the two chains' logos), its title and one plain sentence, the three nodes with a link to each proof, and every step behind "All steps".
// A demo with a `live` entry (the 75 ETH lock) also has a line for the pool's balance now, which mountPool fills in and shows once it has read it. `inside` are the demos
// that sit in this card as a line of their own.
export function demoCard(doc, d, links, inside = []) {
  const status = ['done', 'running', 'planned'].includes(d.status) ? d.status : 'planned';
  const steps = Array.isArray(d.steps) ? d.steps : [];
  const ledger = el(doc, 'ol', { class: 'steps' }, steps.map((s) => stepLi(doc, s, links)));
  const facts = el(doc, 'dl', { class: 'facts' }), taken = new Set([`demo-${d.id}`, `demo-${d.id}-h`, `demo-${d.id}-steps`]);
  // each row has an address of its own (`#demo-eth-75-verify`): a link to it opens "All steps" and lands on the row
  const rowId = (k) => { const base = `demo-${d.id}-${slug(k) || 'row'}`; let id = base, i = 2; while (taken.has(id)) id = `${base}-${i++}`; taken.add(id); return id; };
  for (const f of d.facts || []) facts.append(el(doc, 'dt', { id: rowId(f.k) }, f.k), factDd(doc, f, links));
  const chains = [...new Set((Array.isArray(d.chains) ? d.chains : []).filter((c) => c === 'btc' || c === 'eth'))];
  const flow = (Array.isArray(d.flow) ? d.flow : []).slice(0, 3);
  const when = [d.statusText || status, DAY(d.date)].filter(Boolean).join(' \u00b7 ');
  let pool = null;
  if (d.live && typeof d.live === 'object') {
    const href = typeof d.live.href === 'string' && /^\/[a-z0-9\/-]*$/i.test(d.live.href) ? d.live.href : null;
    pool = el(doc, 'p', { class: 'pool', hidden: true }, el(doc, 'span', {}, d.live.label || 'Now'), ' ', el(doc, 'b', {}, '\u2013'), ' ', el(doc, 'span', {}, 'ETH'),
      href ? [' ', el(doc, 'a', { href }, `${d.live.cta || 'See more'} \u2192`)] : null);
  }
  const card = el(doc, 'article', { class: 'demo', id: `demo-${d.id}`, 'data-status': status, 'aria-labelledby': `demo-${d.id}-h` },
    el(doc, 'div', { class: 'demo-h' },
      el(doc, 'span', { class: 'route' }, chains.length ? el(doc, 'span', { class: 'ic' }, chains.map((c) => icon(doc, LOGO[c]))) : null, d.route || null),
      el(doc, 'span', { class: `chip${status === 'running' ? ' live' : ''}` }, when)),
    el(doc, 'h3', { id: `demo-${d.id}-h` }, SAFE_ID.test(String(d.id)) ? el(doc, 'a', { class: 'self', href: `#demo-${d.id}` }, d.title) : d.title),
    d.plain ? el(doc, 'p', { class: 'plain' }, d.plain) : null,
    flow.length ? el(doc, 'ol', { class: 'nodes rail', 'aria-label': 'What happened' }, flow.map((n, i) => railNode(doc, n, steps, links, i === flow.length - 1))) : null,
    pool,
    ...inside.map((f) => foldLine(doc, f, links)),
    el(doc, 'details', {}, el(doc, 'summary', { id: `demo-${d.id}-steps` }, 'All steps'), el(doc, 'div', { class: 'more-body' },
      d.summary ? el(doc, 'p', { class: 'sum' }, d.summary) : null,
      ledger,
      d.headline ? el(doc, 'p', { class: 'headline' }, d.headline) : null,
      d.shows ? el(doc, 'p', { class: 'shows' }, el(doc, 'b', {}, 'What it shows. '), d.shows) : null,
      facts.childNodes.length ? facts : null)));
  return { card, pool };
}

export function renderDemos(root, data) {
  const doc = root.ownerDocument || root, list = root.id === 'demo-list' ? root : doc.getElementById('demo-list');
  const handles = {}, all = Array.isArray(data.demos) ? data.demos : [], ids = new Set(all.map((d) => d.id));
  // a demo that names a parent (`fold`) which is on the page is drawn inside the parent's card; without its parent it is a card of its own
  const inside = (d) => typeof d.fold === 'string' && d.fold !== d.id && ids.has(d.fold);
  list.replaceChildren();
  for (const d of all) {
    if (inside(d)) continue;
    const h = demoCard(doc, d, data.links, all.filter((x) => inside(x) && x.fold === d.id)); handles[d.id] = h; list.append(h.card);
  }
  if (!list.childNodes.length) list.append(el(doc, 'div', { class: 'panel' }, el(doc, 'p', { class: 'mute' }, 'No demos are listed yet.')));
  return handles;
}

// The pool line of the 75 ETH lock: the balance now, read from Ethereum about every `every` seconds while the tab is open and shown once there is a first reading.
// Never two reads at once; none while the tab is hidden; a read that fails keeps the last figure and says so. `read` returns { latest } in wei (BigInt).
export function mountPool({ box, read, every = 45, now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout, hidden = () => (box.ownerDocument || box).hidden }) {
  const doc = box.ownerDocument || box, fig = box.querySelector('b');
  const S = { at: null, busy: false, timer: null };
  async function refresh() {
    if (S.busy) return;
    S.busy = true;
    try {
      const r = await read(), t = fmtEth(r.latest);
      if (fig.textContent !== t) fig.textContent = t;   // only a changed figure is written
      S.at = now(); box.hidden = false; box.removeAttribute('data-stale'); box.removeAttribute('title');
    } catch {
      if (S.at != null) { box.setAttribute('data-stale', 'true'); box.setAttribute('title', 'The last read failed; this is the previous figure.'); }
    }
    S.busy = false;
  }
  function schedule() {
    clearTimer(S.timer);
    S.timer = setTimer(async () => { if (!hidden()) await refresh(); schedule(); }, every * 1000);
  }
  doc.addEventListener?.('visibilitychange', () => { if (!doc.hidden && (S.at == null || now() - S.at > every * 1000)) refresh(); });
  return { refresh, start: async () => { await refresh(); schedule(); }, stop: () => clearTimer(S.timer), state: () => ({ ...S }) };
}

// The tech and the lab sit in one closed section. It opens when the address, a link on the page, or a change of the address names something inside it.
export function mountDeep(doc, { hash = () => doc.defaultView?.location?.hash || '' } = {}) {
  const deep = doc.getElementById('deep');
  if (!deep) return null;
  const target = (h) => { let id = ''; try { id = decodeURIComponent(String(h).slice(1)); } catch { return null; } const e = id ? doc.getElementById(id) : null; return e && e !== deep && deep.contains(e) ? e : null; };
  const open = (h) => { const e = target(h); if (e) deep.open = true; return e; };
  const first = open(hash());
  if (first) first.scrollIntoView?.();   // the browser could not scroll to it while it was closed
  doc.defaultView?.addEventListener('hashchange', () => open(hash())?.scrollIntoView?.());
  for (const a of doc.querySelectorAll('a[href^="#"]')) a.addEventListener('click', () => open(a.getAttribute('href')));   // opened before the browser follows the link
  return { open: (h) => !!open(h) };
}

// ---- a link to a part of the page ----------------------------------------------------------------------------------------------------------------------------

// A link to a part of the page (`#demo-eth-75`, `#demo-eth-75-verify`, `#verify`) has to land on it and show it. The demo list is drawn from data after the page has loaded, so the browser
// cannot scroll to a card that is not there yet, and what it scrolled to below the list is pushed down when the list comes in; the rows behind "All steps" sit in a closed fold. So the
// page follows the link itself: when it starts, when the list is in (unless the reader has already moved: `moved`) and when the address changes. `force` scrolls even where the
// browser has already done so; without it only a target the browser could not reach is scrolled to (the browser's own scroll is smooth, and is left alone).
const TAB_HASH = /^(decode|life|compare|verify)$/;
export function landOn(doc, { moved = () => false, force = true } = {}) {
  if (moved()) return null;
  let id = ''; try { id = decodeURIComponent(String(doc.defaultView?.location?.hash || '').slice(1)); } catch { return null; }
  if (!id) return null;
  const tab = TAB_HASH.test(id), e = doc.getElementById(tab ? 'lab' : id);
  if (!e) return null;
  const reachable = e.getClientRects().length > 0;
  if (e.localName === 'details') e.open = true;
  for (let p = e.parentElement; p; p = p.parentElement) if (p.localName === 'details') p.open = true;
  if (tab) doc.getElementById(`t-${id}`)?.click();
  if (force || tab || !reachable) e.scrollIntoView?.({ block: e.localName === 'dt' ? 'center' : 'start', behavior: force ? 'instant' : 'smooth' });
  return e;
}

export function mountLanding(doc) {
  doc.defaultView?.addEventListener('hashchange', () => landOn(doc, { force: false }));
  return (opts) => landOn(doc, opts);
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
  // a tab chosen by the reader goes into the address, so that the address always links to what is on screen (`#verify`); a page that cannot change its address keeps it
  const remember = (id) => { try { doc.defaultView.history.replaceState(null, '', `#${id}`); } catch { /* left as it is */ } };
  root.addEventListener('click', (e) => { const t = e.target.closest?.('[role="tab"]'); if (t) { select(t.dataset.tab); remember(t.dataset.tab); } });
  root.addEventListener('keydown', (e) => {
    const i = tabs.indexOf(doc.activeElement); if (i < 0) return;
    const to = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : null;
    if (to == null) return;
    e.preventDefault(); const id = tabs[(to + tabs.length) % tabs.length].dataset.tab; select(id, true); remember(id);
  });
  for (const a of doc.querySelectorAll('[data-tab-link]')) a.addEventListener('click', () => select(a.dataset.tabLink));
  return { select };
}

export const COMMANDS = [
  { title: 'The pool held 76.24385364 ETH at Ethereum block 26,671,834, the state the 75 ETH proof read. A past block needs an archive node.',
    cmd: 'cast balance 0x000000000000001a8f86d612db457d7c0252a282 --block 26671834 --rpc-url https://eth.drpc.org',
    out: '76243853640000000000' },
  { title: 'The 75 ETH lock\u2019s Bitcoin output exists, holds 7,000 sats and is a Taproot output.',
    cmd: 'curl -s https://mempool.space/api/tx/4ccff1752f3689260ff479dc5dc0b31dfd8cd2952892a3b746f615dfdd329682 \\\n | jq -c \'{block: .status.block_height, out0: (.vout[0] | {value, scriptpubkey_type})}\'',
    out: '{"block":980811,"out0":{"value":7000,"scriptpubkey_type":"v1_p2tr"}}' },
  { title: 'It was spent on the key path, by one 64-byte signature (a refund through the leaf would show three witness items).',
    cmd: 'curl -s https://mempool.space/api/tx/e20db2a3e5c119a6a4bc6b12ad8be7017eb9bde36fbecc64e5be99ccee55b513 \\\n | jq -c \'{block: .status.block_height, spends: (.vin[0] | {txid, vout}), witness_item_bytes: [.vin[0].witness[] | length / 2], out0: (.vout[0] | {value})}\'',
    out: '{"block":980938,"spends":{"txid":"4ccff1752f3689260ff479dc5dc0b31dfd8cd2952892a3b746f615dfdd329682","vout":0},"witness_item_bytes":[64],"out0":{"value":6850}}' },
  { title: 'The first run\u2019s Bitcoin output exists, is a Taproot output, and pays the lock\u2019s address.',
    cmd: 'curl -s https://mempool.space/api/tx/b1e7e497a20180d269fe8312b7c4a399aa6212415d0cdd2e2f41a5f0b50af44f \\\n | jq -c \'{block: .status.block_height, out0: (.vout[0] | {value, scriptpubkey_address, scriptpubkey_type})}\'',
    out: '{"block":980808,"out0":{"value":700,"scriptpubkey_address":"bc1pqswn9wmk8u93ywd92tpth0quk46w3avnmc92yqlyqug4gk96fvvq99ctwx","scriptpubkey_type":"v1_p2tr"}}' },
  { title: 'The first run was spent the same way.',
    cmd: 'curl -s https://mempool.space/api/tx/b23b3f6ce0b87d5ab373c2ec05a320c75f9cd748cc72393b17126ac6b13a4cea \\\n | jq -c \'{block: .status.block_height, spends: (.vin[0] | {txid, vout}), witness_item_bytes: [.vin[0].witness[] | length / 2], out0: (.vout[0] | {value})}\'',
    out: '{"block":980811,"spends":{"txid":"b1e7e497a20180d269fe8312b7c4a399aa6212415d0cdd2e2f41a5f0b50af44f","vout":0},"witness_item_bytes":[64],"out0":{"value":550}}' },
  { title: 'Its Ethereum condition still holds: the first run\u2019s account holds the 0.003453 ETH (threshold 0.001).',
    cmd: 'cast balance 0x57b2632A0B312F584A4a00D7d404eF375afCe8b2 --rpc-url https://ethereum-rpc.publicnode.com',
    out: '3453000000000000' },
  { title: 'The vending lock was swept the same way.',
    cmd: 'curl -s https://mempool.space/api/tx/97a8239f9f32a3faae970305ed8a793e814d14e16d3ea9829c5490bfc6a1d175 \\\n | jq -c \'{block: .status.block_height, spends: (.vin[0] | {txid, vout}), witness_item_bytes: [.vin[0].witness[] | length / 2], out0: (.vout[0] | {value})}\'',
    out: '{"block":980826,"spends":{"txid":"915b3c597866513af42a954f9e91f8d2c939b5928c0e33a66d980521482c3664","vout":0},"witness_item_bytes":[64],"out0":{"value":850}}' },
  { title: 'The tripwire\u2019s trigger spend is on the chain, and its first input is the named coin.',
    cmd: 'curl -s https://mempool.space/api/tx/892cfaba1d5634c27e151218ded11389bee71dc3d532e733f0bdf09b83228da4 \\\n | jq -c \'{block: .status.block_height, spends: (.vin[0] | {txid, vout})}\'',
    out: '{"block":980835,"spends":{"txid":"5803b0e505a26f55772128925c6f5993798c5cb9b1971edd5408715c77eb25fa","vout":2}}' },
  { title: 'The tripwire lock was swept on the key path too.',
    cmd: 'curl -s https://mempool.space/api/tx/90a3666cd5084c87d5bb7f023b2892cee02cc762d92909b633828e7a1ba7c6e7 \\\n | jq -c \'{block: .status.block_height, spends: (.vin[0] | {txid, vout}), witness_item_bytes: [.vin[0].witness[] | length / 2], out0: (.vout[0] | {value})}\'',
    out: '{"block":980841,"spends":{"txid":"ec94eb663d7658deae341d67c03d2570a109a1d925f32fe6afb9ea6120ab97ef","vout":0},"witness_item_bytes":[64],"out0":{"value":850}}' },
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

// the quick start: the gist's address into its clone line, a Copy button on every command block, and the prompt for an agent
const AGENT_FILE = '/taxis/llms.txt';
export function agentPrompt(origin) {
  const o = /^https?:\/\//.test(origin || '') ? origin : 'https://tacit.finance';
  return `Read ${o}${AGENT_FILE} and follow it to help me lock sats to an Ethereum balance with Taxis. Do not read or send my key files, and show me each Bitcoin transaction before anything is sent.`;
}
export function mountQuickstart(doc, { url = SOURCES_URL, writeText = (t) => navigator.clipboard?.writeText(t) } = {}) {
  const root = doc.getElementById('quickstart');
  if (!root) return false;
  const ok = /^https:\/\//.test(url);
  for (const c of root.querySelectorAll('code[data-clone]')) c.textContent = ok ? `git clone ${url}.git taxis && cd taxis` : '';
  const press = (btn, label, text) => btn.addEventListener('click', async () => {
    try { await writeText(text()); btn.textContent = 'Copied'; } catch { btn.textContent = 'Select and copy'; }
    setTimeout(() => { btn.textContent = label; }, 1600);
  });
  for (const box of root.querySelectorAll('.cmd')) {
    const code = box.querySelector('code');
    if (!code || box.querySelector('button')) continue;
    const btn = el(doc, 'button', { type: 'button', class: 'btn ghost small copy', 'aria-label': 'Copy this command' }, 'Copy');
    press(btn, 'Copy', () => code.textContent);
    box.prepend(btn);
  }
  for (const b of root.querySelectorAll('[data-agent-prompt]')) press(b, b.textContent, () => agentPrompt(doc.defaultView?.location?.origin));
  return true;
}

// reveal whatever names the sources, once there is somewhere to send the reader
export function showSources(doc, url = SOURCES_URL) {
  if (!/^https:\/\//.test(url)) return false;
  for (const e of doc.querySelectorAll('[data-sources]')) e.hidden = false;
  // a link may name a page of the gist (`data-sources-link="file-3-verify-md"`); a name of any other shape opens the gist itself
  for (const a of doc.querySelectorAll('[data-sources-link]')) { const at = a.getAttribute('data-sources-link') || ''; a.setAttribute('href', /^[a-z0-9_-]{1,80}$/.test(at) ? `${url}#${at}` : url); }
  return true;
}

export { TAGS };
