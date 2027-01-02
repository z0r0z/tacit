// The /taxis/ page on its own HTML and its real data file (dapp/taxis/demos.json), with no network:
//   the page's order, its credit and a short head; the demo rows (three finished locks and the first run inside the 75 ETH one, and the claimant-bound output; three nodes each, a link to each proof) and the pool line of the 75 ETH lock (its balance
//   read from Ethereum, hidden until read, the last figure kept when a read fails); the tech and the lab in one closed section that opens when something points into it;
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
const trk = await import('../dapp/taxis/tracker.js');
const lf = await import('../dapp/taxis/life.js');
const dec = await import('../dapp/taxis/decode.js');
const tx = await import('../dapp/taxis/txbtc.js');

const read = (p) => readFileSync(new URL(`../dapp/taxis/${p}`, import.meta.url), 'utf8');
const PAGE = read('index.html');
const DATA = JSON.parse(read('demos.json'));
const NOW = 1_800_000_000_000;
const dom = () => new JSDOM(PAGE);
const doc = () => dom().window.document;
const sha256 = (x) => createHash('sha256').update(x).digest('hex');
const demo = (id) => DATA.demos.find((d) => d.id === id);
// the step-through's runs with the tripwire not finished: a run still pending says so and shows no timings
const PENDING_RUNS = structuredClone(DATA.life.runs);
PENDING_RUNS[2] = { id: 'tripwire', label: 'Tripwire (spent coin opens it)', pending: true, stages: {}, total: 'Timings appear here when the run finishes.' };
const POOL = '0x000000000000001a8f86d612db457d7c0252a282';
const GIST = 'https://gist.github.com/z0r0z/4d9c615db3ae77c13b03dfc939e6df76';
// the 75 ETH lock's two Bitcoin transactions, both public now: the funding of the lock output and the spend that opened it
const FUNDING = '4ccff1752f3689260ff479dc5dc0b31dfd8cd2952892a3b746f615dfdd329682', SWEEP = 'e20db2a3e5c119a6a4bc6b12ad8be7017eb9bde36fbecc64e5be99ccee55b513';
// the claimant-bound output's two Bitcoin transactions: its funding and the spend with both keys
const BOUND_FUNDING = '6a540eca197dac790b8429453c209a54db8c20b5b4301d34ba447ba8819a913d', BOUND_SPEND = 'e10f2b490d5adfad27b056af8aaf2a32e8f850306706f6602c50617180a9fc28';
const BOUND_ADDRESS = 'bc1phrkwvwvz78t8ggr77uxlvkarl34dep70gggrmtqpfevdj9594kls6efkq8';
const txt = (e) => e.textContent.replace(/\s+/g, ' ').trim();

// the page's own copy: the page without the chrome the build stamps in (header, menu, footer, preload list)
const OWN = PAGE.replace(/<!-- chrome:(\w+):begin[\s\S]*?<!-- chrome:\1:end -->/g, '').replace(/<!-- preload:begin -->[\s\S]*?<!-- preload:end -->/g, '');
const JS_FILES = readdirSync(new URL('../dapp/taxis/', import.meta.url)).filter((f) => f.endsWith('.js'));

// ---- the page ------------------------------------------------------------------------------------------------------------------------------------------------

test('the page: its title, the order of its parts, the credit to the paper, and a head that stays short', () => {
  const d = doc();
  assert.equal(d.title, 'tacit taxis');
  assert.equal(d.querySelector('meta[property="og:title"]')?.content, 'tacit taxis');
  const ids = ['demos', 'build', 'deep', 'tech', 'lab'], parts = ids.map((id) => d.getElementById(id));
  ids.forEach((id, i) => assert.ok(parts[i], `#${id} is on the page`));
  for (let i = 1; i < parts.length; i++) assert.ok(parts[i - 1].compareDocumentPosition(parts[i]) & 4, `#${ids[i - 1]} comes before #${ids[i]}`);
  assert.ok(d.querySelector('.hero')?.compareDocumentPosition(parts[0]) & 4, 'the hero comes first');
  const deep = d.getElementById('deep');
  assert.ok(deep.contains(d.getElementById('tech')) && deep.contains(d.getElementById('lab')), 'the tech and the lab sit in the one section'); assert.equal(deep.open, false, 'which starts closed');
  assert.ok(deep.compareDocumentPosition(d.querySelector('.credits')) & 4, 'the credits come last');
  assert.match(txt(d.querySelector('h1')), /Bitcoin that opens on a proof/);
  const credit = txt(d.querySelector('.credits'));
  for (const w of ['Practical Witness Encryption for NP', 'Tse', 'Vanjani', 'Vesely', '2026/2971', 'Hair and Sahai']) assert.ok(credit.includes(w), `the credits name ${w}`);
  assert.ok([...d.querySelectorAll('.credits a')].some((a) => a.href === 'https://eprint.iacr.org/2026/2971'), 'the credit links the ePrint');
  const hero = d.querySelector('.hero');
  assert.ok(txt(hero).length < 420, `the head of the page stays short (${txt(hero).length} characters)`);
  assert.deepEqual([...hero.querySelectorAll('.flow li .lbl')].map((e) => txt(e)), ['A fact', 'A proof', 'The lock opens']);
  assert.deepEqual([...hero.querySelectorAll('.flow use')].map((u) => u.getAttribute('href')), ['#tk-eth', '#tk-btc', '#i-proof', '#tk-btc', '#i-unlock']);
  for (const id of new Set([...d.querySelectorAll('use')].map((u) => u.getAttribute('href').slice(1)))) assert.ok(d.getElementById(id), `#${id} is in the page's sprite`);
  assert.ok(!d.getElementById('tracker') && !d.getElementById('strip'), 'the tracker section and the strip are gone: the pool line is in the 75 ETH row');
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
    'a proof is a bearer instrument', 'Making a proof takes minutes on a 128-core machine', '2016-block epoch', 'compare the checkpoint named in the statement with your own node', 're-derived for BLS12-381', 'Each light-client update costs about 22 million cycles', 'Plain Taproot']) assert.ok(tech.includes(w), `the tech section says: ${w}`);
  assert.ok(lead.includes('Experimental software') && lead.includes('our own'), 'the demos intro names the status and whose coins these are');
  assert.ok(!d.getElementById('hood') && !/under the hood/i.test(OWN), 'the old section is gone and nothing points at it');
  for (const w of ['does not show', 'smaller claim', 'no outside review', 'no independent review', 'not safe for real value', 'Not private', 'Not post-quantum', 'No security level', 'we cannot show', 'Read this before', 'are theirs', 'are ours', 'mistakes in', 'separate from it', 'on purpose', 'carrier around', 'opened itself', '11 to 22 minutes', 'hide nothing', 'handoff', 'buried under 2', '981,792', 'eth canary']) {
    assert.ok(!OWN.toLowerCase().includes(w.toLowerCase()) && !read('demos.json').toLowerCase().includes(w.toLowerCase()), `the page does not say: ${w}`);
  }
  assert.equal((OWN.match(/\bprivate\b/gi) || []).length, 0);
  assert.ok(!/href="#(limits|hood)"|id="(limits|hood)"/.test(OWN), 'no link or anchor points at a removed section');
});

// ---- the pool line -------------------------------------------------------------------------------------------------------------------------------------------

const wei = trk.ethToWei;
const poolRead = (latest) => async () => ({ latest: typeof latest === 'bigint' ? latest : wei(latest), finalized: null, block: 26_666_590, time: 1_766_000_000, finalBlock: null, at: NOW });
// the 75 ETH row drawn into the page, its pool line wired to a stand-in reader, a clock and a timer the test holds
function pool(read, { hidden = false, now = () => NOW } = {}) {
  const d = doc(), timers = [], h = ui.demoCard(d, demo('eth-75'), DATA.links);
  d.getElementById('demo-list').replaceChildren(h.card);
  const p = ui.mountPool({ box: h.pool, read, every: 45, now, hidden: () => hidden, setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: () => {} });
  return { d, p, timers, box: h.pool, fig: h.pool.querySelector('b') };
}

test('pool line: hidden until the first read, then the balance cut to four places, with the way in to Starfish', async () => {
  const h = pool(poolRead('77.25139999'));
  assert.equal(h.box.hidden, true); assert.equal(txt(h.fig), '\u2013');
  await h.p.refresh();
  assert.equal(h.box.hidden, false); assert.equal(txt(h.fig), '77.2513', 'cut, never rounded up');
  assert.equal(txt(h.box), 'Starfish pool now 77.2513 ETH See Starfish \u2192');
  const a = h.box.querySelector('a'); assert.equal(a.getAttribute('href'), '/starfish/'); assert.equal(a.hasAttribute('target'), false, 'a link into the site opens in the page');
  assert.equal(h.box.hasAttribute('aria-live'), false, 'a figure that moves is not read out each time it does');
});

test('pool line: the same reading again writes nothing to the page; a new figure is written', async () => {
  let latest = '77.2513';
  const h = pool(async () => poolRead(latest)());
  await h.p.refresh();
  const records = [], seen = new h.d.defaultView.MutationObserver((r) => records.push(...r));
  seen.observe(h.box, { childList: true, characterData: true, subtree: true, attributes: true });
  await h.p.refresh(); await new Promise((r) => setTimeout(r, 5));
  assert.equal(records.length, 0, 'nothing changed, nothing was written');
  latest = '78.0000'; await h.p.refresh(); await new Promise((r) => setTimeout(r, 5));
  assert.ok(records.length > 0, 'the observer does see a write when there is one'); assert.equal(txt(h.fig), '78.0000');
});

test('pool line: a read that fails before any figure shows nothing; after a good read it keeps the figure, marks it as the last one, and clears the mark when a read works again', async () => {
  const bad = pool(async () => { throw new Error('down'); });
  await bad.p.refresh();
  assert.equal(bad.box.hidden, true, 'no figure, no line'); assert.equal(bad.box.hasAttribute('data-stale'), false);
  let ok = true;
  const flaky = pool(async () => { if (!ok) throw new Error('down'); return poolRead('77.2513')(); });
  await flaky.p.refresh(); ok = false; await flaky.p.refresh();
  assert.equal(flaky.box.hidden, false); assert.equal(txt(flaky.fig), '77.2513');
  assert.equal(flaky.box.getAttribute('data-stale'), 'true'); assert.equal(flaky.box.getAttribute('title'), 'The last read failed; this is the previous figure.');
  ok = true; await flaky.p.refresh();
  assert.equal(flaky.box.hasAttribute('data-stale'), false); assert.equal(flaky.box.hasAttribute('title'), false);
});

test('pool line: it refreshes about every 45 s, not while the tab is hidden, never two reads at once, and when the tab returns after a long while', async () => {
  let reads = 0;
  const read = async () => { reads++; return poolRead('77')(); };
  const h = pool(read);
  await h.p.start();
  assert.equal(reads, 1); assert.equal(h.timers.at(-1).ms, 45_000);
  await h.timers.at(-1).fn(); assert.equal(reads, 2); assert.equal(h.timers.length, 2, 'the next read is scheduled');
  const hid = pool(read, { hidden: true });
  await hid.p.start(); const before = reads;
  await hid.timers.at(-1).fn(); assert.equal(reads, before, 'a hidden tab does not read'); assert.equal(hid.timers.length, 2, 'it still keeps its schedule');
  const p = pool(read); const a = p.p.refresh(), b = p.p.refresh(); await Promise.all([a, b]);
  assert.equal(reads, before + 1, 'a second refresh while one is out does nothing');
  let clock = NOW; const v = pool(read, { now: () => clock }); await v.p.refresh(); const r0 = reads;
  Object.defineProperty(v.d, 'hidden', { get: () => false, configurable: true });
  clock += 10_000; v.d.dispatchEvent(new v.d.defaultView.Event('visibilitychange')); await new Promise((r) => setTimeout(r, 5)); assert.equal(reads, r0, 'a short while: no read');
  clock += 40_000; v.d.dispatchEvent(new v.d.defaultView.Event('visibilitychange')); await new Promise((r) => setTimeout(r, 5)); assert.equal(reads, r0 + 1, 'a long while: a read on return');
  h.p.stop();
});

test('pool arithmetic: exact wei, cut for the balance and rounded up for what is to go', () => {
  assert.equal(trk.ethToWei('75'), 75n * 10n ** 18n); assert.equal(trk.ethToWei('74.5'), 745n * 10n ** 17n);
  for (const bad of ['', '75.', '.5', '-1', '1e3', '0x10', '75 ETH', null, undefined, '1.1234567890123456789']) assert.equal(trk.ethToWei(bad), null, String(bad));
  assert.equal(trk.fmtEth(wei('74.99999999')), '74.9999'); assert.equal(trk.fmtEth(wei('74.99999999'), 4, 'ceil'), '75.0000');
  assert.equal(trk.fmtEth(wei('1234.5')), '1,234.5000'); assert.equal(trk.fmtEth(0n), '0.0000');
  assert.equal(trk.hexWei('0xde0b6b3a7640000'), 10n ** 18n); for (const bad of ['0x', 'zz', 5, null, '0x' + '1'.repeat(65)]) assert.equal(trk.hexWei(bad), null);
});

test('pool read: asks the latest and the finalized balance and block, falls back call by call, and throws only when no balance came', async () => {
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

// ---- the demo rows ------------------------------------------------------------------------------------------------------------------------------------------------------

const cardsOf = (data = DATA) => { const d = doc(); const handles = ui.renderDemos(d.getElementById('demo-list'), data); return { d, handles, cards: [...d.querySelectorAll('#demo-list > article')] }; };
const hrefs = (e) => [...e.querySelectorAll('a')].map((a) => a.getAttribute('href'));

test('demo rows: four, in order, from the data file, with the first run as a line inside the first; each has its route, a plain sentence, three nodes and a status with its day, and says little before "All steps"', () => {
  const { cards, handles } = cardsOf();
  assert.deepEqual(cards.map((c) => c.id), ['demo-eth-75', 'demo-vending', 'demo-tripwire', 'demo-claimant-bound']);
  assert.deepEqual(cards.map((c) => c.dataset.status), ['done', 'done', 'done', 'done']);
  assert.deepEqual(cards.map((c) => txt(c.querySelector('h3'))), ['The 75 ETH lock', 'Vending lock', 'Tripwire lock', 'Claimant-bound output']);
  assert.deepEqual(cards.map((c) => txt(c.querySelector('.chip'))), ['Done \u00b7 20 Dec', 'Done \u00b7 19 Dec', 'Done \u00b7 19 Dec', 'Open research \u00b7 21 Dec']);
  assert.deepEqual(cards.map((c) => txt(c.querySelector('.plain'))), DATA.demos.filter((d) => !d.fold).map((d) => d.plain));
  assert.deepEqual(cards.map((c) => txt(c.querySelector('.route'))), ['Ethereum to Bitcoin', 'Bitcoin to Bitcoin', 'Bitcoin to Bitcoin', 'Bitcoin']);
  for (const c of cards) assert.equal(c.querySelectorAll('.rail > li').length, 3, c.id);
  assert.deepEqual(cards.map((c) => [...c.querySelectorAll('.route use')].map((u) => u.getAttribute('href'))), [['#tk-eth', '#tk-btc'], ['#tk-btc'], ['#tk-btc'], ['#tk-btc']]);
  assert.deepEqual(cards.map((c) => [...c.querySelectorAll('.rail > li')].map((li) => li.querySelector('.ic use').getAttribute('href'))),
    [['#tk-btc', '#tk-eth', '#tk-btc'], ['#tk-btc', '#tk-btc', '#tk-btc'], ['#tk-btc', '#tk-btc', '#tk-btc'], ['#tk-btc', '#tk-btc', '#tk-btc']], 'each node wears the logo of the chain it happened on');
  assert.deepEqual(cards.map((c) => [...c.querySelectorAll('.rail > li .badge use')].map((u) => u.getAttribute('href'))), cards.map(() => ['#i-lock', '#i-unlock']), 'the coin that is locked and the coin that moves');
  assert.deepEqual(Object.keys(handles), ['eth-75', 'vending', 'tripwire', 'claimant-bound']);
  assert.ok(handles['eth-75'].pool && !handles.vending.pool && !handles.tripwire.pool && !handles['claimant-bound'].pool, 'only the 75 ETH lock has a pool line');
  for (const c of cards) { const clone = c.cloneNode(true); clone.querySelector('details').remove(); assert.ok(txt(clone).length < (c.querySelector('p.first') ? 560 : 320), `${c.id}: a row says little before "All steps" (${txt(clone).length} characters)`); assert.ok(c.querySelector('details').open === false); }
});

test('demo rows: each node links its proof, the Bitcoin transaction or the Ethereum block, and every link out opens safely', () => {
  const { cards } = cardsOf();
  const proofs = (c) => [...c.querySelectorAll('.rail .pf a')].map((a) => a.getAttribute('href'));
  const tx = (id) => `https://mempool.space/tx/${id}`;
  assert.deepEqual(proofs(cards[0]), [tx(FUNDING), 'https://etherscan.io/block/26671834', tx(SWEEP)]);
  assert.deepEqual([...cards[0].querySelectorAll('p.first a')].map((a) => a.getAttribute('href')), [tx('b1e7e497a20180d269fe8312b7c4a399aa6212415d0cdd2e2f41a5f0b50af44f'), 'https://etherscan.io/block/26664910', tx('b23b3f6ce0b87d5ab373c2ec05a320c75f9cd748cc72393b17126ac6b13a4cea')]);
  assert.deepEqual(proofs(cards[1]), [tx('915b3c597866513af42a954f9e91f8d2c939b5928c0e33a66d980521482c3664'), tx('d421981ea953297c79c5fe11b4a960c492bea21e236567dadf21f1977abd6899'), tx('97a8239f9f32a3faae970305ed8a793e814d14e16d3ea9829c5490bfc6a1d175')]);
  assert.deepEqual(proofs(cards[2]), [tx('ec94eb663d7658deae341d67c03d2570a109a1d925f32fe6afb9ea6120ab97ef'), tx('892cfaba1d5634c27e151218ded11389bee71dc3d532e733f0bdf09b83228da4'), tx('90a3666cd5084c87d5bb7f023b2892cee02cc762d92909b633828e7a1ba7c6e7')]);
  assert.deepEqual(proofs(cards[3]), [tx(BOUND_FUNDING), tx(BOUND_SPEND)]);
  assert.deepEqual(cards.map((c) => [...c.querySelectorAll('.rail > li .fig')].map((e) => txt(e))),
    [['7,000 sats', '76.24 ETH', '6,850 sats'], ['1,000 sats', '600 sats', '850 sats'], ['1,000 sats', '738 sats', '850 sats'], ['1,000 sats', 'refused', '700 sats']]);
  for (const c of cards) for (const a of c.querySelectorAll('a[href^="https://"]')) { assert.equal(a.target, '_blank'); assert.match(a.rel, /noopener/); }
});

test('demo rows: "All steps" holds the sentence, the six steps with their blocks, days and links, the headline and the facts', () => {
  const { cards } = cardsOf(), c = cards[0];
  const det = c.querySelector('details');
  assert.equal(txt(det.querySelector('summary')), 'All steps');
  assert.equal(c.querySelectorAll('ol.steps li.s.done').length, 6);
  assert.match(txt(c.querySelector('.sum')), /^On 19 December we locked 7,000 sats on Bitcoin to one statement: the Starfish pool holds at least 75 ETH/);
  const links = [...det.querySelectorAll('a')].map((a) => a.href);
  for (const [t, block] of [[FUNDING, 980811], [SWEEP, 980938]]) { assert.ok(links.includes(`https://mempool.space/tx/${t}`), `tx ${t.slice(0, 8)}`); assert.ok(links.includes(`https://mempool.space/block/${block}`), `block ${block}`); assert.ok(links.includes(`https://tacitscan.io/tx/${t}`), `tacitscan ${t.slice(0, 8)}`); }
  assert.ok(links.includes('https://etherscan.io/block/26671834'), 'the Ethereum block the balance was read at');
  assert.ok(links.includes(`https://etherscan.io/address/${POOL}`), 'the pool');
  assert.equal(txt(c.querySelector('.headline')), 'Balance read at Ethereum block 26,671,834; coins spent in Bitcoin block 980,938.');
  const refs = [...c.querySelectorAll('.refs')].map((r) => txt(r)).join(' | ');
  for (const t of ['19 Dec 15:06 UTC', '20 Dec 13:17 UTC', '20 Dec 14:27 UTC']) assert.ok(refs.includes(t), `a step shows ${t}`);
  const facts = txt(c.querySelector('dl.facts'));
  for (const w of ['76.24385364 ETH', '26,671,834', 'Lock output', 'Funding fee', 'Spend fee']) assert.ok(facts.includes(w), `the facts say ${w}`);
  assert.ok([...c.querySelectorAll('dl.facts a')].map((a) => a.href).includes('https://mempool.space/address/bc1pfkxcx6m2kmhgtcpd8p6qlggs7zrfrwf30hty6uhj87d532hc85tq2vqhpf'), 'the lock output links to its address');
  assert.ok(!c.querySelector('script, img, iframe'), 'text only');
});

test('demo rows: the first run is one line inside the 75 ETH card, with its id and a link to each proof; a demo whose parent is not on the page is a card of its own', () => {
  const { cards, d } = cardsOf();
  const line = cards[0].querySelector('p.first');
  assert.ok(line, 'the 75 ETH card has the line'); assert.equal(line.id, 'demo-eth-canary'); assert.equal(d.querySelectorAll('#demo-eth-canary').length, 1);
  assert.ok(cards[0].querySelector('details').compareDocumentPosition(line) & 2, 'it is shown before "All steps", not inside it');
  assert.match(txt(line), /^First run\. On a fresh Ethereum address that held 0 ETH, the statement .this address holds at least 0\.001 ETH. was fixed\. Then 0\.003453 ETH arrived, and a proof of that balance opened a 700-sat lock on Bitcoin\./);
  assert.deepEqual([...line.querySelectorAll('.pf a')].map(txt), ['Lock funded \u2197', 'Ethereum block \u2197', 'Spent \u2197']);
  for (const a of line.querySelectorAll('a')) { assert.equal(a.target, '_blank'); assert.match(a.rel, /noopener/); }
  assert.ok(!line.querySelector('script, img, iframe'), 'text only');
  const orphan = { ...DATA, demos: DATA.demos.filter((x) => x.id !== 'eth-75') };
  assert.deepEqual(cardsOf(orphan).cards.map((c) => c.id), ['demo-eth-canary', 'demo-vending', 'demo-tripwire', 'demo-claimant-bound'], 'without its parent it is drawn on its own');
  const self = { ...DATA, demos: DATA.demos.map((x) => (x.id === 'eth-canary' ? { ...x, fold: 'eth-canary' } : x)) };
  assert.equal(cardsOf(self).cards.length, 5, 'a demo cannot sit inside itself');
});

test('demo rows: the claimant-bound output is a card of its own: a proof on the first and last node and none in the middle, a tacitscan link on each of its two transactions, a row for the gist and a row for the quick start', () => {
  const { cards, d } = cardsOf(), c = cards[3];
  assert.equal(c.id, 'demo-claimant-bound');
  const tx = (id) => `https://mempool.space/tx/${id}`;
  assert.deepEqual([...c.querySelectorAll('.rail > li')].map((li) => [...li.querySelectorAll('.pf a')].map((a) => a.getAttribute('href'))), [[tx(BOUND_FUNDING)], [], [tx(BOUND_SPEND)]], 'the node where a key is refused has no transaction to link');
  assert.deepEqual([...c.querySelectorAll('.rail > li .lbl')].map((e) => txt(e)), ['Locked', 'One key alone', 'Both keys']);
  assert.equal(c.querySelectorAll('.rail > li.pending').length, 0);
  const det = c.querySelector('details'), links = [...det.querySelectorAll('a')].map((a) => a.getAttribute('href'));
  for (const [t, block] of [[BOUND_FUNDING, 981052], [BOUND_SPEND, 981053]]) { assert.ok(links.includes(tx(t)), `tx ${t.slice(0, 8)}`); assert.ok(links.includes(`https://mempool.space/block/${block}`), `block ${block}`); }
  assert.deepEqual(links.filter((h) => h.startsWith('https://tacitscan.io/')), [`https://tacitscan.io/tx/${BOUND_FUNDING}`, `https://tacitscan.io/tx/${BOUND_SPEND}`], 'each of the two transactions links to its tacitscan page');
  assert.equal(c.querySelectorAll('ol.steps li.s.done').length, 4);
  const refs = [...c.querySelectorAll('.refs')].map((r) => txt(r)).join(' | ');
  for (const t of ['21 Dec 11:15 UTC', '21 Dec 11:24 UTC']) assert.ok(refs.includes(t), `a step shows ${t}`);
  assert.equal(txt(c.querySelector('.headline')), 'Funded in Bitcoin block 981,052; spent in block 981,053.');
  const rows = Object.fromEntries([...c.querySelectorAll('dl.facts dt')].map((dt) => [txt(dt), dt.nextElementSibling]));
  assert.deepEqual(Object.keys(rows), ['Bound address', 'Made from', 'Fees', 'Verify', 'Build it']);
  assert.equal(rows['Bound address'].querySelector('a').getAttribute('href'), `https://mempool.space/address/${BOUND_ADDRESS}`);
  assert.equal(rows.Verify.querySelector('a').getAttribute('href'), `${GIST}#file-9-claimant-bound-md`);
  const build = rows['Build it'].querySelector('a');
  assert.equal(build.getAttribute('href'), '#qs-bound'); assert.equal(build.hasAttribute('target'), false, 'a link into the page opens in the page'); assert.equal(build.hasAttribute('rel'), false);
  assert.ok(d.getElementById('qs-bound'), 'the quick start path it points at is on the page');
  assert.ok(!c.querySelector('script, img, iframe'), 'text only');
  // the two rules of the renderer it uses: a step can say its transaction has no tacitscan page, and a row can point at a part of this page by an id of the right shape
  const t = ui.demoCard(d, { id: 'k', title: 'K', steps: [{ label: 'A', state: 'done', btc: { tx: 'ab'.repeat(32) } }, { label: 'B', state: 'done', btc: { tx: 'cd'.repeat(32) }, scan: false }], facts: [{ k: 'Page', v: 'ok', page: 'qs-bound' }, { k: 'Odd', v: 'bad', page: 'a b"<' }, { k: 'Off', v: 'off', page: '//evil.example/x' }] }, DATA.links).card;
  assert.deepEqual([...t.querySelectorAll('ol.steps > li')].map((li) => [...li.querySelectorAll('a')].map((a) => a.textContent).filter((x) => x === 'on tacitscan').length), [1, 0]);
  assert.deepEqual([...t.querySelectorAll('dl.facts dd')].map((dd) => dd.querySelector('a')?.getAttribute('href') ?? null), ['#qs-bound', null, null]);
});

test('demo rows: a node whose step has not happened is dimmed and links nothing, an active one is shown plainly; an unknown status is "planned"; a list with nothing says so', () => {
  const d = doc();
  const run = { id: 'x', route: 'Bitcoin to Bitcoin', title: 'A', chains: ['btc', 'btc'], status: 'running', date: '2026-12-21',
    flow: [{ chain: 'btc', label: 'Locked', fig: '1,000 sats', step: 0, badge: 'lock' }, { chain: 'btc', label: 'Paid', fig: '600 sats', step: 1 }, { chain: 'btc', label: 'Unlocked', fig: '850 sats', step: 2, badge: 'unlock' }],
    steps: [{ label: 'Funded', state: 'done', btc: { tx: 'ab'.repeat(32), block: 980_000 }, src: 'chain' }, { label: 'Paid', state: 'active', btc: { tx: 'cd'.repeat(32) } }, { label: 'Spent', state: 'pending', btc: { tx: 'ef'.repeat(32) } }] };
  const h = ui.demoCard(d, run, DATA.links);
  const lis = [...h.card.querySelectorAll('.rail > li')];
  assert.deepEqual(lis.map((li) => li.className), ['', 'active', 'pending']);
  assert.deepEqual(lis.map((li) => li.querySelectorAll('.pf a').length), [1, 1, 0], 'a step that has not happened links nothing, whatever the data holds');
  assert.equal(lis[2].querySelector('.lbl .sr').textContent, 'Not yet: '); assert.equal(lis[0].querySelector('.lbl .sr'), null);
  assert.equal(txt(h.card.querySelector('.chip')), 'running \u00b7 21 Dec'); assert.ok(h.card.querySelector('.chip.live'), 'a demo under way has the live mark');
  assert.equal(h.card.querySelectorAll('.route use').length, 1, 'two Bitcoin ends are one logo');
  assert.equal(h.card.querySelectorAll('ol.steps > li').length, 3); assert.deepEqual([...h.card.querySelectorAll('ol.steps > li')].map((li) => li.querySelectorAll('a').length), [3, 2, 0], 'the ledger links the block, the tx and its tacitscan page for a done step, the tx and its page for an active one, and nothing for the pending step');
  const bare = ui.demoCard(d, { id: 'y', route: '', title: 'B', status: 'weird' }, DATA.links);
  assert.equal(bare.card.dataset.status, 'planned'); assert.equal(bare.card.querySelector('.rail'), null); assert.equal(bare.pool, null); assert.ok(bare.card.querySelector('summary'));
  const empty = ui.renderDemos(d.getElementById('demo-list'), { demos: [] });
  assert.deepEqual(empty, {}); assert.match(txt(d.getElementById('demo-list')), /^No demos are listed yet\.$/);
  const noLinks = cardsOf({ ...DATA, links: undefined });
  assert.equal(noLinks.cards[1].querySelectorAll('a:not(.self)').length, 0, 'with no explorer templates nothing is linked, the ids stay as text');
  assert.match(txt(noLinks.cards[1]), /915b3c59/);
});

test('demo rows: what the data file says is text, never markup; a link is built only from an id of the right shape; the pool link only from a path on the site', () => {
  const d = doc();
  const evil = '<img src=x onerror=alert(1)>';
  const h = ui.demoCard(d, { id: 'z', route: evil, title: evil, plain: evil, summary: evil, status: 'done', statusText: evil, date: evil, headline: evil, shows: evil, chains: ['btc', evil],
    flow: [{ chain: evil, label: evil, fig: evil, step: 0, badge: evil }], live: { label: evil, href: 'https://evil.example/', cta: evil },
    steps: [{ label: evil, note: evil, state: 'done', btc: { tx: evil, block: evil }, eth: { address: evil, block: evil } }], facts: [{ k: evil, v: evil, btcTx: evil }] }, DATA.links);
  assert.equal(h.card.querySelector('img'), null); assert.equal(h.card.querySelectorAll('a:not(.self)').length, 0, 'no link from an id of the wrong shape, nor from a path off the site');
  assert.ok(txt(h.card).includes(evil));
  assert.equal(h.card.querySelectorAll('.badge').length, 0, 'an unknown badge is not drawn');
  assert.equal(ui.explorer(DATA.links, 'btcTx', '../../x'), null); assert.equal(ui.explorer(DATA.links, 'btcTx', 'ab'.repeat(32)), `https://mempool.space/tx/${'ab'.repeat(32)}`);
  assert.equal(ui.explorer({ btcTx: 'javascript:alert({id})' }, 'btcTx', 'ab'.repeat(32)), null);
  assert.equal(ui.explorer({ btcTx: 'http://x.org/{id}' }, 'btcTx', 'ab'.repeat(32)), null);
  assert.equal(ui.explorer({ btcTx: 'https://x.org/tx' }, 'btcTx', 'ab'.repeat(32)), null);
  assert.equal(ui.explorer(DATA.links, 'ethAddress', '0x12'), null); assert.equal(ui.explorer(DATA.links, 'ethBlock', '26664925'), 'https://etherscan.io/block/26664925');
  for (const href of ['//evil.example/x', '/a b', '/x?y=1', 'javascript:alert(1)', '']) assert.equal(ui.demoCard(d, { id: 'q', title: 'Q', live: { label: 'L', href } }, DATA.links).card.querySelectorAll('a:not(.self)').length, 0, `the pool link is not made from ${JSON.stringify(href)}`);
});

test('the tech and the lab open when the address or a link points into them, and stay closed otherwise', () => {
  const at = (hash) => { const d = doc(); const m = ui.mountDeep(d, { hash: () => hash }); return { d, m, open: () => d.getElementById('deep').open }; };
  assert.equal(at('').open(), false); assert.equal(at('#demos').open(), false, 'the demos are not inside it'); assert.equal(at('#nothing-by-this-name').open(), false);
  for (const h of ['#lab', '#tech', '#tab-life', '#t-compare', '#cmds']) assert.equal(at(h).open(), true, `${h} is inside it`);
  assert.equal(at('#deep').open(), false, 'the section itself is not inside itself'); assert.equal(at('#%E0%A4%A').open(), false, 'a malformed address does nothing');
  const x = at(''); x.d.querySelector('[data-tab-link="compare"]').click(); assert.equal(x.open(), true, 'the link under the demos opens it before the browser follows it');
  const y = at(''); assert.equal(y.m.open('#lab'), true); assert.equal(y.m.open('#demos'), false);
  assert.equal(ui.mountDeep({ getElementById: () => null, defaultView: null }), null, 'a page without the section is left alone');
});

// ---- addresses: every part of the page can be linked to ------------------------------------------------------------------------------------------------------

const AT = 'https://tacit.finance/taxis/';
const withUrl = (hash = '') => { const d = new JSDOM(PAGE, { url: AT + hash }).window.document; ui.renderDemos(d.getElementById('demo-list'), DATA); return d; };

test('every part of the page has an address: the sections, the cards, "All steps" and each row behind it; the titles link themselves', () => {
  const d = withUrl();
  const ids = [...d.querySelectorAll('[id]')].map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length, 'no address is used twice');
  assert.equal(d.querySelector('#dm-h a.self').getAttribute('href'), '#demos'); assert.equal(d.querySelector('#bd-h a.self').getAttribute('href'), '#build');
  assert.equal(txt(d.getElementById('dm-h')), 'Mainnet demos'); assert.equal(txt(d.getElementById('bd-h')), 'Build with Taxis');
  for (const x of DATA.demos.filter((y) => !y.fold)) {
    const card = d.getElementById(`demo-${x.id}`), h = card.querySelector('h3');
    assert.equal(h.querySelector('a.self').getAttribute('href'), `#demo-${x.id}`, `${x.id}: the title links its card`); assert.equal(txt(h), x.title);
    assert.equal(card.querySelector('summary').id, `demo-${x.id}-steps`, `${x.id}: "All steps" has an address`);
    const rows = [...card.querySelectorAll('dl.facts dt')];
    assert.deepEqual(rows.map((r) => txt(r)), x.facts.map((f) => f.k), `${x.id}: every row is there`);
    for (const r of rows) assert.ok(/^demo-[a-z0-9-]+$/.test(r.id) && r.id.startsWith(`demo-${x.id}-`), `${x.id}: ${r.id}`);
  }
  for (const id of ['demo-eth-75-verify', 'demo-eth-75-open-the-lock', 'demo-vending-verify', 'demo-tripwire-verify', 'demo-tripwire-open-the-lock', 'demo-claimant-bound-verify']) {
    const r = d.getElementById(id); assert.ok(r && r.localName === 'dt' && r.closest('details'), `${id} is a row behind "All steps"`);
    assert.ok(r.nextElementSibling.querySelector(`a[href^="${GIST}#file-"]`), `${id} links the gist`);
  }
  // two rows of one name do not share an address, a name with nothing to make an address from still gets one, and a demo whose own name could not be an address has no link to itself
  const q = ui.demoCard(d, { id: 'q', title: 'Q', facts: [{ k: 'Same', v: 'a' }, { k: 'Same', v: 'b' }, { k: '###', v: 'c' }] }, DATA.links).card;
  assert.deepEqual([...q.querySelectorAll('dt')].map((r) => r.id), ['demo-q-same', 'demo-q-same-2', 'demo-q-row']);
  const odd = ui.demoCard(d, { id: 'a b"<', title: 'Odd' }, DATA.links).card; assert.equal(odd.querySelectorAll('h3 a').length, 0); assert.equal(txt(odd.querySelector('h3')), 'Odd');
});

test('a link to a part of the page lands on it and shows it: a row opens "All steps", a tab opens the lab, and a reader who has moved is left alone', () => {
  const calls = [];
  const at = (hash, opts, shown = () => false) => {
    const d = withUrl(hash), win = d.defaultView; ui.mountTabs(d.getElementById('lab-tabs').parentElement);
    win.Element.prototype.scrollIntoView = function (o) { calls.push([this.id, o && o.block, o && o.behavior]); };
    win.Element.prototype.getClientRects = function () { return shown(this) ? [{}] : []; };
    return { d, hit: ui.landOn(d, opts) };
  };
  const steps = (d, id = 'eth-75') => d.getElementById(`demo-${id}`).querySelector('details').open;
  let r = at('#demo-eth-75-verify');
  assert.equal(r.hit.id, 'demo-eth-75-verify'); assert.equal(steps(r.d), true, 'the row is behind "All steps": it opens'); assert.equal(r.d.getElementById('deep').open, false);
  assert.deepEqual(calls.splice(0), [['demo-eth-75-verify', 'center', 'instant']]);
  r = at('#demo-eth-75'); assert.equal(r.hit.id, 'demo-eth-75'); assert.equal(steps(r.d), false, 'a card does not open its steps'); assert.deepEqual(calls.splice(0), [['demo-eth-75', 'start', 'instant']]);
  r = at('#demo-vending-steps'); assert.equal(steps(r.d, 'vending'), true); assert.deepEqual(calls.splice(0), [['demo-vending-steps', 'start', 'instant']]);
  r = at('#build'); assert.equal(r.hit.id, 'build'); assert.deepEqual(calls.splice(0), [['build', 'start', 'instant']]);
  r = at('#verify'); assert.equal(r.hit.id, 'lab'); assert.equal(r.d.getElementById('deep').open, true, 'a tab opens the lab');
  assert.equal(r.d.getElementById('t-verify').getAttribute('aria-selected'), 'true'); assert.equal(r.d.getElementById('tab-verify').hidden, false); assert.deepEqual(calls.splice(0), [['lab', 'start', 'instant']]);
  for (const h of ['', '#', '#nothing-by-this-name', '#%E0%A4%A']) { r = at(h); assert.equal(r.hit, null, JSON.stringify(h)); assert.deepEqual(calls.splice(0), []); }
  // a reader who has already scrolled is not pulled back
  r = at('#demo-eth-75-verify', { moved: () => true }); assert.equal(r.hit, null); assert.equal(steps(r.d), false); assert.deepEqual(calls.splice(0), []);
  // a link the browser has followed itself (its target was on screen) is not scrolled to again; one it could not reach (behind a fold) is, smoothly
  r = at('#demo-eth-75', { force: false }, (e) => e.id === 'demo-eth-75'); assert.equal(r.hit.id, 'demo-eth-75'); assert.deepEqual(calls.splice(0), [], 'the browser got there itself');
  r = at('#demo-eth-75-verify', { force: false }); assert.deepEqual(calls.splice(0), [['demo-eth-75-verify', 'center', 'smooth']]);
  r = at('#verify', { force: false }, () => true); assert.deepEqual(calls.splice(0), [['lab', 'start', 'smooth']], 'a tab has no address of its own: always');
});

test('the address changing on the page lands on its target too', async () => {
  const d = withUrl(), win = d.defaultView, calls = []; ui.mountTabs(d.getElementById('lab-tabs').parentElement);
  win.Element.prototype.scrollIntoView = function (o) { calls.push([this.id, o && o.behavior]); };
  const land = ui.mountLanding(d); assert.equal(land(), null, 'no address: nothing to land on');
  win.location.hash = '#demo-tripwire-open-the-lock';
  for (let i = 0; i < 100 && !calls.length; i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(calls, [['demo-tripwire-open-the-lock', 'smooth']]); assert.equal(d.getElementById('demo-tripwire').querySelector('details').open, true);
  assert.equal(ui.mountLanding({ defaultView: null })(), null, 'a page without a window is left alone');
});

test('the tabs put their name in the address, so the address always links to what is on screen', () => {
  const w = new JSDOM(PAGE, { url: AT }).window, d = w.document, root = d.getElementById('lab-tabs').parentElement, tabs = ui.mountTabs(root);
  d.getElementById('t-life').click(); assert.equal(w.location.hash, '#life');
  d.getElementById('t-life').focus(); root.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); assert.equal(w.location.hash, '#compare');
  tabs.select('verify'); assert.equal(w.location.hash, '#compare', 'a tab chosen by the page itself is not written');
  const e = new JSDOM(PAGE, { url: AT }).window; e.history.replaceState = () => { throw new Error('no'); };
  ui.mountTabs(e.document.getElementById('lab-tabs').parentElement); e.document.getElementById('t-compare').click();
  assert.equal(e.document.getElementById('t-compare').getAttribute('aria-selected'), 'true', 'a page that cannot change its address still switches');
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
  const l = life(PENDING_RUNS);
  l.root.querySelector('[data-run="2"]').click();
  assert.ok(l.body().includes(PENDING_RUNS[2].total)); assert.ok(!l.body().includes('This run:')); assert.equal(l.root.querySelectorAll('.scale i').length, 0);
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

test('commands: twelve, each copies a single line, says Copied, and says what to do when the browser refuses', async () => {
  const d = doc(), copied = [];
  ui.mountCommands({ root: d.getElementById('cmds'), writeText: async (t) => { copied.push(t); } });
  const items = [...d.querySelectorAll('#cmds > li')];
  assert.equal(items.length, ui.COMMANDS.length); assert.equal(items.length, 12);
  const b = items[1].querySelector('button.copy'); b.click(); await until(() => b.textContent === 'Copied');
  assert.equal(copied.length, 1); assert.ok(copied[0].startsWith('curl -s https://mempool.space/api/tx/')); assert.ok(!copied[0].includes('\n') && !copied[0].includes('\\'));
  const d2 = doc(); ui.mountCommands({ root: d2.getElementById('cmds'), writeText: async () => { throw new Error('denied'); } });
  const b2 = d2.querySelector('#cmds button.copy'); b2.click(); await until(() => b2.textContent === 'Select and copy');
  for (const c of ui.COMMANDS) assert.ok(c.title && c.cmd && c.out, 'each command says what it shows and what it returned');
  for (const c of ui.COMMANDS.filter((c) => c.cmd.includes('.vin['))) assert.ok(!c.cmd.includes('scriptpubkey_address') && !c.out.includes('bc1'), 'a spend command does not print an address');
});

test('sources: the links to the gist of the runs show once SOURCES_URL is an https address, and name a page of it only by a safe anchor', () => {
  assert.equal(ui.SOURCES_URL, GIST);
  const d = doc(), els = [...d.querySelectorAll('[data-sources]')];
  assert.ok(els.length >= 6 && els.every((e) => e.hidden), 'the page ships them hidden');
  assert.equal(ui.showSources(d, ''), false); assert.equal(ui.showSources(d, 'http://example.org/s'), false); assert.equal(ui.showSources(d, 'javascript:alert(1)'), false);
  assert.ok(els.every((e) => e.hidden));
  assert.equal(ui.showSources(d, 'https://example.org/sources'), true);
  assert.ok(els.every((e) => !e.hidden));
  const links = [...d.querySelectorAll('[data-sources-link]')];
  assert.ok(links.length >= 7);
  for (const a of links) { const at = a.getAttribute('data-sources-link'); assert.equal(a.getAttribute('href'), at ? `https://example.org/sources#${at}` : 'https://example.org/sources'); }
  assert.deepEqual([...new Set(links.map((a) => a.getAttribute('data-sources-link')).filter(Boolean))].sort(), ['file-3-verify-md', 'file-7-downloads-md', 'file-8-lock-tool-md']);
  // a name that is not a plain anchor does not reach the address
  const bad = d.createElement('a'); d.body.append(bad);
  for (const at of ['a b', '../x', 'x?y=1', 'A', 'x'.repeat(81), 'javascript:alert(1)']) { bad.setAttribute('data-sources-link', at); ui.showSources(d, 'https://example.org/sources'); assert.equal(bad.getAttribute('href'), 'https://example.org/sources', at); }
  // the default shows the gist itself
  const e = doc(); assert.equal(ui.showSources(e), true);
  assert.ok([...e.querySelectorAll('[data-sources-link]')].every((a) => a.getAttribute('href').startsWith(`${GIST}`)));
  // the demos intro carries the one link to everything: the gist itself, hidden until the rest show
  const f = doc(), intro = f.querySelector('#demos .lead [data-sources]');
  assert.ok(intro && intro.hidden, 'the demos intro ships its link hidden');
  assert.equal(ui.showSources(f), true);
  const one = intro.querySelector('a[data-sources-link]');
  assert.ok(!intro.hidden && one && one.getAttribute('href') === GIST && !one.getAttribute('data-sources-link') && /every file and check/i.test(one.textContent), 'one link, to the gist itself');
  assert.equal(f.querySelectorAll('#demos [data-sources-link]').length, 1, 'and only one in the demos section');
});

test('the cards link the gist: Verify on each run that has data there, Open the lock where its lock file is hosted, by a safe anchor', () => {
  assert.equal(ui.explorer(DATA.links, 'gist', 'file-3-verify-md'), `${GIST}#file-3-verify-md`);
  assert.equal(ui.explorer(DATA.links, 'gist', 'file-8-lock-tool-md'), `${GIST}#file-8-lock-tool-md`);
  for (const bad of ['../x', 'a b', 'x?y=1', '', 'A', 'x'.repeat(81), '#x']) assert.equal(ui.explorer(DATA.links, 'gist', bad), null, JSON.stringify(bad));
  const want = { 'eth-75': ['Verify', 'Open the lock'], vending: ['Verify'], tripwire: ['Verify', 'Open the lock'] };
  for (const [id, labels] of Object.entries(want)) {
    const c = ui.demoCard(doc(), demo(id), DATA.links).card;
    const dts = [...c.querySelectorAll('dl.facts dt')], dds = [...c.querySelectorAll('dl.facts dd')];
    const seen = dts.map((dt, i) => [txt(dt), dds[i].querySelector('a')?.href]).filter(([k]) => labels.includes(k));
    assert.deepEqual(seen.map(([k]) => k), labels, `${id}: facts`);
    for (const [k, href] of seen) { assert.equal(href, `${GIST}#${k === 'Verify' ? 'file-3-verify-md' : 'file-8-lock-tool-md'}`, `${id}: ${k}`); }
    for (const a of c.querySelectorAll('dl.facts a[href^="https://gist."]')) { assert.equal(a.target, '_blank'); assert.match(a.rel, /noopener/); }
  }
  // a fact that names an anchor of the wrong shape links nothing
  const evil = ui.demoCard(doc(), { id: 'x', title: 'X', facts: [{ k: 'Verify', v: 'v', gist: '../../x' }] }, DATA.links).card;
  assert.equal(evil.querySelectorAll('dl.facts a').length, 0);
});

test('build with Taxis: four steps, the gates that ran on mainnet each linking its demo, the entry point of a real gate, what a builder needs and what is next', () => {
  const d = doc(), b = d.getElementById('build'), deep = d.getElementById('deep');
  assert.ok(b, 'the section is on the page'); assert.equal(b.getAttribute('aria-labelledby'), 'bd-h'); assert.equal(txt(d.getElementById('bd-h')), 'Build with Taxis');
  assert.ok(d.getElementById('demos').compareDocumentPosition(b) & 4, 'it follows the demos'); assert.ok(b.compareDocumentPosition(deep) & 4, 'and comes before the tech');
  assert.equal(deep.contains(b), false, 'it is not folded away');
  assert.deepEqual([...d.querySelectorAll('.hero a[href="#build"]')].map((a) => txt(a)), ['Build your own'], 'the top points at it');
  const steps = b.querySelector('ol.four');
  assert.deepEqual([...steps.querySelectorAll('.lbl')].map(txt), ['Write a gate', 'Name a statement', 'Lock the sats', 'Open with a proof']);
  assert.deepEqual([...steps.querySelectorAll('use')].map((u) => u.getAttribute('href')), ['#i-code', '#tk-eth', '#tk-btc', '#tk-btc', '#i-lock', '#tk-btc', '#i-unlock']);
  // the gates that ran on mainnet: one row each, and between them a link to every demo card, by the id the data file gives it
  const [onMainnet, next] = b.querySelectorAll('ul.gates');
  assert.deepEqual([...onMainnet.querySelectorAll('.gn')].map(txt), ['Balance', 'Payment', 'Spent coin']);
  const linked = [...onMainnet.querySelectorAll('.pf a')].map((a) => a.getAttribute('href'));
  assert.deepEqual(linked, ['#demo-eth-75', '#demo-eth-canary', '#demo-vending', '#demo-tripwire']);
  // the claimant-bound output is not a gate: its card is reached from the quick start path that builds it, which points at it
  const fromBound = [...d.querySelectorAll('#qs-bound a')].map((a) => a.getAttribute('href')).filter((h) => h.startsWith('#demo-'));
  assert.deepEqual(fromBound, ['#demo-claimant-bound']);
  for (const x of DATA.demos) assert.ok(linked.includes(`#demo-${x.id}`) || fromBound.includes(`#demo-${x.id}`), `${x.id} is reachable from its gate or its quick start path`);
  for (const h of linked) assert.ok(DATA.demos.some((x) => `#demo-${x.id}` === h), `${h} names a demo in the data file`);
  assert.deepEqual([...next.querySelectorAll('.gn')].map(txt), ['Storage gate', 'txBTC', 'Tacit V2']);
  assert.deepEqual([...next.querySelectorAll('.pf')].map(txt), ['Next', 'In development', 'Deployment pending']);
  // the entry point shown is the whole `main` of a gate: read the input, run the checks, commit exactly the statement
  const code = b.querySelector('pre.gate-code').textContent;
  assert.equal(code.split('\n').length, 5); assert.match(code, /^pub fn main\(\) \{\n[\s\S]*\n\}$/);
  assert.match(code, /io::read_vec\(\)/); assert.match(code, /io::commit_slice\(&s\)/);
  // what a builder needs: five rows, each outside link opens in a new tab, and the sources row waits for SOURCES_URL
  const needs = b.querySelector('dl.needs');
  assert.deepEqual([...needs.querySelectorAll('dt')].filter((e) => !e.hidden).map(txt), ['Prover', 'Ethereum', 'Lock', 'Keys', 'Bitcoin']);
  assert.ok([...needs.querySelectorAll('[data-sources]')].length === 4 && [...needs.querySelectorAll('[data-sources]')].every((e) => e.hidden), 'the sources and lock tool rows wait for ui.showSources');
  assert.deepEqual([...needs.querySelectorAll('a[href^="https://"]')].map((a) => a.href), ['https://github.com/succinctlabs/sp1', 'https://github.com/a16z/helios/tree/0.12.1', 'https://eprint.iacr.org/2026/2971', 'https://github.com/psivesely/praxis-lean',
    'https://github.com/z0r0z/tacit/tree/main/ceremony-bls-phase2', 'https://github.com/bitcoin/bips/blob/master/bip-0341.mediawiki'], 'the places a builder is sent to, in order');
  for (const a of b.querySelectorAll('a[href^="https://"]')) { assert.equal(a.target, '_blank'); assert.match(a.rel, /noopener/); }
  // the ceremony link lands on the Ceremony card inside the tech, which opens for it; the decode link selects its lab tab
  assert.ok(needs.querySelector('a[href="#ceremony"]')); assert.ok(deep.contains(d.getElementById('ceremony')));
  assert.equal(ui.mountDeep(d, { hash: () => '' }).open('#ceremony'), true); assert.equal(deep.open, true);
  assert.equal(b.querySelector('a[data-tab-link="decode"]')?.getAttribute('href'), '#lab');
  const rest = b.cloneNode(true); rest.querySelector('#quickstart').remove();
  assert.ok(txt(rest).length < 1800, `the section outside the quick start stays short (${txt(rest).length} characters)`);
  assert.ok(txt(b.querySelector('#quickstart')).length < 10000, `the quick start stays within a page or two (${txt(b.querySelector('#quickstart')).length} characters)`);
});

// ---- the data file ---------------------------------------------------------------------------------------------------------------------------------------------

const HEX64 = /^[0-9a-f]{64}$/;
test('data file: the account the pool line reads, unique demos, valid steps and flows, and ids that have the shape of ids', () => {
  assert.equal(DATA.version, 1);
  for (const k of ['btcTx', 'btcTxScan', 'btcBlock', 'btcAddress', 'ethAddress', 'ethBlock']) assert.match(DATA.links[k], /^https:\/\/[^/]+\/.*\{id\}$/, k);
  const t = DATA.tracker;
  assert.deepEqual(Object.keys(t).sort(), ['address', 'chainId', 'refreshSeconds'], 'the rule of the 75 ETH lock is in its demo; this entry only says which account the pool line reads');
  assert.equal(t.chainId, 1); assert.equal(t.address, POOL); assert.ok(t.refreshSeconds >= 30 && t.refreshSeconds <= 60, 'refreshes about every 30 to 60 s');
  assert.deepEqual(DATA.demos.map((d) => d.id), ['eth-75', 'eth-canary', 'vending', 'tripwire', 'claimant-bound']);
  assert.equal(new Set(DATA.demos.map((d) => d.id)).size, DATA.demos.length);
  for (const d of DATA.demos) {
    assert.ok(['done', 'running', 'planned'].includes(d.status), d.id); assert.ok(d.title && d.route && d.summary && d.plain, d.id);
    assert.ok(d.plain.length <= 80 && /\.$/.test(d.plain), `${d.id}: one short sentence (${d.plain.length} characters)`);
    assert.match(d.date, /^\d{4}-\d{2}-\d{2}$/); assert.ok(Array.isArray(d.chains) && d.chains.length >= 1 && d.chains.length <= 2 && d.chains.every((c) => c === 'btc' || c === 'eth'), `${d.id}: its chains, one or two`);
    assert.equal(d.flow.length, 3, `${d.id}: three nodes`); assert.deepEqual(d.flow.map((n) => n.badge || null), ['lock', null, 'unlock'], `${d.id}: the locked coin and the coin that moves`);
    for (const [i, n] of d.flow.entries()) {
      assert.ok(n.label && n.fig && ['btc', 'eth'].includes(n.chain), `${d.id} node ${i}`);
      const s = d.steps[n.step]; assert.ok(s, `${d.id} node ${i} points at one of its steps`);
      // a node read from the chain carries the proof its link needs; one read from our run log (the keys tried alone) is marked so and has none
      if (d.status === 'done' && s.src !== 'log') assert.ok(n.chain === 'eth' ? s.eth?.block : s.btc?.tx, `${d.id} node ${i}: its step carries the proof its link needs`);
      if (s.src === 'log') assert.ok(!s.btc && !s.eth, `${d.id} node ${i}: a step from the log links no chain`);
    }
    for (const s of d.steps) {
      assert.ok(['done', 'active', 'pending'].includes(s.state), `${d.id} ${s.label}`); assert.ok(!s.src || ['chain', 'log'].includes(s.src));
      if (s.btc?.tx) assert.match(s.btc.tx, HEX64); if (s.btc?.block) assert.ok(Number.isInteger(s.btc.block) && s.btc.block > 900_000, 'a Bitcoin block');
      if (s.eth?.block) assert.ok(Number.isInteger(s.eth.block)); if (s.at) assert.ok(!Number.isNaN(Date.parse(s.at)), `${d.id} ${s.label}: a date`);
      if (s.state === 'pending') assert.ok(!s.btc && !s.eth && !s.at, `${d.id} ${s.label}: a pending step carries no result`);
    }
    if (d.status === 'done') assert.ok(d.steps.every((s) => s.state === 'done'), `${d.id}: a finished demo has finished steps`);
  }
  assert.deepEqual(DATA.demos.filter((d) => d.live).map((d) => [d.id, d.live]), [['eth-75', { label: 'Starfish pool now', href: '/starfish/', cta: 'See Starfish' }]], 'one demo has a pool line, and it points at Starfish');
});

test('data file: the 75 ETH lock carries the txids, blocks and times read from the chain, and its run is the fourth of the step-through', () => {
  const r = demo('eth-75');
  assert.equal(r.status, 'done'); assert.equal(r.date, '2026-12-20');
  assert.deepEqual(r.steps.map((s) => s.label), ['Lock written', 'Bitcoin output funded', 'Ethereum condition met', 'Proof made', 'Lock opened', 'Spent on Bitcoin']);
  assert.ok(r.steps.every((s) => s.state === 'done'), 'a finished lock has finished steps');
  assert.deepEqual(r.steps.filter((s) => s.btc?.tx).map((s) => [s.btc.block, s.btc.tx, s.at]), [[980811, FUNDING, '2026-12-19T15:06:45Z'], [980938, SWEEP, '2026-12-20T14:27:38Z']]);
  const eth = r.steps.find((s) => s.eth);
  assert.equal(eth.eth.block, 26671834); assert.equal(eth.eth.address, POOL); assert.equal(eth.at, '2026-12-20T13:17:11Z');
  assert.deepEqual(r.flow.map((n) => [n.chain, n.label, n.fig, n.step]), [['btc', 'Locked', '7,000 sats', 1], ['eth', 'Pool reached 75 ETH', '76.24 ETH', 2], ['btc', 'Unlocked', '6,850 sats', 5]]);
  // this lock's run is told by what it did, not by how long it took: no step carries a duration, and no text does
  assert.equal(r.headline, 'Balance read at Ethereum block 26,671,834; coins spent in Bitcoin block 980,938.');
  assert.deepEqual(DATA.life.runs.map((x) => x.id), ['canary', 'vending', 'tripwire', 'eth75']);
  assert.equal(DATA.life.runs[3].total, 'Spent in Bitcoin block 980,938');
  assert.ok(r.steps.every((s) => !('dur' in s)) && Object.values(DATA.life.runs[3].stages).every((x) => !('sec' in x)), 'no durations for the 75 ETH lock');
  assert.ok(!/\bmin(ute)?s?\b|\bhours?\b|\d(\.\d+)? s\b/i.test(JSON.stringify([r, DATA.life.runs[3]])), 'no timings in its words either');
  for (const f of r.facts) assert.ok(f.k && f.v, 'every fact has a name and a value');
});

test('data file: the first run names its parent, and its steps are in the order they happened', () => {
  const f = demo('eth-canary');
  assert.equal(f.fold, 'eth-75'); assert.ok(DATA.demos.some((d) => d.id === f.fold), 'its parent is a demo in the file');
  assert.deepEqual(DATA.demos.filter((d) => d.fold).map((d) => d.id), ['eth-canary'], 'only the first run sits inside another card');
  assert.deepEqual(f.steps.map((s) => s.label), ['Lock written', 'Ethereum condition met', 'Bitcoin output funded', 'Proof made', 'Lock opened', 'Spent on Bitcoin']);
  const when = f.steps.map((s) => s.at).filter(Boolean).map((t) => Date.parse(t));
  assert.deepEqual(when, [...when].sort((a, b) => a - b), 'the dated steps run forward in time');
  assert.match(f.summary, /held 0 ETH/); assert.match(f.summary, /0\.003453 ETH arrived/);
  assert.deepEqual(f.flow.map((n) => f.steps[n.step].label), ['Bitcoin output funded', 'Ethereum condition met', 'Spent on Bitcoin'], 'each node points at the step it names');
});

test('data file: the finished demos carry the txids and blocks read from the chain', () => {
  const at = (id) => demo(id).steps.filter((s) => s.btc?.tx).map((s) => [s.btc.block, s.btc.tx]);
  assert.deepEqual(at('eth-75'), [[980811, FUNDING], [980938, SWEEP]]);
  assert.deepEqual(at('eth-canary'), [[980808, 'b1e7e497a20180d269fe8312b7c4a399aa6212415d0cdd2e2f41a5f0b50af44f'], [980811, 'b23b3f6ce0b87d5ab373c2ec05a320c75f9cd748cc72393b17126ac6b13a4cea']]);
  assert.deepEqual(at('vending'), [[980821, '915b3c597866513af42a954f9e91f8d2c939b5928c0e33a66d980521482c3664'], [980823, 'd421981ea953297c79c5fe11b4a960c492bea21e236567dadf21f1977abd6899'], [980826, '97a8239f9f32a3faae970305ed8a793e814d14e16d3ea9829c5490bfc6a1d175']]);
  assert.deepEqual(at('tripwire'), [[980834, 'ec94eb663d7658deae341d67c03d2570a109a1d925f32fe6afb9ea6120ab97ef'], [980835, '892cfaba1d5634c27e151218ded11389bee71dc3d532e733f0bdf09b83228da4'], [980841, '90a3666cd5084c87d5bb7f023b2892cee02cc762d92909b633828e7a1ba7c6e7']]);
});

test('data file: the runs of the step-through have only the six steps, measured in seconds, and a run not finished says so', () => {
  const ids = new Set(lf.STAGES.map((s) => s.id));
  for (const r of DATA.life.runs) {
    for (const [k, s] of Object.entries(r.stages)) { assert.ok(ids.has(k), `${r.id}: ${k}`); if (s.sec != null) assert.ok(s.sec > 0 && ['log', 'chain'].includes(s.src), `${r.id} ${k}`); }
    if (r.pending) assert.ok(Object.values(r.stages).every((s) => s.sec == null)); else assert.ok(r.total, `${r.id} has a total`);
  }
  assert.deepEqual(DATA.life.runs.map((r) => r.pending === true), [false, false, false, false]);
  assert.deepEqual(PENDING_RUNS.map((r) => r.pending === true), [false, false, true, false], 'a run not finished is marked so');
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
  assert.deepEqual(Object.keys(COPY), ['the page', 'demos.json', ...JS_FILES], 'the page, the data file and every script were read');
  assert.deepEqual([...JS_FILES].sort(), ['app.js', 'decode.js', 'life.js', 'tracker.js', 'txbtc.js', 'ui.js'], 'a new script is a decision, made on purpose');
});

// generated from the files when this test was written; a new entry is a decision, made on purpose
const PUBLIC_HEX = new Set([
  '000000000000000000004a1df58240e4930aa917d8476f58b83f078ab87ed1b5',
  '000000000000001a8f86d612db457d7c0252a282',
  '00d53c9814f755005ece54bfd66aa4fc72d5205b0c07a45ec4c037d285ae73aa',
  '0e9730237d1daba6b6c068774c3bc855510bb86eb79d20003b312b9bcb95fe78',
  '00d5bca5ddc08db4657e43161753c12ea6053dde4fe599cf41cc9f5e0d4fa292',
  '00fc90f59909a6caf12346755490d3fe45315a2f55feb028bacc5c1151393fe7',
  '10fceddd456c68528087c3bee90f775e72e91b4af293621cc9f8cca66b12195d',
  '179c2f49c6a24d036f7036af271f944bc3fe58d4c43c6b47b90ebd1d609ef438',
  '4ccff1752f3689260ff479dc5dc0b31dfd8cd2952892a3b746f615dfdd329682',
  '57b2632a0b312f584a4a00d7d404ef375afce8b2',
  '5803b0e505a26f55772128925c6f5993798c5cb9b1971edd5408715c77eb25fa',
  '6a540eca197dac790b8429453c209a54db8c20b5b4301d34ba447ba8819a913d',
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
  'e10f2b490d5adfad27b056af8aaf2a32e8f850306706f6602c50617180a9fc28',
  'e1d73f59bfb73b37983f70e61993b5572ed6bc804a96588b0a48eb43269460e1',
  'e20db2a3e5c119a6a4bc6b12ad8be7017eb9bde36fbecc64e5be99ccee55b513',
  'e96ff6a56bb0a0615011e62540bee9263abbc797c90aaa32bd3dbbab135dc1fd',
  'ec94eb663d7658deae341d67c03d2570a109a1d925f32fe6afb9ea6120ab97ef',
  // txBTC's locks: their NFT contract, their mints, and the event topics txbtc.js filters by
  'e09d4a69928b3cf70dc8809a062215b1864e90a4',
  '208b460bc2dccaaaa69d7f3510ce136069a5debe1e413445168e3eda43c1af60',
  '87c71d0c0fe4b62743b2da867dae9defc176dbcb3139116d6a52b6b9c1f4b4fc',
  '2022440f50631d636ef51e9ece9d4188f8acca12f949b0a5f038d1a40450bd65',
  'c54e58b354929a6a4a12e153f2a98c4c92566087d94655f6ad67b9fdfdf500ff',
  'ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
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
  'bc1phrkwvwvz78t8ggr77uxlvkarl34dep70gggrmtqpfevdj9594kls6efkq8',
  'bc1qw6llxtrzlp0y5uthc7529lsns5erv5jn34e2vk',
]);

// the ceremony's two chain manifests and its circuit file: the only storage ids the page may name
const PUBLIC_CIDS = new Set(['QmVMR7RmpFSaKvWijTLQAvwFzNgkSRam28ztHmzW2cisu2', 'QmWLmVApxty789rA5sztR9Rn8S7BFREqhGDFUqeQLPRsJ9', 'QmYLPebHDhd9tXX1BkonqjpRNCwejGagsMaMwo5QZii4nc']);
test('nothing of the production lock is on the page: every long hex string, Bitcoin address and storage id is one of the public demos\u2019', () => {
  const DECIMAL = new Set([...dec.EXAMPLES.map((e) => e.input), ...DATA.txbtc.map((l) => l.id)]);
  for (const [name, raw] of Object.entries({ 'the page': OWN, 'demos.json': read('demos.json'), ...Object.fromEntries(JS_FILES.map((f) => [f, read(f)])) })) {
    const t = raw.replace(/\?cb=[0-9a-f]{8}/g, '');
    for (const m of t.matchAll(/(?<![0-9a-fA-F])[0-9a-fA-F]{40,}(?![0-9a-fA-F])/g)) {
      const h = m[0].toLowerCase();
      if (/^\d+$/.test(h)) assert.ok(DECIMAL.has(h), `${name}: a long number that is not a demo's public input: ${h.slice(0, 16)}\u2026`);
      else if (h.length === 40 || h.length === 64) assert.ok(PUBLIC_HEX.has(h), `${name}: a hex string not on the public list: ${h.slice(0, 16)}\u2026 (if it is a public demo fact, add it to this test)`);
      else assert.ok(h.length % 2 === 0 && h.length >= 200 && PUBLIC_STATEMENTS.has(sha256(Buffer.from(h, 'hex'))), `${name}: a long hex string that is not a demo statement: ${h.slice(0, 16)}\u2026`);
    }
    for (const m of t.matchAll(/\bbc1[0-9a-z]{20,90}\b/g)) assert.ok(PUBLIC_ADDRESSES.has(m[0]), `${name}: a Bitcoin address not on the public list: ${m[0]}`);
    const rest = t.replace(/https:\/\/ipfs\.filebase\.io\/ipfs\/(Qm[1-9A-HJ-NP-Za-km-z]{44})/g, (m, c) => (PUBLIC_CIDS.has(c) ? '' : m));
    assert.ok(!/\bQm[1-9A-HJ-NP-Za-km-z]{44}\b|\bbaf[a-z0-9]{30,}\b|\/ipfs\/|filebase/i.test(rest), `${name} names a storage id other than the ceremony files\u2019 three public ones`);
  }
});

const ROUTE_HOSTS = ['https://tacit-evm-pool-rpc.onrender.com', 'https://tacit-evm-pool-forwarder.onrender.com', 'https://tacit-evm-pool-forwarder-2.onrender.com', 'wss://relay.primal.net', 'wss://nos.lol', 'wss://offchain.pub',
  'https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org', 'https://1rpc.io'];
test('content security policy: scripts, fonts, images and styles from the site only; the page may reach the route\u2019s hosts and the Ethereum nodes, and nothing else', () => {
  const csp = /http-equiv="Content-Security-Policy"\s+content="([^"]*)"/.exec(PAGE)?.[1];
  assert.ok(csp, 'the page has a policy');
  const dir = Object.fromEntries(csp.split(';').map((x) => x.trim()).filter(Boolean).map((x) => { const [k, ...v] = x.split(/\s+/); return [k, v]; }));
  const map = 'sha256-' + createHash('sha256').update(/<script type="importmap">([\s\S]*?)<\/script>/.exec(PAGE)[1], 'utf8').digest('base64');   // the one inline script: the import map the build writes
  assert.deepEqual(dir['default-src'], ["'self'"]); assert.deepEqual(dir['script-src'], ["'self'", `'${map}'`]); assert.deepEqual(dir['object-src'], ["'none'"]);
  assert.deepEqual(dir['form-action'], ["'none'"]); assert.deepEqual(dir['base-uri'], ["'self'"]); assert.deepEqual(dir['img-src'], ["'self'", 'data:']); assert.deepEqual(dir['font-src'], ["'self'"]);
  assert.ok(!/unsafe-eval|\*/.test(csp));
  for (const h of dir['connect-src']) assert.ok(h === "'self'" || ROUTE_HOSTS.includes(h), `connect-src names ${h}`);
});

// the community guide's links (section #guide, and its credit at the foot): each page by its whole address, so another page of that site is not let in with them
const GUIDE = ['https://dialethia.github.io/taxis-verification/explainer.html', 'https://dialethia.github.io/taxis-verification/simulator.html', 'https://dialethia.github.io/taxis-verification/verify.html', 'https://github.com/dialethia', 'https://dialethia.github.io/taxis-verification/'];
test('the page loads nothing from a third party and links out only to the paper, the Lean repository, the ceremony, the zkVM, the light client, the Taproot BIP, the pool address, the community guide and the site', () => {
  const OK = ['https://github.com/z0r0z/sp1', 'https://eprint.iacr.org/2026/2971', 'https://github.com/psivesely/praxis-lean', 'https://github.com/z0r0z/tacit/', 'https://github.com/succinctlabs/sp1', 'https://github.com/a16z/helios/', 'https://github.com/bitcoin/bips/blob/master/bip-0341.mediawiki', 'https://tacit-p1-ceremony.onrender.com/', 'https://tacit-p2-wrap.onrender.com/', 'https://ipfs.filebase.io/ipfs/', `https://etherscan.io/address/${POOL}`, 'https://tacit.finance/', 'https://ethereum-beacon-api.publicnode.com', ...ROUTE_HOSTS];
  for (const m of OWN.matchAll(/https?:\/\/[^\s"'<>)&;]+/g)) assert.ok(GUIDE.includes(m[0]) || OK.some((p) => m[0].startsWith(p)), `an address the page does not expect: ${m[0]}`);
  const d = new JSDOM(OWN).window.document;
  for (const e of d.querySelectorAll('[src]')) assert.match(e.getAttribute('src'), /^\/(?!\/)/, `${e.tagName} src is the site's own`);
  for (const e of d.querySelectorAll('link[href]')) assert.ok(/^\/(?!\/)/.test(e.getAttribute('href')) || e.rel === 'canonical', `link ${e.getAttribute('href')}`);
  assert.equal(d.querySelectorAll('iframe, object, embed, form, input[type=password]').length, 0);
  // the guide is someone else's: its links are in its own section or the credits, which both say so, and they open apart from this page
  const guide = d.getElementById('guide'), credits = d.querySelector('.credits'), out = [...d.querySelectorAll('a[href*="dialethia"]')];
  assert.deepEqual(out.map((a) => a.getAttribute('href')), GUIDE);
  for (const a of out) { assert.ok(guide.contains(a) || credits.contains(a), `${a.href} is in the guide's section or the credits`); assert.equal(a.target, '_blank'); assert.match(a.rel, /\bnoopener\b/); }
  assert.match(txt(guide.querySelector('.lead')), /community contributor, outside the Tacit team/); assert.match(txt(credits), /by dialethia, a community contributor/);
  assert.ok(!/@import|url\(\s*['"]?https?:/i.test(OWN), 'no stylesheet or font from elsewhere');
});

test('reads go the site\u2019s way: the one fetch is the data file; Ethereum through the wallet route, Bitcoin through the site\u2019s route; no other way out', () => {
  const code = Object.fromEntries(JS_FILES.map((f) => [f, read(f)]));
  const fetches = [];
  for (const [f, s] of Object.entries(code)) for (const m of s.matchAll(/\bfetch\s*\(\s*([^,)]*)/g)) fetches.push(`${f}: ${m[1].trim()}`);
  assert.deepEqual(fetches, ["app.js: '/taxis/demos.json'"]);
  for (const [f, s] of Object.entries(code)) assert.ok(!/XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts|\.serviceWorker|\bpostMessage\b|localStorage|sessionStorage|indexedDB|document\.cookie/.test(s), `${f}: a way out or a store the page does not use`);
  const statics = [], dynamics = [];
  for (const [f, s] of Object.entries(code)) { for (const m of s.matchAll(/\bfrom\s+'([^']+)'/g)) statics.push([f, m[1]]); for (const m of s.matchAll(/\bimport\(\s*'([^']+)'\s*\)/g)) dynamics.push(m[1]); }
  for (const [f, spec] of statics) assert.match(spec, /^\/taxis\/[a-z-]+\.js\?cb=[0-9a-f]{8}$/, `${f} imports only the page's own modules`);
  assert.deepEqual(dynamics.map((x) => x.replace(/\?cb=[0-9a-f]{8}$/, '')).sort(), ['/json-rpc.js', '/private-route.js', '/vendor/tacit-deps.min.js'], 'the curve library is the site\u2019s own, loaded only to check a redeemed lock');
  assert.match(code['tracker.js'], /jsonRpc\(urls, walletRpcFetch\(1\)\)/); assert.ok(!/esplora/i.test(code['app.js']), 'app.js reads no Bitcoin chain data itself');
  assert.match(code['tracker.js'], /esploraFetch\(\)/); assert.ok(!/allowDirect|mempool\.space|blockstream/.test(code['tracker.js'] + code['txbtc.js']), 'never straight to an explorer');
  assert.deepEqual(trk.RPC_URLS, ['https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org', 'https://1rpc.io/eth']);
  assert.match(code['app.js'], /credentials: 'omit'/);
});

test('the build stamps every script of the page, and names no file that is gone', () => {
  const b = readFileSync(new URL('../build/build.mjs', import.meta.url), 'utf8');
  const listed = [...(/const TAXIS_CB_FILES = \[([^\]]*)\]/.exec(b)?.[1] || '').matchAll(/'taxis\/([a-z-]+\.js)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(listed, [...JS_FILES].sort());
});

// ---- the quick start -----------------------------------------------------------------------------------------------------------------------------------------

const LLMS = read('llms.txt');
const QS_PATHS = ['qs-lock', 'qs-bound', 'qs-gate', 'qs-verify', 'qs-open', 'qs-agents'];
// the commands of the quick start as written in the page (the clone line is filled in by a script)
const blocks = (d) => [...d.querySelectorAll('#quickstart .cmd code')].filter((c) => !c.hasAttribute('data-clone')).map((c) => c.textContent);

test('quick start: one closed dropdown in the build section with six paths, the first open; every step has a title, a note and its commands', () => {
  const d = doc(), q = d.getElementById('quickstart');
  assert.equal(q.localName, 'details'); assert.equal(q.open, false); assert.ok(d.getElementById('build').contains(q), 'it sits in the build section');
  const paths = [...q.querySelectorAll(':scope > .qs-body > details')];
  assert.deepEqual(paths.map((x) => x.id), QS_PATHS); assert.deepEqual(paths.map((x) => x.open), [true, false, false, false, false, false]);
  const steps = [...q.querySelectorAll('.qs-steps > li')];
  assert.equal(steps.length, 17);
  for (const li of steps) {
    assert.match(li.id, /^qs-[a-z-]+$/); assert.ok(txt(li.querySelector('.qs-t')).length > 3 && txt(li.querySelector('.qs-n')).length > 20, `${li.id} has a title and a note`);
    if (li.id !== 'qs-gate-edit') assert.ok(li.querySelectorAll('.cmd code').length >= 1, `${li.id} has a command`);
  }
  assert.deepEqual([...d.querySelectorAll('#qs-lock .qs-steps > li')].map((x) => x.id), ['qs-contract', 'qs-files', 'qs-tools', 'qs-terms', 'qs-inputs', 'qs-share', 'qs-bitcoin', 'qs-prove', 'qs-spend']);
  assert.deepEqual([...d.querySelectorAll('#qs-bound .qs-steps > li')].map((x) => x.id), ['qs-bound-point', 'qs-bound-check', 'qs-bound-spend']);
  assert.equal(d.querySelectorAll('#quickstart pre').length, d.querySelectorAll('#quickstart .cmd').length, 'every code block is a command box that gets a Copy button');
});

test('quick start: the commands carry what the runs showed they need, send no Bitcoin transaction and ask for no secret on a command line', () => {
  const all = blocks(doc()).join('\n');
  for (const must of ['--no-default-features --features mainnet', 'bash vendor-sp1.sh', 'cargo build --release --locked --features parallel --example balancestatement', '--seed 0x$SEED',
    '--example balancestatement --example balancestatementfast', 'balancestatementfast data__75eth__export-proof.txt', 'statement.json 946275 8', 'praxis-lock/target/release/praxis share data__75eth__export-proof.txt statement.json $SEED $MAKER', '--nonce $NONCE --other-groth16-key',
    'git clone --depth 1 --branch bls12-port https://github.com/z0r0z/sp1 our-sp1', 'SP1=$PWD/our-sp1', 'bash use-bls-sp1.sh $SP1', 'forge create src/Pot.sol:Pot', '--account deployer --broadcast', 'pragma solidity ^0.8.30;', 'receive() external payable {}', 'umask 077',
    'VKEY=0x00fc90f59909a6caf12346755490d3fe45315a2f55feb028bacc5c1151393fe7',
    'python3 claimant_bound.py point --lock-point $(head -1 pot.lock.share) --claimant $REDEEMER', '$BTC address --point $POINT --refund-key refund.key',
    'python3 claimant_bound.py check --lock pot.lock --share pot.lock.share --statement statement.json --btc lock.json',
    'python3 claimant_bound.py secret --lock-key pot.lock.key --claimant-key redeemer.key --out spend.key --btc lock.json', '$BTC sweep --lock lock.json --opened spend.key']) assert.ok(all.includes(must), `a command has: ${must}`);
  assert.ok(!/--send\b/.test(all), 'no command in the quick start sends a Bitcoin transaction');
  assert.ok(!/--private-key|--mnemonic|PRIVATE_KEY/i.test(all), 'a key is never given on a command line');
  assert.ok(!/\t/.test(all), 'no tab characters: they do not survive a paste');
});

test('quick start: the clone line gets the gist address, every command box a Copy button that copies its text, a refused copy says so, the agent prompt names llms.txt', async () => {
  const d = withUrl(), copied = [], tick = () => new Promise((r) => setTimeout(r, 0));
  assert.equal(ui.mountQuickstart(d, { url: GIST, writeText: async (t) => { copied.push(t); } }), true);
  assert.equal(d.querySelector('#quickstart code[data-clone]').textContent, `git clone ${GIST}.git taxis && cd taxis`);
  const boxes = [...d.querySelectorAll('#quickstart .cmd')];
  assert.equal(boxes.length, d.querySelectorAll('#quickstart pre').length); assert.ok(boxes.length >= 14);
  for (const b of boxes) assert.equal(b.querySelectorAll('button.copy').length, 1, 'one Copy button each');
  const box = d.querySelector('#qs-terms .cmd'), btn = box.querySelector('button');
  btn.click(); await tick();
  assert.equal(copied.at(-1), box.querySelector('code').textContent); assert.equal(btn.textContent, 'Copied');
  d.querySelector('[data-agent-prompt]').click(); await tick();
  assert.equal(copied.at(-1), ui.agentPrompt('https://tacit.finance'));
  assert.match(copied.at(-1), /^Read https:\/\/tacit\.finance\/taxis\/llms\.txt and follow it to help me lock sats/);
  assert.match(copied.at(-1), /Do not read or send my key files, and show me each Bitcoin transaction before anything is sent\.$/);
  assert.match(ui.agentPrompt('null'), /^Read https:\/\/tacit\.finance\/taxis\/llms\.txt /, 'a page opened from a file still names the site');
  const d2 = withUrl(); ui.mountQuickstart(d2, { url: GIST, writeText: async () => { throw new Error('denied'); } });
  const b2 = d2.querySelector('#qs-terms .cmd button'); b2.click(); await tick(); assert.equal(b2.textContent, 'Select and copy');
  const d3 = withUrl(); ui.mountQuickstart(d3, { url: '' }); ui.mountQuickstart(d3, { url: '' });
  assert.equal(d3.querySelector('code[data-clone]').textContent, '', 'with no gist to name the clone line stays empty');
  assert.equal(d3.querySelectorAll('#qs-terms .cmd button').length, 1, 'mounted twice, still one button');
  assert.equal(ui.mountQuickstart(new JSDOM('<p>no quick start here</p>').window.document), false);
});

test('quick start: a link into it opens what it points at: the dropdown, a path, or the path a step is in', () => {
  const open = (hash) => { const d = withUrl(hash); ui.landOn(d); return (id) => d.getElementById(id).open; };
  let o = open('#quickstart'); assert.equal(o('quickstart'), true); assert.equal(o('qs-gate'), false);
  o = open('#qs-gate'); assert.equal(o('quickstart'), true); assert.equal(o('qs-gate'), true);
  o = open('#qs-open-run'); assert.equal(o('quickstart'), true); assert.equal(o('qs-open'), true); assert.equal(o('qs-gate'), false);
  o = open('#qs-spend'); assert.equal(o('quickstart'), true); assert.equal(o('qs-lock'), true);
  o = open('#qs-bound-check'); assert.equal(o('quickstart'), true); assert.equal(o('qs-bound'), true); assert.equal(o('qs-gate'), false);
  assert.equal(open('#deep')('deep'), true, 'a link to the tech section opens it too');
});

test('llms.txt: the page links it twice, it holds every command box of the page word for word, and the rules an agent keeps', () => {
  const d = doc();
  assert.equal(d.querySelector('link[rel="alternate"][type="text/markdown"]').getAttribute('href'), '/taxis/llms.txt');
  assert.equal(d.querySelector('#qs-agents a[href="/taxis/llms.txt"]')?.textContent, 'Open llms.txt');
  const bs = blocks(d); assert.ok(bs.length >= 13);
  for (const b of bs) assert.ok(LLMS.includes(b), `llms.txt has the command box: ${b.split('\n')[0].slice(0, 70)}`);
  assert.ok(LLMS.includes(`git clone ${GIST}.git taxis && cd taxis`));
  assert.match(LLMS, /^# Taxis\n\n> Bitcoin coins that open when a program accepts a proof about another chain\./); assert.match(LLMS, /Status: experimental\./);
  for (const w of ['never print, paste or send a key file', 'sends nothing without --send', 'A proof is a bearer instrument', 'fresh random seed', 'Check the terms against your own node', 'ask the human before starting one'])
    assert.ok(LLMS.includes(w), `a rule: ${w}`);
  for (const p of d.querySelectorAll('#quickstart .qs-path > summary')) assert.ok(LLMS.includes(`## ${txt(p)}`), `llms.txt has the path: ${txt(p)}`);
});

test('llms.txt: none of the words the page never uses; the addresses, hex strings and storage ids in it are public ones', () => {
  for (const [re, what] of BANNED) assert.equal(re.exec(LLMS), null, `llms.txt says "${re.exec(LLMS)?.[0]}" (${what})`);
  const ok = ['https://tacit.finance/', GIST, 'https://ethereum-rpc.publicnode.com', 'https://ethereum-beacon-api.publicnode.com', 'https://github.com/z0r0z/sp1'];
  for (const m of LLMS.matchAll(/https?:\/\/[^\s"'<>)`]+/g)) assert.ok(ok.some((p) => m[0].startsWith(p)), `an address llms.txt does not expect: ${m[0]}`);
  for (const m of LLMS.matchAll(/(?<![0-9a-fA-F])[0-9a-fA-F]{40,}(?![0-9a-fA-F])/g)) assert.ok(PUBLIC_HEX.has(m[0].toLowerCase()), `llms.txt: a hex string not on the public list: ${m[0].slice(0, 16)}\u2026`);
  assert.ok(!/\bQm[1-9A-HJ-NP-Za-km-z]{44}\b|\/ipfs\/|filebase/i.test(LLMS), 'no storage id: downloads.json in the gist has them');
  assert.ok(!/\/Users\/|\.tacit|keychain/i.test(LLMS));
});

// ---- txBTC ---------------------------------------------------------------------------------------------------------------------------------------------------

const LOCK = { txid: 'a'.repeat(4), sats: 100000n, mintBlock: 10, mintTx: 't', escrowed: false, burned: false, supply: 0n, complete: true, out: { spent: false, read: true }, paid: 5 };
const A = `0x${'a1'.repeat(20)}`, B = `0x${'b2'.repeat(20)}`;
const states = (x) => tx.lockView({ ...LOCK, ...x }).steps.map((s) => s.state).join(' ');

test('txbtc: a step is done only when the chain says so; a read that is missing is never "not yet" done', () => {
  assert.equal(states({}), 'done done pending pending pending pending');
  assert.equal(states({ escrowed: true }), 'done done done pending pending pending');
  assert.equal(states({ escrowed: true, supply: 100000n }), 'done done done done pending pending');
  assert.equal(states({ burned: true }), 'done done done pending', 'burned is not claimed, and a burned token that was never in the vault has no vault steps');
  assert.equal(states({ moves: [{ from: A, to: B, tx: 'x', block: 11 }] }), 'done done done pending pending pending pending', 'a sale or a gift is a step of its own');
  assert.equal(states({ burned: true, out: { spent: true, confirmed: false, read: true } }), 'done done done active');
  assert.equal(states({ burned: true, out: { spent: true, confirmed: true, read: true } }), 'done done done done');
  assert.equal(states({ out: { spent: true, confirmed: true, read: true } }), 'done done pending pending pending active', 'a spend with no burn is not a redemption');
  assert.equal(states({ out: null }), 'done done pending pending pending unread');
  assert.equal(states({ burned: true, complete: false }), 'done done unread unread done pending');
  assert.equal(states({ burned: true, deposit: { tx: 'x', block: 11 }, wrap: { tx: 'y', block: 12 } }), 'done done done done done pending');
});

test('txbtc: the data file lists locks of the right shape; amounts read in BTC; only a base64 SVG is taken as a picture', () => {
  assert.ok(DATA.txbtc.length >= 1 && DATA.txbtc.every(tx.isLock));
  assert.deepEqual([tx.fmtBtc(100000n), tx.fmtBtc(100000000n), tx.fmtBtc(1n)], ['0.001', '1', '0.00000001']);
  const abi = (s) => '0x' + (32n).toString(16).padStart(64, '0') + BigInt(s.length).toString(16).padStart(64, '0') + Buffer.from(s).toString('hex').padEnd(Math.ceil(s.length / 32) * 64, '0');
  const uri = (image) => 'data:application/json;base64,' + Buffer.from(JSON.stringify({ image })).toString('base64');
  assert.equal(tx.pictureOf(abi(uri('data:image/svg+xml;base64,PHN2Zz4='))), 'data:image/svg+xml;base64,PHN2Zz4=');
  for (const bad of ['https://example.com/x.svg', 'data:text/html;base64,PHA+', 'data:image/svg+xml;base64,"><script>']) assert.equal(tx.pictureOf(abi(uri(bad))), null, bad);
  assert.equal(tx.pictureOf('0x'), null);
});

// lock 2 on mainnet, replayed: issued to one wallet, sent to a second, burned by the second, its coin paid to the second wallet's own Bitcoin address. `as` changes one thing
// about the claim: 'unspent', or { paidTo, confirmed, txFails, note } for a payment that did not happen
const L2 = JSON.parse(readFileSync(new URL('./fixtures/taxis-lock2-mainnet.json', import.meta.url), 'utf8'));
const ISSUED_TO = '0x3eccb6c3a1a61a6e69f254c703eb09fbbac98b09', HOLDER = '0x2299d59e1b154d209f417c4dc7108285f38f0a74', HOLDER_BTC = 'bc1qnfzktavt635q6ggy4aackxa2rtke0mnvxukuzf';
const keys = () => import('../dapp/vendor/tacit-deps.min.js');
const BURN = L2.calls.find((c) => c.method === 'eth_getTransactionByHash').result;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function replay(as = null) {
  const { paidTo = HOLDER_BTC, confirmed = true, txFails = false, note = `txBTC burn ${BURN.hash}` } = as || {};
  const asked = [], claim = 'c1'.repeat(32);
  const rpc = async (method, params) => {
    asked.push(method);
    if (method === 'eth_getLogs') {
      const q = params[0], at = q.address.map((a) => a.toLowerCase());
      return L2.logs.filter((l) => at.includes(l.address.toLowerCase()) && BigInt(l.blockNumber) >= BigInt(q.fromBlock) && BigInt(l.blockNumber) <= BigInt(q.toBlock));
    }
    const hit = L2.calls.find((c) => c.method === method && same(c.params, method === 'eth_call' ? [params[0]] : params));
    if (!hit) throw new Error(`not recorded: ${method}`);
    return hit.result;
  };
  const btc = async (path) => {
    asked.push(path);
    const real = L2.calls.find((c) => c.btc === path)?.result;
    if (real && (!as || path.endsWith('/status'))) return real;
    if (path.includes('/outspend/')) return as !== 'unspent' ? { spent: true, txid: claim, status: { confirmed, block_height: confirmed ? 982700 : undefined } } : { spent: false };
    if (path === `/tx/${claim}` && !txFails) return { vout: [{ scriptpubkey_address: paidTo, value: 99624 }, { scriptpubkey: `6a4c4d${Buffer.from(note).toString('hex')}`, value: 0 }] };
    throw new Error(`no answer: ${path}`);
  };
  return { asked, rpc, btc, read: async () => tx.readLock({ rpc, btc, cfg: L2.cfg, memo: {}, keys }) };
}

test('txbtc: the key that signed the burn has one bc1q address, worked out from the signature; anything else gives none', async () => {
  const k = await keys();
  assert.equal(tx.btcAddressOf(BURN, HOLDER, k), HOLDER_BTC);
  assert.equal(tx.btcAddressOf(BURN, ISSUED_TO, k), null, 'not the wallet that sent it');
  assert.equal(tx.btcAddressOf({ ...BURN, nonce: '0x7f' }, HOLDER, k), null, 'a changed field changes the key');
  assert.equal(tx.btcAddressOf({ ...BURN, yParity: BURN.yParity === '0x0' ? '0x1' : '0x0' }, HOLDER, k), null);
  for (const t of [{ ...BURN, type: '0x0' }, { ...BURN, accessList: [{}] }, null, {}]) assert.equal(tx.btcAddressOf(t, HOLDER, k), null);
});

test('txbtc: lock 2, issued to one wallet and redeemed by another: each step names the wallet, and the card says so only once the sats are at the burner\u2019s own address', async () => {
  const before = replay('unspent'), s0 = await before.read(), v0 = tx.lockView(s0);
  assert.equal(s0.mintedTo, ISSUED_TO); assert.equal(s0.burner, HOLDER); assert.deepEqual(s0.moves.map((m) => [m.from, m.to]), [[ISSUED_TO, HOLDER]]);
  assert.deepEqual(v0.steps.map((x) => `${x.key} ${x.state}`), ['paid done', 'minted done', 'moved done', 'burned done', 'claimed pending']);
  assert.equal(v0.status, 'Burned, claim pending'); assert.equal(v0.sum, null);
  assert.ok(!before.asked.includes('eth_getTransactionByHash'), 'the burn is not read before there is a claim to check');

  const v1 = tx.lockView(await replay().read()), last = v1.steps.at(-1);
  assert.equal(v1.status, 'Redeemed'); assert.match(v1.sum, /^Minted to one wallet, redeemed by another\./);
  const went = '99,624 sats went to the Bitcoin address of the wallet that burned the token.';
  assert.equal(last.note, `${went} The payment names the burn.`);
  const silent = tx.lockView(await replay({ note: `txBTC burn 0x${'0'.repeat(64)}` }).read());
  assert.equal(silent.steps.at(-1).note, went, 'another burn\u2019s hash is not this one\u2019s');

  const d = doc(), card = tx.drawLock(d, await replay().read(), { links: DATA.links, n: 2 });
  assert.equal(txt(card.querySelector('.sum')), v1.sum); assert.equal(card.querySelector('.chip').className, 'chip');
  const href = (k) => [...card.querySelectorAll(`[data-step="${k}"] .refs a`)].map((a) => a.getAttribute('href'));
  assert.ok(href('minted').includes(`https://etherscan.io/address/${ISSUED_TO}`)); assert.ok(href('moved').includes(`https://etherscan.io/address/${HOLDER}`));
  assert.ok(href('burned').includes(`https://etherscan.io/address/${HOLDER}`)); assert.ok(href('claimed').includes(`https://mempool.space/address/${HOLDER_BTC}`)); assert.ok(href('claimed').includes('https://mempool.space/tx/8d6078d0a0a17380428b5585a5190cbdf4fa0a32fedad69a8c84e218b640e31a'));
  for (const a of card.querySelectorAll('a[target]')) assert.equal(a.rel, 'noopener noreferrer');
});

test('txbtc: a claim is never said to be the burner\u2019s without the check: another address, no block yet, or a payment that could not be read', async () => {
  const other = tx.lockView(await replay({ paidTo: BOUND_ADDRESS }).read());
  assert.equal(other.status, 'Redeemed'); assert.equal(other.sum, null); assert.equal(other.steps.at(-1).note, '99,624 sats left the lock.');
  const waiting = tx.lockView(await replay({ confirmed: false }).read());
  assert.equal(waiting.sum, null); assert.equal(waiting.steps.at(-1).state, 'active');
  const unread = tx.lockView(await replay({ txFails: true }).read());
  assert.equal(unread.sum, null); assert.equal(unread.steps.at(-1).note, 'The lock\u2019s coin is spent.');
});

test('txbtc: unavailable history cannot rule out an earlier wrap while escrowed', () => {
  const missing = { escrowed: true, complete: false };
  assert.equal(states(missing), 'done done done unread pending pending');
  assert.equal(states({ ...missing, supply: 1n }), 'done done done done pending pending');
  assert.equal(states({ ...missing, wrap: { tx: 'x', block: 11 } }), 'done done done done pending pending');
});

function lockHistoryFixture() {
  const cfg = DATA.txbtc[0];
  const fixed = { ...LOCK, nft: cfg.nft, gate: 'gate', vault: 'vault', seed: '0x01', classId: '02' };
  const memo = { fixed };
  const deposit = (blockNumber, transactionHash) => ({
    address: fixed.vault, topics: [tx.TOPIC.deposited, '0x' + BigInt(cfg.id).toString(16).padStart(64, '0')],
    blockNumber, transactionHash, logIndex: '0x0',
  });
  const read = (head, logs) => tx.readLock({ cfg, memo, rpc: async (method) => {
    if (method === 'eth_call') return '0x' + '0'.repeat(64);
    if (method === 'eth_blockNumber') return '0x' + head.toString(16);
    if (method === 'eth_getLogs' && logs) return logs;
    throw new Error('history unavailable');
  } });
  return { read, deposit };
}

test('txbtc: successful rereads replace recent logs, failed reads keep them for retry', async () => {
  const { read, deposit } = lockHistoryFixture();
  assert.equal((await read(40, [deposit('0x14', 'old')])).deposit.tx, 'old');
  const invalid = await read(41, [deposit('0x30', 'outside')]);
  assert.equal(invalid.complete, false);
  assert.equal(invalid.deposit.tx, 'old');
  const failed = await read(41, null);
  assert.equal(failed.complete, false);
  assert.equal(failed.deposit.tx, 'old');
  assert.equal((await read(41, [deposit('0x15', 'new')])).deposit.tx, 'new');
  assert.equal((await read(42, [])).deposit, null);
  await read(43, [deposit('0x2b', 'tip')]);
  assert.equal((await read(42, [])).deposit, null, 'discard orphan above a shorter head');
  await read(43, [deposit('0x16', 'stable')]);
  assert.equal((await read(44, [])).deposit.tx, 'stable', 'keep earlier history');
});

test('txbtc: a head drop beyond the overlap rereads the new tip immediately', async () => {
  const { read, deposit } = lockHistoryFixture();
  assert.equal((await read(100, [deposit('0x5f', 'orphan')])).deposit.tx, 'orphan');
  // The previous cursor is at 80. Block 40 starts the new head's 20-block overlap.
  const shorter = await read(60, [deposit('0x28', 'replacement')]);
  assert.equal(shorter.complete, true);
  assert.equal(shorter.deposit.tx, 'replacement');
  assert.equal((await read(60, [])).deposit, null);
});

test('txbtc: a removed log invalidates the whole read until a clean retry', async () => {
  const { read, deposit } = lockHistoryFixture();
  assert.equal((await read(40, [deposit('0x20', 'known')])).deposit.tx, 'known');
  const fresh = deposit('0x21', 'fresh');
  const failed = await read(41, [fresh, { ...deposit('0x22', 'gone'), removed: true }]);
  assert.equal(failed.complete, false);
  assert.equal(failed.deposit.tx, 'known');
  const retry = await read(41, [fresh]);
  assert.equal(retry.complete, true);
  assert.equal(retry.deposit.tx, 'fresh');
});

test('txbtc: a refreshed burn cannot reuse the previous payout attribution', async () => {
  const source = replay(), memo = {};
  const read = (mode) => tx.readLock({ cfg: L2.cfg, memo, btc: source.btc, keys, rpc: async (method, params) => {
    if (method === 'eth_blockNumber') return L2.logs.find((l) => l.transactionHash === BURN.hash).blockNumber;
    const result = await source.rpc(method, params);
    if (method !== 'eth_getLogs') return result;
    return result.flatMap((log) => {
      if (log.transactionHash !== BURN.hash) return [log];
      if (mode === 'missing') return [];
      if (mode === 'holder' && log.topics[0] === tx.TOPIC.transfer) {
        return [{ ...log, topics: [log.topics[0], '0x' + ISSUED_TO.slice(2).padStart(64, '0'), ...log.topics.slice(2)] }];
      }
      if (mode === 'replace') return [{ ...log, transactionHash: '0x' + 'ab'.repeat(32) }];
      return [log];
    });
  } });
  assert.equal((await read()).claim.own, true);
  assert.equal((await read('replace')).claim.own, false);
  assert.equal((await read()).claim.own, true);
  assert.equal((await read('holder')).claim.own, false);
  assert.equal((await read()).claim.own, true);
  const missing = await read('missing');
  assert.equal(missing.burn, null);
  assert.equal(missing.claim.own, false);
  assert.equal(tx.lockView(missing).sum, null);
});
