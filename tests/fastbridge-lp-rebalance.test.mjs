// The provider's rebalancing (fastbridge-lp/lib/rebalance.mjs): when to swap, which venue, and that nothing is sent to an address the nodes do not agree on.
//   node tests/fastbridge-lp-rebalance.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';

const S = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const { rebalanceConfig, planRebalance, venueQuote, bestQuote, costBps, makeRebalancer } = await import(`${S}/fastbridge-lp/lib/rebalance.mjs`);

const ETH = (n) => BigInt(Math.round(n * 1e8)) * 10n ** 10n;
const cfg = (env = {}) => rebalanceConfig({ FB_LP_REBALANCE: 'on', FB_LP_REBALANCE_CONFIRM_LOOKS: '1', ...env });
const MARKET = 36;                                              // ETH per BTC
const BTC_DEST = 'bc1qvufjyer5us77xfkvzu9zjm8gf2ws2m389xtm8e', ETH_DEST = '0x3af0145ffd8bf91e2072ab1a23ecba7dcb0a6c7b';
const VAULT = '0x' + 'ab'.repeat(20);

test('the settings: off unless set, a bad value stops the start, the swap limits are kept in order', () => {
  assert.equal(rebalanceConfig({}).mode, 'off');
  assert.equal(rebalanceConfig({ FB_LP_REBALANCE: 'dry' }).mode, 'dry');
  assert.throws(() => rebalanceConfig({ FB_LP_REBALANCE: 'yes' }), /on, dry or off/);
  assert.throws(() => rebalanceConfig({ FB_LP_REBALANCE_VENUES: 'uniswap' }), /unknown venue/);
  assert.throws(() => rebalanceConfig({ FB_LP_REBALANCE_MIN_ETH: '0.5', FB_LP_REBALANCE_MAX_ETH: '0.3' }), /MIN_ETH/);
  assert.throws(() => rebalanceConfig({ FB_LP_REBALANCE_NODES_THORCHAIN: 'http://insecure.example' }), /https/);
});

test('status says it is loading before the persisted daily limit is read, rather than reporting false zeroes', async () => {
  const r = makeRebalancer({
    cfg: cfg(), rate: async () => null, inventory: async () => ({ ethWei: 0n, sats: 0 }),
    load: async () => ({ v: 1, moved: String(ETH(0.4662)), day: Math.floor(NOW() / 86400), pending: null, done: 2 }), save: async () => {}, now: NOW,
  });
  assert.deepEqual(r.info(), { mode: 'on', loading: true, halted: null, pending: null, movedTodayEth: null, swaps: null, last: null });
  await r.step();
  assert.equal(r.info().loading, false);
  assert.equal(r.info().movedTodayEth, '0.4662');
  assert.equal(r.info().swaps, 2);
});

test('the plan: in band nothing, a surplus is cut to the least, the most and the day\'s room; a small one waits', () => {
  const c = cfg();
  const sats = (eth) => Math.round(eth / MARKET * 1e8);
  assert.equal(planRebalance({ ethWei: ETH(5), sats: sats(5), ethPerBtc: MARKET, cfg: c }), null, 'half and half');
  assert.equal(planRebalance({ ethWei: ETH(6), sats: sats(4), ethPerBtc: MARKET, cfg: c }), null, '60/40 is inside the band');
  const heavy = planRebalance({ ethWei: ETH(8), sats: sats(2), ethPerBtc: MARKET, cfg: c });
  assert.equal(heavy.dir, 'eth2btc'); assert.equal(heavy.amountWei, ETH(0.3), 'capped at the most in one swap');
  const day = planRebalance({ ethWei: ETH(8), sats: sats(2), ethPerBtc: MARKET, cfg: c, movedTodayWei: ETH(0.5) });
  assert.match(day.skip, /day's limit/, 'room left under the least: wait for tomorrow');
  const small = planRebalance({ ethWei: ETH(0.5), sats: sats(0.25), ethPerBtc: MARKET, cfg: c });
  assert.match(small.skip, /under the least/, 'a surplus of 0.125 ETH is not worth a swap\'s fixed fee');
  const btc = planRebalance({ ethWei: ETH(1), sats: sats(9), ethPerBtc: MARKET, cfg: c });
  assert.equal(btc.dir, 'btc2eth'); assert.ok(btc.amountSats > 0n);
  assert.match(planRebalance({ ethWei: 1n, sats: 1, ethPerBtc: 0, cfg: c }).skip, /market/);
});

// a venue's nodes, stood in for: `books` is each node's inbound addresses; the quote is the same for all
function venueFetch({ books, quote, calls = [], status = null }) {
  return async (url) => {
    calls.push(url);
    const u = new URL(url);
    const node = [...books.keys()].find((n) => url.startsWith(n));
    if (!node) throw new Error('unreachable');
    const b = books.get(node);
    if (b === null) throw new Error('down');
    const json = (j, status = 200) => ({ ok: status < 400, status, json: async () => j });
    if (u.pathname.endsWith('/inbound_addresses')) return json(b);
    if (u.pathname.endsWith('/quote/swap')) return json(typeof quote === 'function' ? quote(u.searchParams) : quote);
    if (u.pathname.includes('/tx/status/')) return json((typeof status === 'function' ? status() : status) ?? { stages: { outbound_signed: { completed: true }, swap_finalised: { completed: true } }, planned_out_txs: [{ refund: false }] });
    return json({}, 404);
  };
}
const book = (over = {}) => [{ chain: 'ETH', address: VAULT, router: '0x' + '11'.repeat(20), halted: false, ...over.ETH }, { chain: 'BTC', address: 'bc1qvault', halted: false, ...over.BTC }];
const quoteOf = (over = {}) => (q) => ({ inbound_address: VAULT, memo: `=:b:${q.get('destination')}`, expected_amount_out: '800000', expiry: 2_000_000_100, ...over });
const NOW = () => 2_000_000_000;

test('a venue quote is taken only when two nodes agree on the vault, trading is open, and the memo is a plain swap to the provider\'s own address', async () => {
  const args = { venue: 'mayachain', from: 'ETH', to: 'BTC', amount: '5000000', destination: BTC_DEST, slipBps: 100, now: NOW };
  const nodes = ['https://a.example', 'https://b.example'];
  const ok = await venueQuote({ ...args, nodes, fetchImpl: venueFetch({ books: new Map([[nodes[0], book()], [nodes[1], book()]]), quote: quoteOf() }) });
  assert.equal(ok.vault, VAULT); assert.equal(ok.out, 800000n);
  const bad = (books, quote, re) => assert.rejects(() => venueQuote({ ...args, nodes, fetchImpl: venueFetch({ books: new Map(books), quote }) }), re);
  await bad([[nodes[0], book()], [nodes[1], null]], quoteOf(), /only 1 node/);
  await bad([[nodes[0], book()], [nodes[1], book({ ETH: { address: '0x' + 'cd'.repeat(20) } })]], quoteOf(), /disagree/);
  await bad([[nodes[0], book({ BTC: { halted: true } })], [nodes[1], book()]], quoteOf(), /halted/);
  await bad([[nodes[0], book({ ETH: { chain_trading_paused: true } })], [nodes[1], book()]], quoteOf(), /halted/);
  await bad([[nodes[0], book()], [nodes[1], book()]], quoteOf({ inbound_address: '0x' + 'ee'.repeat(20) }), /vault address/);
  await bad([[nodes[0], book()], [nodes[1], book()]], (q) => ({ ...quoteOf()(q), memo: '=:b:bc1qsomeoneelse' }), /memo/);
  await bad([[nodes[0], book()], [nodes[1], book()]], (q) => ({ ...quoteOf()(q), memo: `=:b:${q.get('destination')}:0/1/0:attacker:50` }), /memo/);
  await bad([[nodes[0], book()], [nodes[1], book()]], quoteOf({ expiry: 2_000_000_030 }), /expire/);
  await bad([[nodes[0], book()], [nodes[1], book()]], quoteOf({ expected_amount_out: '0' }), /nothing out/);
  await bad([[nodes[0], book()], [nodes[1], book()]], quoteOf({ recommended_min_amount_in: '9000000' }), /least/);
});

test('with Ethereum vouching for the vault (its router has paid out of it lately), one node is enough; a router that is not the pinned one, or a vault with no history, is refused', async () => {
  const MAYA_ROUTER = '0xe3985E6b61b814F7Cdb188766562ba71b446B46d';
  const args = { venue: 'mayachain', from: 'ETH', to: 'BTC', amount: '5000000', destination: BTC_DEST, slipBps: 100, now: NOW };
  const nodes = ['https://a.example', 'https://b.example'];
  const one = (over, quote = quoteOf()) => venueFetch({ books: new Map([[nodes[0], book({ ETH: { router: MAYA_ROUTER, ...over } })], [nodes[1], null]]), quote });
  const seenArgs = [];
  const ok = await venueQuote({ ...args, nodes, fetchImpl: one({}), vaultHistory: async (x) => { seenArgs.push(x); return 12; } });
  assert.equal(ok.vault, VAULT); assert.equal(seenArgs[0].router, MAYA_ROUTER, 'the router asked about is the pinned one, not the node\'s');
  await assert.rejects(() => venueQuote({ ...args, nodes, fetchImpl: one({ router: '0x' + '22'.repeat(20) }), vaultHistory: async () => 12 }), /not the one this provider knows/);
  await assert.rejects(() => venueQuote({ ...args, nodes, fetchImpl: one({}), vaultHistory: async () => 1 }), /no recent outbound payments/);
  await assert.rejects(() => venueQuote({ ...args, nodes, fetchImpl: one({}) }), /only 1 node/, 'with nothing to vouch for the vault, two nodes must agree as before');
  const two = new Map([[nodes[0], book({ ETH: { router: MAYA_ROUTER } })], [nodes[1], book({ ETH: { router: MAYA_ROUTER, address: '0x' + 'cd'.repeat(20) } })]]);
  await assert.rejects(() => venueQuote({ ...args, nodes, fetchImpl: venueFetch({ books: two, quote: quoteOf() }), vaultHistory: async () => 12 }), /disagree/, 'two nodes that differ are still refused');
});

test('the best venue is the cheaper one; one that is halted or disagrees is left out and the other is used', async () => {
  const c = cfg({ FB_LP_REBALANCE_NODES_THORCHAIN: 'https://t1.example,https://t2.example', FB_LP_REBALANCE_NODES_MAYACHAIN: 'https://m1.example,https://m2.example' });
  const amountWei = ETH(0.3), out = { thorchain: '830000', mayachain: '845000' };
  const fetchImpl = async (url) => {
    const v = url.includes('t1') || url.includes('t2') ? 'thorchain' : 'mayachain';
    const path = new URL(url).pathname;
    const j = (x) => ({ ok: true, status: 200, json: async () => x });
    if (path.endsWith('/inbound_addresses')) return j(book());
    return j(quoteOf({ expected_amount_out: out[v] })(new URL(url).searchParams));
  };
  const r = await bestQuote({ cfg: c, fetchImpl, dir: 'eth2btc', amount1e8: String(amountWei / 10n ** 10n), destination: BTC_DEST, ethPerBtc: MARKET, amountWei });
  assert.equal(r.best.venue, 'mayachain'); assert.equal(r.all.length, 2);
  const onlyT = await bestQuote({ cfg: { ...c, venues: ['thorchain', 'mayachain'] }, fetchImpl: async (u) => { if (/m[12]\.example/.test(u)) throw new Error('down'); return fetchImpl(u); }, dir: 'eth2btc', amount1e8: '30000000', destination: BTC_DEST, ethPerBtc: MARKET, amountWei });
  assert.equal(onlyT.best.venue, 'thorchain'); assert.equal(onlyT.why.length, 1);
});

test('cost is what is sold against what comes back at the market', () => {
  assert.equal(costBps({ dir: 'eth2btc', amountWei: ETH(0.36), out: 1_000_000n, ethPerBtc: 36 }), 0, '0.36 ETH is 0.01 BTC');
  assert.equal(costBps({ dir: 'eth2btc', amountWei: ETH(0.36), out: 990_000n, ethPerBtc: 36 }), 100);
  assert.equal(costBps({ dir: 'btc2eth', amountSats: 1_000_000n, out: 35_640_000n, ethPerBtc: 36 }), 100);
});

// the machine, with its dependencies stood in for
function world({ mode = 'on', publicWei = ETH(0.1), inv = { ethWei: ETH(8), sats: Math.round(2 / MARKET * 1e8) }, quoteOut = '828000', kept = null, quiet = true, mined = true } = {}) {
  const w = { publicWei, sent: [], unshields: [], alerts: [], store: kept, nonce: 5, clock: 2_000_000_000 };
  const books = new Map([['https://a.example', book()], ['https://b.example', book()]]);
  const c = cfg({ FB_LP_REBALANCE: mode, FB_LP_REBALANCE_VENUES: 'mayachain', FB_LP_REBALANCE_NODES_MAYACHAIN: 'https://a.example,https://b.example' });
  const fetchImpl = venueFetch({ books, quote: (q) => quoteOf({ expected_amount_out: w.quoteOut ?? quoteOut, expiry: w.clock + 600 })(q) });
  w.quoteOut = quoteOut;
  const build = () => makeRebalancer({
    cfg: c, rate: async () => MARKET, inventory: async () => inv, quiet: async () => quiet, fetchImpl, now: () => w.clock,
    unshield: async ({ units }) => { w.unshields.push(units); },
    ethBalance: async () => w.publicWei, ethNonce: async () => w.nonce, ethReceipt: async () => (mined ? { status: '0x1' } : null),
    sendEth: async (x) => { w.sent.push(x); w.nonce += 1; return '0x' + 'f1'.repeat(32); },
    address: ETH_DEST, btcDestination: BTC_DEST, gasReserveWei: ETH(0.02),
    load: async () => w.store, save: async (r) => { w.store = JSON.parse(JSON.stringify(r, (k, v) => (typeof v === 'bigint' ? String(v) : v))); },
    log: () => {}, alert: (a) => w.alerts.push(a),
  });
  w.r = build(); w.build = build;
  return w;
}

test('a look that cannot read the market says so in info, and sends nothing', async () => {
  const w = world({ publicWei: ETH(1) });
  const r = makeRebalancer({ cfg: cfg({ FB_LP_REBALANCE: 'on' }), rate: async () => ({ num: 1n, den: 2n }), inventory: async () => ({ ethWei: ETH(8), sats: 5e6 }), ethBalance: async () => ETH(1), ethNonce: async () => 1, ethReceipt: async () => null, sendEth: async () => { throw new Error('no'); }, address: ETH_DEST, btcDestination: BTC_DEST, gasReserveWei: ETH(0.02), load: async () => null, save: async () => {}, now: () => w.clock });
  assert.equal((await r.step()).did, 'unread');
  assert.match(r.info().last.plan, /no market price/);
});

test('off sends nothing, a dry run says what it would do and sends nothing', async () => {
  const off = world({ mode: 'off' });
  assert.equal((await off.r.step()).did, 'off');
  const dry = world({ mode: 'dry', publicWei: ETH(1) });
  assert.equal((await dry.r.step()).did, 'dry');
  assert.equal(dry.sent.length, 0); assert.equal(dry.unshields.length, 0);
  assert.ok(dry.alerts.some((a) => /dry run/.test(a.msg)));
});

test('with the public ETH there, one swap goes to the venue\'s vault with the memo, is counted once, and the next look does not repeat it', async () => {
  const w = world({ publicWei: ETH(1) });
  const a = await w.r.step();
  assert.equal(a.did, 'sent');
  assert.equal(w.sent.length, 1);
  assert.equal(w.sent[0].to, VAULT); assert.equal(w.sent[0].value, ETH(0.3)); assert.equal(w.sent[0].memo, `=:b:${BTC_DEST}`);
  assert.equal(w.store.moved, String(ETH(0.3)));
  assert.equal((await w.r.step()).did, 'mined');
  assert.equal((await w.r.step()).did, 'swapped', 'the venue has paid out: the swap is closed');
  w.clock += 8000;
  const again = await w.r.step();
  assert.ok(w.sent.length === 1 || again.did === 'sent', 'a second swap only if the sides are still out of band and the day has room');
  assert.ok(BigInt(w.store.moved) <= ETH(0.6), 'never past the day\'s limit');
});

test('short of public ETH it unshields first, holds the shield off while it waits, and sends once the ETH has arrived', async () => {
  const w = world({ publicWei: ETH(0.05) });
  assert.equal((await w.r.step()).did, 'unshielding');
  assert.equal(w.unshields.length, 1);
  const want = (ETH(0.3) + ETH(0.02) - ETH(0.05)) / 10n ** 10n;
  assert.ok(w.unshields[0] >= want && w.unshields[0] <= want + 60000n, `asked for the shortfall and the relay's fee (${w.unshields[0]} vs ${want})`);
  assert.equal(w.r.holding(), true);
  assert.equal((await w.r.step()).did, 'waiting for the unshield');
  assert.equal(w.sent.length, 0);
  w.publicWei = ETH(0.4);
  assert.equal((await w.r.step()).did, 'sent');
  assert.equal(w.unshields.length, 1, 'unshielded once');
});

test('an unshield that lands a little under the aim (the relay took more than the margin) still goes: the swap and its gas are there, only the reserve is short', async () => {
  const w = world({ publicWei: ETH(0.0206) });
  assert.equal((await w.r.step()).did, 'unshielding');
  w.publicWei = ETH(0.3196);                       // the aim was 0.32: this is what the live provider had when it stopped
  assert.equal((await w.r.step()).did, 'sent', 'sold from what landed');
  assert.equal(w.sent.length, 1);
  assert.equal(w.alerts.filter((a) => a.level === 'error').length, 0);
  // below the amount and its gas it still waits
  const v = world({ publicWei: ETH(0.0206) });
  await v.r.step(); v.publicWei = ETH(0.3);
  assert.equal((await v.r.step()).did, 'waiting for the unshield');
  assert.equal(v.sent.length, 0);
});

test('a swap that sent nothing is dropped when the holdings have come back into band: no halt, nothing sent, and the shield is no longer held off', async () => {
  const inv = { ethWei: ETH(8), sats: Math.round(2 / MARKET * 1e8) };
  const w = world({ publicWei: ETH(0.0206), inv });
  assert.equal((await w.r.step()).did, 'unshielding');
  assert.equal(w.r.holding(), true);
  inv.ethWei = ETH(2);                              // the sides are level now (swaps of users moved them)
  w.clock += 100;                                   // too soon: the ETH on its way would be counted as gone, so it is not looked at yet
  assert.equal((await w.r.step()).did, 'waiting for the unshield');
  w.publicWei = ETH(0.3189);                        // the live state: under the aim, and over the amount
  w.clock += 1000;
  assert.equal((await w.r.step()).did, 'dropped');
  assert.equal(w.r.holding(), false, 'the shield takes the public ETH again');
  assert.equal(w.r.halted(), null);
  assert.equal(w.sent.length, 0);
  assert.equal(w.r.info().pending, null);
  assert.match(String(w.r.info().last.plan), /dropped/);
  // a restart finds nothing pending and does not halt
  const again = w.build();
  assert.notEqual((await again.step()).did, 'halted');
  assert.equal(again.halted(), null);
});

test('a swap whose ETH is ready but whose sides have come back is dropped before any quote is asked; one still called for goes on', async () => {
  const kept = (clock) => ({ id: 'rebalance', v: 1, moved: '0', day: Math.floor(clock / 86400), done: 0, fresh: { next: 0 }, pending: { id: '1', dir: 'eth2btc', stage: 'send', amountWei: String(ETH(0.3)), targetPublic: String(ETH(0.32)), from: ETH_DEST, fi: null, at: clock } });
  // the swap was started with the ETH public, and then the sides level out before it is sent (a venue that had no quote held it at this step)
  const inv = { ethWei: ETH(2), sats: Math.round(2 / MARKET * 1e8) };
  const w = world({ publicWei: ETH(0.4), inv });
  w.store = kept(w.clock); w.r = w.build();
  assert.equal((await w.r.step()).did, 'dropped');
  assert.equal(w.sent.length, 0);
  assert.equal(w.r.halted(), null);
  // still eth-heavy: it sends
  const v = world({ publicWei: ETH(0.4), inv: { ethWei: ETH(8), sats: Math.round(2 / MARKET * 1e8) } });
  v.store = kept(v.clock); v.r = v.build();
  assert.equal((await v.r.step()).did, 'sent', JSON.stringify(v.alerts.slice(-2)));
});

test('a quote over the cost limit is not taken; a swap busy with others, or a restart after a send that may have gone out, does not send twice', async () => {
  const dear = world({ publicWei: ETH(1), quoteOut: '700000' });
  assert.equal((await dear.r.step()).did, 'dear');
  assert.equal(dear.sent.length, 0);
  const busy = world({ publicWei: ETH(1), quiet: false });
  assert.equal((await busy.r.step()).did, 'quiet');
  assert.equal(busy.store, null, 'nothing was started');
  // killed after the stage was kept and before the send was known: the account's nonce says whether it went
  const w = world({ publicWei: ETH(1) });
  w.store = { v: 1, moved: '0', day: Math.floor(w.clock / 86400), pending: { id: 'x', dir: 'eth2btc', stage: 'sending', amountWei: String(ETH(0.3)), targetPublic: String(ETH(0.32)), at: w.clock, nonce: 4 }, done: 0 };
  w.nonce = 5;
  const r = w.build();
  assert.equal((await r.step()).did, 'halted');
  assert.ok(w.alerts.some((a) => /may have been sent/.test(a.msg)));
  assert.equal(w.sent.length, 0);
  const w2 = world({ publicWei: ETH(1) });
  w2.store = { v: 1, moved: '0', day: Math.floor(w2.clock / 86400), pending: { id: 'x', dir: 'eth2btc', stage: 'sending', amountWei: String(ETH(0.3)), targetPublic: String(ETH(0.32)), at: w2.clock, nonce: 5 }, done: 0 };
  assert.equal((await w2.build().step()).did, 'cleared', 'the nonce has not moved: it did not go');
});

// the Bitcoin leg: sats sold for ETH, the ETH landing at the provider's own pool account
const BTC_VAULT = 'bc1q' + 'qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq';
function btcWorld({ mode = 'on', history = 9, kept = null, broadcastFails = null, confs = 0 } = {}) {
  const w = { built: 0, broadcast: [], alerts: [], store: kept, clock: 2_000_000_000, confs };
  const books = new Map([['https://a.example', [{ chain: 'ETH', address: VAULT, halted: false }, { chain: 'BTC', address: BTC_VAULT, halted: false }]], ['https://b.example', null]]);
  const c = cfg({ FB_LP_REBALANCE: mode, FB_LP_REBALANCE_VENUES: 'mayachain', FB_LP_REBALANCE_NODES_MAYACHAIN: 'https://a.example,https://b.example' });
  const fetchImpl = venueFetch({ books, quote: (q) => ({ inbound_address: BTC_VAULT, memo: `=:e:${q.get('destination')}`, expected_amount_out: '29800000', expiry: w.clock + 600 }) });
  const build = () => makeRebalancer({
    cfg: c, rate: async () => MARKET, inventory: async () => ({ ethWei: ETH(1), sats: 4e7 }), fetchImpl, now: () => w.clock,
    vaultHistory: async ({ chain }) => (chain === 'BTC' ? history : 0),
    btcBuild: async ({ to, sats, memo }) => { w.built++; w.last = { to, sats, memo }; return { txid: 'ab'.repeat(32), hex: '02000000deadbeef', fee: 400 }; },
    btcBroadcast: async (h) => { if (broadcastFails) throw new Error(broadcastFails); w.broadcast.push(h); },
    btcStatus: async () => ({ confirmations: w.confs }),
    ethBalance: async () => ETH(0.1), ethNonce: async () => 1, ethReceipt: async () => null, sendEth: async () => { throw new Error('no eth send in this direction'); },
    address: ETH_DEST, btcDestination: BTC_DEST, gasReserveWei: ETH(0.02), quiet: async () => true,
    load: async () => w.store, save: async (r) => { w.store = JSON.parse(JSON.stringify(r, (k, v) => (typeof v === 'bigint' ? String(v) : v))); },
    log: () => {}, alert: (a) => w.alerts.push(a),
  });
  w.r = build(); w.build = build;
  return w;
}

test('BTC-heavy: the sats are built, kept, sent to the vault with a memo naming the provider\'s own account, counted once, and closed when confirmed', async () => {
  const w = btcWorld();
  const a = await w.r.step();
  assert.equal(a.did, 'sent');
  assert.equal(w.built, 1); assert.equal(w.broadcast.length, 1);
  assert.equal(w.last.to, BTC_VAULT); assert.equal(w.last.memo, `=:e:${ETH_DEST}`);
  assert.ok(w.last.sats > 0n && BigInt(w.store.moved) > 0n, 'counted against the day');
  assert.equal(w.store.pending.stage, 'sent');
  assert.equal((await w.r.step()).did, 'pending', 'not confirmed yet');
  assert.equal(w.broadcast.length, 1, 'never sent twice');
  w.confs = 1;
  assert.equal((await w.r.step()).did, 'confirmed');
  assert.equal((await w.r.step()).did, 'swapped');
  assert.equal(w.store.pending, null);
  assert.equal(w.r.holding(), false, 'the ETH shield is not held for this direction');
});

test('the Bitcoin leg: a dry run builds nothing; a vault with no history is refused; a restart in the middle sends the same bytes again, not a new payment', async () => {
  const dry = btcWorld({ mode: 'dry' });
  assert.equal((await dry.r.step()).did, 'dry'); assert.equal(dry.built, 0); assert.equal(dry.broadcast.length, 0);
  const none = btcWorld({ history: 0 });
  assert.equal((await none.r.step()).did, 'no quote'); assert.equal(none.built, 0);
  const w = btcWorld({ broadcastFails: 'explorer down' });
  assert.equal((await w.r.step()).did, 'failed');
  assert.equal(w.store.pending.stage, 'sending', 'kept before it was sent');
  const again = btcWorld({ kept: w.store });
  const r = again.build();
  assert.equal((await r.step()).did, 'sent');
  assert.equal(again.built, 0, 'not built a second time');
  assert.deepEqual(again.broadcast, ['02000000deadbeef'], 'the same transaction');
});

test('a swap is made only when two looks in a row call for it: one odd reading of the balance is not acted on', async () => {
  const w = btcWorld();
  const c2 = rebalanceConfig({ FB_LP_REBALANCE: 'on', FB_LP_REBALANCE_VENUES: 'mayachain', FB_LP_REBALANCE_NODES_MAYACHAIN: 'https://a.example,https://b.example' });
  assert.equal(c2.confirmLooks, 2);
  let sats = 4e7, built = 0;
  const books = new Map([['https://a.example', [{ chain: 'ETH', address: VAULT, halted: false }, { chain: 'BTC', address: BTC_VAULT, halted: false }]], ['https://b.example', null]]);
  const fetchImpl = venueFetch({ books, quote: (q) => ({ inbound_address: BTC_VAULT, memo: `=:e:${q.get('destination')}`, expected_amount_out: '29800000', expiry: w.clock + 600 }) });
  const r = makeRebalancer({ cfg: c2, rate: async () => MARKET, inventory: async () => ({ ethWei: ETH(1), sats }), fetchImpl, now: () => w.clock, vaultHistory: async () => 9,
    btcBuild: async () => { built++; return { txid: 'cd'.repeat(32), hex: '02aa', fee: 300 }; }, btcBroadcast: async () => {}, btcStatus: async () => ({ confirmations: 0 }),
    ethBalance: async () => ETH(0.1), ethNonce: async () => 1, ethReceipt: async () => null, sendEth: async () => { throw new Error('no'); }, address: ETH_DEST, btcDestination: BTC_DEST, gasReserveWei: ETH(0.02),
    load: async () => null, save: async () => {}, log: () => {}, alert: () => {} });
  assert.equal((await r.step()).did, 'confirming'); assert.equal(built, 0);
  w.clock += 1000; sats = 2.8e6;                                  // the next look reads the sides in band again
  assert.equal((await r.step()).did, 'in band');
  w.clock += 1000; sats = 4e7;
  assert.equal((await r.step()).did, 'confirming', 'the count starts again');
  w.clock += 1000;
  assert.equal((await r.step()).did, 'sent'); assert.equal(built, 1);
});

test('a dry run in band still shows what a least-size swap would cost in each direction, with the vault checks, and sends nothing', async () => {
  const w = btcWorld({ mode: 'dry' });
  const books = new Map([['https://a.example', [{ chain: 'ETH', address: VAULT, router: '0xe3985E6b61b814F7Cdb188766562ba71b446B46d', halted: false }, { chain: 'BTC', address: BTC_VAULT, halted: false }]], ['https://b.example', null]]);
  const c = cfg({ FB_LP_REBALANCE: 'dry', FB_LP_REBALANCE_VENUES: 'mayachain', FB_LP_REBALANCE_NODES_MAYACHAIN: 'https://a.example,https://b.example' });
  const isEth = (q) => q.get('from_asset') === 'ETH.ETH';
  const fetchImpl = venueFetch({ books, quote: (q) => ({ inbound_address: isEth(q) ? VAULT : BTC_VAULT, memo: isEth(q) ? `=:b:${q.get('destination')}` : `=:e:${q.get('destination')}`, expected_amount_out: isEth(q) ? '420000' : '4180000', expiry: w.clock + 600 }) });
  const sent = [];
  const r = makeRebalancer({ cfg: c, rate: async () => MARKET, inventory: async () => ({ ethWei: ETH(1), sats: 2.8e6 }), fetchImpl, now: () => w.clock, vaultHistory: async () => 9, btcBuild: async () => { sent.push('b'); return {}; }, btcBroadcast: async () => { sent.push('c'); }, btcStatus: async () => ({}),
    ethBalance: async () => ETH(0.1), ethNonce: async () => 1, ethReceipt: async () => null, sendEth: async () => { sent.push('e'); }, address: ETH_DEST, btcDestination: BTC_DEST, gasReserveWei: ETH(0.02), load: async () => null, save: async () => {}, log: () => {}, alert: (a) => w.alerts.push(a) });
  assert.equal((await r.step()).did, 'in band');
  const probe = w.alerts.find((a) => /least size/.test(a.msg));
  assert.ok(probe && probe.eth2btc.vault === VAULT && probe.btc2eth.vault === BTC_VAULT, 'both directions quoted, each with its own vault');
  assert.ok(Number.isFinite(probe.eth2btc.costBps) && Number.isFinite(probe.btc2eth.costBps));
  assert.deepEqual(sent, [], 'nothing was sent');
});

test('nothing is swapped while a swap is open, in either direction, and it goes ahead once none is', async () => {
  const w = btcWorld();
  let quiet = false, built = 0;
  const c = cfg({ FB_LP_REBALANCE: 'on', FB_LP_REBALANCE_VENUES: 'mayachain', FB_LP_REBALANCE_NODES_MAYACHAIN: 'https://a.example,https://b.example' });
  const books = new Map([['https://a.example', [{ chain: 'ETH', address: VAULT, halted: false }, { chain: 'BTC', address: BTC_VAULT, halted: false }]], ['https://b.example', null]]);
  const fetchImpl = venueFetch({ books, quote: (q) => ({ inbound_address: BTC_VAULT, memo: `=:e:${q.get('destination')}`, expected_amount_out: '29800000', expiry: w.clock + 600 }) });
  const r = makeRebalancer({ cfg: c, rate: async () => MARKET, inventory: async () => ({ ethWei: ETH(1), sats: 4e7 }), fetchImpl, now: () => w.clock, vaultHistory: async () => 9, quiet: async () => quiet,
    btcBuild: async () => { built++; return { txid: 'ee'.repeat(32), hex: '02bb', fee: 300 }; }, btcBroadcast: async () => {}, btcStatus: async () => ({ confirmations: 0 }),
    ethBalance: async () => ETH(0.1), ethNonce: async () => 1, ethReceipt: async () => null, sendEth: async () => { throw new Error('no'); }, address: ETH_DEST, btcDestination: BTC_DEST, gasReserveWei: ETH(0.02), load: async () => null, save: async () => {}, log: () => {}, alert: () => {} });
  for (let i = 0; i < 3; i++) { assert.equal((await r.step()).did, 'quiet'); w.clock += 1000; }
  assert.equal(built, 0);
  quiet = true;
  assert.equal((await r.step()).did, 'sent'); assert.equal(built, 1);
});

test('with fresh addresses on, the ETH is unshielded to an address for this swap only and sent from it, the next swap uses the next one, and the shield is not held', async () => {
  const bal = { }, sent = [], unshielded = [], nonces = {};
  const fa = (i) => `0xf${String(i).padStart(39, '0')}`;
  const w = { clock: 2_000_000_000, store: null, alerts: [] };
  const books = new Map([['https://a.example', [{ chain: 'ETH', address: VAULT, router: '0xe3985E6b61b814F7Cdb188766562ba71b446B46d', halted: false }, { chain: 'BTC', address: BTC_VAULT, halted: false }]], ['https://b.example', null]]);
  const c = cfg({ FB_LP_REBALANCE_FRESH: 'on', FB_LP_REBALANCE_VENUES: 'mayachain', FB_LP_REBALANCE_NODES_MAYACHAIN: 'https://a.example,https://b.example' });
  assert.equal(c.fresh, true);
  const fetchImpl = venueFetch({ books, quote: (q) => ({ inbound_address: VAULT, memo: `=:b:${q.get('destination')}`, expected_amount_out: '828000', expiry: w.clock + 600 }) });
  const r = makeRebalancer({ cfg: c, rate: async () => MARKET, inventory: async () => ({ ethWei: ETH(8), sats: Math.round(2 / MARKET * 1e8) }), fetchImpl, now: () => w.clock, vaultHistory: async () => 9,
    unshield: async ({ units, to }) => { unshielded.push({ units, to }); bal[to] = (bal[to] || 0n) + BigInt(units) * 10n ** 10n; },
    ethBalance: async (a) => bal[a || ETH_DEST] ?? (a ? 0n : ETH(0.1)), ethNonce: async (a) => nonces[a] ?? 0, ethReceipt: async () => ({ status: '0x1' }),
    sendEth: async ({ to, value, memo, fi }) => { sent.push({ to, value, memo, fi }); nonces[fa(fi)] = (nonces[fa(fi)] || 0) + 1; return '0x' + 'f1'.repeat(32); },
    freshAddress: fa, address: ETH_DEST, btcDestination: BTC_DEST, gasReserveWei: ETH(0.02), load: async () => w.store, save: async (x) => { w.store = JSON.parse(JSON.stringify(x, (k, v) => (typeof v === 'bigint' ? String(v) : v))); }, log: () => {}, alert: (a) => w.alerts.push(a) });
  assert.equal((await r.step()).did, 'unshielding');
  assert.equal(unshielded[0].to, fa(0), 'unshielded to the first fresh address, not the pool account');
  assert.equal(r.holding(), false, 'the pool account\'s ETH is not held: the shield has nothing to leave alone');
  assert.equal((await r.step()).did, 'sent');
  assert.equal(sent[0].fi, 0); assert.equal(sent[0].to, VAULT);
  const want = ETH(0.3) + c.freshGasWei;
  assert.ok(bal[fa(0)] >= want && bal[fa(0)] < want + ETH(0.0006), 'the address got the swap and its gas, and not more than the relay\'s fee over');
  assert.equal((await r.step()).did, 'mined');
  assert.equal((await r.step()).did, 'swapped');
  assert.equal(w.store.fresh.next, 1);
  w.clock += 8000;
  assert.equal((await r.step()).did, 'unshielding');
  assert.equal(unshielded[1].to, fa(1), 'the next swap, the next address');
});

test('BTC sold with fresh addresses on: the memo names a fresh address, the ETH is waited for there and shielded from it, and the next swap uses the next address', async () => {
  const fa = (i) => `0xf${String(i).padStart(39, '0')}`;
  const w = { clock: 2_000_000_000, store: null, confs: 0, bal: {}, shielded: [], memos: [], built: 0 };
  const books = new Map([['https://a.example', [{ chain: 'ETH', address: VAULT, halted: false }, { chain: 'BTC', address: BTC_VAULT, halted: false }]], ['https://b.example', null]]);
  const c = cfg({ FB_LP_REBALANCE_FRESH: 'on', FB_LP_REBALANCE_VENUES: 'mayachain', FB_LP_REBALANCE_NODES_MAYACHAIN: 'https://a.example,https://b.example' });
  const fetchImpl = venueFetch({ books, quote: (q) => ({ inbound_address: BTC_VAULT, memo: `=:e:${q.get('destination')}`, expected_amount_out: '29800000', expiry: w.clock + 600 }) });
  const r = makeRebalancer({ cfg: c, rate: async () => MARKET, inventory: async () => ({ ethWei: ETH(1), sats: 4e7 }), fetchImpl, now: () => w.clock, vaultHistory: async () => 9,
    btcBuild: async ({ memo }) => { w.built++; w.memos.push(memo); return { txid: String(w.built).repeat(64).slice(0, 64), hex: '02cc', fee: 300 }; }, btcBroadcast: async () => {}, btcStatus: async () => ({ confirmations: w.confs }),
    ethBalance: async (a) => w.bal[a] ?? 0n, ethNonce: async () => 0, ethReceipt: async () => null, sendEth: async () => { throw new Error('no'); },
    freshAddress: fa, shieldFresh: async ({ fi, address }) => { w.shielded.push({ fi, address }); return { did: 'shielded' }; },
    address: ETH_DEST, btcDestination: BTC_DEST, gasReserveWei: ETH(0.02), load: async () => w.store, save: async (x) => { w.store = JSON.parse(JSON.stringify(x, (k, v) => (typeof v === 'bigint' ? String(v) : v))); }, log: () => {}, alert: () => {} });
  assert.equal((await r.step()).did, 'sent');
  assert.equal(w.memos[0], `=:e:${fa(0)}`, 'the ETH comes to a fresh address, not the pool account');
  assert.equal(w.store.fresh.next, 1, 'counted at once, so the next swap does not reuse it');
  assert.equal((await r.step()).did, 'pending');
  w.confs = 1;
  assert.equal((await r.step()).did, 'confirmed');
  assert.equal((await r.step()).did, 'arriving');
  assert.equal((await r.step()).did, 'waiting for the ETH'); assert.equal(w.shielded.length, 0);
  w.bal[fa(0)] = ETH(0.297);
  assert.equal((await r.step()).did, 'arrived');
  assert.equal((await r.step()).did, 'swapped'); assert.deepEqual(w.shielded, [{ fi: 0, address: fa(0) }]);
  assert.equal(w.store.pending, null);
  w.clock += 8000; w.confs = 0;
  assert.equal((await r.step()).did, 'sent'); assert.equal(w.memos[1], `=:e:${fa(1)}`, 'the next swap, the next address');
});

test('a Bitcoin send that waits is replaced by the same inputs at a higher fee, within the cap; whichever of the two confirms closes the swap', async () => {
  const w = { clock: 2_000_000_000, store: null, builds: [], broadcast: [], confirmed: new Set(), market: 1 };
  const books = new Map([['https://a.example', [{ chain: 'ETH', address: VAULT, halted: false }, { chain: 'BTC', address: BTC_VAULT, halted: false }]], ['https://b.example', null]]);
  const c = cfg({ FB_LP_REBALANCE_VENUES: 'mayachain', FB_LP_REBALANCE_NODES_MAYACHAIN: 'https://a.example,https://b.example', FB_LP_REBALANCE_BUMP_SECS: '600', FB_LP_REBALANCE_MAX_BUMPS: '2', FB_LP_REBALANCE_MAX_FEE_RATE: '20' });
  const fetchImpl = venueFetch({ books, quote: (q) => ({ inbound_address: BTC_VAULT, memo: `=:e:${q.get('destination')}`, expected_amount_out: '29800000', expiry: w.clock + 600 }) });
  let n = 0;
  const r = makeRebalancer({ cfg: c, rate: async () => MARKET, inventory: async () => ({ ethWei: ETH(1), sats: 4e7 }), fetchImpl, now: () => w.clock, vaultHistory: async () => 9,
    btcBuild: async ({ feeRate, inputs }) => { n++; w.builds.push({ feeRate: feeRate ?? 1, inputs }); return { txid: String(n).repeat(64).slice(0, 64), hex: `02${n}`, fee: 200 * (feeRate ?? 1), rate: feeRate ?? 1, inputs: inputs || [{ txid: 'aa'.repeat(32), vout: 0, value: 900000 }] }; },
    btcBroadcast: async (h) => { w.broadcast.push(h); }, btcStatus: async (id) => ({ confirmations: w.confirmed.has(id) ? 1 : 0 }), btcFeeRate: async () => w.market, btcInputsOf: async () => [{ txid: 'aa'.repeat(32), vout: 0, value: 900000 }],
    ethBalance: async () => ETH(0.1), ethNonce: async () => 0, ethReceipt: async () => null, sendEth: async () => { throw new Error('no'); }, address: ETH_DEST, btcDestination: BTC_DEST, gasReserveWei: ETH(0.02),
    load: async () => w.store, save: async (x) => { w.store = JSON.parse(JSON.stringify(x, (k, v) => (typeof v === 'bigint' ? String(v) : v))); }, log: () => {}, alert: () => {} });
  assert.equal((await r.step()).did, 'sent');
  const first = w.store.pending.txid;
  w.clock += 300; w.market = 8;
  assert.equal((await r.step()).did, 'pending'); assert.equal(w.builds.length, 1, 'not before the wait is long enough');
  w.clock += 400;
  assert.equal((await r.step()).did, 'pending');
  assert.equal(w.builds.length, 2); assert.equal(w.builds[1].feeRate, 11, 'a quarter over the market, and one more');
  assert.deepEqual(w.builds[1].inputs, [{ txid: 'aa'.repeat(32), vout: 0, value: 900000 }], 'the same coins, so the two cannot both be paid');
  assert.deepEqual(w.broadcast, ['021', '022']); assert.deepEqual(w.store.pending.replaced, [first]); assert.equal(w.store.pending.bumps, 1);
  w.clock += 700; w.market = 80;
  await r.step(); assert.equal(w.builds[2].feeRate, 20, 'never above the cap'); w.clock += 700;
  await r.step(); assert.equal(w.builds.length, 3, 'two bumps at most');
  w.confirmed.add(first);                                                  // the first one is the one that was mined after all
  assert.equal((await r.step()).did, 'confirmed');
  assert.equal((await r.step()).did, 'swapped'); assert.equal(w.store.pending, null);
});

test('a swap is closed only when the venue has paid out; a refund is said; the next swap waits the cooldown and for a deposit still being shielded', async () => {
  let paid = false, refund = false, settled = true;
  const w = { clock: 2_000_000_000, store: null, alerts: [], built: 0 };
  const books = new Map([['https://a.example', [{ chain: 'ETH', address: VAULT, halted: false }, { chain: 'BTC', address: BTC_VAULT, halted: false }]], ['https://b.example', null]]);
  const c = cfg({ FB_LP_REBALANCE_VENUES: 'mayachain', FB_LP_REBALANCE_NODES_MAYACHAIN: 'https://a.example,https://b.example' });
  const fetchImpl = venueFetch({ books, quote: (q) => ({ inbound_address: BTC_VAULT, memo: `=:e:${q.get('destination')}`, expected_amount_out: '29800000', expiry: w.clock + 600 }),
    status: () => (paid ? { stages: { outbound_signed: { completed: true }, swap_finalised: { completed: true } }, planned_out_txs: [{ refund }] } : { stages: { inbound_observed: { completed: true }, outbound_signed: { completed: false } } }) });
  const r = makeRebalancer({ cfg: c, rate: async () => MARKET, inventory: async () => ({ ethWei: ETH(1), sats: 4e7 }), fetchImpl, now: () => w.clock, vaultHistory: async () => 9, settled: async () => settled,
    btcBuild: async () => { w.built++; return { txid: String(w.built).repeat(64).slice(0, 64), hex: '02dd', fee: 300 }; }, btcBroadcast: async () => {}, btcStatus: async () => ({ confirmations: 1 }),
    ethBalance: async () => ETH(0.1), ethNonce: async () => 0, ethReceipt: async () => null, sendEth: async () => { throw new Error('no'); }, address: ETH_DEST, btcDestination: BTC_DEST, gasReserveWei: ETH(0.02),
    load: async () => w.store, save: async (x) => { w.store = JSON.parse(JSON.stringify(x, (k, v) => (typeof v === 'bigint' ? String(v) : v))); }, log: () => {}, alert: (a) => w.alerts.push(a) });
  assert.equal((await r.step()).did, 'sent');
  assert.equal((await r.step()).did, 'confirmed');
  for (let i = 0; i < 3; i++) { assert.equal((await r.step()).did, 'waiting for the venue'); w.clock += 600; }
  assert.ok(w.store.pending, 'still open: what it bought has not arrived');
  paid = true; refund = true;
  assert.equal((await r.step()).did, 'swapped');
  assert.ok(w.alerts.some((a) => /refunded the swap/.test(a.msg)), 'a refund is said');
  w.clock += 1000;
  assert.equal((await r.step()).did, 'wait', 'the next look waits out the cooldown');
  w.clock += 7500; settled = false;
  assert.equal((await r.step()).did, 'settling'); assert.equal(w.built, 1, 'nothing while a deposit is on its way into the pool');
  settled = true; w.clock += 200;
  assert.equal((await r.step()).did, 'sent'); assert.equal(w.built, 2);
});

test('the unshield is asked about again inside the pool\'s turn: a swap that started in between takes its notes first, and nothing is spent', async () => {
  let looks = 0, unshielded = 0;
  const w = { clock: 2_000_000_000, store: null };
  const books = new Map([['https://a.example', [{ chain: 'ETH', address: VAULT, router: '0xe3985E6b61b814F7Cdb188766562ba71b446B46d', halted: false }, { chain: 'BTC', address: BTC_VAULT, halted: false }]], ['https://b.example', null]]);
  const c = cfg({ FB_LP_REBALANCE_VENUES: 'mayachain', FB_LP_REBALANCE_NODES_MAYACHAIN: 'https://a.example,https://b.example' });
  const fetchImpl = venueFetch({ books, quote: (q) => ({ inbound_address: VAULT, memo: `=:b:${q.get('destination')}`, expected_amount_out: '828000', expiry: w.clock + 600 }) });
  const r = makeRebalancer({ cfg: c, rate: async () => MARKET, inventory: async () => ({ ethWei: ETH(8), sats: Math.round(2 / MARKET * 1e8) }), fetchImpl, now: () => w.clock, vaultHistory: async () => 9,
    quiet: async () => { looks++; return looks < 3; },                      // quiet at the look, a swap has started by the time the turn comes
    unshield: async () => { unshielded++; }, ethBalance: async () => ETH(0.1), ethNonce: async () => 0, ethReceipt: async () => null, sendEth: async () => { throw new Error('no'); },
    address: ETH_DEST, btcDestination: BTC_DEST, gasReserveWei: ETH(0.02), load: async () => w.store, save: async (x) => { w.store = JSON.parse(JSON.stringify(x, (k, v) => (typeof v === 'bigint' ? String(v) : v))); }, log: () => {}, alert: () => {} });
  assert.equal((await r.step()).did, 'quiet');
  assert.equal(unshielded, 0, 'no note was spent');
  assert.equal(w.store.pending, null, 'nothing was left half done');
});
