// Paying for a card from TAC held in Starfish beta, on the REAL pages, against an anvil fork of mainnet: the buyer deposits TAC on /starfish/, then on /shop/ opens a
// card listed in TAC, picks "Pay with Starfish TAC", and the page's own code makes the proof, posts the order and watches it. Four presses of Pay: one that arrives, two
// whose card is taken off sale while the payment is on its way, and one the balance cannot cover. The two pulled cards: one with the API's earlier rule, which drops the order before the money lands, so the page has to post
// it again (the page reloaded midway), and one with the rule in worker/src/shop-board.js, where the page is closed and the relay pays back alone. The third buy also
// signs in to Starfish from the shop, with nothing kept on the device.
// Stand-ins: the leader is local with stub block provers and the pool's verifiers accept anything (fork only); the order board is the API's own code in memory; the
// relay is its own solver class sending on the fork; the private route is a plain fetch (it has no relays to reach here); the seller is a test account that is given
// four Zombis on the fork. Nothing is sent to mainnet or to Tacit's servers; the fork only reads from our node.
//   WK_LIB=/path/to/lib.mjs WK_REPO=$PWD node tests/shop-starfish-fork.browser.mjs     (VIEM_FROM: a package.json beside an installed viem; SHOTS: screenshot folder)
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, extname } from 'node:path';
import { keccak_256 } from '@noble/hashes/sha3';
import { answerAsks } from './helpers/ask-sheet.mjs';
import * as C from '../dapp/shop/cards.js';
import { makeShopBoard, orderFinished } from '../worker/src/shop-board.js';
import * as R from '../worker-relay/src/lib/shop-solver.js';

for (const [k, v] of [['PRICE_TAC', '950'], ['PRICE_DAI', '1465'], ['PRICE_WSTETH', '0.8']]) process.env[k] ||= v;
const K = await import(process.env.WK_LIB);
const { out, sleep } = K;
const need = createRequire(process.env.VIEM_FROM || new URL('../worker-relay/package.json', import.meta.url));
const viem = need('viem'), { privateKeyToAccount } = need('viem/accounts');
const SHOTS = process.env.SHOTS || K.W;
const TAC = '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279', SHOP = C.CARDS_SHOP_V2, E18 = 10n ** 18n, ZERO32 = '0x' + '0'.repeat(64);
const PRICE = 100n * E18, DEPOSIT = '400', TRANSFER = '0x' + K.hex(keccak_256(new TextEncoder().encode('Transfer(address,address,uint256)')));
const RPC_HOSTS = ['tacit-node-gw.onrender.com', 'ethereum-rpc.publicnode.com', 'rpc.mevblocker.io', '1.rpc.thirdweb.com', 'ethereum-json-rpc.stakely.io',
  'eth-mainnet.nodereal.io', 'eth.drpc.org', '1rpc.io', 'eth-mainnet.public.blastapi.io', 'ethereum-mainnet.gateway.tatum.io'];
const DAPP = new URL('../dapp/', import.meta.url).pathname;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.webp': 'image/webp' };
const serve = () => new Promise((ok) => {
  const s = createServer((req, res) => {
    let p = decodeURIComponent(req.url.split('?')[0]);
    if (p.endsWith('/')) p += 'index.html';
    const f = join(DAPP, p);
    if (!f.startsWith(DAPP) || !existsSync(f) || !statSync(f).isFile()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': MIME[extname(f)] || 'application/octet-stream' }); res.end(readFileSync(f));
  });
  s.listen(0, '127.0.0.1', () => ok({ server: s, port: s.address().port }));
});

const t0 = Date.now(); const el = () => ((Date.now() - t0) / 1000).toFixed(0) + 's';
const num = (r) => BigInt(r && r !== '0x' ? r : 0), addr = (r) => '0x' + String(r).slice(-40), q = (v) => '0x' + BigInt(v).toString(16);
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
let fx, L, srv, browser, S, page, proxy, stopTick = () => {}, failed = false, solving = false;
const check = (name, ok, detail = '') => { out(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`); if (!ok) failed = true; };
const must = (name, ok, detail = '') => { check(name, ok, detail); if (!ok) throw new Error('cannot go on: ' + name); };
const txt = async (sel) => ((await page.textContent(sel).catch(() => '')) || '').replace(/\s+/g, ' ').trim();
const until = async (what, fn, ms = 300000, every = 2000, tell = null) => {
  const end = Date.now() + ms;
  for (let i = 1; Date.now() < end; i++) { const got = await fn(); if (got) return got; await sleep(every); if (tell && i % 8 === 0) out(`[${el()}]   waiting: ${what} | ${await tell()}`); }
  return null;
};
setTimeout(() => { out('global timeout'); K.killMine(); process.exit(8); }, 20 * 60_000).unref();
// a crash outside the steps below (a route's own handler) still stops the fork and the leader this run started
for (const ev of ['uncaughtException', 'unhandledRejection']) process.on(ev, (e) => { out('CRASH', String(e?.stack || e).split('\n').slice(0, 4).join(' | ')); K.killMine(); process.exit(1); });

try {
  fx = await K.startAnvil(); await K.stubVerifiers(fx); proxy = await K.startProxy(); stopTick = fx.ticker();
  L = await K.startLeader(fx, { fresh: true, tag: 'shopsf' });
  out(`[${el()}] fork and local leader up, node height`, L.height);
  const send = async (from, to, data) => {
    const h = await fx.rpc('eth_sendTransaction', [{ from, to, data }]);
    for (;;) { const rc = await fx.rpc('eth_getTransactionReceipt', [h]); if (rc) { if (rc.status !== '0x1') throw new Error(`reverted: ${to} ${data.slice(0, 10)}`); return rc; } await sleep(200); }
  };
  const tacOf = async (a) => num(await fx.call(TAC, C.nftBalanceData(a)));
  const ownerOf = async (tokenId) => addr(await fx.call(C.ZOMBI, C.ownerOfData(tokenId)));

  // ── a seller with four Zombis on the shelf at 100 TAC, signed and posted as the shop does ──
  const seller = K.mkWallet('shopsf-seller-' + Date.now()), sellerAcct = privateKeyToAccount('0x' + K.hex(seller.priv));
  await fx.rpc('anvil_setBalance', [seller.address, q(10n * E18)]);
  const tokens = [];
  for (let id = 1n; tokens.length < 4 && id < 1200n; id++) {
    const r = await fx.call(C.ZOMBI, C.ownerOfData(id)).catch(() => null);
    if (!r || num(r) === 0n) continue;
    const holder = addr(r);
    if ((await fx.rpc('eth_getCode', [holder, 'latest'])) !== '0x') continue;
    await fx.rpc('anvil_setBalance', [holder, q(10n * E18)]);
    await send(holder, C.ZOMBI, '0x23b872dd' + K.word(holder) + K.word(seller.address) + K.word(id));
    tokens.push(id);
  }
  must('four Zombis in the seller\'s wallet', tokens.length === 4, tokens.join(', '));
  await send(seller.address, C.ZOMBI, C.setApprovalForAllData(SHOP));
  const feeBps = num(await fx.call(SHOP, C.feeBpsData())), nonce = num(await fx.call(SHOP, C.minNonceData(seller.address)));
  const expiry = BigInt(Math.max(await fx.now(), Math.floor(Date.now() / 1000)) + 30 * 86400);
  const cards = [];
  for (const tokenId of tokens) {
    const asked = C.decodeRoyalty(await fx.call(SHOP, C.royaltyOnData(C.ZOMBI, tokenId, PRICE)));
    const listing = { collection: C.ZOMBI, tokenId, seller: seller.address, priceTac: PRICE, priceEth: 0n, tacCommit: ZERO32, ethCommit: ZERO32, payTo: seller.address, expiry, nonce, feeBps,
      royaltyBps: C.royaltyBpsFor([{ price: PRICE, asked: asked?.amount || 0n }]) };
    const sig = await sellerAcct.signTypedData(C.listingTyped(listing, SHOP, 1));
    await send(seller.address, SHOP, C.postData(listing, sig));
    cards.push({ tokenId, listing, sig, id: (await fx.call(SHOP, C.listingIdData(listing))).toLowerCase() });
  }
  const rows = C.listingRows(cards.map((c) => ({ id: c.id, listing: c.listing, sig: c.sig })));

  // ── a buyer with TAC (Solady's balance slot) ──
  const buyer = K.mkWallet('shopsf-buyer-' + Date.now()), buyerAcct = privateKeyToAccount('0x' + K.hex(buyer.priv));
  await fx.rpc('anvil_setBalance', [buyer.address, q(50n * E18)]);
  await fx.rpc('anvil_setStorageAt', [TAC, '0x' + K.hex(keccak_256(Buffer.from(buyer.address.slice(2) + '0000000000000000' + '87a211a2', 'hex'))), '0x' + K.word(1000n * E18)]);
  must('the buyer holds 1000 TAC', (await tacOf(buyer.address)) === 1000n * E18);
  const [to1, to2, to3, to4] = [1, 2, 3, 4].map((n) => K.mkWallet(`shopsf-to${n}-` + Date.now()).address);

  // ── the order board (the API's code) and the relay (its solver class) ──
  const memKv = () => { const m = new Map(); return { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } }; };
  const board = makeShopBoard({ kv: memKv(), shop: C.CARDS_SHOP, shopV2: SHOP });
  const relayAcct = privateKeyToAccount('0x' + K.hex(K.mkWallet('shopsf-relay').priv));
  await fx.rpc('anvil_setBalance', [relayAcct.address, q(100n * E18)]);
  const chain = viem.defineChain({ id: 1, name: 'fork', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [K.ANVIL_URL] } } });
  const pub = viem.createPublicClient({ chain, transport: viem.http(K.ANVIL_URL) }), wal = viem.createWalletClient({ chain, transport: viem.http(K.ANVIL_URL), account: relayAcct });
  const shopCall = (x, f) => ({ address: R.isRoyaltyShop(x) ? SHOP : C.CARDS_SHOP, abi: R.shopAbi(x), ...f(x) });
  const simulate = async (x, f) => { const base = { ...shopCall(x, f), account: relayAcct }; await pub.simulateContract(base); return (await pub.estimateContractGas(base)) * 12n / 10n; };
  const boxOf = async (order) => addr(await fx.call(SHOP, C.boxOfData(order)));
  const sentByRelay = [], dropped = [], looked = [];
  let rule = 'earlier';   // what takes an order off the board: the API's earlier rule, or the one in this branch
  const solver = R.makeShopSolver({
    listOrders: () => board.list(50),
    simulateFill: (x) => simulate(x, R.fillCall),
    simulateRefund: (x) => simulate(x, R.refundCall),
    gasPrice: () => pub.getGasPrice(),
    send: async (x, kind, gas) => {
      const hash = await wal.writeContract({ ...shopCall(x, kind === 'fill' ? R.fillCall : R.refundCall), gas });
      const rc = await pub.waitForTransactionReceipt({ hash, pollingInterval: 300 });
      if (rc.status !== 'success') throw new Error(`${kind} reverted`);
      sentByRelay.push({ kind, recipient: x.order.recipient }); return hash;
    },
    // off the board only when the chain says the order is finished (what the API's /shop/done does)
    clear: async (x) => {
      const box = await boxOf(x.order), held = await tacOf(box), now = await fx.now();
      const finished = rule === 'earlier'
        ? held === 0n && (C.decodeBool(await fx.call(SHOP, C.doneData(x.order.listing))) === true || now > Number(x.order.deadline))
        : orderFinished({ empty: held === 0n, collected: (await fx.rpc('eth_getCode', [box, 'latest'])) !== '0x', deadline: x.order.deadline }, now);
      looked.push({ recipient: x.order.recipient, held, finished, rule });
      if (finished) { await board.remove(x.id); dropped.push({ recipient: x.order.recipient, held, rule }); out(`[${el()}]   board: order dropped by the ${rule} rule, box holding ${Number(held) / 1e18} TAC`); }
    },
    boxHolds: async (x) => tacOf(await boxOf(x.order)),
    maxGasWei: 10n ** 17n, retryMs: 3000, log: (s) => out(`[${el()}]   relay: ${s}`),
  });

  // ── the pages ──
  srv = await serve();
  const base = `http://127.0.0.1:${srv.port}`;
  browser = await K.launch();
  const sess = await K.openSession(browser, { settings: {}, payer: buyer, pageUrl: `${base}/shop/` }); S = sess.S; page = sess.page; const ctx = sess.ctx;
  await ctx.exposeFunction('__typed', async (json) => buyerAcct.signTypedData(JSON.parse(json)));
  await ctx.addInitScript(() => {
    window.__pops = []; new MutationObserver((l) => l.forEach((m) => m.addedNodes.forEach((x) => { if (x.classList?.contains('rpop')) window.__pops.push(x.textContent.replace(/\s+/g, ' ').trim()); }))).observe(document, { childList: true, subtree: true });
    if (location.pathname.startsWith('/starfish/')) (globalThis.__tacitV2 ||= {}).routeFetch = (u, i) => fetch(u, i);
    if (navigator.serviceWorker) navigator.serviceWorker.register = () => new Promise(() => {});
    const w = window.ethereum;
    if (w) { const inner = w.request; w.request = async (a) => (a?.method === 'eth_signTypedData_v4' ? window.__typed(a.params[1]) : inner(a)); }
  });
  const cors = { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
  const forward = (target) => async (route) => {
    const r = route.request(), u = new URL(r.url());
    try {
      const url = target === 'leader' ? K.LEADER_URL + u.pathname.replace(/^\/v2-beta/, '') + u.search : K.PROXY_URL;
      const res = await fetch(url, { method: r.method(), headers: r.method() === 'POST' ? { 'content-type': 'application/json' } : {}, body: r.method() === 'POST' ? r.postData() : undefined });
      await route.fulfill({ status: res.status, headers: cors, body: Buffer.from(await res.arrayBuffer()) });
    } catch { await route.abort().catch(() => {}); }
  };
  const posted = [], posts = []; let onPost = async () => {};
  const shopApi = async (route) => {
    const r = route.request(), u = new URL(r.url()), reply = (status, body) => route.fulfill({ status, headers: cors, body: JSON.stringify(body) });
    if (u.pathname === '/shop/order' && r.method() === 'POST') {
      const entry = JSON.parse(r.postData()), res = await board.post(entry, { client: 'test' });
      out(`[${el()}]   board: order ${res.ok ? (res.existing ? 'again' : 'taken') : 'refused: ' + res.error}`);
      if (res.ok) posts.push(entry.order.recipient);
      if (res.ok && !res.existing) { posted.push(entry); await onPost(entry); }
      return reply(res.ok ? 200 : 400, res);
    }
    if (u.pathname === '/shop/listings') return reply(200, { ok: true, listings: Number(u.searchParams.get('cursor') || 0) ? [] : rows, next: null });
    // what buying earns, as the API says it: a Zombi usually goes for 40 TAC, so one at 100 brings back the most a card can, 10 TAC
    if (u.pathname === '/shop/points') return reply(200, { on: true, lastDay: 20898, fair: { zombi: { wei: String(40n * E18), known: true } }, recent: [] });
    return reply(404, { ok: false, error: 'not served in this test' });
  };
  await ctx.route((u) => u.host === 'api.tacit.finance' && !u.pathname.startsWith('/v2-beta'), shopApi);
  await ctx.route((u) => u.host === 'api.tacit.finance' && u.pathname.startsWith('/v2-beta'), forward('leader'));
  await ctx.route((u) => RPC_HOSTS.includes(u.host), forward('rpc'));
  await answerAsks(page, { accept: true, onText: (t) => S.dialogs.push(t.replace(/\s+/g, ' ')) });

  // ── deposit TAC on the Starfish page ──
  await page.goto(`${base}/starfish/?asset=tac`);
  const goText = () => txt('#sfc-go');
  for (let i = 0; i < 8 && !/^Deposit$/.test(await goText()); i++) { await page.click('#sfc-go').catch(() => {}); await page.waitForTimeout(6000); out(`[${el()}] connect: button reads "${await goText()}" | ${await txt('#sfc-say')}`); }
  must('the Starfish wallet opened on its page', /^Deposit$/.test(await goText()), await goText());
  const h0 = num(await fx.core('height()'));
  await page.click('[data-tab="deposit"]'); await page.fill('#sfc-amt', DEPOSIT); await page.waitForTimeout(1500); await page.click('#sfc-go');
  must('the TAC deposit landed in a block', await until('the deposit', async () => num(await fx.core('height()')) > h0, 300000, 3000, async () => `say: ${await txt('#sfc-say')} | leader: ${L.tail(1)[0] || ''}`));
  await fx.advance(1300); await S.skew(1300);
  await until('the balance', async () => { await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); return /\b(29\d|300)\b/.test(await txt('#sfc-bal')); }, 90000, 3000);
  out(`[${el()}] deposited; balance line: ${await txt('#sfc-bal')}`);
  await page.click('[data-tab="receive"]');
  const pageEnds = await until('the address on the Starfish page', async () => (await txt('#sfc-id .t2-check b')) || null, 30000, 500);

  // ── from here the shop page; its private route has no relays to reach, so it fetches plainly ──
  await ctx.route((u) => u.pathname === '/private-route.js' && !u.search.includes('real=1'), (route) => route.fulfill({ status: 200, headers: { 'content-type': 'text/javascript' },
    body: "export * from '/private-route.js?real=1';\nexport const apiFetch = () => (u, i) => fetch(u, i);\nexport const walletRpcFetch = () => (u, i) => fetch(u, i);\n" }));
  solving = true;
  const relayLoop = (async () => { while (solving) { try { await solver.pass(); } catch (e) { out('relay loop:', String(e.message || e).slice(0, 200)); } await sleep(2000); } })();

  // opens a card's page, picks Starfish, fills the address and presses Pay; returns once the page says the payment is under way, or says why not
  const buy = async (card, to, shot, { forget = false } = {}) => {
    await page.goto(`${base}/shop/?buy=${card.tokenId}#zombi/${card.tokenId}`);
    if (forget) await page.evaluate(() => import('/starfish/wallet/remember.js').then((m) => m.forget()));   // as on a device that never opened Starfish
    const open = `button[data-pick="${card.id}"][data-with="private"]`;
    await page.waitForSelector(open, { timeout: 180000 }); await page.click(open);
    await page.waitForSelector('#buyform input[value="starfish"]', { state: 'attached', timeout: 30000 });
    const ways = await page.$$eval('#buyform input[name="way"]', (a) => a.map((x) => x.value));
    check('the private ways for a TAC card: Starfish, then the Tacit chain', JSON.stringify(ways) === '["starfish","chain"]', JSON.stringify(ways));
    await page.click('#buyform label.way:has(input[value="starfish"])');
    await page.fill('#cto', to); await page.waitForTimeout(800);
    check('the button names the price', (await txt('#paygo')) === 'Pay 100 TAC from Starfish', await txt('#paygo'));
    check('the panel says what it brings back', /Earn up to 10 TAC back/.test(await txt('#cearn')), await txt('#cearn'));
    await page.screenshot({ path: `${SHOTS}/${shot}-1-panel.png` });
    S.dialogs.length = 0;
    await page.click('#paygo');
    let shown = false;
    const state = await until('the payment to be sent', async () => {
      const note = await txt('#cnote'), banner = await txt('#bought');
      if (!shown && /Making the proof/.test(note)) { shown = true; out(`[${el()}]   stepper: ${await txt('#cstep')}`); await page.screenshot({ path: `${SHOTS}/${shot}-2-proving.png` }); }
      if (/Paying for|Paid for|Yours:|no longer for sale|Looking for your payment/.test(banner)) return { banner };
      // read in one go: the note turns to its error between two reads
      const bad = await page.evaluate(() => document.querySelector('#cnote.bad')?.textContent || '');
      if (bad.trim()) return { error: bad.replace(/\s+/g, ' ').trim() };
      return null;
    }, 420000, 1000, async () => `note: ${await txt('#cnote')} | step: ${await txt('#cstep .on')}`);
    out(`[${el()}] asked: ${S.dialogs.join(' || ') || '(nothing)'}`);
    if (state?.banner) { out(`[${el()}] banner: ${state.banner}`); await page.screenshot({ path: `${SHOTS}/${shot}-3-sent.png` }); }
    return state || {};
  };
  const sent = async (...a) => { const r = await buy(...a); must('the page sent the payment', !!r.banner, r.banner ? '' : r.error || 'no word from the page'); return r.banner; };
  // which Starfish wallet the sheet says pays: the last 8 characters of its address, as the Starfish page shows them under "Check"
  const from = () => (S.dialogs.join(' ').match(/Paid from: the Starfish wallet of \S+ \(address ends ([0-9a-f]{4} [0-9a-f]{4})\)/) || [])[1];
  const paidIn = async (box) => (await fx.rpc('eth_getLogs', [{ address: TAC, fromBlock: q(K.FORK_BLOCK + 1), toBlock: 'latest', topics: [TRANSFER, null, '0x' + K.word(box)] }])).map((l) => num(l.data));
  const kept = () => page.evaluate(() => JSON.parse(localStorage.getItem('tacit-shop-starfish') || '[]').map((r) => ({ sent: r.sent, unsure: !!r.unsure, to: r.to })));

  // ── buy 1: it arrives ──
  const sellerBefore = await tacOf(seller.address);
  await sent(cards[0], to1, 'sf-buy1');
  const starfishWallet = from();
  check('the sheet names the wallet the Starfish page shows', !!pageEnds && starfishWallet === pageEnds, `${starfishWallet} on the sheet, ${pageEnds} on the Starfish page`);
  check('the sheet named the price, the address and the fee', /Pay 100 TAC from Starfish\./.test(S.dialogs.join(' ')) && S.dialogs.join(' ').includes(to1) && /Starfish fee: about [\d.]+ TAC/.test(S.dialogs.join(' ')));
  check('the address holds the card', !!(await until('the card', async () => same(await ownerOf(cards[0].tokenId), to1), 240000, 2000, async () => `banner: ${await txt('#bought')}`)), await ownerOf(cards[0].tokenId));
  check('the page says it is theirs', !!(await until('the page to see it', async () => /Yours:/.test(await txt('#bought')), 90000)), await txt('#bought'));
  check('and what comes back, with the coins', /\+10 TAC back to that address once it has held the card 3 days/.test(await txt('#bought')) && !!(await until('the coins', async () => page.evaluate(() => window.__pops.some((x) => /^\+10\s*TAC$/.test(x))), 10000, 500)), await txt('#bought'));
  await page.screenshot({ path: `${SHOTS}/sf-buy1-4-arrived.png` });
  const box1 = await boxOf(posted[0].order), in1 = await paidIn(box1);
  check('the box was paid once, exactly the price', in1.length === 1 && in1[0] === PRICE, in1.map((v) => Number(v) / 1e18).join(', ') + ' TAC');
  check('nothing left in the box, nothing over to the recipient', (await tacOf(box1)) === 0n && (await tacOf(to1)) === 0n);
  check('the seller was paid', (await tacOf(seller.address)) > sellerBefore, `${Number((await tacOf(seller.address)) - sellerBefore) / 1e18} TAC`);
  check('the relay filled it', sentByRelay.some((s) => s.kind === 'fill' && same(s.recipient, to1)));
  check('nothing is left waiting on this device', (await kept()).length === 0, JSON.stringify(await kept()));

  // ── buys 2 and 3: the card is taken off sale as the order is posted, before the payment has landed ──
  const pulled = new Set();
  const pull = (card, to) => async (entry) => {
    if (!same(entry.order.recipient, to) || pulled.has(to)) return;     // once: the page may post the same order again
    pulled.add(to); await send(seller.address, SHOP, C.cancelData(card.listing)); out(`[${el()}]   the seller took Zombi #${card.tokenId} off sale`);
    // the board answers only once the relay has looked at the empty order, so it has had its chance to drop it before the money can land
    await until('the relay to look at the order', async () => looked.some((l) => same(l.recipient, to)), 30000, 300);
  };
  const paidBack = (to) => until('the refund', async () => (await tacOf(to)) === PRICE, 300000, 2000, async () => `banner: ${await txt('#bought')}`);
  const refunded = (to) => sentByRelay.some((s) => s.kind === 'refund' && same(s.recipient, to));
  const dismiss = async (sel) => { await page.click(sel); await page.waitForTimeout(1000); check('Dismiss clears it', (await kept()).length === 0 && !/paid back/.test(await txt('#bought')), await txt('#bought')); };

  // ── buy 2: the earlier rule drops the order while its box is empty; the page, reloaded, posts it again once the money is in ──
  await fx.advance(1300); await S.skew(1300);
  onPost = pull(cards[1], to2);
  await sent(cards[1], to2, 'sf-buy2');
  out(`[${el()}] kept on this device: ${JSON.stringify(await kept())}`);
  await page.reload();
  check('after a reload the order is still watched', !!(await until('the banner after a reload', async () => (await txt('#bought')) || null, 60000)), await txt('#bought'));
  check('the address got the price back', !!(await paidBack(to2)), `${Number(await tacOf(to2)) / 1e18} TAC`);
  check('the order had been dropped with its box empty, and the page posted it again', dropped.some((d) => same(d.recipient, to2) && d.held === 0n) && posts.filter((r) => same(r, to2)).length >= 2, `${posts.filter((r) => same(r, to2)).length} posts`);
  check('the relay paid it back', !!(await until('the relay\'s own word', async () => refunded(to2), 15000, 300)));      // it says so once it has its receipt, a moment after the money is there
  check('the page says it was paid back', !!(await until('the page to see it', async () => /Your TAC was paid back/.test(await txt('#bought')), 90000)), await txt('#bought'));
  check('the open card view says so too', !!(await until('the card view', async () => /Your TAC was paid back/.test(await txt('.cm-sale')), 30000)), await txt('.cm-sale'));
  await page.screenshot({ path: `${SHOTS}/sf-buy2-4-returned.png` });
  check('the card stayed with the seller', same(await ownerOf(cards[1].tokenId), seller.address));
  await dismiss('.cm-sale [data-sfdismiss]');

  // ── buy 3: this branch's rule, and nobody watching: the page is closed once the payment is sent ──
  rule = 'fixed';
  await fx.advance(1300); await S.skew(1300);
  onPost = pull(cards[2], to3);
  const signs = S.signs.length;
  await sent(cards[2], to3, 'sf-buy3', { forget: true });
  check('with nothing kept, the shop had the wallet sign for Starfish, and opened the same one', S.signs.length > signs && from() === starfishWallet, `${S.signs.length - signs} signatures, ${from()}`);
  await page.goto('about:blank');
  check('with the page closed, the address got the price back', !!(await until('the refund', async () => (await tacOf(to3)) === PRICE, 240000, 2000)), `${Number(await tacOf(to3)) / 1e18} TAC`);
  check('the order stayed on the board until its box was taken from', !dropped.some((d) => same(d.recipient, to3) && d.held === 0n && d.rule === 'fixed' && !refunded(to3)) && posts.filter((r) => same(r, to3)).length === 1 && refunded(to3), `${posts.filter((r) => same(r, to3)).length} post`);
  check('and is dropped after the refund', !!(await until('the drop', async () => dropped.some((d) => same(d.recipient, to3)), 30000)));
  await page.goto(`${base}/shop/?later#zombi/${cards[2].tokenId}`);
  check('on the next visit the page says it was paid back', !!(await until('the banner', async () => /Your TAC was paid back/.test(await txt('#bought')), 120000)), await txt('#bought'));
  await page.screenshot({ path: `${SHOTS}/sf-buy3-4-returned.png` });
  await page.keyboard.press('Escape'); await page.waitForTimeout(500);
  await dismiss('#bought [data-sfdismiss]');

  // ── press 4: what is left cannot cover another card ──
  onPost = async () => {};
  await fx.advance(1300); await S.skew(1300);
  const before = posts.length, poor = await buy(cards[3], to4, 'sf-buy4');
  check('the page says the wallet holds too little, and nothing was sent', /The Starfish wallet of 0x[0-9a-f]{4}…[0-9a-f]{4} holds [\d.]+ TAC\. This card takes 100 TAC/i.test(poor.error || '') && posts.length === before && !S.dialogs.length, poor.error || poor.banner);
  await page.screenshot({ path: `${SHOTS}/sf-buy4-short.png` });
  await page.click('#cnote [data-sfswitch]');
  check('another account can be asked for', !!(await until('the note', async () => /Switch your wallet to the account/.test(await txt('#cnote')), 30000)), await txt('#cnote'));
  solving = false; await relayLoop;

  out('page errors', S.errors, '| csp', S.csp, '| hosts refused', [...S.blocked.entries()]);
  check('no page errors', S.errors.length === 0, S.errors.join(' || '));
  check('nothing refused by the page\'s own policy', S.csp.length === 0, S.csp.slice(0, 4).join(' || '));
} catch (e) {
  failed = true;
  out('SCRIPT ERROR', e.stack?.split('\n').slice(0, 5).join(' | '));
  try { await page?.screenshot({ path: `${SHOTS}/sf-error.png` }); out('leader log tail:', L?.tail(10)); out('page errors', S?.errors, 'console', S?.consoleAll.slice(-12), 'failed requests', (S?.failed || []).slice(-8)); } catch { /* none */ }
} finally {
  solving = false;
  stopTick();
  try { await S?.close(); } catch { /* gone */ }
  try { proxy?.close(); } catch { /* gone */ }
  await K.cleanup(browser, srv, fx, L);
  out(failed ? 'RESULT: FAILED' : 'RESULT: all checks passed');
  setTimeout(() => process.exit(failed ? 1 : 0), 500);
}
