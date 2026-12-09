// STARFISH live tracker: a read-only view of the deployment (blocks, spends, TVL, proof legs, queue, bounty).
// Every value is read from Ethereum (eth_call and eth_getLogs at one pinned block), through the wallet-read route of the private
// route (private-route.js walletRpcFetch), never through the v2 node. A landing's Published log is checked against the sha256 the
// chain committed in its Landed log. `?demo=1` draws labelled mock data and sends nothing.
import { TRACKER } from '/starfish/tracker-config.js?cb=3bc0ccc2';
import {
  TOPIC, SIG, ASSETS, callData, word, asNumber, decodeLanded, decodePublished, compact, foldBlocks, totals, capsFrom, balanceFrom,
  sharePrice, fmtUnits, fmtCap, ageText, liveness, legsStatus, chainState, demoData,
} from '/starfish/tracker-core.js?cb=7c8c9392';

const root = document.getElementById('sf-tracker');
const qs = new URLSearchParams(location.search);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const short = (h) => (h ? h.slice(0, 6) + '..' + h.slice(-4) : '');
const hex = (n) => '0x' + n.toString(16);
const sha256hex = async (h) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(h.match(/../g) || [], (b) => parseInt(b, 16))))).map((b) => b.toString(16).padStart(2, '0')).join('');
const txLink = (tx) => { const a = el('a', 'tx', short(tx)); a.href = `${TRACKER.explorer}/tx/${tx}`; a.rel = 'noopener noreferrer'; a.target = '_blank'; return a; };
const addrLink = (ad) => { const a = el('a', 'tx', ad); a.href = `${TRACKER.explorer}/address/${ad}`; a.rel = 'noopener noreferrer'; a.target = '_blank'; return a; };

function view(d) {            // d: the whole picture; pure drawing, textContent only
  root.replaceChildren();
  const head = el('div', 'sft-head');
  head.append(el('span', 'sft-title', 'STARFISH / live'));
  const lv = d.live;
  const badge = el('span', 'sft-badge ' + (lv ? lv.state : 'idle'), lv ? ({ ok: 'LIVE', slow: 'SLOW', stalled: 'STALLED', idle: 'WAITING FOR BLOCK 1' })[lv.state] : 'NOT LIVE YET');
  head.append(badge);
  if (d.demo) head.append(el('span', 'sft-demo', 'DEMO DATA'));
  root.append(head);
  if (d.notLive) {
    root.append(el('p', 'sft-note', d.notLive));
    const g = el('pre', 'sft-art', ' /\\\n<  *  >   the chain is not deployed yet\n \\/    this panel fills in when it is'); root.append(g);
    root.append(bountyBox(d)); return;
  }
  if (d.error) root.append(el('p', 'sft-note warn', d.error));

  // headline
  const top = el('div', 'sft-top');
  const cell = (k, v, cls) => { const c = el('div', 'sft-cell' + (cls ? ' ' + cls : '')); c.append(el('b', null, v), el('i', null, k)); return c; };
  top.append(cell('block height', String(d.height)), cell('last block', lv && lv.age != null ? ageText(lv.age) + ' ago' : '-', lv && lv.state), cell('spends', String(d.totals.spends)),
    cell('deposits / exits', `${d.totals.deposits} / ${d.totals.exits}`), cell('forced in', String(d.totals.forced)), cell('chain', chainState(d)));
  root.append(top);
  if (d.indexing) root.append(el('p', 'sft-note', `indexing history: ${d.indexing}`));
  if (lv && lv.state === 'stalled') root.append(el('p', 'sft-note warn', `No block for ${ageText(lv.age)}. The leader is not landing blocks; queued spends can be forced in (queue ${d.queued - d.queueDone}).`));

  // strip
  const strip = el('div', 'sft-strip'); strip.setAttribute('role', 'list'); strip.setAttribute('aria-label', 'recent blocks');
  for (const r of d.rows.slice(-TRACKER.strip).reverse()) {
    const b = el('div', 'sft-block' + (r.missing || r.mismatch ? ' bad' : '')); b.setAttribute('role', 'listitem');
    b.append(el('b', null, '#' + r.height));
    if (r.missing || r.mismatch) b.append(el('span', null, r.mismatch ? 'log does not match the landing' : 'lists not read'));
    else b.append(el('span', null, `${r.spends} spend${r.spends === 1 ? '' : 's'}`), el('span', null, `${r.deposits} dep / ${r.exits} exit`), el('span', null, r.forced ? `${r.forced} forced` : 'no forced'));
    b.append(el('span', 'dim', r.time ? ageText(d.now - r.time) + ' ago' : ''));
    b.append(r.demo ? el('span', 'dim', 'demo tx') : txLink(r.tx));
    strip.append(b);
  }
  root.append(strip);

  // tvl
  const tv = el('div', 'sft-tvl');
  d.assets.forEach((a, i) => {
    const row = el('div', 'sft-asset');
    const pct = a.cap === ((1n << 64n) - 1n) ? 0 : Math.min(100, Number((BigInt(a.inChain) * 10000n) / BigInt(a.cap || 1n)) / 100);
    const bar = el('span', 'bar'); bar.style.setProperty('--w', pct + '%');
    row.append(el('b', null, a.name), el('span', null, `${fmtUnits(a.inChain)} / ${a.cap == null ? TRACKER.caps[a.name] : fmtCap(a.cap)}`), bar, el('i', null, `1 share = ${sharePrice(a.pool, a.shares, i).toFixed(4)}`));
    tv.append(row);
  });
  root.append(el('h3', null, 'held vs caps'), tv);

  // legs, queue, exodus
  const meta = el('div', 'sft-meta');
  const legs = el('div', null); legs.append(el('h3', null, 'proof legs'));
  for (const l of d.legs) legs.append(el('p', l.enabled ? 'on' : 'off', `${l.name}: ${l.enabled ? 'enabled, checked on every block' : 'DISABLED'}`));
  const q = el('div', null); q.append(el('h3', null, 'forced queue'), el('p', null, `${d.queued - d.queueDone} waiting (${d.queued} posted, ${d.queueDone} read)`), el('p', d.frozen ? 'off' : 'on', d.frozen ? 'frozen: no blocks, exits by note' : 'not frozen'));
  meta.append(legs, q); root.append(meta);
  root.append(bountyBox(d));
  root.append(el('p', 'sft-foot', `${d.demo ? 'DEMO. ' : ''}read from Ethereum ${d.demo ? '(mock)' : 'at block ' + d.atBlock + ', each landing checked against its committed hash'}; refreshed ${new Date(d.now * 1000).toISOString().slice(11, 19)} UTC`));
}

function bountyBox(d) {
  const b = el('div', 'sft-bounty'); b.append(el('h3', null, 'bounty: come and break it'));
  b.append(el('p', null, d.tacPot != null ? `pot: ${fmtUnits(d.tacPot / 10n ** 10n)} TAC` : 'pot: shown once the chain is live'));
  const ad = el('p', null, 'contract: '); ad.append(addrLink(d.chainAddr || TRACKER.chain)); b.append(ad);
  const rules = TRACKER.bounty.rules;
  if (rules && rules.length) for (const l of rules) b.append(el('p', null, l));
  else b.append(el('p', 'placeholder', '[BOUNTY RULES: placeholder, set TRACKER.bounty.rules in tracker-config.js at deploy]'));
  return b;
}

// ---- chain reads (one reader, one pinned block per round)
let rpc = null;
async function reader() {
  if (rpc) return rpc;
  const [{ walletRpcFetch }, { jsonRpc }] = await Promise.all([import('/private-route.js?cb=9a20546c'), import('/json-rpc.js?cb=03f17406')]);
  return (rpc = jsonRpc(TRACKER.rpc, walletRpcFetch(TRACKER.chainId)));
}
const S = { landed: new Map(), published: new Map(), times: new Map(), scanned: TRACKER.startBlock - 1, backfill: null };

async function logs(r, topics, from, to) {
  const out = [];
  for (let a = from; a <= to; a += 20000) out.push(...await r('eth_getLogs', [{ address: TRACKER.chain, topics, fromBlock: hex(a), toBlock: hex(Math.min(to, a + 19999)) }]));
  return out;
}

async function round() {
  const r = await reader(), now = Math.floor(Date.now() / 1000);
  const B = asNumber(BigInt(await r('eth_blockNumber'))), tag = hex(B);
  const call = (to, data) => r('eth_call', [{ to, data }, tag]);
  const code = await r('eth_getCode', [TRACKER.chain, tag]);
  if (!code || code === '0x') return { notLive: 'The deployment is not on chain yet. This page reads it as soon as it is.', now };
  const ctx = TRACKER.chain, w = (sig, ...a) => call(ctx, callData(sig, ...a));
  const [height, lastLanded, queued, queueDone, disabled, frozen, successor, capsW, win, nVer, tacTok] = await Promise.all([
    w(SIG.height), w(SIG.lastLanded), w(SIG.queued), w(SIG.queueDone), w(SIG.disabled), w(SIG.frozen), w(SIG.successor), w(SIG.caps), w(SIG.WINDOW), w(SIG.VERIFIER_COUNT), w(SIG.tacToken)]);
  const n = (x) => asNumber(BigInt(x));
  const addrs = await Promise.all(Array.from({ length: n(nVer) }, (_, i) => w(SIG.verifierAt, i).then((x) => '0x' + x.slice(26))));
  const caps = capsFrom(capsW);
  const assets = await Promise.all(ASSETS.map(async (name, i) => {
    const [held, pw] = await Promise.all([w(SIG.inChain, i + 1), w(SIG.pools, i + 1)]);
    return { name, inChain: BigInt(held), cap: caps[i], pool: BigInt('0x' + pw.slice(2, 66)), shares: BigInt('0x' + pw.slice(66, 130)) };
  }));
  const tok = TRACKER.bounty.token || '0x' + tacTok.slice(26), pot = TRACKER.bounty.pot || TRACKER.chain;
  const tacPot = balanceFrom(await call(tok, callData(SIG.balanceOf, pot)));

  // landings since the last scan, then the lists of the newest blocks, then history a chunk a round
  const H = n(height);
  for (const l of await logs(r, [TOPIC.Landed], Math.max(S.scanned + 1, TRACKER.startBlock || B - 50000), B)) { const d = decodeLanded(l); S.landed.set(d.height, d); }
  S.scanned = B;
  const want = [...S.landed.keys()].sort((a, b) => b - a).filter((h) => !S.published.has(h));
  const take = S.backfill == null ? want.slice(0, TRACKER.strip + 1) : want.slice(0, 12);
  S.backfill = true;
  if (take.length) {
    const blocks = take.map((h) => S.landed.get(h).block);
    const pl = await r('eth_getLogs', [{ address: TRACKER.chain, topics: [TOPIC.Published, take.map((h) => '0x' + word(h))], fromBlock: hex(Math.min(...blocks)), toBlock: hex(Math.max(...blocks)) }]);
    for (const l of pl) { const p = decodePublished(l); S.published.set(p.height, compact(p)); }
  }
  for (const l of S.landed.values()) if (!S.times.has(l.block) && S.published.has(l.height)) {
    const b = await r('eth_getBlockByNumber', [hex(l.block), false]); if (b) S.times.set(l.block, asNumber(BigInt(b.timestamp)));
  }
  const rows = await foldBlocks([...S.landed.values()], S.published, S.times, sha256hex);
  // rows older than the lists read so far are not yet known: totals say so
  const known = rows.filter((x) => !x.missing);
  const t = totals(known), missingOlder = S.landed.size - known.length;
  return {
    now, atBlock: B, chainAddr: TRACKER.chain, height: H, lastLanded: n(lastLanded), queued: n(queued), queueDone: n(queueDone), disabled: n(disabled), frozen: BigInt(frozen) !== 0n,
    successor: '0x' + successor.slice(26), dropping: false, legs: legsStatus(n(disabled), addrs, TRACKER.legs), assets, tacPot, rows: known, totals: t,
    indexing: missingOlder > 0 || S.landed.size < H ? `${known.length} of ${H} blocks read` : '', live: liveness({ now, lastLanded: n(lastLanded), window: n(win), height: H }),
  };
}

let timer = null, last = null;
function schedule(ms) { clearTimeout(timer); timer = setTimeout(go, document.hidden ? Math.max(ms * 5, 60000) : ms); }
async function go() {
  try { last = await round(); if (last.notLive) { last = { notLive: last.notLive, now: last.now, live: null }; } view(last); schedule(TRACKER.pollMs); }
  catch (e) {
    const msg = 'Could not read the chain this round (' + String((e && e.message) || e).slice(0, 80) + '). Trying again.';
    if (last && !last.notLive) { last.error = msg; view(last); } else view({ notLive: msg, now: Math.floor(Date.now() / 1000) });
    schedule(TRACKER.pollMs * 2);
  }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) schedule(500); });

if (root) {
  if (qs.get('demo') === '1') { const d = demoData(); d.live = liveness({ now: d.now, lastLanded: d.lastLanded, window: d.window, height: d.height }); d.totals = totals(d.rows); d.dropping = false; view(d); }
  else if (!TRACKER.live) view({ notLive: 'STARFISH is not live yet. Block history, spends and the bounty pot appear here at launch. Add ?demo=1 to preview with mock data.', now: Math.floor(Date.now() / 1000), live: null });
  else go();
}
