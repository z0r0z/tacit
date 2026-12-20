// The /taxis/ page on its own HTML and its real data file (dapp/taxis/demos.json), with no network:
//   the page's order and its credit; the tracker's states (below, reached, final, read failing) and its arithmetic, one wei short of the line included;
//   the demo cards (done, running, pending, empty) and the tripwire card's live check against stand-in explorer answers, including the relay answer that once read as "in the mempool";
//   the step-through, the tabs and the statement decoder; and the rules the page keeps: where it reads from, the words it never uses, and what must never be on it
//   (the production lock's facts: a new long hex string, address or storage id fails here until someone says it is public).
//   node --test tests/taxis-page.test.mjs
import { register } from 'node:module';
register('./recover-loader.mjs', import.meta.url);   // the page's modules import each other by site address ('/taxis/ui.js?cb=…'), as the host serves them
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
const { JSDOM } = await import('./_jsdom.mjs');
const ui = await import('../dapp/taxis/ui.js');
const live = await import('../dapp/taxis/btc-live.js');
const trk = await import('../dapp/taxis/tracker.js');
const lf = await import('../dapp/taxis/life.js');
const dec = await import('../dapp/taxis/decode.js');

const read = (p) => readFileSync(new URL(`../dapp/taxis/${p}`, import.meta.url), 'utf8');
const PAGE = read('index.html');
const DATA = JSON.parse(read('demos.json'));
const NOW = 1_800_000_000_000;
const dom = () => new JSDOM(PAGE);
const doc = () => dom().window.document;
const sha256 = (x) => createHash('sha256').update(x).digest('hex');
const demo = (id) => DATA.demos.find((d) => d.id === id);
// What the tripwire card watched while its run was under way. The finished card carries none of it (a finished demo has nothing to watch), so the live check is
// tested on RUNNING: the same data with the tripwire put back as it stood before anything was sent.
const W = { lockAddress: 'bc1p8xefn0ep6rdaycchywzfmdpckjlz9h0z3acvmktlx26mpwvn2gyqvf5dkc', fundingTxid: 'ec94eb663d7658deae341d67c03d2570a109a1d925f32fe6afb9ea6120ab97ef',
  coin: { txid: '5803b0e505a26f55772128925c6f5993798c5cb9b1971edd5408715c77eb25fa', vout: 2 }, triggerTxid: '892cfaba1d5634c27e151218ded11389bee71dc3d532e733f0bdf09b83228da4',
  fundingVout: 0, minConfs: 2, windowEndsBlock: 981790, refundAfterBlock: 981950 };
const RUNNING = (() => {
  const d = structuredClone(DATA), t = d.demos.find((x) => x.id === 'tripwire');
  t.status = 'running'; t.statusText = 'Running now'; t.headline = ''; t.watch = structuredClone(W);
  t.steps = [
    { label: 'Lock written', note: '31 GB lock file; statement of 167 bytes', state: 'done', src: 'log' },
    { label: 'Bitcoin output funded', note: '1,000 sats to the lock', state: 'pending', src: 'chain', watch: 'funding' },
    { label: 'Trigger coin spent', note: 'our own coin, 738 sats; the spend must reach 2 confirmations', state: 'pending', src: 'chain', watch: 'trigger' },
    { label: 'Proof made', state: 'pending', src: 'log' },
    { label: 'Lock opened', state: 'pending', src: 'log' },
    { label: 'Spent on Bitcoin', state: 'pending', src: 'chain', watch: 'sweep' },
  ];
  d.life.runs[2] = { id: 'tripwire', label: 'Tripwire (spent coin opens it)', pending: true, stages: {}, total: 'Timings appear here when the run finishes.' };
  return d;
})();
const running = RUNNING.demos.find((x) => x.id === 'tripwire');
const POOL = '0x000000000000001a8f86d612db457d7c0252a282';
// the 75 ETH lock's two Bitcoin transactions, both public now: the funding of the lock output and the spend that opened it
const FUNDING = '4ccff1752f3689260ff479dc5dc0b31dfd8cd2952892a3b746f615dfdd329682', SWEEP = 'e20db2a3e5c119a6a4bc6b12ad8be7017eb9bde36fbecc64e5be99ccee55b513';
const txt = (e) => e.textContent.replace(/\s+/g, ' ').trim();

// the page's own copy: the page without the chrome the build stamps in (header, menu, footer, preload list)
const OWN = PAGE.replace(/<!-- chrome:(\w+):begin[\s\S]*?<!-- chrome:\1:end -->/g, '').replace(/<!-- preload:begin -->[\s\S]*?<!-- preload:end -->/g, '');
const JS_FILES = readdirSync(new URL('../dapp/taxis/', import.meta.url)).filter((f) => f.endsWith('.js'));

// ---- the page ------------------------------------------------------------------------------------------------------------------------------------------------

test('the page: its title, the order of its parts, the credit to the paper, and the way into /starfish', () => {
  const d = doc();
  assert.equal(d.title, 'tacit taxis');
  assert.equal(d.querySelector('meta[property="og:title"]')?.content, 'tacit taxis');
  const ids = ['tracker', 'demos', 'tech', 'lab'], parts = ids.map((id) => d.getElementById(id));
  ids.forEach((id, i) => assert.ok(parts[i], `#${id} is on the page`));
  for (let i = 1; i < parts.length; i++) assert.ok(parts[i - 1].compareDocumentPosition(parts[i]) & 4, `#${ids[i - 1]} comes before #${ids[i]}`);
  assert.ok(d.querySelector('.hero')?.compareDocumentPosition(parts[0]) & 4, 'the hero comes first');
  assert.match(txt(d.querySelector('h1')), /Bitcoin that opens on a proof/);
  const credit = txt(d.querySelector('.hero'));
  for (const w of ['Practical Witness Encryption for NP', 'Tse', 'Vanjani', 'Vesely', '2026/2971', 'Hair and Sahai']) assert.ok(credit.includes(w), `the hero credits ${w}`);
  assert.ok([...d.querySelectorAll('.hero a')].some((a) => a.href === 'https://eprint.iacr.org/2026/2971'), 'the credit links the ePrint');
  const cta = d.getElementById('tk-cta');
  assert.equal(cta.getAttribute('href'), '/starfish/');
  assert.match(txt(cta), /^Add ETH on Starfish to help it cross/);
  const tracker = txt(d.getElementById('tracker'));
  assert.match(tracker, /75 ETH or more/); assert.match(tracker, /not exactly 75/);
  assert.match(tracker, /This page only reads the balance; it never holds or moves ETH\./);
  assert.ok(d.getElementById('tk-result').compareDocumentPosition(d.getElementById('tk')) & 4, 'the result comes before the live panel');
});

test('every id the page\u2019s scripts look up is on the page', () => {
  const d = doc();
  for (const f of ['app.js', 'ui.js']) {
    const ids = [...read(f).matchAll(/(?:\$|getElementById)\('([\w-]+)'\)/g)].map((m) => m[1]);
    assert.ok(ids.length > 4, `${f} looks up ids`);
    for (const id of ids) assert.ok(d.getElementById(id), `${f} looks up #${id}`);
  }
});

test('the tech section and the demos intro give the facts a reader needs, in plain engineering words, and none of the hedging the page used to carry', () => {
  const d = doc(), tech = txt(d.getElementById('tech')), lead = txt(d.querySelector('#demos .lead'));
  for (const w of ['sealed two-phase setup', 'Two light clients inside the proof', 'One maker ran that process', '31,440,932,032 bytes', 'about 180 GB of RAM', 'about 20 minutes after the proof',
    'a proof is a bearer instrument', '11 to 22 minutes', '2016-block epoch', 'compare the checkpoint named in the statement with your own node', 'they hide nothing', 'Plain Taproot']) assert.ok(tech.includes(w), `the tech section says: ${w}`);
  assert.ok(lead.includes('Experimental software') && lead.includes('our own'), 'the demos intro names the status and whose coins these are');
  assert.ok(!d.getElementById('hood') && !/under the hood/i.test(OWN), 'the old section is gone and nothing points at it');
  for (const w of ['does not show', 'smaller claim', 'no outside review', 'no independent review', 'not safe for real value', 'Not private', 'Not post-quantum', 'No security level', 'we cannot show', 'Read this before', 'are theirs', 'are ours', 'mistakes in', 'separate from it', 'on purpose', 'carrier around']) {
    assert.ok(!OWN.toLowerCase().includes(w.toLowerCase()) && !read('demos.json').toLowerCase().includes(w.toLowerCase()), `the page does not say: ${w}`);
  }
  assert.equal((OWN.match(/\bprivate\b/gi) || []).length, 0);
  assert.ok(!/href="#(limits|hood)"|id="(limits|hood)"/.test(OWN), 'no link or anchor points at a removed section');
});

// ---- the tracker ---------------------------------------------------------------------------------------------------------------------------------------------

const wei = trk.ethToWei;
const poolRead = (latest, finalized, extra = {}) => async () => ({ latest: typeof latest === 'bigint' ? latest : wei(latest), finalized: finalized == null ? null : typeof finalized === 'bigint' ? finalized : wei(finalized), block: 26_666_590, time: 1, finalBlock: 26_666_500, at: NOW, ...extra });
function tracker(read, { hidden = false, now = () => NOW, opened = null } = {}) {
  const d = doc(), timers = [];
  const t = ui.mountTracker({ root: d.getElementById('tk'), threshold: wei('75'), thresholdText: '75', every: 45, read, now, opened, hidden: () => hidden,
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: () => {} });
  const $ = (id) => d.getElementById(id);
  return { d, t, timers, $, panel: $('tk'), shown: () => ({ chip: txt($('tk-state')), eth: txt($('tk-eth')), togo: txt($('tk-togo')), fin: txt($('tk-final')), pct: txt($('tk-pct')), msg: txt($('tk-msg')), fill: $('tk-fill').style.width, now: $('tk-bar').getAttribute('aria-valuenow'), state: $('tk').dataset.state }) };
}

test('tracker: below the line it shows the balance, the amount still to go, the final figure and the way in', async () => {
  const h = tracker(poolRead('61.3565', '61.3570'));
  assert.equal(h.shown().state, 'loading'); assert.equal(h.shown().eth, '\u2013');
  await h.t.refresh();
  assert.deepEqual(h.shown(), { chip: 'Below 75 ETH', eth: '61.3565', togo: '13.6435', fin: '61.3570', pct: '81.8%', msg: '13.6435 ETH more would reach 75 ETH.', fill: '81.8%', now: '81', state: 'below' });
  assert.match(txt(h.$('tk-blk')), /^Ethereum block 26,666,590$/);
  assert.equal(h.$('tk-of').textContent, '75'); assert.equal(h.$('tk-of2').textContent, '75 ETH'); assert.equal(h.$('tk-every').textContent, '45');
  assert.equal(h.$('tk-bar').getAttribute('aria-valuetext'), '61.3565 of 75 ETH, 81.8%');
  assert.equal(h.$('tk-cta').getAttribute('href'), '/starfish/'); assert.match(txt(h.$('tk-cta')), /^Add ETH on Starfish to help it cross/);
});

test('tracker: the same reading again writes nothing to the page (the figure is a live region, and would be read out every refresh); a new figure is written', async () => {
  let latest = '61.3565';
  const h = tracker(async () => poolRead(latest, '61.3570')());
  await h.t.refresh();
  const records = [], seen = new h.d.defaultView.MutationObserver((r) => records.push(...r));
  for (const id of ['tk-eth', 'tk-togo', 'tk-final', 'tk-pct', 'tk-msg']) seen.observe(h.$(id), { childList: true, characterData: true, subtree: true });
  await h.t.refresh(); await new Promise((r) => setTimeout(r, 5));
  assert.equal(records.length, 0, 'nothing changed, nothing was written');
  latest = '62.0000'; await h.t.refresh(); await new Promise((r) => setTimeout(r, 5));
  assert.ok(records.length > 0, 'the observer does see a write when there is one'); assert.equal(h.shown().eth, '62.0000'); assert.equal(h.shown().togo, '13.0000');
});

test('tracker: 75 ETH is the line, not above it; one wei short is still below and never reads 100%', async () => {
  const at = tracker(poolRead('75', '74.9999'));
  await at.t.refresh();
  assert.equal(at.shown().state, 'reached'); assert.equal(at.shown().chip, '75 ETH reached, not final yet');
  assert.equal(at.shown().togo, '0.0000'); assert.equal(at.shown().pct, '100.0%'); assert.match(at.shown().msg, /^The pool holds 75 ETH or more\. The lock counts a finalized balance/);
  const short = tracker(poolRead(wei('75') - 1n, wei('75') - 1n));
  await short.t.refresh();
  assert.equal(short.shown().state, 'below'); assert.equal(short.shown().chip, 'Below 75 ETH');
  assert.equal(short.shown().eth, '74.9999', 'the balance is cut, never rounded up to the line');
  assert.equal(short.shown().togo, '0.0001', 'the amount to go is rounded up, never down');
  assert.equal(short.shown().pct, '99.9%');
  const fin = tracker(poolRead('75.0000001', '75'));
  await fin.t.refresh();
  assert.equal(fin.shown().state, 'final'); assert.equal(fin.shown().chip, 'Final: a proof can be made');
  assert.match(fin.shown().msg, /^A finalized Ethereum state holds 75 ETH or more: a proof of it can now be made\.$/);
  assert.equal(fin.shown().fill, '100%');
  for (const h of [at, fin]) { assert.match(txt(h.$('tk-cta')), /^See Starfish/, 'past the line there is nothing left to help it cross'); assert.equal(h.$('tk-cta').getAttribute('href'), '/starfish/'); }
  assert.match(txt(short.$('tk-cta')), /^Add ETH on Starfish to help it cross/, 'one wei short, it still asks for ETH');
  let eth = '75.5'; const back = tracker(async () => poolRead(eth, eth)()); await back.t.refresh(); assert.match(txt(back.$('tk-cta')), /^See Starfish/);
  eth = '60'; await back.t.refresh(); assert.match(txt(back.$('tk-cta')), /^Add ETH on Starfish to help it cross/, 'if the balance falls back under the line it asks for ETH again');
});

test('tracker: a read that fails says so; after a good read it keeps the figure and says it is the last one', async () => {
  const bad = tracker(async () => { throw new Error('down'); });
  await bad.t.refresh();
  assert.equal(bad.shown().state, 'error'); assert.equal(bad.shown().chip, 'Cannot read Ethereum right now'); assert.equal(bad.shown().eth, '\u2013');
  assert.match(bad.shown().msg, /could not be read just now/); assert.equal(bad.$('tk-bar').getAttribute('aria-valuetext'), 'Not available');
  let n = 0;
  const flaky = tracker(async () => { if (n++) throw new Error('down'); return poolRead('61.3565', '61.3565')(); });
  await flaky.t.refresh(); await flaky.t.refresh();
  assert.equal(flaky.shown().eth, '61.3565'); assert.equal(flaky.shown().chip, 'Below 75 ETH \u00b7 last read');
  assert.equal(flaky.shown().msg, 'The last read failed; this is the previous figure.');
});

test('tracker: it refreshes about every 45 s, not while the tab is hidden, never two reads at once, and when the tab returns after a long while', async () => {
  let reads = 0;
  const read = async () => { reads++; return poolRead('61', '61')(); };
  const h = tracker(read);
  await h.t.start();
  assert.equal(reads, 1); assert.equal(h.timers.at(-1).ms, 45_000);
  await h.timers.at(-1).fn(); assert.equal(reads, 2); assert.equal(h.timers.length, 2, 'the next read is scheduled');
  const hid = tracker(read, { hidden: true });
  await hid.t.start(); const before = reads;
  await hid.timers.at(-1).fn(); assert.equal(reads, before, 'a hidden tab does not read'); assert.equal(hid.timers.length, 2, 'it still keeps its schedule');
  const p = tracker(read); const a = p.t.refresh(), b = p.t.refresh(); await Promise.all([a, b]);
  assert.equal(reads, before + 1, 'a second refresh while one is out does nothing');
  let clock = NOW; const v = tracker(read, { now: () => clock }); await v.t.refresh(); const r0 = reads;
  Object.defineProperty(v.d, 'hidden', { get: () => false, configurable: true });
  clock += 10_000; v.d.dispatchEvent(new v.d.defaultView.Event('visibilitychange')); await new Promise((r) => setTimeout(r, 5)); assert.equal(reads, r0, 'a short while: no read');
  clock += 40_000; v.d.dispatchEvent(new v.d.defaultView.Event('visibilitychange')); await new Promise((r) => setTimeout(r, 5)); assert.equal(reads, r0 + 1, 'a long while: a read on return');
  h.t.stop();
});

test('tracker arithmetic: exact wei, cut for the balance and rounded up for what is to go', () => {
  assert.equal(trk.ethToWei('75'), 75n * 10n ** 18n); assert.equal(trk.ethToWei('74.5'), 745n * 10n ** 17n);
  for (const bad of ['', '75.', '.5', '-1', '1e3', '0x10', '75 ETH', null, undefined, '1.1234567890123456789']) assert.equal(trk.ethToWei(bad), null, String(bad));
  assert.equal(trk.fmtEth(wei('74.99999999')), '74.9999'); assert.equal(trk.fmtEth(wei('74.99999999'), 4, 'ceil'), '75.0000');
  assert.equal(trk.fmtEth(wei('1234.5')), '1,234.5000'); assert.equal(trk.fmtEth(0n), '0.0000');
  assert.equal(trk.hexWei('0xde0b6b3a7640000'), 10n ** 18n); for (const bad of ['0x', 'zz', 5, null, '0x' + '1'.repeat(65)]) assert.equal(trk.hexWei(bad), null);
  const v = trk.view({ threshold: wei('75'), latest: wei('61.3565'), finalized: null });
  assert.equal(v.state, 'below'); assert.equal(v.finalText, null);
  assert.equal(trk.view({ threshold: wei('75') }).state, 'loading'); assert.equal(trk.view({ threshold: wei('75'), error: true }).state, 'error');
});

test('tracker read: asks the latest and the finalized balance and block, falls back call by call, and throws only when no balance came', async () => {
  const asked = [];
  const rpc = { batch: async (calls) => { asked.push(...calls); return ['0x' + wei('61.3565').toString(16), '0x' + wei('61.357').toString(16), { number: '0x196dfdd', timestamp: '0x69458e5f' }, { number: '0x196dfa0', timestamp: '0x69458b5f' }]; } };
  const r = await trk.readPool(rpc, POOL, () => 7);
  assert.deepEqual(asked, [{ method: 'eth_getBalance', params: [POOL, 'latest'] }, { method: 'eth_getBalance', params: [POOL, 'finalized'] }, { method: 'eth_getBlockByNumber', params: ['latest', false] }, { method: 'eth_getBlockByNumber', params: ['finalized', false] }]);
  assert.deepEqual(r, { latest: wei('61.3565'), finalized: wei('61.357'), block: 26_664_925, time: 0x69458e5f, finalBlock: 0x196dfa0, at: 7 });
  const single = Object.assign(async (m, p) => { if (p[1] === 'finalized') throw new Error('no'); return m === 'eth_getBalance' ? '0x1' : { number: '0x10', timestamp: '0x20' }; }, { batch: async () => { throw new Error('no batches'); } });
  const f = await trk.readPool(single, POOL);
  assert.equal(f.latest, 1n); assert.equal(f.finalized, null); assert.equal(f.block, 16);
  await assert.rejects(trk.readPool(Object.assign(async () => { throw new Error('down'); }, { batch: async () => { throw new Error('down'); } }), POOL), /down/);
  await assert.rejects(trk.readPool({ batch: async () => ['nonsense', '0x1', {}, {}] }, POOL));
});

// ---- the demo cards ------------------------------------------------------------------------------------------------------------------------------------------

const cardsOf = (data = DATA) => { const d = doc(); const handles = ui.renderDemos(d.getElementById('demo-list'), data); return { d, handles, cards: [...d.querySelectorAll('#demo-list > article')] }; };
const hrefs = (e) => [...e.querySelectorAll('a')].map((a) => a.getAttribute('href'));

test('demo cards: three, in order, from the data file; done ones link their txids and blocks to the explorer', () => {
  const { cards } = cardsOf();
  assert.deepEqual(cards.map((c) => c.id), ['demo-eth-canary', 'demo-vending', 'demo-tripwire']);
  assert.deepEqual(cards.map((c) => c.dataset.status), ['done', 'done', 'done']);
  const vend = hrefs(cards[1]);
  for (const [tx, block] of [['915b3c597866513af42a954f9e91f8d2c939b5928c0e33a66d980521482c3664', 980821], ['d421981ea953297c79c5fe11b4a960c492bea21e236567dadf21f1977abd6899', 980823], ['97a8239f9f32a3faae970305ed8a793e814d14e16d3ea9829c5490bfc6a1d175', 980826]]) {
    assert.ok(vend.includes(`https://mempool.space/tx/${tx}`), `vending links tx ${tx.slice(0, 8)}`);
    assert.ok(vend.includes(`https://mempool.space/block/${block}`), `vending links block ${block}`);
  }
  const canary = hrefs(cards[0]);
  assert.ok(canary.includes('https://mempool.space/block/980808')); assert.ok(canary.includes('https://mempool.space/block/980811'));
  assert.ok(canary.some((h) => h.startsWith('https://etherscan.io/block/266649')), 'the canary names the Ethereum block the balance arrived in');
  for (const c of cards) for (const a of c.querySelectorAll('a')) { assert.equal(a.target, '_blank'); assert.match(a.rel, /noopener/); assert.match(a.href, /^https:\/\//); }
  const trip = hrefs(cards[2]);
  for (const [tx, block] of [['ec94eb663d7658deae341d67c03d2570a109a1d925f32fe6afb9ea6120ab97ef', 980834], ['892cfaba1d5634c27e151218ded11389bee71dc3d532e733f0bdf09b83228da4', 980835], ['90a3666cd5084c87d5bb7f023b2892cee02cc762d92909b633828e7a1ba7c6e7', 980841]]) {
    assert.ok(trip.includes(`https://mempool.space/tx/${tx}`), `tripwire links tx ${tx.slice(0, 8)}`);
    assert.ok(trip.includes(`https://mempool.space/block/${block}`), `tripwire links block ${block}`);
  }
  for (const c of cards) assert.equal(c.querySelectorAll('ol.steps li.s.done').length, 6, c.id);
  assert.ok(cards.every((c) => !c.querySelector('.live-box')), 'a finished demo has no live check');
});

test('demo cards: a running tripwire card has a live box, and its pending steps show no facts or links', () => {
  const [, , card] = cardsOf(RUNNING).cards;
  assert.equal(txt(card.querySelector('.demo-h .chip.live')), 'Running now');
  assert.ok(card.querySelector('.live-box'));
  const li = [...card.querySelectorAll('ol.steps > li')];
  assert.equal(li.length, 6); assert.deepEqual(li.map((x) => x.className.replace('s ', '')), ['done', 'pending', 'pending', 'pending', 'pending', 'pending']);
  for (const x of li.slice(1)) assert.equal(x.querySelectorAll('a').length, 0, 'a pending step links nothing');
  assert.ok(li[1].querySelector('.sr').textContent === 'Not yet: ');
  assert.equal(txt(card.querySelector('.live-box h4 span:last-child')), 'reading\u2026');
});

test('demo cards: a pending step shows nothing it carries, an empty card draws, an unknown status is "planned", and a list with nothing says so', () => {
  const d = doc();
  const h = ui.demoCard(d, { id: 'x', route: 'Bitcoin to Bitcoin', title: 'A', status: 'running', steps: [{ label: 'Funded', state: 'pending', btc: { tx: 'ab'.repeat(32), block: 5 }, eth: { block: 7 }, at: '2026-12-20T10:00:00Z', dur: 12, src: 'chain' }] }, DATA.links);
  assert.equal(h.card.querySelectorAll('a').length, 0); assert.equal(h.card.querySelector('.refs'), null);
  const bare = ui.demoCard(d, { id: 'y', route: '', title: 'B', status: 'weird' }, DATA.links);
  assert.equal(bare.card.dataset.status, 'planned'); assert.ok(bare.card.querySelector('summary'));
  assert.equal(bare.hasLive, false);
  const empty = ui.renderDemos(d.getElementById('demo-list'), { demos: [] });
  assert.deepEqual(empty, {}); assert.match(txt(d.getElementById('demo-list')), /^No demos are listed yet\.$/);
  const noLinks = cardsOf({ ...DATA, links: undefined });
  assert.equal(noLinks.cards[1].querySelectorAll('a').length, 0, 'with no explorer templates nothing is linked, the ids stay as text');
  assert.match(txt(noLinks.cards[1]), /915b3c59/);
});

test('demo cards: what the data file says is text, never markup, and a link is built only from an id of the right shape', () => {
  const d = doc();
  const evil = '<img src=x onerror=alert(1)>';
  const h = ui.demoCard(d, { id: 'z', route: evil, title: evil, tag: evil, summary: evil, status: 'done', statusText: evil, headline: evil, shows: evil,
    steps: [{ label: evil, note: evil, state: 'done', btc: { tx: evil, block: evil }, eth: { address: evil, block: evil } }], facts: [{ k: evil, v: evil, btcTx: evil }] }, DATA.links);
  assert.equal(h.card.querySelector('img'), null); assert.equal(h.card.querySelectorAll('a').length, 0);
  assert.ok(txt(h.card).includes(evil));
  assert.equal(ui.explorer(DATA.links, 'btcTx', '../../x'), null); assert.equal(ui.explorer(DATA.links, 'btcTx', 'ab'.repeat(32)), `https://mempool.space/tx/${'ab'.repeat(32)}`);
  assert.equal(ui.explorer({ btcTx: 'javascript:alert({id})' }, 'btcTx', 'ab'.repeat(32)), null);
  assert.equal(ui.explorer({ btcTx: 'http://x.org/{id}' }, 'btcTx', 'ab'.repeat(32)), null);
  assert.equal(ui.explorer({ btcTx: 'https://x.org/tx' }, 'btcTx', 'ab'.repeat(32)), null);
  assert.equal(ui.explorer(DATA.links, 'ethAddress', '0x12'), null); assert.equal(ui.explorer(DATA.links, 'ethBlock', '26664925'), 'https://etherscan.io/block/26664925');
});

test('the result block under the tracker stays hidden until the data file has one', () => {
  const d = doc(), host = d.getElementById('tk-result');
  for (const none of [null, undefined, {}, { steps: [] }, { steps: 'x' }]) { ui.renderResult(d, host, none, DATA.links); assert.equal(host.hidden, true); assert.equal(host.childNodes.length, 0); }
  ui.renderResult(d, host, { title: 'It opened', steps: [{ label: 'Opened', state: 'done', btc: { tx: 'ab'.repeat(32) }, src: 'chain' }] }, DATA.links);
  assert.equal(host.hidden, false); assert.equal(txt(host.querySelector('h3')), 'It opened'); assert.equal(host.querySelectorAll('li.s.done').length, 1);
});

test('the result block: a sentence, the six steps with their Bitcoin and Ethereum links, the headline and the facts; each step shows its day', () => {
  const d = doc(), host = d.getElementById('tk-result'), res = DATA.tracker.result;
  assert.equal(res.status, 'done');
  ui.renderResult(d, host, res, DATA.links);
  assert.equal(host.hidden, false);
  assert.equal(txt(host.querySelector('h3')), 'What happened');
  assert.match(txt(host.querySelector('.sum')), /^On 19 December we locked 7,000 sats on Bitcoin to one statement: the Starfish pool holds at least 75 ETH/);
  assert.equal(host.querySelectorAll('ol.steps li.s.done').length, 6);
  const links = [...host.querySelectorAll('a')].map((a) => a.href);
  for (const [tx, block] of [[FUNDING, 980811], [SWEEP, 980938]]) { assert.ok(links.includes(`https://mempool.space/tx/${tx}`), `tx ${tx.slice(0, 8)}`); assert.ok(links.includes(`https://mempool.space/block/${block}`), `block ${block}`); }
  assert.ok(links.includes('https://etherscan.io/block/26671834'), 'the Ethereum block the balance was read at');
  assert.ok(links.includes(`https://etherscan.io/address/${POOL}`), 'the pool');
  assert.match(txt(host.querySelector('.headline')), /^57 minutes from the start of the proof to the block holding the spend\.$/);
  const refs = [...host.querySelectorAll('.refs')].map((r) => txt(r)).join(' | ');
  for (const t of ['19 Dec 15:06 UTC', '20 Dec 13:17 UTC', '20 Dec 14:27 UTC']) assert.ok(refs.includes(t), `a step shows ${t}`);
  const facts = txt(host.querySelector('details'));
  for (const w of ['76.24385364 ETH', '26,671,834', 'Lock output', 'Funding fee', 'Spend fee']) assert.ok(facts.includes(w), `the facts say ${w}`);
  assert.ok([...host.querySelectorAll('details a')].map((a) => a.href).includes('https://mempool.space/address/bc1pfkxcx6m2kmhgtcpd8p6qlggs7zrfrwf30hty6uhj87d532hc85tq2vqhpf'), 'the lock output links to its address');
  for (const a of host.querySelectorAll('a')) { assert.equal(a.target, '_blank'); assert.match(a.rel, /noopener/); assert.match(a.href, /^https:\/\//); }
  assert.ok(!host.querySelector('script, img, iframe'), 'text only');
});

test('data file: the 75 ETH lock result carries the txids, blocks and times read from the chain, and its run is the fourth of the step-through', () => {
  const r = DATA.tracker.result;
  assert.deepEqual(r.steps.map((s) => s.label), ['Lock written', 'Bitcoin output funded', 'Ethereum condition met', 'Proof made', 'Lock opened', 'Spent on Bitcoin']);
  assert.ok(r.steps.every((s) => s.state === 'done'), 'a finished lock has finished steps');
  assert.deepEqual(r.steps.filter((s) => s.btc?.tx).map((s) => [s.btc.block, s.btc.tx, s.at]), [[980811, FUNDING, '2026-12-19T15:06:45Z'], [980938, SWEEP, '2026-12-20T14:27:38Z']]);
  const eth = r.steps.find((s) => s.eth);
  assert.equal(eth.eth.block, 26671834); assert.equal(eth.eth.address, POOL); assert.equal(eth.at, '2026-12-20T13:17:11Z');
  // the proof began at 13:30:29 UTC and the block holding the spend came at 14:27:38 UTC
  assert.equal(Math.round((Date.parse('2026-12-20T14:27:38Z') - Date.parse('2026-12-20T13:30:29Z')) / 60000), 57); assert.match(r.headline, /^57 minutes /);
  assert.deepEqual(DATA.life.runs.map((x) => x.id), ['canary', 'vending', 'tripwire', 'eth75']);
  assert.equal(DATA.life.runs[3].total, '57 minutes from the start of the proof to the block holding the spend');
  assert.equal(DATA.life.runs[3].stages.proof.sec, 991); assert.equal(DATA.life.runs[3].stages.open.sec, 1230.8);
  for (const f of r.facts) assert.ok(f.k && f.v, 'every fact has a name and a value');
});

test('tracker once the lock is spent: it says where the pool stands now, hides "to go", and points at Starfish whatever the balance', async () => {
  const opened = { text: 'Opened', line: DATA.tracker.result.line };
  const low = tracker(poolRead('61.3565', '61.3570'), { opened });
  assert.equal(low.$('tk-now').hidden, false); assert.equal(low.$('tk-togo').parentElement.hidden, true);
  await low.t.refresh();
  assert.equal(txt(low.$('tk-state')), 'Below 75 ETH'); assert.equal(txt(low.$('tk-msg')), opened.line); assert.equal(low.$('tk-state').classList.contains('live'), false);
  assert.match(txt(low.$('tk-cta')), /^See Starfish/); assert.equal(low.$('tk-cta').getAttribute('href'), '/starfish/');
  const up = tracker(poolRead('76.2438', '76.2438'), { opened }); await up.t.refresh();
  assert.equal(txt(up.$('tk-state')), '75 ETH or more'); assert.equal(txt(up.$('tk-msg')), opened.line); assert.match(txt(up.$('tk-cta')), /^See Starfish/);
  // the lock not spent yet: the panel keeps its own words, and the small heading stays hidden
  const before = tracker(poolRead('76.2438', '76.2438')); await before.t.refresh();
  assert.equal(txt(before.$('tk-state')), 'Final: a proof can be made'); assert.equal(before.$('tk-now').hidden, true); assert.equal(before.$('tk-togo').parentElement.hidden, false);
  // a read that fails still says so
  const down = tracker(async () => { throw new Error('down'); }, { opened }); await down.t.refresh();
  assert.equal(txt(down.$('tk-state')), 'Cannot read Ethereum right now');
});

test('the strip: once the 75 ETH lock is spent its tile says Done and where, like the others, with no live figure; with no result it stays live', () => {
  const d = doc(), strip = d.getElementById('strip');
  ui.renderStrip(strip, DATA); ui.renderStrip(strip, DATA);
  const tile = d.getElementById('st-live');
  assert.equal(tile.classList.contains('live'), false); assert.equal(txt(tile.querySelector('.chip')), 'Done'); assert.equal(tile.querySelector('.chip').classList.contains('live'), false);
  assert.equal(tile.querySelector('.fig').hidden, true); assert.equal(tile.querySelector('.bar').hidden, true);
  assert.equal(tile.querySelectorAll('.m').length, 1, 'drawn twice, one line'); assert.equal(txt(tile.querySelector('.m')), 'Spent on Bitcoin \u00b7 block 980,938');
  const none = structuredClone(DATA); none.tracker.result = null;
  const d2 = doc(); ui.renderStrip(d2.getElementById('strip'), none);
  const live2 = d2.getElementById('st-live');
  assert.equal(live2.classList.contains('live'), true); assert.equal(live2.querySelector('.fig').hidden, false); assert.equal(live2.querySelector('.m'), null); assert.equal(txt(live2.querySelector('.chip')), 'Live');
});

// ---- the tripwire card's live check --------------------------------------------------------------------------------------------------------------------------

const notFound = () => Object.assign(new Error('Transaction not found'), { status: 404 });
const fakeGet = (map) => async (path) => { if (!(path in map)) throw notFound(); const v = map[path]; if (v instanceof Error) throw v; return { value: v }; };
const txOf = (txid, { confirmed = false, block = null, vin = [], vout = [] } = {}) => ({ txid, status: confirmed ? { confirmed: true, block_height: block, block_time: 1_800_000_000 } : { confirmed: false }, vin, vout });
const fundTx = (o = {}, pays = W.lockAddress) => txOf(W.fundingTxid, { vout: [{ scriptpubkey_address: pays, value: 1000 }, { scriptpubkey_address: 'bc1qchange', value: 1170 }], ...o });
const trigTx = (o = {}, coin = W.coin) => txOf(W.triggerTxid, { vin: [{ txid: coin.txid, vout: coin.vout, witness: ['aa'.repeat(64)] }], vout: [{ value: 500 }], ...o });
const COIN = `/tx/${W.coin.txid}/outspend/${W.coin.vout}`, FUND = `/tx/${W.fundingTxid}`, TRIG = `/tx/${W.triggerTxid}`;
// as the chain stood when this was written: funded and waiting in the mempool; the coin unspent; the trigger not sent. The relay answers {"confirmed":false} on /status even for a txid it has never seen.
const WAITING = { [FUND]: fundTx(), [`${FUND}/status`]: { confirmed: false }, [`${FUND}/outspend/0`]: { spent: false }, [COIN]: { spent: false }, [`${TRIG}/status`]: { confirmed: false } };
const rowsOf = async (map, w = W) => { const r = await live.checkWatch(fakeGet(map), w, () => NOW); return { r, rows: Object.fromEntries(live.watchRows(r, w).map((x) => [x.key, x])), steps: live.overlay(running.steps, r, w) }; };
const stepState = (steps, watch) => steps.find((s) => s.watch === watch);

test('live check: funded and waiting in the mempool, coin unspent, trigger not sent: and a txid the relay has never seen is "not sent", not "in the mempool"', async () => {
  const { rows, steps } = await rowsOf(WAITING);
  assert.equal(rows.funding.text, 'funded, seen in the mempool: waiting for a block'); assert.equal(rows.funding.tone, 'active');
  assert.equal(rows.coin.text, 'still unspent: waiting to be spent');
  assert.equal(rows.trigger.text, 'not sent yet'); assert.equal(rows.trigger.tone, 'pending');
  assert.equal(rows.sweep.text, 'not yet');
  assert.equal(stepState(steps, 'funding').state, 'active'); assert.equal(stepState(steps, 'funding').live, true); assert.equal(stepState(steps, 'funding').btc.tx, W.fundingTxid);
  assert.equal(stepState(steps, 'trigger').state, 'pending'); assert.ok(!stepState(steps, 'trigger').live);
  assert.equal(stepState(steps, 'sweep').state, 'pending');
});

test('live check: confirmed funding shows its block; a transaction that does not pay the lock address is not taken for the funding', async () => {
  const done = await rowsOf({ ...WAITING, [FUND]: fundTx({ confirmed: true, block: 980_900 }) });
  assert.equal(done.rows.funding.text, 'funded, confirmed in block 980,900'); assert.equal(done.rows.funding.tone, 'done');
  assert.deepEqual([stepState(done.steps, 'funding').state, stepState(done.steps, 'funding').btc.block], ['done', 980_900]);
  const wrong = await rowsOf({ ...WAITING, [FUND]: fundTx({ confirmed: true, block: 980_900 }, 'bc1qsomewhereelse') });
  assert.match(wrong.rows.funding.text, /does not pay the lock address: check the data file/);
  assert.equal(stepState(wrong.steps, 'funding').state, 'pending', 'the step is left as the data file has it');
});

test('live check: a trigger in the mempool or a block follows the coin even when the explorers disagree, and one that does not spend the coin counts for nothing', async () => {
  const seen = await rowsOf({ ...WAITING, [TRIG]: trigTx() });   // the coin's outspend still says unspent: one explorer lags the other
  assert.equal(seen.rows.trigger.text, 'sent, seen in the mempool'); assert.equal(seen.rows.coin.text, 'spent, in the mempool');
  assert.equal(stepState(seen.steps, 'trigger').state, 'active');
  const conf = await rowsOf({ ...WAITING, [TRIG]: trigTx({ confirmed: true, block: 981_000 }), [COIN]: { spent: true, txid: W.triggerTxid, status: { confirmed: true, block_height: 981_000 } } });
  assert.equal(conf.rows.trigger.text, 'confirmed in block 981,000; 2 confirmations are needed, the block and 1 after it'); assert.equal(conf.rows.coin.text, 'spent in block 981,000');
  assert.deepEqual([stepState(conf.steps, 'trigger').state, stepState(conf.steps, 'trigger').btc.block], ['done', 981_000]);
  const stranger = await rowsOf({ ...WAITING, [TRIG]: trigTx({}, { txid: 'cd'.repeat(32), vout: 0 }) });
  assert.match(stranger.rows.trigger.text, /does not spend the trigger coin: check the data file/); assert.equal(stranger.rows.trigger.tone, 'pending');
  assert.equal(stepState(stranger.steps, 'trigger').state, 'pending'); assert.equal(stranger.rows.coin.text, 'still unspent: waiting to be spent');
  const other = await rowsOf({ ...WAITING, [COIN]: { spent: true, txid: 'ef'.repeat(32), status: { confirmed: false } } });
  assert.match(other.rows.coin.text, /by a transaction that is not the planned one/);
});

test('live check: the lock output spent is told apart as opened (one 64-byte signature), refunded (the script path) or just spent', async () => {
  const S = 'fe'.repeat(32), funded = { ...WAITING, [FUND]: fundTx({ confirmed: true, block: 980_900 }) };
  const spend = (witness, confirmed = true) => ({ ...funded, [`${FUND}/outspend/0`]: { spent: true, txid: S, vin: 0, status: confirmed ? { confirmed: true, block_height: 981_020 } : { confirmed: false } }, [`/tx/${S}`]: txOf(S, { vin: [{ txid: W.fundingTxid, vout: 0, witness }] }) });
  const opened = await rowsOf(spend(['aa'.repeat(64)]));
  assert.equal(opened.rows.sweep.text, 'opened and swept in block 981,020'); assert.deepEqual([stepState(opened.steps, 'sweep').state, stepState(opened.steps, 'sweep').btc.tx], ['done', S]);
  const refunded = await rowsOf(spend(['aa'.repeat(64), 'bb'.repeat(30), 'cc'.repeat(33)]));
  assert.equal(refunded.rows.sweep.text, 'taken back through the refund leaf in block 981,020');
  assert.equal((await rowsOf(spend([]))).rows.sweep.text, 'spent in block 981,020');
  const pending = await rowsOf(spend(['aa'.repeat(64)], false));
  assert.equal(pending.rows.sweep.text, 'opened and swept, in the mempool'); assert.equal(stepState(pending.steps, 'sweep').state, 'active');
});

test('live check: a read that fails is "could not be read", never a guess; a data file with no ids says "not set yet"', async () => {
  const down = Object.assign(new Error('boom'), { status: 502 });
  const { rows, steps } = await rowsOf({ [FUND]: down, [COIN]: down, [TRIG]: down });
  for (const k of ['funding', 'coin', 'trigger']) assert.equal(rows[k].text, 'could not be read right now', k);
  assert.equal(rows.sweep.text, 'after the lock is funded');
  assert.ok(steps.every((s, i) => s.state === running.steps[i].state), 'no step moves on a failed read');
  const unset = await rowsOf({}, { lockAddress: W.lockAddress });
  for (const k of ['funding', 'coin', 'trigger']) assert.equal(unset.rows[k].text, 'not set yet', k);
  const garbage = await rowsOf({ [FUND]: 'not json', [COIN]: { spent: false } });
  assert.equal(garbage.rows.funding.text, 'could not be read right now');
});

test('live check: the card paints the rows with explorer links and a time, marks the steps it read as live, and says when it cannot check', async () => {
  const d = doc();
  const h = ui.demoCard(d, running, DATA.links);
  const r = await live.checkWatch(fakeGet({ ...WAITING, [FUND]: fundTx({ confirmed: true, block: 980_900 }) }), W, () => NOW);
  h.setLive(r);
  const rows = [...h.card.querySelectorAll('.live-row')];
  assert.equal(rows.length, 4); assert.match(txt(rows[0]), /^Lock output\s*funded, confirmed in block 980,900/);
  assert.ok(hrefs(rows[0]).includes(`https://mempool.space/tx/${W.fundingTxid}`)); assert.ok(hrefs(rows[2]).includes(`https://mempool.space/tx/${W.triggerTxid}`));
  assert.match(txt(h.card.querySelector('.live-box h4 span:last-child')), /^checked \d/);
  const funded = h.card.querySelectorAll('ol.steps > li')[1];
  assert.ok(funded.className.includes('done')); assert.ok(hrefs(funded).includes('https://mempool.space/block/980900')); assert.equal(txt(funded.querySelector('.src')), 'live chain');
  h.setLiveDown(); assert.equal(txt(h.card.querySelector('.live-box h4 span:last-child')), 'cannot check right now');
});

test('live check: the same answer again does not redraw the card (a screen reader is not read it again); a changed answer does; only the live rows are a live region', async () => {
  const d = doc();
  assert.ok(!d.getElementById('demo-list').hasAttribute('aria-live'), 'the whole list is not a live region');
  const h = ui.demoCard(d, running, DATA.links);
  assert.equal(h.card.querySelector('.live-box').hasAttribute('aria-live'), false); assert.equal(h.card.querySelector('.live-box > div[aria-live="polite"]') != null, true);
  const same = await live.checkWatch(fakeGet(WAITING), W, () => NOW);
  h.setLive(same);
  const before = h.card.querySelector('.live-row'), step = h.card.querySelector('ol.steps > li');
  h.setLive({ ...same, at: NOW + 60_000 });
  assert.equal(h.card.querySelector('.live-row'), before, 'the rows are the same nodes'); assert.equal(h.card.querySelector('ol.steps > li'), step, 'and so are the steps');
  h.setLive(await live.checkWatch(fakeGet({ ...WAITING, [FUND]: fundTx({ confirmed: true, block: 980_900 }) }), W, () => NOW + 120_000));
  assert.notEqual(h.card.querySelector('.live-row'), before, 'a changed answer redraws'); assert.match(txt(h.card.querySelector('.live-row')), /confirmed in block 980,900/);
});

// ---- the step-through ----------------------------------------------------------------------------------------------------------------------------------------

function life(runs = DATA.life.runs) {
  const d = doc(), timers = [];
  const h = ui.mountLife({ root: d.getElementById('life'), runs, setTimer: (fn) => { timers.push(fn); return timers.length; }, clearTimer: () => { timers.length = 0; }, stepMs: 1 });
  const root = d.getElementById('life'), btn = (t) => [...root.querySelectorAll('.life-ctl button')].find((b) => b.textContent.startsWith(t));
  return { d, h, timers, root, btn, title: () => txt(root.querySelector('.life-body h4')), body: () => txt(root.querySelector('.life-body')) };
}

test('step-through: six steps, back and next, the real timings of the run chosen, and the bar of where the time went', () => {
  const l = life();
  assert.equal(l.root.querySelectorAll('.track li').length, 6);
  assert.equal(l.title(), '1. Statement'); assert.equal(l.btn('\u2190').disabled, true);
  l.btn('Next').click();
  const canary = DATA.life.runs[0];
  assert.equal(l.title(), '2. Lock'); assert.ok(l.body().includes(lf.fmtDur(canary.stages.lock.sec)), 'the lock step shows the run\u2019s own time');
  assert.ok(l.body().includes('from our run log'));
  assert.equal(l.root.querySelectorAll('.scale i').length, Object.values(canary.stages).filter((s) => s.sec).length);
  assert.match(txt(l.root.querySelector('.scale-l')), /^Where the measured time went: lock \d+ min, proof \d+ min, open \d+ min\.$/);
  l.root.querySelectorAll('.track li button')[5].click(); assert.equal(l.title(), '6. Sweep'); assert.equal(l.btn('Next').disabled, true);
  l.root.querySelector('[data-run="1"]').click();
  assert.equal(l.title(), '1. Statement', 'choosing another run starts it over'); assert.ok(l.root.querySelector('[data-run="1"]').getAttribute('aria-pressed') === 'true');
});

test('step-through: Play steps on by itself, stops at the end and offers Replay; Pause stops it', () => {
  const l = life();
  l.btn('Play').click(); assert.equal(l.timers.length, 1); assert.equal(l.btn('Pause') != null, true);
  for (let i = 0; i < 5; i++) l.timers[0]();
  assert.equal(l.title(), '6. Sweep'); assert.equal(l.timers.length, 0, 'the timer is cleared at the end'); assert.ok(l.btn('Replay'));
  l.btn('Replay').click(); assert.equal(l.title(), '1. Statement'); assert.equal(l.timers.length, 1, 'Replay plays again from the start');
  const p = life(); p.btn('Play').click(); p.btn('Pause').click(); assert.equal(p.timers.length, 0); assert.ok(p.btn('Play'));
});

test('step-through: a run still pending shows its words and no timings; no runs at all say so', () => {
  const l = life(RUNNING.life.runs);
  l.root.querySelector('[data-run="2"]').click();
  assert.ok(l.body().includes(RUNNING.life.runs[2].total)); assert.ok(!l.body().includes('This run:')); assert.equal(l.root.querySelectorAll('.scale i').length, 0);
  const none = life([]); assert.match(txt(none.root), /^No runs to show yet\.$/); assert.equal(none.h, null);
});

test('step-through: durations read as the data means them', () => {
  assert.equal(lf.fmtDur(14.6), '14.6 s'); assert.equal(lf.fmtDur(201), '3 min 21 s'); assert.equal(lf.fmtDur(689), '11 min'); assert.equal(lf.fmtDur(60), '1 min'); assert.equal(lf.fmtDur(600), '10 min');
  for (const bad of [null, undefined, NaN, -1, Infinity]) assert.equal(lf.fmtDur(bad), null, String(bad));
  const v = lf.runView(DATA.life.runs[0]);
  assert.equal(v.steps.length, 6); assert.equal(v.timed.length, 3); assert.ok(Math.abs(v.timed.reduce((a, t) => a + t.share, 0) - 1) < 1e-9);
  assert.deepEqual(lf.STAGES.map((s) => s.id), ['statement', 'lock', 'event', 'proof', 'open', 'sweep']);
});

// ---- the tabs, the decoder, the commands ---------------------------------------------------------------------------------------------------------------------

test('tabs: one panel at a time, arrow keys and Home/End move between them, and the "compare" links in the text open their tab', () => {
  const d = doc(), root = d.getElementById('lab-tabs').parentElement, tabs = ui.mountTabs(root);
  const sel = () => [...root.querySelectorAll('[role="tab"]')].filter((t) => t.getAttribute('aria-selected') === 'true').map((t) => t.dataset.tab);
  const shown = () => [...root.querySelectorAll('[role="tabpanel"]')].filter((p) => !p.hidden).map((p) => p.id);
  assert.deepEqual(sel(), ['decode']); assert.deepEqual(shown(), ['tab-decode']);
  d.getElementById('t-life').click(); d.getElementById('t-life').focus(); assert.deepEqual(sel(), ['life']); assert.deepEqual(shown(), ['tab-life']);
  const key = (k) => root.dispatchEvent(new d.defaultView.KeyboardEvent('keydown', { key: k, bubbles: true }));
  key('ArrowRight'); assert.deepEqual(sel(), ['compare']); assert.equal(d.activeElement.id, 't-compare');
  key('End'); assert.deepEqual(sel(), ['verify']); key('ArrowRight'); assert.deepEqual(sel(), ['decode'], 'it wraps round');
  key('ArrowLeft'); assert.deepEqual(sel(), ['verify']); key('Home'); assert.deepEqual(sel(), ['decode']);
  assert.equal(d.getElementById('t-decode').tabIndex, 0); assert.equal(d.getElementById('t-life').tabIndex, -1);
  const link = d.querySelector('[data-tab-link="compare"]'); assert.ok(link, 'the text links to the comparison'); link.click(); assert.deepEqual(sel(), ['compare']);
  for (const t of root.querySelectorAll('[role="tab"]')) assert.ok(d.getElementById(t.getAttribute('aria-controls')), 'every tab controls a panel');
  assert.ok(tabs.select);
});

const until = async (f, ms = 2000) => { const t0 = Date.now(); for (;;) { const v = f(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 5)); } };
function decoder() {
  const d = doc(), h = ui.mountDecoder({ root: d }), $ = (id) => d.getElementById(id);
  const type = async (s, input = '') => { $('dec-s').value = s; $('dec-in').value = input; await h.run(); };
  return { d, h, $, type, res: () => txt($('dec-res')), out: () => txt($('dec-out')) };
}
const ex = (id) => dec.EXAMPLES.find((e) => e.id === id);

test('decoder: the vending example is read in words and its digest equals the proof\u2019s public input', async () => {
  const x = decoder();
  assert.deepEqual([...x.d.querySelectorAll('#dec-ex button')].map((b) => b.dataset.ex), dec.EXAMPLES.map((e) => e.id));
  x.h.load('vending');
  await until(() => x.d.querySelector('#dec-res .res.good'));
  assert.equal(x.$('dec-s').value, ex('vending').S); assert.equal(x.$('dec-in').value, ex('vending').input);
  assert.match(x.out(), /^Vending gate: .* 130 bytes\./); assert.ok(x.out().includes('tacit-praxis-demo-vend-v1')); assert.ok(x.out().includes('600 sats'));
  assert.match(x.res(), /0x0df13c9af39038221eec2895eb0d0307fa55cb763314edd2050b72fd639b2041 = 6306295456456863089541677889663583891842531431105308121755499086469287059521/);
  assert.match(x.res(), /Matches: this is the statement that proof commits to\.$/);
  assert.equal(x.d.querySelectorAll('.hexmap span').length, x.d.querySelectorAll('.fl li').length, 'a hex span for every field');
});

test('decoder: all three kinds read, the other two examples match too, and the tags are the three the demos use', async () => {
  const x = decoder();
  for (const [id, title, tag] of [['canary', 'Balance gate', 'tacit-praxis-demo-balance-v1'], ['tripwire', 'Tripwire gate', 'tacit-praxis-demo-trip-v1'], ['vending', 'Vending gate', 'tacit-praxis-demo-vend-v1']]) {
    await x.type(ex(id).S, ex(id).input);
    assert.match(x.out(), new RegExp(`^${title}: `), id); assert.ok(x.out().includes(tag), `${id} shows its tag`);
    assert.match(x.res(), /Matches:/, `${id}: the digest equals the public input`);
  }
  await x.type(ex('canary').S); assert.ok(x.out().includes('0.001 ETH')); assert.ok(x.out().includes('0x57b2632a0b312f584a4a00d7d404ef375afce8b2'));
  assert.ok(!x.res().includes('Matches') && !x.res().includes('Does not match'), 'with no public input pasted it only shows the digest');
});

test('decoder: one changed digit, a wrong public input, bad hex and an unknown tag are each said plainly', async () => {
  const x = decoder(), S = ex('vending').S;
  await x.type(S.slice(0, -1) + (S.endsWith('0') ? '1' : '0'), ex('vending').input);
  assert.match(x.res(), /Does not match: this proof is not for this statement\.$/); assert.ok(x.d.querySelector('#dec-res .res.bad'));
  await x.type(S, '12345'); assert.match(x.res(), /Does not match/);
  await x.type(S, '0x' + 'ab'.repeat(33)); assert.match(x.res(), /larger than 256 bits/);
  await x.type(S, 'nonsense'); assert.match(x.res(), /A number: decimal, or hex starting 0x\./);
  await x.type('zz'); assert.match(x.out(), /Hex only/); assert.equal(x.res(), '');
  await x.type('abc'); assert.match(x.out(), /odd number of hex digits/);
  await x.type('00'.repeat(40)); assert.match(x.out(), /does not start with a known tag/);
  await x.type(S.slice(0, 40)); assert.ok(x.out().length > 0 && x.res() === '', 'a statement cut short is refused, not decoded');
  await x.type(''); assert.equal(x.out(), ''); assert.equal(x.res(), '');
});

test('decoder: a public input pasted later is compared at once, without decoding again', async () => {
  const x = decoder();
  await x.type(ex('vending').S);
  x.$('dec-in').value = ex('vending').input; x.$('dec-in').dispatchEvent(new x.d.defaultView.Event('input'));
  await until(() => x.d.querySelector('#dec-res .res.good'));
  x.$('dec-in').value = '1'; x.$('dec-in').dispatchEvent(new x.d.defaultView.Event('input'));
  await until(() => x.d.querySelector('#dec-res .res.bad'));
});

test('commands: nine, each copies a single line, says Copied, and says what to do when the browser refuses', async () => {
  const d = doc(), copied = [];
  ui.mountCommands({ root: d.getElementById('cmds'), writeText: async (t) => { copied.push(t); } });
  const items = [...d.querySelectorAll('#cmds > li')];
  assert.equal(items.length, ui.COMMANDS.length); assert.equal(items.length, 9);
  const b = items[0].querySelector('button.copy'); b.click(); await until(() => b.textContent === 'Copied');
  assert.equal(copied.length, 1); assert.ok(copied[0].startsWith('curl -s https://mempool.space/api/tx/')); assert.ok(!copied[0].includes('\n') && !copied[0].includes('\\'));
  const d2 = doc(); ui.mountCommands({ root: d2.getElementById('cmds'), writeText: async () => { throw new Error('denied'); } });
  const b2 = d2.querySelector('#cmds button.copy'); b2.click(); await until(() => b2.textContent === 'Select and copy');
  for (const c of ui.COMMANDS) assert.ok(c.title && c.cmd && c.out, 'each command says what it shows and what it returned');
  for (const c of ui.COMMANDS.filter((c) => c.cmd.includes('.vin['))) assert.ok(!c.cmd.includes('scriptpubkey_address') && !c.out.includes('bc1'), 'a spend command does not print an address');
});

test('sources: nothing that names them shows until SOURCES_URL is set to an https address', () => {
  assert.equal(ui.SOURCES_URL, '');
  const d = doc(), els = [...d.querySelectorAll('[data-sources]')];
  assert.ok(els.length >= 2 && els.every((e) => e.hidden));
  assert.equal(ui.showSources(d), false); assert.equal(ui.showSources(d, 'http://example.org/s'), false); assert.equal(ui.showSources(d, 'javascript:alert(1)'), false);
  assert.ok(els.every((e) => e.hidden));
  assert.equal(ui.showSources(d, 'https://example.org/sources'), true);
  assert.ok(els.every((e) => !e.hidden)); assert.ok([...d.querySelectorAll('[data-sources-link]')].every((a) => a.getAttribute('href') === 'https://example.org/sources'));
});

// ---- the data file ---------------------------------------------------------------------------------------------------------------------------------------------

const HEX64 = /^[0-9a-f]{64}$/;
test('data file: the rule the tracker follows, unique demos, valid steps, and ids that have the shape of ids', () => {
  assert.equal(DATA.version, 1);
  for (const k of ['btcTx', 'btcBlock', 'btcAddress', 'ethAddress', 'ethBlock']) assert.match(DATA.links[k], /^https:\/\/[^/]+\/.*\{id\}$/, k);
  const t = DATA.tracker;
  assert.equal(t.chainId, 1); assert.equal(t.address, POOL); assert.equal(t.thresholdEth, '75'); assert.ok(t.refreshSeconds >= 30 && t.refreshSeconds <= 60, 'refreshes about every 30 to 60 s');
  assert.ok(t.result === null || Array.isArray(t.result?.steps));
  assert.equal(new Set(DATA.demos.map((d) => d.id)).size, DATA.demos.length);
  for (const d of DATA.demos) {
    assert.ok(['done', 'running', 'planned'].includes(d.status), d.id); assert.ok(d.title && d.route && d.summary, d.id);
    for (const s of d.steps) {
      assert.ok(['done', 'active', 'pending'].includes(s.state), `${d.id} ${s.label}`); assert.ok(!s.src || ['chain', 'log'].includes(s.src));
      if (s.btc?.tx) assert.match(s.btc.tx, HEX64); if (s.btc?.block) assert.ok(Number.isInteger(s.btc.block) && s.btc.block > 900_000, 'a Bitcoin block');
      if (s.eth?.block) assert.ok(Number.isInteger(s.eth.block)); if (s.at) assert.ok(!Number.isNaN(Date.parse(s.at)), `${d.id} ${s.label}: a date`);
      if (s.state === 'pending') assert.ok(!s.btc && !s.eth && !s.at, `${d.id} ${s.label}: a pending step carries no result`);
    }
    if (d.status === 'done') { assert.ok(d.steps.every((s) => s.state === 'done'), `${d.id}: a finished demo has finished steps`); assert.ok(!d.watch, `${d.id}: and nothing to watch`); }
  }
});

test('data file: the finished demos carry the txids and blocks read from the chain', () => {
  const at = (id) => demo(id).steps.filter((s) => s.btc?.tx).map((s) => [s.btc.block, s.btc.tx]);
  assert.deepEqual(at('eth-canary'), [[980808, 'b1e7e497a20180d269fe8312b7c4a399aa6212415d0cdd2e2f41a5f0b50af44f'], [980811, 'b23b3f6ce0b87d5ab373c2ec05a320c75f9cd748cc72393b17126ac6b13a4cea']]);
  assert.deepEqual(at('vending'), [[980821, '915b3c597866513af42a954f9e91f8d2c939b5928c0e33a66d980521482c3664'], [980823, 'd421981ea953297c79c5fe11b4a960c492bea21e236567dadf21f1977abd6899'], [980826, '97a8239f9f32a3faae970305ed8a793e814d14e16d3ea9829c5490bfc6a1d175']]);
  assert.deepEqual(at('tripwire'), [[980834, 'ec94eb663d7658deae341d67c03d2570a109a1d925f32fe6afb9ea6120ab97ef'], [980835, '892cfaba1d5634c27e151218ded11389bee71dc3d532e733f0bdf09b83228da4'], [980841, '90a3666cd5084c87d5bb7f023b2892cee02cc762d92909b633828e7a1ba7c6e7']]);
});

test('live check data: a running demo has what its live check needs, and a refund that comes after its window; the finished tripwire names the same txids', () => {
  const t = running;
  assert.equal(t.status, 'running'); assert.ok(t.watch);
  const fin = demo('tripwire').steps; assert.equal(fin[1].btc.tx, W.fundingTxid); assert.equal(fin[2].btc.tx, W.triggerTxid);
  assert.ok(demo('tripwire').facts.some((f) => f.btcTx === W.coin.txid), 'the finished card names the trigger coin');
  assert.match(W.lockAddress, /^bc1p[0-9a-z]{58}$/); for (const id of [W.fundingTxid, W.coin.txid, W.triggerTxid]) assert.match(id, HEX64);
  assert.ok(Number.isInteger(W.coin.vout) && W.coin.vout >= 0); assert.equal(W.minConfs, 2); assert.equal(W.fundingVout, 0);
  assert.ok(W.refundAfterBlock > W.windowEndsBlock && W.windowEndsBlock > 980_000);
  for (const s of t.steps.filter((x) => x.watch)) assert.ok(['funding', 'trigger', 'sweep'].includes(s.watch));
  assert.deepEqual(t.steps.filter((x) => x.watch).map((x) => x.watch), ['funding', 'trigger', 'sweep']);
});

test('data file: the runs of the step-through have only the six steps, measured in seconds, and a run not finished says so', () => {
  const ids = new Set(lf.STAGES.map((s) => s.id));
  for (const r of DATA.life.runs) {
    for (const [k, s] of Object.entries(r.stages)) { assert.ok(ids.has(k), `${r.id}: ${k}`); if (s.sec != null) assert.ok(s.sec > 0 && ['log', 'chain'].includes(s.src), `${r.id} ${k}`); }
    if (r.pending) assert.ok(Object.values(r.stages).every((s) => s.sec == null)); else assert.ok(r.total, `${r.id} has a total`);
  }
  assert.deepEqual(DATA.life.runs.map((r) => r.pending === true), [false, false, false, false]);
  assert.deepEqual(RUNNING.life.runs.map((r) => r.pending === true), [false, false, true, false], 'a run not finished is marked so');
});

// ---- the rules the page keeps ------------------------------------------------------------------------------------------------------------------------------

const noStyle = (h) => h.replace(/<style[\s\S]*?<\/style>/g, '');
const COPY = { 'the page': noStyle(OWN), 'demos.json': read('demos.json'), ...Object.fromEntries(JS_FILES.map((f) => [f, read(f).replaceAll('private-route', 'route')])) };
const BANNED = [
  [/zero[-\s]?knowledge/i, 'zero-knowledge'], [/\bprivacy\b|\bprivately\b/i, 'privacy'], [/\bprivate\b/i, 'private'], [/\bproven\b|\bproved\b/i, 'proven'],
  [/rehears/i, 'rehearsal'], [/BN-?254/i, 'BN254'], [/\u03bb|\blambda\b/i, 'lambda'], [/cross[-\s]curve/i, 'cross-curve'], [/\bharden/i, 'hardening'],
  [/\byield|\bAPY\b|\bAPR\b|\bearn(s|ed|ing)?\b|\bprofit|\binvest|\badvice\b/i, 'yield or advice talk'],
];

test('words the page never uses: zero-knowledge, private, privacy, proven, a rehearsal, hardening plans, yield or advice', () => {
  for (const [name, text] of Object.entries(COPY)) for (const [re, what] of BANNED) { const m = re.exec(text); assert.equal(m, null, `${name} says "${m?.[0]}" (${what})`); }
  assert.ok(Object.keys(COPY).length >= 8, 'the page, the data file and every script were read');
});

// generated from the files when this test was written; a new entry is a decision, made on purpose
const PUBLIC_HEX = new Set([
  '000000000000000000004a1df58240e4930aa917d8476f58b83f078ab87ed1b5',
  '000000000000001a8f86d612db457d7c0252a282',
  '00d53c9814f755005ece54bfd66aa4fc72d5205b0c07a45ec4c037d285ae73aa',
  '00d5bca5ddc08db4657e43161753c12ea6053dde4fe599cf41cc9f5e0d4fa292',
  '00fc90f59909a6caf12346755490d3fe45315a2f55feb028bacc5c1151393fe7',
  '10fceddd456c68528087c3bee90f775e72e91b4af293621cc9f8cca66b12195d',
  '179c2f49c6a24d036f7036af271f944bc3fe58d4c43c6b47b90ebd1d609ef438',
  '4ccff1752f3689260ff479dc5dc0b31dfd8cd2952892a3b746f615dfdd329682',
  '57b2632a0b312f584a4a00d7d404ef375afce8b2',
  '5803b0e505a26f55772128925c6f5993798c5cb9b1971edd5408715c77eb25fa',
  '892cfaba1d5634c27e151218ded11389bee71dc3d532e733f0bdf09b83228da4',
  '903a3a298ec6029681c769fc760f59f793541995f55cd6eba7269cc450be8fb8',
  '90a3666cd5084c87d5bb7f023b2892cee02cc762d92909b633828e7a1ba7c6e7',
  '915b3c597866513af42a954f9e91f8d2c939b5928c0e33a66d980521482c3664',
  '97a8239f9f32a3faae970305ed8a793e814d14e16d3ea9829c5490bfc6a1d175',
  '9f7774c7db11dbf262f2920493202820a027a28da7527f1d064b134507abc592',
  'a3dafdce30c0ecfa1a49309fa350b94b25a2deb1438874e6e874a4dda8e653df',
  'b1e7e497a20180d269fe8312b7c4a399aa6212415d0cdd2e2f41a5f0b50af44f',
  'b23b3f6ce0b87d5ab373c2ec05a320c75f9cd748cc72393b17126ac6b13a4cea',
  'b95ee204d05f63d23022bd0ea97074f7fcad2560358323a88293770540803de8',
  'bcd6e839f326f9c6bc9e308f3020384c082a3bdd6853eb85877ed8c91b078632',
  'bee8798789a88ad622117d9732f976b22cb4518ca2effcbbdc3a447648c0d850',
  'd421981ea953297c79c5fe11b4a960c492bea21e236567dadf21f1977abd6899',
  'e1d73f59bfb73b37983f70e61993b5572ed6bc804a96588b0a48eb43269460e1',
  'e20db2a3e5c119a6a4bc6b12ad8be7017eb9bde36fbecc64e5be99ccee55b513',
  'e96ff6a56bb0a0615011e62540bee9263abbc797c90aaa32bd3dbbab135dc1fd',
  'ec94eb663d7658deae341d67c03d2570a109a1d925f32fe6afb9ea6120ab97ef',
]);
const PUBLIC_STATEMENTS = new Set([
  'eeb16ec0a47517c571f1b3a47afe064c97d7db45e72ee9522dc2bf51a8d017eb',
  '78ac316c2eaca5d1212c791367dbd529ef7cffd2360c04ec8e75898feabca8e8',
  '6df13c9af39038221eec2895eb0d0307fa55cb763314edd2050b72fd639b2041',
]);
const PUBLIC_ADDRESSES = new Set([
  'bc1pfkxcx6m2kmhgtcpd8p6qlggs7zrfrwf30hty6uhj87d532hc85tq2vqhpf',
  'bc1p8xefn0ep6rdaycchywzfmdpckjlz9h0z3acvmktlx26mpwvn2gyqvf5dkc',
  'bc1pqswn9wmk8u93ywd92tpth0quk46w3avnmc92yqlyqug4gk96fvvq99ctwx',
  'bc1ptkdylwc908n27yquv9jvrlx6x59zpq8gtcs3xudty77m8vvpjvgsjuqvg3',
  'bc1qw6llxtrzlp0y5uthc7529lsns5erv5jn34e2vk',
]);

test('nothing of the production lock is on the page: every long hex string, Bitcoin address and storage id is one of the public demos\u2019', () => {
  const DECIMAL = new Set(dec.EXAMPLES.map((e) => e.input));
  for (const [name, raw] of Object.entries({ 'the page': OWN, 'demos.json': read('demos.json'), ...Object.fromEntries(JS_FILES.map((f) => [f, read(f)])) })) {
    const t = raw.replace(/\?cb=[0-9a-f]{8}/g, '');
    for (const m of t.matchAll(/(?<![0-9a-fA-F])[0-9a-fA-F]{40,}(?![0-9a-fA-F])/g)) {
      const h = m[0].toLowerCase();
      if (/^\d+$/.test(h)) assert.ok(DECIMAL.has(h), `${name}: a long number that is not a demo's public input: ${h.slice(0, 16)}\u2026`);
      else if (h.length === 40 || h.length === 64) assert.ok(PUBLIC_HEX.has(h), `${name}: a hex string not on the public list: ${h.slice(0, 16)}\u2026 (if it is a public demo fact, add it to this test)`);
      else assert.ok(h.length % 2 === 0 && h.length >= 200 && PUBLIC_STATEMENTS.has(sha256(Buffer.from(h, 'hex'))), `${name}: a long hex string that is not a demo statement: ${h.slice(0, 16)}\u2026`);
    }
    for (const m of t.matchAll(/\bbc1[0-9a-z]{20,90}\b/g)) assert.ok(PUBLIC_ADDRESSES.has(m[0]), `${name}: a Bitcoin address not on the public list: ${m[0]}`);
    assert.ok(!/\bQm[1-9A-HJ-NP-Za-km-z]{44}\b|\bbaf[a-z0-9]{30,}\b|ipfs|filebase/i.test(t), `${name} names a storage id or an IPFS gateway`);
  }
});

const ROUTE_HOSTS = ['https://tacit-evm-pool-rpc.onrender.com', 'https://tacit-evm-pool-forwarder.onrender.com', 'https://tacit-evm-pool-forwarder-2.onrender.com', 'wss://relay.primal.net', 'wss://nos.lol', 'wss://offchain.pub',
  'https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org', 'https://1rpc.io'];
test('content security policy: scripts, fonts, images and styles from the site only; the page may reach the route\u2019s hosts and the Ethereum nodes, and nothing else', () => {
  const csp = /http-equiv="Content-Security-Policy"\s+content="([^"]*)"/.exec(PAGE)?.[1];
  assert.ok(csp, 'the page has a policy');
  const dir = Object.fromEntries(csp.split(';').map((x) => x.trim()).filter(Boolean).map((x) => { const [k, ...v] = x.split(/\s+/); return [k, v]; }));
  assert.deepEqual(dir['default-src'], ["'self'"]); assert.deepEqual(dir['script-src'], ["'self'"]); assert.deepEqual(dir['object-src'], ["'none'"]);
  assert.deepEqual(dir['form-action'], ["'none'"]); assert.deepEqual(dir['base-uri'], ["'self'"]); assert.deepEqual(dir['img-src'], ["'self'", 'data:']); assert.deepEqual(dir['font-src'], ["'self'"]);
  assert.ok(!/unsafe-eval|\*/.test(csp));
  for (const h of dir['connect-src']) assert.ok(h === "'self'" || ROUTE_HOSTS.includes(h), `connect-src names ${h}`);
});

test('the page loads nothing from a third party and links out only to the paper, the Lean repository, the ceremony, the pool address and the site', () => {
  const OK = ['https://eprint.iacr.org/2026/2971', 'https://github.com/psivesely/praxis-lean', 'https://github.com/z0r0z/tacit/', 'https://tacit-p1-ceremony.onrender.com/', 'https://tacit-p2-wrap.onrender.com/', `https://etherscan.io/address/${POOL}`, 'https://tacit.finance/', ...ROUTE_HOSTS];
  for (const m of OWN.matchAll(/https?:\/\/[^\s"'<>)&;]+/g)) assert.ok(OK.some((p) => m[0].startsWith(p)), `an address the page does not expect: ${m[0]}`);
  const d = new JSDOM(OWN).window.document;
  for (const e of d.querySelectorAll('[src]')) assert.match(e.getAttribute('src'), /^\/(?!\/)/, `${e.tagName} src is the site's own`);
  for (const e of d.querySelectorAll('link[href]')) assert.ok(/^\/(?!\/)/.test(e.getAttribute('href')) || e.rel === 'canonical', `link ${e.getAttribute('href')}`);
  assert.equal(d.querySelectorAll('iframe, object, embed, form, input[type=password]').length, 0);
  assert.ok(!/@import|url\(\s*['"]?https?:/i.test(OWN), 'no stylesheet or font from elsewhere');
});

test('reads go the site\u2019s way: the one fetch is the data file; Ethereum through the wallet route, Bitcoin through the esplora route; no other way out', () => {
  const code = Object.fromEntries(JS_FILES.map((f) => [f, read(f)]));
  const fetches = [];
  for (const [f, s] of Object.entries(code)) for (const m of s.matchAll(/\bfetch\s*\(\s*([^,)]*)/g)) fetches.push(`${f}: ${m[1].trim()}`);
  assert.deepEqual(fetches, ["app.js: '/taxis/demos.json'"]);
  for (const [f, s] of Object.entries(code)) assert.ok(!/XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts|\.serviceWorker|\bpostMessage\b|localStorage|sessionStorage|indexedDB|document\.cookie/.test(s), `${f}: a way out or a store the page does not use`);
  const statics = [], dynamics = [];
  for (const [f, s] of Object.entries(code)) { for (const m of s.matchAll(/\bfrom\s+'([^']+)'/g)) statics.push([f, m[1]]); for (const m of s.matchAll(/\bimport\(\s*'([^']+)'\s*\)/g)) dynamics.push(m[1]); }
  for (const [f, spec] of statics) assert.match(spec, /^\/taxis\/[a-z-]+\.js\?cb=[0-9a-f]{8}$/, `${f} imports only the page's own modules`);
  assert.deepEqual(dynamics.map((x) => x.replace(/\?cb=[0-9a-f]{8}$/, '')).sort(), ['/esplora-route.js', '/json-rpc.js', '/private-route.js']);
  assert.match(code['tracker.js'], /jsonRpc\(urls, walletRpcFetch\(1\)\)/); assert.match(code['app.js'], /esploraGet\(path\)/);
  assert.deepEqual(trk.RPC_URLS, ['https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org', 'https://1rpc.io/eth']);
  assert.match(code['app.js'], /credentials: 'omit'/);
});

// ---- the strip under the hero --------------------------------------------------------------------------------------------------------------------------------

test('the strip under the hero: a live tile in the page and one tile per demo from the data file, each linking to its card; drawn again, not doubled', () => {
  const d = doc(), strip = d.getElementById('strip');
  assert.ok(strip && d.querySelector('.hero').contains(strip), 'the strip is in the hero');
  for (const id of ['st-live', 'st-eth', 'st-fill', 'st-of']) assert.ok(d.getElementById(id), `the live tile has #${id}`);
  assert.doesNotThrow(() => ui.renderStrip(null, DATA));
  ui.renderStrip(strip, DATA); ui.renderStrip(strip, DATA);
  const tiles = [...strip.querySelectorAll('a[data-demo]')];
  assert.equal(strip.children.length, 4, 'one live tile and one tile per demo');
  assert.deepEqual(tiles.map((a) => a.getAttribute('href')), ['#demo-eth-canary', '#demo-vending', '#demo-tripwire']);
  assert.deepEqual(tiles.map((a) => txt(a.querySelector('.m'))), ['Spent on Bitcoin \u00b7 block 980,811', 'Spent on Bitcoin \u00b7 block 980,826', 'Spent on Bitcoin \u00b7 block 980,841']);
  for (const [i, x] of DATA.demos.entries()) {
    assert.ok(x.short && x.short.length < 60, `${x.id} has a short line`);
    assert.ok(txt(tiles[i]).includes(x.route) && txt(tiles[i]).includes(x.short), `${x.id}: route and short line are on its tile`);
    assert.equal(tiles[i].querySelectorAll('.chip').length, 1);
  }
  ui.renderDemos(d.getElementById('demo-list'), DATA);
  for (const a of tiles) assert.ok(d.querySelector(a.getAttribute('href')), `${a.getAttribute('href')} is a card on the page`);
  const running = structuredClone(DATA); running.demos[2].status = 'running'; running.demos[2].statusText = 'Running now'; running.demos[2].steps = running.demos[2].steps.map((s) => ({ ...s, state: 'pending' }));
  ui.renderStrip(strip, running);
  assert.equal(strip.querySelectorAll('a[data-demo]').length, 3); assert.ok(strip.querySelector('a[data-demo="tripwire"] .chip.live'), 'a running demo has a live chip');
  assert.equal(strip.querySelector('a[data-demo="tripwire"] .m'), null, 'a demo with no spend yet shows no block');
});

test('tracker: the live tile in the hero shows the same figure and bar as the tracker, and an unreadable chain clears both', async () => {
  const h = tracker(poolRead('61.3565', '61.3570'));
  assert.equal(txt(h.$('st-eth')), '\u2013'); assert.equal(txt(h.$('st-of')), '75');
  await h.t.refresh();
  assert.equal(txt(h.$('st-eth')), '61.3565'); assert.equal(h.$('st-fill').style.width, '81.8%'); assert.equal(h.$('st-fill').style.width, h.$('tk-fill').style.width);
  const down = tracker(async () => { throw new Error('down'); });
  await down.t.refresh();
  assert.equal(txt(down.$('st-eth')), '\u2013'); assert.match(down.$('st-fill').style.width, /^0(px)?$/);
});
