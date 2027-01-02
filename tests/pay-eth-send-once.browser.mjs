// /pay/eth and the ETH panel of /sats in a real browser: a private payment nobody answered for, pressed again, is that same payment, and they get it once.
//   send      to an 0x address: the relay took it while its answer was lost; the page is loaded afresh before the second press
//   private   to a Tacit user, still waiting for its block at the second press
//   withdraw  the whole balance from the Withdraw form: nothing is left to pay with, and the same press is still taken
//   link      a payment link: asked for again it is the same link, with one payment in it; then the link is taken, and that answer is lost too
//   token     a token's own two forms on /pay/eth (USDC): a withdrawal, then a payment to a Tacit user
//   sats      the panel on /sats: a withdrawal, whose confirmation says it was pressed before
// The pages are the ones that ship, under their own content-security policy. The pool, its chain and its relay are small ones that can lose what they say, and the proof is a stand-in: nothing
// leaves the machine.
//   PLAYWRIGHT=<path to playwright-core> [SHOTS=<dir>] [ONLY=send|private|withdraw|link|token|sats] [DAPP=<dir>] node tests/pay-eth-send-once.browser.mjs

import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { extname, join, normalize } from 'node:path';
import { direct } from './direct-route.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core');
const { keccak_256, hexToBytes } = await import('../dapp/vendor/tacit-deps.min.js');
const { poseidon2, poseidon3, poseidon4, poseidon5, poseidon7 } = await import('../dapp/vendor/tacit-poseidon.min.js');
const { makeEvmPoolZk, poolAsset } = await import('../dapp/evm-pool-zk.js');
const { evmPoolKeys, sealNote, openNote } = await import('../dapp/evm-pool-wallet.js');
const DAPP = process.env.DAPP || new URL('../dapp/', import.meta.url).pathname;
const TYPES = { '.js': 'text/javascript', '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
// the proof: the real statement, and a proof of nothing (the small relay below reads the statement)
const PROVER = `import { publicSignals } from '/evm-pool-zk.js';
self.onmessage = ({ data: m }) => self.postMessage({ id: m.id, ok: true, ...(m.op === 'prove' ? { proof: { pi_a: ['1', '2', '1'], pi_b: [['3', '4'], ['5', '6'], ['1', '0']], pi_c: ['7', '8', '1'] }, publicSignals: publicSignals(m.input) } : {}) });`;
const server = createServer((r, res) => {
  const path = decodeURIComponent(new URL(r.url, 'http://x').pathname);
  let f = normalize(join(DAPP, path));
  if (!f.startsWith(normalize(DAPP))) { res.writeHead(403); return res.end(); }
  if (path === '/evm-pool-prove-worker.js') { res.writeHead(200, { 'content-type': TYPES['.js'] }); return res.end(PROVER); }
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
  if (!existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' });
  res.end(readFileSync(f));
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;

let fails = 0;
const ok = (c, m) => { if (!c) fails++; console.log(c ? 'ok  ' : 'FAIL', m); };
const P = { 2: poseidon2, 3: poseidon3, 4: poseidon4, 5: poseidon5, 7: poseidon7 }, zk = makeEvmPoolZk({ poseidon: (xs) => P[xs.length](xs) });
const RELAYER = '0x' + 'a1'.repeat(20), E15 = 10n ** 15n, FEE = 2n * 10n ** 14n;
// a pool, its relay's path, the block its history begins in, what the relay takes, and what a note of 1 is
const ETH = { pool: '0x000000c2A20657CE25f2Ba99737933D031AFBEE9', token: '0x' + '00'.repeat(20), slug: '1', start: 26069245, fee: FEE, unit: E15 };
const USDC = { pool: '0x6C0be904750Fe1b50cd7207cc94731642d99e908', token: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', slug: '1-xa0b86991c6', start: 26264051, fee: 20_000n, unit: 1_000_000n };
const lc = (x) => String(x).toLowerCase(), w64 = (x) => BigInt.asUintN(256, BigInt(x)).toString(16).padStart(64, '0'), bytes = (h) => Buffer.from(String(h ?? '').replace(/^0x/, ''), 'hex');
const topic = (s) => '0x' + Buffer.from(keccak_256(new TextEncoder().encode(s))).toString('hex'), sel = (s) => topic(s).slice(0, 10);
const TRANSACT = topic('Transact(bytes32,bytes32,bytes32,bytes32,uint256,bytes32,address,int256,address,uint256,bytes,bytes)'), ROOT = sel('rootSize(bytes32)'), SPENT = sel('isSpent(bytes32[])');
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS' };
const json = (r, body, status = 200) => r.fulfill({ status, contentType: 'application/json', headers: CORS, body: JSON.stringify(body) });
const keysOf = (hex) => evmPoolKeys(zk, hexToBytes(hex)), newKey = () => '1' + randomBytes(32).toString('hex').slice(1), fresh = () => '0x' + randomBytes(20).toString('hex');

// A chain with the pool on it and its relay. `W.relay`: what becomes of the payments handed to the relay, one after the other, the last one again for all after it:
//   ok     taken, and in a block at once          lost   taken, and the answer is lost; it waits for W.mine()          never   the request does not arrive
function chain({ pool: POOL, token, slug, start: START, fee: FEE }) {
  const ASSET = poolAsset({ chainId: 1n, pool: POOL, token });
  const tree = zk.incTree(), sizeOf = new Map([[tree.root, 0]]), logs = [], spent = new Set(), W = { slug, relay: ['ok'], waiting: [], posts: 0, block: START, paid: [], taken: 0 };
  W.transact = ({ out, memo = [null, null], nf = [0n, 0n], to = 0, ext = 0n, fee = 0n }) => {
    const b = W.block += 6, at = tree.size,      // (a block after the head as it was told, as a chain's is)
       tx = '0x' + w64(0xabc000 + b), m = memo.map((x) => Buffer.from(x ?? []).toString('hex')), pad = (h) => h + '0'.repeat((64 - (h.length % 64)) % 64), m0 = w64(m[0].length / 2) + pad(m[0]);
    if (out.some((x) => BigInt(x) !== 0n)) { tree.append(out.map(BigInt)); sizeOf.set(tree.root, tree.size); }
    nf.forEach((x) => x && spent.add(String(x)));
    if (ext < 0n) W.paid.push({ to: lc(to), v: -ext, tx });
    logs.push({ address: POOL, blockNumber: '0x' + b.toString(16), transactionHash: tx, logIndex: '0x0', transactionIndex: '0x0', topics: [TRANSACT, '0x' + w64(nf[0]), '0x' + w64(nf[1])],
      data: '0x' + [out[0], out[1], at, tree.root, to, ext, RELAYER, fee, 320, 320 + m0.length / 2].map(w64).join('') + m0 + w64(m[1].length / 2) + pad(m[1]) });
    return tx;
  };
  W.deposit = (keys, value) => { const o = sealNote(zk, { to: { V: keys.V, A: keys.A, N: keys.N }, value, asset: ASSET }); W.transact({ out: [o.leaf, 5n], memo: [o.memo, null], ext: value }); };
  // what these keys hold: their notes the pool has not spent
  W.holds = (keys) => logs.flatMap((l) => {
    const d = l.data.slice(2), word = (i) => BigInt('0x' + d.slice(i * 64, i * 64 + 64)), at = Number(word(2));
    return [0, 1].map((k) => { const o = Number(word(8 + k)) * 2, n = Number(BigInt('0x' + d.slice(o, o + 64))) * 2, memo = bytes(d.slice(o + 64, o + 64 + n)); if (!n) return 0n;
      const x = openNote(zk, keys, { memo: new Uint8Array(memo), leaf: word(k), asset: ASSET }); return x && !spent.has(String(zk.nullifier(x.nk, word(k), at + k))) ? BigInt(x.v) : 0n; });
  }).reduce((a, v) => a + v, 0n);
  const nfs = (tx) => [7, 8].map((i) => tx.publicInputs[i]).filter((x) => x !== '0');
  const land = (tx) => (nfs(tx).some((x) => spent.has(x)) ? null      // (the pool counts one spend of a note: the second reverts)
    : W.transact({ out: [9, 10].map((i) => BigInt(tx.publicInputs[i])), memo: [bytes(tx.memo0), bytes(tx.memo1)], nf: [7, 8].map((i) => BigInt(tx.publicInputs[i])), to: tx.recipient, ext: BigInt(tx.extAmount), fee: BigInt(tx.fee) }));
  W.mine = () => W.waiting.splice(0).map(land);
  W.node = (m, p = []) => {
    if (m === 'eth_chainId') return '0x1';
    if (m === 'eth_blockNumber') return '0x' + (W.block + 5).toString(16);
    if (m === 'eth_getLogs') { const f = p[0], at = [f.address].flat().map(lc), t0 = [f.topics?.[0] ?? []].flat().map(lc); return logs.filter((l) => at.includes(lc(l.address)) && (!t0.length || t0.includes(l.topics[0])) && Number(l.blockNumber) >= Number(f.fromBlock) && Number(l.blockNumber) <= Number(f.toBlock)); }
    if (m === 'eth_getCode') return lc(p[0]) === lc(POOL) ? '0x6080' : '0x';
    if (m === 'eth_call') {
      const { to, data = '0x' } = p[0] || {};
      if (lc(to) !== lc(POOL)) return '0x';
      if (data.startsWith(ROOT)) return '0x' + w64(sizeOf.get(BigInt('0x' + data.slice(10, 74))) ?? 0);
      if (data.startsWith(SPENT)) { const ns = data.slice(10 + 128).match(/.{64}/g) || []; return '0x' + w64(32) + w64(ns.length) + ns.map((n) => w64(spent.has(String(BigInt('0x' + n))) ? 1 : 0)).join(''); }
      return '0x';
    }
    if (m === 'eth_getTransactionReceipt') { const l = logs.filter((x) => x.transactionHash === p[0]); return l.length ? { status: '0x1', logs: l, transactionHash: p[0], blockNumber: l[0].blockNumber, blockHash: '0x' + w64(l[0].blockNumber), from: RELAYER, to: POOL, effectiveGasPrice: '0x1', gasUsed: '0x1' } : null; }
    if (m === 'eth_getTransactionByHash') { const l = logs.find((x) => x.transactionHash === p[0]); return l ? { hash: p[0], blockNumber: l.blockNumber, from: RELAYER, to: POOL, nonce: '0x1', input: '0x', value: '0x0' } : null; }
    if (m === 'eth_getBlockByNumber') return { number: p[0], hash: '0x' + w64(1), timestamp: '0x' + Math.floor(Date.now() / 1000 - 600).toString(16), baseFeePerGas: '0x3b9aca00', gasLimit: '0x1c9c380' };
    if (m === 'eth_feeHistory') return { baseFeePerGas: ['0x3b9aca00', '0x3b9aca00'], gasUsedRatio: [0.5], oldestBlock: '0x1', reward: [['0x1']] };
    return '0x0';
  };
  W.keeper = (r, path) => {
    if (path === '/quote') return json(r, { chainId: 1, pool: POOL, relayer: RELAYER, fee: String(FEE), receiveMin: String(10n * FEE) });
    if (path === '/receive' || path === '/watch') return json(r, { ok: true });
    if (path !== '/relay') return json(r, { error: 'not here' }, 404);
    W.posts++;
    const { tx } = r.request().postDataJSON(), how = W.relay.length > 1 ? W.relay.shift() : W.relay[0];
    if (how === 'never') return r.abort('connectionreset');
    if (nfs(tx).some((x) => spent.has(x))) return json(r, { error: "AlreadyNullified: re-prove against the pool's current root", stale: true }, 409);
    if (W.waiting.some((x) => nfs(x).some((n) => nfs(tx).includes(n)))) { W.again = true; return json(r, { error: 'this spend is already being relayed', stale: true }, 409); }
    W.taken++;
    if (how === 'ok') return json(r, { txHash: land(tx) });
    W.waiting.push(tx);
    return r.abort('connectionreset');
  };
  return W;
}

const DARK = ['lost', 'never', 'never'];      // the relay takes the first request, and the line is down for it and the two after it
async function world(name, notes, of = ETH) {
  const W = chain(of), key = newKey(), me = keysOf(key);
  Object.assign(W, { key, me, errors: [], name });
  for (const n of notes) W.deposit(me, n * of.unit);
  const b = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || undefined });
  W.tab = async (path) => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 900 }, serviceWorkers: 'block' });
    ctx.setDefaultTimeout(60e3);
    // the page's clock and its waits run eight times as fast
    await ctx.addInitScript(() => { const k = 8, now = Date.now.bind(Date), t0 = now(), st = window.setTimeout, si = window.setInterval; Date.now = () => Math.round(t0 + (now() - t0) * k); window.setTimeout = (f, ms = 0, ...a) => st(f, ms > 100 ? ms / k : ms, ...a); window.setInterval = (f, ms = 0, ...a) => si(f, Math.max(50, ms / k), ...a); });
    await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => {
      const q = r.request(), u = new URL(q.url());
      if (q.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: CORS });
      const k = /^\/([0-9a-z-]+)\/evm-pool\/keeper(\/[a-z]+)$/.exec(u.pathname);
      if (k) return k[1] === W.slug ? W.keeper(r, k[2]) : json(r, { error: 'not here' }, 404);
      let body = null; try { body = q.method() === 'POST' ? q.postDataJSON() : null; } catch { /* not a node's */ }
      const calls = body && [body].flat();
      if (!calls?.length || !calls.every((c) => /^eth_/.test(c?.method || ''))) return json(r, { error: 'not here' }, 404);
      const said = calls.map((c) => ({ jsonrpc: '2.0', id: c.id, result: W.node(c.method, c.params) }));
      return json(r, Array.isArray(body) ? said : said[0]);
    });
    await direct(ctx, ['api', 'rpc', 'keeper']);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => W.errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && /Content Security Policy/.test(m.text())) W.errors.push(m.text().slice(0, 200)); });
    const T = { page, ctx, text: (s) => page.$eval(s, (x) => x.textContent.replace(/\s+/g, ' ').trim()).catch(() => '') };
    T.until = (re, sel = '#status', ms = 40e3) => page.waitForFunction(([s, q]) => new RegExp(s).test(document.querySelector(q)?.textContent.replace(/\s+/g, ' ').trim() || ''), [re.source, sel], { timeout: ms }).then(() => true, async () => { console.log(`     (waited for ${re} in ${sel}, which says: ${(await T.text(sel)).slice(0, 300) || 'nothing'})`); return false; });
    T.can = (sel = '#f-go') => page.waitForFunction((q) => { const x = document.querySelector(q); return x && !x.disabled && x.getAttribute('aria-busy') !== 'true'; }, sel, { timeout: 30e3 }).then(() => true, () => false);
    T.shot = (s) => (process.env.SHOTS ? page.screenshot({ path: join(process.env.SHOTS, `eth-once-${name}-${s}.png`), fullPage: true }) : null);
    T.open = async (at) => {
      await page.goto('about:blank');                                 // (the same address again is not a page loaded afresh)
      await page.goto(ORIGIN + at);
      await page.waitForFunction(() => !!document.querySelector('#form [data-gate]') || !!document.querySelector('#form #f-go'));
      await page.waitForTimeout(400);                                 // (the key this tab had opens the page by itself)
      if (await page.$('#form [data-gate]')) { await page.click('#form [data-gate]'); await page.click('dialog.bsheet [data-in="paste"]'); await page.fill('#ws-hex', key); await page.click('dialog.bsheet [data-in="key"]'); }
      await page.waitForSelector('#form #f-go');
    };
    if (path) await T.open(path);
    return T;
  };
  W.end = async () => { ok(!W.errors.length, `${name}: no page errors ${W.errors.join(' | ')}`); await b.close(); };
  return W;
}
const KEPT = /may or may not have gone out\. It is kept here: pressing again finishes this same payment, which can only go out once\./;
const OPEN = /You pressed this same payment before \(.+\) and no answer came back\. Pressing again finishes that one: it can only go out once\./;
const AGAIN = /This is the (payment|withdrawal) from your last press \(.+\): it went out once, and nothing new was sent\./;
const eth = (v) => `${Number(v) / 1e18} ETH`;

const runs = {
  async send() {
    const W = await world('send', [50n, 50n, 50n]), to = fresh(), T = await W.tab('/pay/eth/#send'), { page } = T;
    ok(await T.until(/0\.15 ?ETH/, '#bal'), `send: the balance reads ${(await T.text('#bal')).slice(0, 60)}`);
    const fill = async (v) => { await page.fill('#f-to', to); await page.fill('#f-amt', v); };
    await fill('0.01'); await T.can();
    ok(!OPEN.test(await T.text('#f-rcpt')), 'send: a first payment is offered as one');
    W.relay = [...DARK, 'ok'];
    await page.click('#f-go');
    ok(await T.until(KEPT), `send: after a lost answer it says: ${await T.text('#status')}`);
    ok(await T.can() && await page.inputValue('#f-amt') === '0.01' && OPEN.test(await T.text('#f-rcpt')), `send: the form is as it was, and says: ${(OPEN.exec(await T.text('#f-rcpt')) || ['nothing of it'])[0]}`);
    await T.shot('open');
    await T.open('/pay/eth/#send'); await T.until(/ETH/, '#bal');
    await fill('0.01');
    ok(await T.can() && await T.until(OPEN, '#f-rcpt'), 'send: so does the page loaded afresh');
    await fill('0.02'); await T.can();
    ok(!OPEN.test(await T.text('#f-rcpt')), 'send: another amount is another payment');
    W.mine();
    await fill('0.01'); await T.can(); await page.click('#f-go');
    ok(await T.until(AGAIN), `send: pressed again, it is found: ${await T.text('#status')}`);
    const paid = W.paid.filter((x) => x.to === to);
    ok(paid.length === 1 && paid[0].v === 10n * E15, `send: they are paid once (${paid.map((x) => eth(x.v)).join(', ')})`);
    await T.shot('found');
    await fill('0.01'); await T.can();
    ok(!OPEN.test(await T.text('#f-rcpt')), 'send: and the next one of the same amount is a new payment');
    await page.click('#f-go');
    ok(await T.until(/^Paid 0x\S+ 0\.01 ETH\. 0x/) && !AGAIN.test(await T.text('#status')) && W.paid.filter((x) => x.to === to).length === 2, `send: which goes out as one: ${await T.text('#status')}`);
    await W.end();
  },
  async private() {
    const W = await world('private', [50n, 50n, 50n]), them = keysOf(newKey()), T = await W.tab('/pay/eth/#send'), { page } = T;
    await T.until(/0\.15 ?ETH/, '#bal');
    await page.fill('#f-to', them.address); await page.fill('#f-amt', '0.01'); await T.can();
    W.relay = [...DARK, 'ok'];
    await page.click('#f-go');
    ok(await T.until(KEPT), `private: after a lost answer it says: ${await T.text('#status')}`);
    await T.can(); await page.click('#f-go');
    for (let i = 0; i < 300 && !W.again; i++) await page.waitForTimeout(100);
    ok(W.again, 'private: the relay has the first one still'); W.mine();
    ok(await T.until(AGAIN), `private: pressed again while it waits for a block, it is the same one: ${await T.text('#status')}`);
    ok(W.holds(them) === 10n * E15 && W.taken === 1, `private: they hold ${eth(W.holds(them))}, from one payment (the relay took ${W.taken})`);
    await W.end();
  },
  async withdraw() {
    const W = await world('withdraw', [20n]), to = fresh(), T = await W.tab('/pay/eth/#withdraw'), { page } = T;
    await T.until(/0\.02 ?ETH/, '#bal');
    await page.fill('#f-wto', to); await page.fill('#f-wamt', '0.019'); await T.can();
    W.relay = [...DARK, 'ok'];
    await page.click('#f-go');
    ok(await T.until(KEPT), `withdraw: after a lost answer it says: ${await T.text('#status')}`);
    W.mine();
    await T.open('/pay/eth/#withdraw'); await T.until(/^[^0-9]*0(\.000\d*)? ?ETH/, '#bal');
    await page.fill('#f-wto', to); await page.fill('#f-wamt', '0.019');
    ok(await T.can() && OPEN.test(await T.text('#f-rcpt')), `withdraw: with nothing left to pay from, the same one is still taken: ${(await T.text('#f-rcpt')).slice(-150)}`);
    await page.fill('#f-wamt', '0.018'); await page.waitForTimeout(300);
    ok(await page.$eval('#f-go', (x) => x.disabled), 'withdraw: and another is refused for the balance');
    await page.fill('#f-wamt', '0.019'); await T.can(); await page.click('#f-go');
    ok(await T.until(AGAIN), `withdraw: pressed again, it is found: ${await T.text('#status')}`);
    const paid = W.paid.filter((x) => x.to === to);
    ok(paid.length === 1 && paid[0].v === 19n * E15 && W.taken === 1, `withdraw: one withdrawal (${paid.map((x) => eth(x.v)).join(', ')})`);
    await W.end();
  },
  async link() {
    const W = await world('link', [50n, 50n, 50n]), to = fresh(), T = await W.tab('/pay/eth/#send'), { page } = T;
    await T.until(/0\.15 ?ETH/, '#bal');
    await page.click('#f-bylink');
    const fill = async () => { await page.fill('#f-gamt', '0.01'); await T.can(); };
    await fill();
    W.relay = [...DARK, 'ok'];
    await page.click('#f-go');
    ok(await T.until(KEPT), `link: after a lost answer it says: ${await T.text('#status')}`);
    ok(!(await page.$('.glink')), 'link: and shows no link for it yet');
    await T.open('/pay/eth/#send'); await T.until(/ETH/, '#bal'); if (await page.$('#f-bylink')) await page.click('#f-bylink');
    await fill();
    ok(await T.until(OPEN, '#f-rcpt'), 'link: asked for again on the page loaded afresh, it is the same one');
    W.mine();
    await T.can(); await page.click('#f-go');
    ok(await T.until(AGAIN), `link: and it is found: ${await T.text('#status')}`);
    const url = (await T.text('.glink code')), seed = new URLSearchParams(new URL(url).hash.slice(1)).get('gift'), into = W.holds(keysOf(seed));
    ok(W.taken === 1 && into === 10n * E15 + FEE, `link: one payment (the relay took ${W.taken}), into the link that is shown (it holds ${eth(into)})`);
    await T.shot('made');
    await page.click('#gl-x'); await fill();
    ok(!OPEN.test(await T.text('#f-rcpt')), 'link: the next one of the same amount is a new link');

    const G = await W.tab(); await G.page.goto(ORIGIN + new URL(url).pathname + new URL(url).hash);      // whoever got the link, in a browser of their own
    await G.page.fill('#gift-to', to); await G.can('#gift-take');
    W.relay = [...DARK, 'ok']; W.taken = 0;
    await G.page.click('#gift-take');
    ok(await G.until(KEPT, '#gift-status'), `take: after a lost answer it says: ${await G.text('#gift-status')}`);
    W.mine();
    await G.can('#gift-take'); await G.page.click('#gift-take');
    ok(await G.until(/Sent to 0x/, '#gift-body') && /0\.01 ETH/.test(await G.text('#gift-body')), `take: pressed again, it says what the first press took: ${(await G.text('#gift-body')).slice(0, 120)}`);
    const paid = W.paid.filter((x) => x.to === to);
    ok(paid.length === 1 && paid[0].v === 10n * E15 && W.taken === 1, `take: taken once (${paid.map((x) => eth(x.v)).join(', ')})`);
    await G.shot('taken');
    await W.end();
  },
  async token() {
    const W = await world('token', [20n, 20n, 20n], USDC), to = fresh(), them = keysOf(newKey()), T = await W.tab('/pay/eth/?chains=all#send'), { page } = T;
    const at = async (tab) => { await page.click('[data-tok="usdc"]'); await page.click(`#tab-${tab}`); await page.waitForSelector('#form #f-go'); }, fill = async (x, v) => { await page.fill('#f-to', x); await page.fill('#f-amt', v); };
    await at('withdraw');
    ok(await T.until(/60 ?USDC/, '#bal'), `token: the balance reads ${(await T.text('#bal')).slice(0, 60)}`);
    for (const [tab, x, said] of [['withdraw', to, 'withdrawal'], ['send', them.address, 'payment']]) {
      if (tab === 'send') await at(tab);
      await fill(x, '5'); await T.can();
      ok(!OPEN.test(await T.text('#f-rcpt')), `token: a first ${said} is offered as one`);
      W.relay = [...DARK, 'ok']; W.taken = 0;
      await page.click('#f-go');
      ok(await T.until(KEPT), `token: after a lost answer it says: ${await T.text('#status')}`);
      ok(await T.can() && await page.inputValue('#f-amt') === '5' && OPEN.test(await T.text('#f-rcpt')), `token: the ${said} stays in the form, which says it is open`);
      W.mine(); await page.click('#f-go');
      ok(await T.until(AGAIN), `token: pressed again, it is found: ${await T.text('#status')}`);
      const got = tab === 'send' ? W.holds(them) : W.paid.filter((p) => p.to === to).reduce((a, p) => a + p.v, 0n);
      ok(got === 5_000_000n && W.taken === 1, `token: they have ${Number(got) / 1e6} USDC, from one ${said} (the relay took ${W.taken})`);
    }
    await T.shot('found');
    await W.end();
  },
  async sats() {
    const W = await world('sats', [50n, 50n]), to = fresh(), T = await W.tab(), { page } = T, asked = [];
    page.on('dialog', (d) => { asked.push(d.message()); d.accept().catch(() => {}); });
    await page.goto(`${ORIGIN}/sats/#eth=1&do=withdraw`);
    await page.click('#chip'); await page.click('dialog.bsheet [data-in="paste"]'); await page.fill('#ws-hex', W.key); await page.press('#ws-hex', 'Enter');
    await page.waitForSelector('#eth-wto');
    ok(await T.until(/^0\.1 ETH/, '#eth-bal'), `sats: the balance reads ${await T.text('#eth-bal')}`);
    const press = async () => { await page.fill('#eth-wto', to); await page.fill('#eth-wamt', '0.01'); await page.click('#eth-root button:text-is("Withdraw")'); }, st = '#eth-root .status';
    W.relay = [...DARK, 'ok'];
    await press();
    ok(await T.until(KEPT, st), `sats: after a lost answer it says: ${await T.text(st)}`);
    ok(asked.length === 1 && !OPEN.test(asked[0]), `sats: a first withdrawal is confirmed as one: ${asked[0]?.slice(0, 80)}`);
    W.mine();
    await page.waitForFunction(() => ![...document.querySelectorAll('#eth-root button')].some((b) => b.dataset.busy));
    await press();
    ok(await T.until(AGAIN, st), `sats: pressed again, it is found: ${await T.text(st)}`);
    ok(asked.length === 2 && OPEN.test(asked[1]), `sats: and the confirmation said so: ${(asked[1] || '').replace(/\s+/g, ' ').slice(0, 260)}`);
    const paid = W.paid.filter((x) => x.to === to);
    ok(paid.length === 1 && W.taken === 1, `sats: one withdrawal (${paid.map((x) => eth(x.v)).join(', ')})`);
    await T.shot('found');
    await W.end();
  },
};
const only = process.env.ONLY?.split(',');
try { for (const [name, run] of Object.entries(runs)) if (!only || only.includes(name)) await run().catch((e) => ok(false, `${name}: ${e.message.split('\n')[0]}`)); }
finally { server.close(); }
console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
