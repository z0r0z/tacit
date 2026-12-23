#!/usr/bin/env node
// The Praxis signet page (dapp/praxis/signet/) in a real browser, under its own CSP. The page and its scripts are the real files; the record,
// signet's explorer and the Sepolia node are served by the test. Nothing leaves the machine.
//   checks: the shipped record renders, each step's state, the live lines (paid, depth, claim, burn, spent), a payment that does not pay the
//   lock, a record that cannot be read, a phone width with no sideways scroll, and no CSP refusals.
//
//   node tests/praxis-signet-page.test.mjs        (SHOTS=<dir> saves screenshots; PLAYWRIGHT=<path to playwright-core>)
import { createRequire } from 'node:module';
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright-core');
const DAPP = new URL('../dapp/', import.meta.url).pathname;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };

const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let f = join(DAPP, p);
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
  if (!existsSync(f)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' });
  res.end(readFileSync(f));
}).listen(0);
await new Promise((r) => server.on('listening', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };
const b = await chromium.launch();

const KEY = '0790876d5bd7ee2f98bbf4dd86d6d77deab5213490759d78cd1910fbe2db57c0';
const PAID = 'ab'.repeat(32), SPENT = 'cd'.repeat(32), LOCKS = '0x' + '12'.repeat(20), RELAY = '0x' + '34'.repeat(20), HOLDER = '0x' + '56'.repeat(20);
const RECORD = {
  contracts: { relay: RELAY, locks: LOCKS },
  rounds: [{
    n: 1, outputKey: KEY,
    steps: [
      { id: 'lock', state: 'done', when: '4 Dec', title: 'Lock', text: 'A new key share is encrypted to a proof statement and forgotten.', facts: [['Unknowns', '849,401'], ['Made in', '58 min']], links: [['signet-address', 'tb1p' + 'q'.repeat(58)]] },
      { id: 'reserved', state: 'done', title: 'Reserve', text: 'The payer takes the lock.' },
      { id: 'paid', state: 'done', title: 'Pay', text: 'Signet coins are sent to the lock.', links: [['signet-tx', PAID]] },
      { id: 'claimed', state: 'done', title: 'Claim', text: 'Sepolia checks the payment.', links: [['sepolia-tx', '0x' + 'ef'.repeat(32)]] },
      { id: 'opened', state: 'now', title: 'Open', text: 'The sample proof opens the share.' },
      { id: 'spent', state: 'next', title: 'Spend', text: 'The opened key signs the coins away.' },
    ],
  }],
};
const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const lockWords = ({ holder = HOLDER, sats = 10000, burned = false } = {}) =>
  '0x' + word(burned ? 0 : holder) + word(sats) + word(HOLDER) + word('0x' + PAID) + word(burned ? 7 : 0);

const json = (body) => ({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body) });
const plain = (body) => ({ status: 200, contentType: 'text/plain', headers: { 'Access-Control-Allow-Origin': '*' }, body: String(body) });

async function fresh({ record, viewport = { width: 1280, height: 900 }, scheme = 'light', paysLock = true, spent = false, lock = lockWords() } = {}) {
  const ctx = await b.newContext({ viewport, colorScheme: scheme });
  const page = await ctx.newPage();
  const errs = [], csp = [], asked = [];
  page.on('pageerror', (e) => errs.push(e.message));
  page.on('console', (m) => { const t = m.text(); if (/Content Security Policy|Refused to/i.test(t)) csp.push(t.slice(0, 200)); });
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
  if (record !== undefined) await page.route(`${BASE}/praxis/signet/rounds.json`, (route) => (record === null ? route.fulfill({ status: 500, body: '' }) : route.fulfill(json(record))));
  await page.route('https://mempool.space/signet/api/**', (route) => {
    const path = new URL(route.request().url()).pathname.replace('/signet/api', '');
    asked.push(path);
    if (path === `/tx/${PAID}`) return route.fulfill(json({ vout: [{ scriptpubkey: '5120' + (paysLock ? KEY : 'ff'.repeat(32)), value: 10000 }], status: { confirmed: true, block_height: 333600 } }));
    if (path === '/blocks/tip/height') return route.fulfill(plain(333602));
    if (path === `/tx/${PAID}/outspend/0`) return route.fulfill(json(spent ? { spent: true, txid: SPENT } : { spent: false }));
    return route.fulfill({ status: 404, body: '' });
  });
  await page.route('https://ethereum-sepolia-rpc.publicnode.com/**', (route) => {
    const q = JSON.parse(route.request().postData() || '{}');
    asked.push(q.method + ' ' + (q.params?.[0]?.data || '').slice(0, 10));
    return route.fulfill(json({ jsonrpc: '2.0', id: q.id, result: lock }));
  });
  await page.goto(`${BASE}/praxis/signet/`, { waitUntil: 'load' });
  await page.waitForTimeout(600);
  const text = async (sel) => ((await page.innerText(sel).catch(() => '')) || '').replace(/\s+/g, ' ').trim();
  const shot = async (name) => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true }); };
  return { ctx, page, errs, csp, asked, text, shot };
}

console.log('the shipped record');
{
  const { ctx, page, errs, csp, text, shot } = await fresh();
  const shipped = JSON.parse(readFileSync(join(DAPP, 'praxis/signet/rounds.json'), 'utf8'));
  ok((await page.title()) === 'tacit praxis signet', 'title');
  ok((await page.$$('#rounds section')).length === shipped.rounds.length, 'a section for each round');
  ok((await page.$$('#round-1 li')).length === shipped.rounds[0].steps.length, 'every step of round 1');
  ok(/Round 1/.test(await text('#rounds')), 'round heading');
  ok((await text('#metric-rounds')) === '1/1' && (await text('#metric-steps')) === '6/6', 'the overview counts completed rounds and steps');
  ok((await page.getAttribute('.meter', 'aria-valuenow')) === '100' && /100%/.test(await text('#meter-label')), 'the overview completion meter');
  ok((await text('#metric-next')) === '3', 'the overview counts active and next milestones');
  ok(await page.isVisible('#onchain') && (await page.getAttribute('#contracts a >> nth=0', 'href')).includes(shipped.contracts.locks || shipped.contracts.relay), 'the deployed contracts are linked');
  ok(errs.length === 0 && csp.length === 0, 'no errors, no CSP refusals ' + JSON.stringify([errs, csp]));
  ok(await page.isVisible('#status') && (await page.$$('#status-list li')).length === shipped.status.length, 'where we are, every row');
  ok(await page.isVisible('#notes') && (await page.$$('#note-list li')).length === shipped.notes.length, 'every note');
  ok((await page.getAttribute('#note-list .refs a >> nth=0', 'href')).startsWith('https://github.com/src-company/tacit/blob/main/praxis/'), 'a note links into the repo');
  await shot('signet-shipped');
  await ctx.close();
}

console.log('a round with its transactions');
{
  const { ctx, page, errs, csp, asked, text, shot } = await fresh({ record: RECORD });
  ok(/Done, 4 Dec/.test(await text('li[data-step="lock"]')) && /849,401/.test(await text('li[data-step="lock"]')), 'the lock step has its date and facts');
  ok(/10,000 sats in block 333600, 3 deep\./.test(await text('li[data-step="paid"]')), 'the payment is read from signet');
  ok(/Reserved by 0x5656…5656\./.test(await text('li[data-step="reserved"]')), 'the reservation is read from Sepolia');
  ok(/10,000 sats claimed by 0x5656…5656\./.test(await text('li[data-step="claimed"]')), 'the claim is read from Sepolia');
  ok(/The coins are still in the lock\./.test(await text('li[data-step="spent"]')), 'unspent');
  ok(asked.includes('eth_call 0xed5e8437'), 'asks locks(bytes32)');
  ok(await page.isVisible('#onchain') && (await page.$$('#contracts a')).length === 2, 'both contracts are linked');
  ok((await page.getAttribute('li[data-step="paid"] .refs a', 'href')) === `https://mempool.space/signet/tx/${PAID}`, 'signet link');
  ok(errs.length === 0 && csp.length === 0, 'no errors, no CSP refusals ' + JSON.stringify([errs, csp]));
  ok(!(await page.isVisible('#notes')) && !(await page.isVisible('#status')), 'no notes or status, no heading');
  await shot('signet-round');
  await ctx.close();
}

console.log('burned and spent');
{
  const { ctx, text } = await fresh({ record: RECORD, spent: true, lock: lockWords({ burned: true }) });
  ok(/Claim of 10,000 sats burned\./.test(await text('li[data-step="claimed"]')), 'the burn is said');
  ok(/Spent on signet in cdcdcdcd…cdcdcd\./.test(await text('li[data-step="spent"]')), 'the spend is said');
  await ctx.close();
}

console.log('a payment to another key');
{
  const { ctx, text } = await fresh({ record: RECORD, paysLock: false });
  ok(/does not pay the lock/.test(await text('li[data-step="paid"]')), 'said as such');
  await ctx.close();
}

console.log('a record that cannot be read');
{
  const { ctx, text, errs } = await fresh({ record: null });
  ok(/could not be read/.test(await text('#rounds')), 'said');
  ok(errs.length === 0, 'no uncaught error');
  await ctx.close();
}

console.log('phone and dark');
{
  const { ctx, page, shot } = await fresh({ record: RECORD, viewport: { width: 360, height: 740 }, scheme: 'dark' });
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no sideways scroll');
  await shot('signet-phone-dark');
  await ctx.close();
}

await b.close();
server.close();
console.log(`\n${n} ok, ${fails} failed`);
process.exit(fails ? 1 : 0);
