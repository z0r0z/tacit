// Joining the makers of txBTC on the real page (/prove/#txbtc) in a real browser, against a fork of Ethereum mainnet: the live seats contract, TAC and
// draw. A wallet with 1,000 TAC stakes, sends the maker account its gas and names it, each with the page's own button; the machine's side is
// `maker-run.sh join` where OPS names its folder (taxis/ops), or else the one call it makes.
//   OPS=<taxis/ops> PLAYWRIGHT=<playwright-core> node tests/txbtc-join-page.mjs        (needs anvil and cast; SHOTS=<dir> saves screenshots)
import { createServer } from 'node:http';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core')); execFileSync('anvil', ['--version']); } catch { console.log('skip - needs playwright-core, anvil and cast'); process.exit(0); }
const DAPP = new URL('../dapp/', import.meta.url).pathname, SHOTS = process.env.SHOTS, PORT = Number(process.env.PORT || 28546), RPC = `http://127.0.0.1:${PORT}`, FORK = process.env.FORK || 'https://ethereum-rpc.publicnode.com';
const TAC = '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279', SEATS = '0x000000000001c30175A9c8d3f72CD1b756FcD312', DRAW = '0x4FBAB10A5101c055b67FaB90d8098E875450869a', HOUSE = '0x841d93ae315E3D9AF5Fd98C09299CA62148Ff65d';
const TYPES = { '.js': 'text/javascript', '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.sh': 'text/plain; charset=utf-8' };
let fails = 0; const ends = [];
const check = (ok, what, got = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : ` (${got})`}`); if (!ok) fails++; return ok; };
const cast = (...a) => execFileSync('cast', a, { encoding: 'utf8', env: { ...process.env, ETH_RPC_URL: RPC } }).trim();
const call = (to, sig, ...a) => cast('call', to, sig, ...a).split(/\s/)[0];
const rpc = async (method, params = []) => { const j = await (await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json(); if (j.error) throw Object.assign(new Error(j.error.message), { data: j.error.data }); return j.result; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 60_000) => { for (const t = Date.now(); Date.now() - t < ms;) { const v = await Promise.resolve(f()).catch(() => null); if (v) return v; await wait(300); } return null; };
const done = (code) => { for (const f of ends.reverse()) { try { f(); } catch {} } process.exit(code); };
process.on('uncaughtException', (e) => { console.log('FAIL', e.message); done(1); }); process.on('unhandledRejection', (e) => { console.log('FAIL', e?.message); done(1); });

const anvil = spawn('anvil', ['--fork-url', FORK, '--chain-id', '1', '--port', String(PORT), '--silent'], { stdio: 'ignore' }); ends.push(() => anvil.kill());
if (!(await until(() => rpc('eth_blockNumber'), 60_000))) { console.log('FAIL the fork did not start'); done(1); }
// the seat's wallet: a new account with 1,050 TAC and some ETH
const made = cast('wallet', 'new'), SEAT = /Address:\s*(0x[0-9a-fA-F]{40})/.exec(made)[1].toLowerCase(), dir = mkdtempSync(join(tmpdir(), 'txbtc-join-'));
const as = async (from, to, data, value = '0x0') => { await rpc('anvil_impersonateAccount', [from]); await rpc('anvil_setBalance', [from, '0x8ac7230489e80000']); return rpc('eth_sendTransaction', [{ from, to, data, value }]); };
await as(SEATS, TAC, cast('calldata', 'transfer(address,uint256)', SEAT, `${1050n * 10n ** 18n}`));
await rpc('anvil_impersonateAccount', [SEAT]); await rpc('anvil_setBalance', [SEAT, '0x16345785d8a0000']);   // 0.1 ETH

const server = createServer((req, res) => {
  let p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)); if (p.endsWith('/')) p += 'index.html';
  const f = join(DAPP, p);
  if (!f.startsWith(DAPP) || !existsSync(f) || !statSync(f).isFile()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' }); res.end(readFileSync(f));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r)); ends.push(() => server.close());
const ORIGIN = `http://localhost:${server.address().port}`;
const browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' })); ends.push(() => browser.close());

const asked = [];                                            // what the wallet was asked for, in order
async function open({ phone = false, hash = '#txbtc' } = {}) {
  const ctx = await browser.newContext(phone ? { viewport: { width: 390, height: 844 } } : { viewport: { width: 1200, height: 900 } }), page = await ctx.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ERR_|WebSocket/.test(m.text())) errors.push(m.text()); });
  await page.routeWebSocket(/^wss:\/\//, () => {});
  // the outside world is not there, but for Ethereum, which is the fork: the page's private route finds no forwarder and reads the nodes it names
  await page.route((u) => u.origin !== ORIGIN, async (route) => {
    const q = route.request(), h = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    if (!/node\.tacit\.finance\/eth|publicnode|drpc|1rpc/.test(q.url())) return route.abort();
    if (q.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: h });
    const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: q.postData() }).catch(() => null);
    return r ? route.fulfill({ status: 200, headers: { ...h, 'content-type': 'application/json' }, body: await r.text() }).catch(() => {}) : route.abort();
  });
  await page.exposeFunction('__walletAsk', async ({ method, params }) => {
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return { ok: [SEAT] };
    if (method === 'eth_chainId') return { ok: '0x1' };
    if (method === 'eth_sendTransaction') asked.push(params[0]);
    try { return { ok: await rpc(method, params) }; } catch (e) { return { error: e.message }; }
  });
  await page.addInitScript(() => {
    const request = async (a) => { const r = await window.__walletAsk({ method: a.method, params: a.params || [] }); if (r.error) throw new Error(r.error); return r.ok; };
    const provider = { isMetaMask: true, request, on() {}, removeListener() {} }, info = { uuid: 'a2f1e6c0-0000-4000-8000-000000000001', name: 'Test wallet', icon: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>', rdns: 'test.wallet' };
    window.ethereum = provider;
    const say = () => dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info, provider }) }));
    addEventListener('eip6963:requestProvider', say); say();
  });
  await page.goto(`${ORIGIN}/prove/${hash}`, { timeout: 120_000 });
  return { page, errors, ctx };
}
const t = (page, id) => page.$eval(id, (e) => e.textContent.trim());
const btn = async (page, id) => page.$eval(`#tx-${id}-b`, (e) => ({ text: e.textContent.trim(), off: e.disabled, hidden: e.hidden, act: e.dataset.act, main: !e.classList.contains('ghost') }));
const shot = async (page, name) => { if (SHOTS) { await (await page.$('#g-txbtc')).screenshot({ path: join(SHOTS, `${name}.png`) }); } };

const { page, errors, ctx } = await open();
await until(async () => /Ethereum block/.test(await t(page, '#tx-asof')), 120_000);
check(/Ethereum block/.test(await t(page, '#tx-asof')), 'the section reads the live contracts', await t(page, '#tx-next'));
let b = await until(async () => { const x = await btn(page, 'seat'); return !x.off && x; });
check(b?.text === 'Connect wallet' && b.main, 'nobody connected: the first step asks for a wallet', JSON.stringify(b));
check((await t(page, '#tx-cmd')).endsWith('0xYourSeat'), 'the command names no seat yet');
await shot(page, '1-start');

await page.click('#tx-seat-b');
// the sign-in sheet, where the page shows one: the browser wallet in it
await until(async () => (await btn(page, 'seat')).act !== 'connect' || (await page.$$eval('dialog[open] button', (bs) => { const x = bs.find((e) => /test wallet|browser wallet|metamask/i.test(e.textContent)); x?.click(); return false; })), 40_000);
b = await until(async () => { const x = await btn(page, 'seat'); return x.act === 'stake' && x; });
check(b?.text === 'Stake 1,000 TAC' && b.main, 'connected with 1,050 TAC: it offers the stake', JSON.stringify(await btn(page, 'seat')));
check((await t(page, '#tx-cmd')).toLowerCase().endsWith(SEAT), 'the command carries this wallet as the seat');
await shot(page, '2-connected');

await page.click('#tx-seat-b');
check(await until(() => call(SEATS, 'seatsOf(address)(uint256)', SEAT) === '1', 60_000), 'one press staked the seat', `asked ${asked.length}`);
check(asked.length === 2 && asked[0].to.toLowerCase() === TAC.toLowerCase() && asked[1].to.toLowerCase() === SEATS.toLowerCase(), 'the wallet was asked twice: the allowance, then the stake', JSON.stringify(asked.map((x) => x.to)));
check(BigInt(`0x${asked[0].data.slice(-64)}`) === 1000n * 10n ** 18n, 'the allowance is 1,000 TAC and no more');
check(call(TAC, 'balanceOf(address)(uint256)', SEAT) === `${50n * 10n ** 18n}` && call(TAC, 'allowance(address,address)(uint256)', SEAT, SEATS) === '0', '1,000 TAC left the wallet and no allowance is left');
check(await until(async () => /holds a seat/.test(await t(page, '#tx-seat-s')) && (await btn(page, 'seat')).hidden), 'the step is done and its button gone', await t(page, '#tx-seat-s'));

// the machine: it makes its account, prints the link, and joins
const env = { ...process.env, ETH_RPC_URL: RPC, HOLDER: SEAT, PAUSE: '2' }, run = process.env.OPS && join(process.env.OPS, 'maker-run.sh');
let maker, machine;
if (run) {
  maker = execFileSync('bash', [run, join(dir, 'maker'), 'account'], { env, encoding: 'utf8' }).trim().split('\n').pop().toLowerCase();
  machine = spawn('bash', [run, join(dir, 'maker'), 'join'], { env, stdio: ['ignore', 'pipe', 'pipe'] }); ends.push(() => machine.kill());
  let log = ''; for (const s of [machine.stdout, machine.stderr]) s.on('data', (d) => { log += d; }); machine.log = () => log;
} else maker = /Address:\s*(0x[0-9a-fA-F]{40})/.exec(cast('wallet', 'new'))[1].toLowerCase();
await page.evaluate((m) => { location.hash = `#txbtc&maker=${m}`; }, maker);
b = await until(async () => { const x = await btn(page, 'link'); return x.act === 'gas' && x; });
check(b?.text === 'Send it 0.005 ETH for gas' && b.main && (await page.$eval('#tx-maker', (e) => e.value)) === maker, 'the machine’s link fills its address in and offers the gas', JSON.stringify(await btn(page, 'link')));
await shot(page, '3-gas');
const before = asked.length;
await page.click('#tx-link-b');
check(await until(async () => BigInt(await rpc('eth_getBalance', [maker, 'latest'])) > 0n), 'the gas is sent');
check(asked.length === before + 1 && asked.at(-1).to === maker && BigInt(asked.at(-1).value) === 5n * 10n ** 15n, 'it is 0.005 ETH, to the maker’s address', JSON.stringify(asked.at(-1)));
if (!run) await as(maker, DRAW, cast('calldata', 'serve(address)', SEAT));
b = await until(async () => { const x = await btn(page, 'link'); return x.act === 'name' && x; }, 90_000);
check(!!b, 'the machine agreed by itself and the page moved on to naming it', `${await t(page, '#tx-link-s')} ${machine?.log().slice(-300)}`);
await shot(page, '4-name');
await page.click('#tx-link-b');
check(await until(() => call(DRAW, 'holderOf(address)(address)', maker).toLowerCase() === SEAT), 'one press named the maker');
check(await until(async () => /^Linked\./.test(await t(page, '#tx-link-s')) && (await btn(page, 'link')).hidden), 'the page says it is linked', await t(page, '#tx-link-s'));
if (machine) check((await until(() => machine.exitCode !== null)) && machine.exitCode === 0, 'the machine’s join ended by itself', machine.log().slice(-200));
await shot(page, '5-linked');
check(asked.length === 4, 'four confirmations in all', asked.length);
check(errors.length === 0, 'no errors on the page', errors.join(' | '));

// links that should stop a wallet: a maker somebody else named, one set up for another seat, and a typo
await page.evaluate((m) => { location.hash = `#txbtc&maker=${m}`; }, HOUSE.toLowerCase());
check(await until(async () => /has named this maker/.test(await t(page, '#tx-link-s')) && !(await btn(page, 'link')).act), 'a maker another seat named cannot be named here', await t(page, '#tx-link-s'));
const stray = '0x' + '5e'.repeat(20); await as(stray, DRAW, cast('calldata', 'serve(address)', HOUSE));
await page.evaluate((m) => { location.hash = `#txbtc&maker=${m}`; }, stray);
check(await until(async () => /set up for 0x841d…f65d/i.test(await t(page, '#tx-link-s')) && !(await btn(page, 'link')).act), 'a maker set up for another seat says whose it is', await t(page, '#tx-link-s'));
await page.fill('#tx-maker', '0x1234');
check(await until(async () => /not an address/.test(await t(page, '#tx-maker-bad')) && !(await btn(page, 'link')).act), 'a typo is called one');
await ctx.close();

const ph = await open({ phone: true, hash: `#txbtc&maker=${maker}` });
await until(async () => /Ethereum block/.test(await t(ph.page, '#tx-asof')), 90_000);
const wide = await ph.page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
check(wide <= 0, 'nothing runs off a phone’s screen', `${wide}px`);
check((await ph.page.$eval('#t-bitcoin', (e) => !e.hidden)) && (await ph.page.$eval('#tx-maker', (e) => e.value)) === maker, 'the machine’s link opens the right tab on a phone');
await shot(ph.page, '6-phone');
check(ph.errors.length === 0, 'no errors on the phone', ph.errors.join(' | '));
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
done(fails ? 1 : 0);
