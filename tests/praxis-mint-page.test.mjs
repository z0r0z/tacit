#!/usr/bin/env node
// The mint panel on dapp/praxis/signet/ in a real browser, under the page's own CSP. The page and its scripts are the
// real files; the record, signet's explorer, the Sepolia node and the wallet are served by the test. Nothing leaves
// the machine.
//   checks: no wallet, a wallet not yet connected, the wrong network, taking a lock, a booking that is not final,
//   the address to pay, a payment seen, minting, a lock already minted, and a phone width.
//
//   node tests/praxis-mint-page.test.mjs        (SHOTS=<dir> saves screenshots; PLAYWRIGHT=<path to playwright-core>)
import { createRequire } from 'node:module';
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { SELECTOR } from '../dapp/praxis/signet/gate.js';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright-core');
const DAPP = new URL('../dapp/', import.meta.url).pathname;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const server = http.createServer((req, res) => {
  let f = join(DAPP, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
  if (!existsSync(f)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' });
  res.end(readFileSync(f));
}).listen(0);
await new Promise((r) => server.on('listening', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };

const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const POOL = '0x' + 'c0'.repeat(20), GATE = '0x' + '12'.repeat(20), RELAY = '0x' + '34'.repeat(20), TOKEN = '0x' + '56'.repeat(20);
const ME = '0xaAaAaaAAaaaaAAaAAAAAaaaaAaAaaAAAaaAaAAaA', OTHER = '0x' + 'bb'.repeat(20), NONE = '0x' + '00'.repeat(20);
// the lock of the first live mint, so the address the panel shows is one signet itself accepted
const KEY = '08c337dabb1a2411cb50d54b03dd594f2f10963dbcc636c81fb6a4f72ef2339c';
const ADDRESS = 'tb1pprpn0k4mrgjprj6s649s8h2efuh3p93ahnrrdjqlk6j0wthjxwwq7jurxt';
const PAYMENT = 'f0'.repeat(32), HEIGHT = 333746;
// a second listed lock, so a shelf with something still open can be tested
const KEY2 = 'a1'.repeat(32);
const RECORD = {
  mint: { size: 10000, keys: [KEY] },
  contracts: { pool: POOL, locks: GATE, relay: RELAY, token: TOKEN },
  rounds: [{ n: 1, outputKey: KEY, steps: [{ id: 'lock', state: 'done', title: 'Lock', text: 'A key share is forgotten.' }] }],
};
const lockWords = ({ claimed = false, sats = 10000 } = {}) =>
  '0x' + word(claimed ? POOL : NONE) + word(claimed ? sats : 0) + word(POOL) + word(claimed ? '0x' + PAYMENT : 0) + word(0);

const json = (body) => ({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body) });
const plain = (body) => ({ status: 200, contentType: 'text/plain', headers: { 'Access-Control-Allow-Origin': '*' }, body: String(body) });
const b = await chromium.launch();

async function fresh({
  wallet = { accounts: [ME], chainId: '0xaa36a7' }, booked = NONE, final = booked, claimed = false,
  utxos = [], relayTip = HEIGHT + 1, viewport = { width: 1280, height: 900 }, scheme = 'light', balance = 0n,
  supply = 0n, signetTip = HEIGHT + 1, keys = null,
} = {}) {
  const ctx = await b.newContext({ viewport, colorScheme: scheme });
  const page = await ctx.newPage();
  const errs = [], csp = [], sent = [];
  // the chain changes when a deposit lands, so the stand-in has to as well
  let claimedNow = claimed, supplyNow = supply, balanceNow = balance;
  page.on('pageerror', (e) => errs.push(e.message));
  page.on('console', (m) => { const t = m.text(); if (/Content Security Policy|Refused to/i.test(t)) csp.push(t.slice(0, 200)); });
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
  const record = keys ? { ...RECORD, mint: { ...RECORD.mint, keys } } : RECORD;
  await page.route(`${BASE}/praxis/signet/rounds.json`, (route) => route.fulfill(json(record)));

  // a wallet the test drives: it records what the page asks it to send and answers with a receipt
  if (wallet) {
    await page.exposeFunction('__sent', (tx) => {
      sent.push(tx);
      if (tx.data?.startsWith('0x' + SELECTOR.deposit)) { claimedNow = true; supplyNow += 10n ** 14n; balanceNow += 10n ** 14n; }
      return '0x' + 'ab'.repeat(32);
    });
    await page.addInitScript(({ accounts, chainId }) => {
      window.ethereum = {
        request: async ({ method, params }) => {
          if (method === 'eth_accounts') return window.__connected ? accounts : [];
          if (method === 'eth_requestAccounts') { window.__connected = true; return accounts; }
          if (method === 'eth_chainId') return chainId;
          if (method === 'wallet_switchEthereumChain') return null;
          if (method === 'eth_sendTransaction') return window.__sent(params[0]);
          if (method === 'wallet_watchAsset') { window.__watched = params; return true; }
          if (method === 'eth_getTransactionReceipt') return { status: '0x1' };
          throw Object.assign(new Error('unsupported ' + method), { code: -32601 });
        },
      };
    }, wallet);
  }

  await page.route('https://mempool.space/signet/api/**', (route) => {
    const path = new URL(route.request().url()).pathname.replace('/signet/api', '');
    if (path === `/address/${ADDRESS}/utxo`) return route.fulfill(json(utxos));
    if (path === '/blocks/tip/height') return route.fulfill(plain(signetTip));
    if (path === `/tx/${PAYMENT}`) return route.fulfill(json({ status: { confirmed: true, block_height: HEIGHT }, vout: [{ scriptpubkey: '5120' + KEY, value: 10000 }] }));
    if (path === `/tx/${PAYMENT}/hex`) return route.fulfill(plain('02000000' + '00'.repeat(60)));
    if (path === `/tx/${PAYMENT}/merkle-proof`) return route.fulfill(json({ block_height: HEIGHT, merkle: [], pos: 0 }));
    if (path.startsWith('/block-height/')) return route.fulfill(plain(word(Number(path.split('/').pop()))));
    if (/^\/block\/[0-9a-f]+\/header$/.test(path)) return route.fulfill(plain('00'.repeat(80)));
    return route.fulfill({ status: 404, body: '' });
  });
  await page.route('https://ethereum-sepolia-rpc.publicnode.com/**', (route) => {
    const q = JSON.parse(route.request().postData() || '{}');
    const [{ to, data }, tag] = q.params;
    const selector = data.slice(2, 10), askedKey = data.slice(10, 74);
    const other = askedKey === KEY2;
    const answers = {
      [SELECTOR.poolLocks]: word(GATE), [SELECTOR.token]: word(TOKEN), [SELECTOR.size]: word(10000),
      [SELECTOR.bookedBy]: word(other ? NONE : tag === 'finalized' ? final : booked), [SELECTOR.balanceOf]: word(balanceNow),
      [SELECTOR.totalSupply]: word(supplyNow),
      [SELECTOR.locks]: lockWords({ claimed: other ? false : claimedNow }).slice(2),
      [SELECTOR.tipHeight]: word(relayTip), [SELECTOR.blockHeight]: word(1),
    };
    if (!(selector in answers)) return route.fulfill(json({ jsonrpc: '2.0', id: q.id, error: { message: 'unexpected ' + selector + ' to ' + to } }));
    return route.fulfill(json({ jsonrpc: '2.0', id: q.id, result: '0x' + answers[selector] }));
  });

  await page.goto(`${BASE}/praxis/signet/`, { waitUntil: 'load' });
  await page.waitForTimeout(900);
  const text = async (sel) => ((await page.innerText(sel).catch(() => '')) || '').replace(/\s+/g, ' ').trim();
  const button = async () => (await page.isVisible('#mint-do')) ? (await text('#mint-do')) : null;
  const shot = async (name) => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true }); };
  const connect = async () => { await page.click('#mint-do'); await page.waitForTimeout(700); };
  return { ctx, page, errs, csp, sent, text, button, shot, connect };
}

console.log('no wallet in the browser');
{
  const { ctx, page, text, button, errs, csp } = await fresh({ wallet: null });
  ok(await page.isVisible('#mint'), 'the mint is shown anyway');
  ok(/browser with an Ethereum wallet/.test(await text('#mint-say')), 'it says what is missing');
  ok((await button()) === null, 'no button to press');
  ok(errs.length === 0 && csp.length === 0, 'no errors, no CSP refusals ' + JSON.stringify([errs, csp]));
  await ctx.close();
}

console.log('a wallet that has not been connected');
{
  const { ctx, text, button, shot, errs } = await fresh();
  ok(/1 lock is listed for minting/.test(await text('#mint-say')), 'the listed locks are counted before connecting');
  ok((await text('#mint-size')) === '10,000' && (await text('#mint-done')) === '0/1' && (await text('#mint-supply')) === '0', 'the figures come off the pool');
  ok((await button()) === 'Connect a wallet', 'the button connects');
  ok(errs.length === 0, 'no errors ' + JSON.stringify(errs));
  await shot('mint-before-connect');
  await ctx.close();
}

console.log('the wrong network');
{
  const { ctx, text, button, connect } = await fresh({ wallet: { accounts: [ME], chainId: '0x1' } });
  await connect();
  ok(/mint is on Sepolia/.test(await text('#mint-say')), 'it says which network');
  ok((await button()) === 'Switch to Sepolia', 'the button switches');
  await ctx.close();
}

console.log('taking a lock');
{
  const { ctx, page, text, button, sent, shot, connect } = await fresh();
  await connect();
  ok((await button()) === 'Take this lock', 'the button books');
  ok(!/are open/.test(await text('#mint-say')), 'it claims no open count it has not established');
  ok(/Connect|Take a lock/.test(await text('#mint-steps li.now b')), 'the step list is at taking a lock');
  await page.click('#mint-do');
  await page.waitForTimeout(900);
  ok(sent.length === 1 && sent[0].to.toLowerCase() === POOL && sent[0].data === '0x' + SELECTOR.book + KEY, 'it sends book(outputKey) to the pool ' + JSON.stringify(sent));
  await shot('mint-book');
  await ctx.close();
}

console.log('adding the token to the wallet');
{
  const { ctx, page, connect } = await fresh();
  await connect();
  ok(await page.isVisible('#mint-add'), 'the offer is there once a wallet is on Sepolia');
  await page.click('#mint-add');
  await page.waitForTimeout(400);
  const asked = await page.evaluate(() => window.__watched);
  // EIP-747 takes an object, not an array: a wallet rejects the array form
  ok(asked && !Array.isArray(asked) && asked.type === 'ERC20', 'it asks the EIP-747 way ' + JSON.stringify(asked));
  ok(asked?.options?.address?.toLowerCase() === TOKEN && asked.options.symbol === 'txBTC' && asked.options.decimals === 18, 'with the pool\'s own token');
  await ctx.close();
}

console.log('no wallet on the wrong network');
{
  const { ctx, page, connect } = await fresh({ wallet: { accounts: [ME], chainId: '0x1' } });
  await connect();
  ok(!(await page.isVisible('#mint-add')), 'nothing to add while the network is wrong');
  await ctx.close();
}

console.log('a booking that is not final yet');
{
  const { ctx, text, button, connect } = await fresh({ booked: ME, final: NONE });
  await connect();
  ok(/before paying it/.test(await text('#mint-say')), 'it says not to pay yet');
  ok((await button()) === null, 'nothing to press');
  await ctx.close();
}

console.log('the address to pay');
{
  const { ctx, page, text, button, shot, connect } = await fresh({ booked: ME, final: ME });
  await connect();
  ok((await text('#mint-address')) === ADDRESS, "the lock's own address");
  ok(/10,000 sats/.test(await text('#mint-say')), 'the exact amount');
  ok(await page.isVisible('#mint-faucet'), 'where free signet coins come from');
  ok(await page.isVisible('#mint-copy'), 'and a way to copy it');
  ok(/mempool.space\/signet\/address\//.test(await page.getAttribute('#mint-facts a', 'href')), 'the lock is linked to the explorer');
  ok((await button()) === null, 'no button: the page is watching the address');
  await shot('mint-pay');
  await ctx.close();
}

console.log('a payment still in the mempool');
{
  const { ctx, text, connect } = await fresh({ booked: ME, final: ME, utxos: [{ txid: PAYMENT, vout: 0, value: 10000, status: { confirmed: false } }] });
  await connect();
  ok(/in signet’s mempool/.test(await text('#mint-say')), 'it says the payment is seen');
  await ctx.close();
}

console.log('a payment with no block on top of it');
{
  // signet has not built on the payment's block yet, so claimPlan could not prove it: do not offer to mint
  const { ctx, text, button, connect } = await fresh({
    booked: ME, final: ME, signetTip: HEIGHT,
    utxos: [{ txid: PAYMENT, vout: 0, value: 10000, status: { confirmed: true, block_height: HEIGHT } }],
  });
  await connect();
  ok(/needs 1 more block on top of it/.test(await text('#mint-say')), 'it says how many blocks are wanted: ' + (await text('#mint-say')));
  ok((await button()) === null, 'and offers no mint it cannot carry out');
  await ctx.close();
}

console.log('a payment under the size');
{
  const { ctx, text, connect } = await fresh({ booked: ME, final: ME, utxos: [{ txid: PAYMENT, vout: 0, value: 9999, status: { confirmed: true, block_height: HEIGHT } }] });
  await connect();
  ok(/Send exactly 10,000 sats/.test(await text('#mint-say')), 'it still asks for the payment');
  await ctx.close();
}

console.log('minting');
{
  const paid = [{ txid: PAYMENT, vout: 0, value: 10000, status: { confirmed: true, block_height: HEIGHT } }];
  const { ctx, page, text, button, sent, shot, connect } = await fresh({ booked: ME, final: ME, utxos: paid });
  await connect();
  ok((await button()) === 'Mint 0.0001 txBTC', 'the button mints the size ' + (await button()));
  ok(/has its block/.test(await text('#mint-say')), 'it says the payment is ready');
  await page.click('#mint-do');
  await page.waitForTimeout(4000);
  ok(sent.length === 1 && sent[0].to.toLowerCase() === POOL, 'one transaction, to the pool ' + JSON.stringify(sent.map((s) => s.to)));
  ok(sent[0]?.data.startsWith('0x' + SELECTOR.deposit), 'and it is deposit(...)');
  // the panel moves on to the next open lock, so it has to say what just happened
  ok(/Minted 0.0001 txBTC/.test(await text('#mint-say')), 'the mint that landed is said: ' + (await text('#mint-say')));
  await shot('mint-ready');
  await ctx.close();
}

console.log('a mint that lands while another lock is open');
{
  const paid = [{ txid: PAYMENT, vout: 0, value: 10000, status: { confirmed: true, block_height: HEIGHT } }];
  const { ctx, page, text, button, connect } = await fresh({ booked: ME, final: ME, utxos: paid, keys: [KEY, KEY2] });
  await connect();
  await page.click('#mint-do');
  await page.waitForTimeout(4000);
  // the panel has moved on to the open lock, so it has to say what just happened rather than go quiet
  ok(/Minted 0.0001 txBTC to your wallet/.test(await text('#mint-say')), 'the mint is said: ' + (await text('#mint-say')));
  ok(/Take another lock/.test(await text('#mint-say')), 'and it points at the next one');
  ok((await button()) === 'Take this lock', 'which is ready to take');
  ok((await text('#mint-done')) === '1/2', 'the figures move with it');
  await ctx.close();
}

console.log('a relay left behind sends its headers first');
{
  const paid = [{ txid: PAYMENT, vout: 0, value: 10000, status: { confirmed: true, block_height: HEIGHT } }];
  const { ctx, page, sent, connect } = await fresh({ booked: ME, final: ME, utxos: paid, relayTip: HEIGHT - 30 });
  await connect();
  await page.click('#mint-do');
  // thirty-one headers come in one at a time through the intercepted routes
  await page.waitForTimeout(8000);
  // 31 headers short: one batch of twenty is sent on its own and the last eleven ride inside the deposit
  ok(sent.length === 2, 'a header batch and then the mint, ' + sent.length);
  ok(sent[0]?.to.toLowerCase() === RELAY && sent[0].data.startsWith('0x' + SELECTOR.advanceTip), 'the headers go to the relay');
  ok(sent.at(-1)?.to.toLowerCase() === POOL && sent.at(-1).data.startsWith('0x' + SELECTOR.deposit), 'then the deposit to the pool');
  await ctx.close();
}

console.log('a lock already minted');
{
  const { ctx, text, button, shot, connect } = await fresh({ booked: ME, final: ME, claimed: true, balance: 10n ** 14n, supply: 10n ** 14n });
  await connect();
  ok(/Minted 0.0001 txBTC/.test(await text('#mint-say')), 'it says so ' + (await text('#mint-say')));
  ok((await text('#mint-supply')) === '0.0001' && (await text('#mint-done')) === '1/1', 'the figures count the mint ' + (await text('#mint-done')));
  ok(/0.0001/.test(await text('#mint-facts')), 'and shows the balance');
  ok((await button()) === null, 'nothing open to take');
  await shot('mint-minted');
  await ctx.close();
}

console.log('a phone, dark');
{
  const { ctx, page, shot, connect } = await fresh({ booked: ME, final: ME, viewport: { width: 360, height: 740 }, scheme: 'dark' });
  await connect();
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no sideways scroll');
  await shot('mint-phone-dark');
  await ctx.close();
}

await b.close();
server.close();
console.log(`\n${n} ok, ${fails} failed`);
process.exit(fails ? 1 : 0);
