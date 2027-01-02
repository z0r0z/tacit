// The proving page (dapp/prove/) in a real browser under its content-security policy, with the computer's tacit-prover and the pool and
// points services stood in by routes: nothing set up (the setup line, with the address), an older prover (the setup line again), paused,
// started from the button (the POST it sends), proving with a bar and the time left, paused mid-proof, a Windows PC, and a phone.
//   PLAYWRIGHT=<path to playwright-core> node tests/prove-page.mjs        (Node 22; SHOTS=<dir> saves screenshots)

import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { extname, join, normalize } from 'node:path';
import { ownRoad } from './direct-route.mjs';
import { saltAddress as poolSaltAddress, marketAddress as poolMarketAddress } from '../worker/src/salt-pool.js';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core')); } catch { console.log('skip - needs playwright-core (PLAYWRIGHT=<path>)'); process.exit(0); }
const DAPP = new URL('../dapp/', import.meta.url).pathname;
const SHOTS = process.env.SHOTS || null;
const TYPES = { '.js': 'text/javascript', '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };

const server = createServer((req, res) => {
  let p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (p.endsWith('/')) p += 'index.html';
  const f = join(DAPP, p);
  if (!f.startsWith(DAPP) || !existsSync(f) || !statSync(f).isFile()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' });
  res.end(readFileSync(f));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://localhost:${server.address().port}`;

const ADDR = '0x66f5a1225e6ac772c461f2b4d8028bf9568f3db5';
const day = Math.floor(Date.now() / 86400000);
const OTHER = '0x' + 'ab'.repeat(20);
const blk = (height, o = {}) => ({ height, hash: '0x' + height.toString(16).padStart(64, '0'), prev: '0x' + (height - 1).toString(16).padStart(64, '0'), ethBlock: 26349000 + height, tx: '0x' + 'cd'.repeat(32), notes: 1, spent: 1, deposits: 0, ...o });
const chain = { blocks: [blk(9389), blk(9388, { notes: 2, spent: 0, deposits: 1, prover: ADDR, points: 20 }), blk(9387, { prover: OTHER, points: 20 }), blk(9386, { house: true })] };
let fails = 0;
const check = (ok, what, got = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : ` (${got})`}`); if (!ok) fails++; };

// The salt pool's newest good finds: two from one send (one row, the better), the house's, and one from two days ago (not shown).
const SALT_ADDR = '0x00000000009f12cd34ef56ab78cd90ef12ab34cd', HOUSE = '0x68575b073de49a94e3e3acf6f3a0d6e3b66267c7';
const SALT_FINDS = () => { const at = Date.now() - 90_000; return [{ address: SALT_ADDR, bits: 44, miner: OTHER, at }, { address: SALT_ADDR, bits: 33, miner: OTHER, at },
  { address: SALT_ADDR, bits: 41, miner: HOUSE, at: Date.now() - 150_000, house: true }, { address: SALT_ADDR, bits: 32, miner: '0x' + 'ef'.repeat(20), at: Date.now() - 200_000 }, { address: SALT_ADDR, bits: 56, miner: OTHER, at: Date.now() - 2 * 86400000 }]; };
// `n` more community GPUs on the board, each asking for work a few seconds ago (their names are `c-<address>`).
const BOARD_GPUS = (n) => Array.from({ length: n }, (_, i) => ({ name: 'c-0x' + (i + 1).toString(16).padStart(40, '0'), community: true, programs: ['btc-state', 'tacit-block'], proved: 0, lastSeenSeconds: 5, racing: null }));
const THIRD = '0x' + '12'.repeat(20);
// Every banked address (GET /prover/salt/bank), the best of them a contract by now which the bank marks `spent` itself
// (the pool reads the chain, so the page asks no RPC of its own).
const BANK_AT = Date.now() - 3 * 86400000, DEPLOYED = '0x00000000000a9147ffd8d41d152d730ca5f84e6c';
const SALT_BANK = () => [{ address: DEPLOYED, bits: 44, miner: OTHER, at: BANK_AT }, { address: '0x0000000000ab12cd34ef56ab78cd90ef12ab34cd', bits: 41, miner: OTHER, at: BANK_AT },
  { address: '0x0000000000cd12cd34ef56ab78cd90ef12ab34cd', bits: 40, miner: HOUSE, at: BANK_AT, house: true },
  ...[1, 2, 3, 4, 5, 6].map((i) => ({ address: '0x00000000' + i + i + '12cd34ef56ab78cd90ef12ab34cd56', bits: 38 - i, miner: OTHER, at: BANK_AT }))];
// The stand-in prover: `local` is what it answers (null: nothing listens), and each POST /mine it was sent.
// The browser's battery, stood in: on the charger unless a scenario unplugs it (window.__battery, then a chargingchange event).
const CHARGER = () => { const b = new EventTarget(); b.charging = true; window.__battery = b; navigator.getBattery = () => Promise.resolve(b); };
const WINDOWS_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
// `more`: the node's other numbers and the checkpoint sit behind summaries, so the scenarios that read them open those first.
// `busy`: a day whose proofs earned more points (50,000 in the pool, 10,000 on the board) than the day's 300 TAC covers at 0.01 TAC a point.
async function open(browser, local, { phone = false, idle = false, busy = false, ua = null, hash = '', init = null, noBank = false, more = true, minBits = 26, apiDown = false, crowd = 0, asking = 0, boardGpus = 0, reviewPaid = true, market = false, landing = false, apiCtl = null, days = null, gpu = false } = {}) {
  const ctx = await browser.newContext(phone ? { viewport: { width: 390, height: 800 }, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148' } : { viewport: { width: 1100, height: 900 }, ...(ua ? { userAgent: ua } : {}) });
  const page = await ctx.newPage();
  // The public Nostr relays are the outside world: a page under test must never post its stand-in jobs to them or read other people's, so
  // each is an empty relay (it ends every read at once and takes every post).
  await page.routeWebSocket(/^wss:\/\//, (ws) => ws.onMessage((m) => {
    let d; try { d = JSON.parse(String(m)); } catch { return; }
    if (d[0] === 'REQ') ws.send(JSON.stringify(['EOSE', d[1]]));
    else if (d[0] === 'EVENT') ws.send(JSON.stringify(['OK', d[1]?.id, true, '']));
  }));
  // The page reads the relay's API through the private route: dapp/relay-route.js sets the hook with `||=`, and the route itself is tested in private-route.test.mjs. Here the hook is a
  // pass-through that records what it carried, so the stand-in API answers and the page never sends a sealed request to a real forwarder (which would answer with the live board).
  await page.addInitScript(() => { globalThis.__tacitRelayFetch = (u, i) => { (globalThis.__relayed ||= []).push(String(u)); return fetch(u, i); }; });
  // the browser is the same wherever this runs: no share sheet, and no GPU for the page unless the scenario is about one
  await page.addInitScript((g) => { delete Navigator.prototype.share; delete Navigator.prototype.canShare; if (!g) Object.defineProperty(Navigator.prototype, 'gpu', { configurable: true, get: () => undefined }); }, gpu);
  if (init) await page.addInitScript(init);
  const errors = [], posts = [], codeReads = [], deskPosts = [], shares = [], deskReads = [], registryReads = [], dayReads = [], paidReads = [], named = [];
  const POT = () => ({ enabled: true, endSec: Math.floor(Date.now() / 1000) + 86400 * 10, lastPaidDay: 7, terms: { dailyWei: '300000000000000000000', capWeiPerPoint: '10000000000000000' }, account: null,
    pocket: { totalWei: '7500000000000000000000', creditedWei: '291270000000000000000', remainingWei: '7208730000000000000000' } });
  page.on('pageerror', (e) => errors.push(e.message));
  // a public Nostr relay that is down (the Relay tab reads several) is the outside world, not the page
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ERR_|WebSocket connection to 'wss:\/\//.test(m.text())) errors.push(m.text()); });
  const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
  await page.route('http://127.0.0.1:47815/**', async (route) => {
    const req = route.request(), path = new URL(req.url()).pathname;
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type' } });
    if (!local.v) return route.abort('connectionrefused');
    if (local.skip > 0 && path === '/health') { local.skip--; return route.abort('connectionrefused'); }   // a read or more that gets no answer, from a prover that is there
    if (path === '/health') return json(route, { ok: true, vkey: '0x00', busy: !!local.v.mine?.job });
    if (path === '/mine' && req.method() === 'GET') return local.v.mine ? json(route, local.v.mine) : json(route, { error: 'not found' }, 404);
    // the help desk job: `local.v.desk` is what GET /helpdesk answers (none: an older prover), and each POST switches it
    if (path === '/helpdesk' && req.method() === 'GET') return local.v.desk ? json(route, local.v.desk) : json(route, { error: 'not found' }, 404);
    if (path === '/helpdesk' && req.method() === 'POST') { const b = JSON.parse(req.postData() || '{}'); deskPosts.push(b); local.v.desk = { ...local.v.desk, on: b.on, api: b.api }; return json(route, local.v.desk); }
    if (path === '/mine' && req.method() === 'POST') {
      const b = JSON.parse(req.postData() || '{}');
      posts.push(b);
      local.v.mine = { ...local.v.mine, on: b.on, miner: b.miner || local.v.mine.miner };
      return json(route, local.v.mine);
    }
    return json(route, { error: 'not found' }, 404);
  });
  await page.route('https://api.tacit.finance/**', (route) => {
    if (apiDown || apiCtl?.down) return route.abort('connectionrefused');
    const u = new URL(route.request().url());
    if (u.pathname === '/prover/pool') return json(route, { ...(idle ? {} : {}), ...(asking ? { askers: { places: asking, addresses: asking, tickets: asking, top: [] } } : {}), queued: idle ? 0 : 3, leased: idle ? 0 : 2, doneToday: 41, minersToday: 2, done24h: 433, miners24h: 11, top: [{ miner: ADDR, proofs: 4 }, { miner: OTHER, proofs: 1 }], terms: { pointsPerProof: 20, proofsPerMinerDay: 30, ...(landing ? { pay: { fullSecs: 60, floorSecs: 600, floorPct: 50 }, landing: { windowSecs: 259200 }, work: { pct: 25, budget: 25000 } } : {}) } });
    if (u.pathname === '/prover/blocks') return json(route, { head: { height: chain.blocks[0].height, hash: chain.blocks[0].hash, ethHead: chain.blocks[0].ethBlock + 25 }, blocks: chain.blocks, cross: [{ digest: '0x' + '89'.repeat(32), bitcoin: 974721, ethereum: { digest: '0x' + '54'.repeat(32), slot: 15592000 }, tx: '0x' + 'ab'.repeat(32), ethBlock: chain.blocks[0].ethBlock, at: Date.now(), by: { miner: OTHER } }] });
    if (u.pathname === '/prover/board') return json(route, { queued: 0, workers: [{ name: `c-${ADDR}`, community: true, programs: ['btc-state'], proved: 3, lastSeenSeconds: 4, racing: null }, { name: `c-${OTHER}`, community: true, programs: ['btc-state'], proved: 1, lastSeenSeconds: 2400, racing: 'btc-state' }, { name: 'c-0x' + 'cd'.repeat(20), community: true, programs: ['btc-state'], proved: 0, lastSeenSeconds: 90000, racing: null }, { name: 'c-0x' + 'ef'.repeat(20), community: true, programs: ['confidential'], proved: 5, lastSeenSeconds: 2 }, { name: 'tacit-a5000', programs: ['confidential', 'eth-state'], proved: 9, lastSeenSeconds: 0 }, ...BOARD_GPUS(boardGpus)], pay: { pointsPerProof: 20, pointsByProgram: { 'btc-state': 1000 } } });
    if (u.pathname === '/prover/pool/recent') return json(route, { proofs: [...(landing ? [{ at: Date.now() - 30_000, miner: OTHER, points: 5, pending: 15, secs: 12 }] : []), { at: Date.now() - 60_000 - (idle ? 30 * 60_000 : 0), house: true, points: 0, secs: 31 }, { at: Date.now() - 120_000 - (idle ? 30 * 60_000 : 0), miner: ADDR, points: 20, secs: 552 }, ...(busy ? [{ at: Date.now() - 2 * 86400000, miner: OTHER, points: 20, secs: 300 }] : [])] });
    if (u.pathname === '/prover/pool/credits') return json(route, { day, over: false, miners: [{ miner: ADDR, proofs: 4, points: 80 }, busy ? { miner: OTHER, proofs: 2496, points: 49920 } : { miner: OTHER, proofs: 1, points: 20 }] });
    if (u.pathname === '/prover/board/credits') return json(route, { day, over: false, miners: busy ? [{ miner: OTHER, proofs: 10, points: 9900 }, { miner: ADDR, proofs: 1, points: 100 }] : [] });
    if (u.pathname === '/pool/snapshot') return json(route, { v: 1, cid: 'bafkreia4g6iad4ec3634pd5lsfcqsmenqcc5oyn3mm2kwezybpwv6iltom', to: 26352486, checkpoint: { eth: { block: 26352486, hash: '0x' + 'e9'.repeat(32) }, tacit: { height: 9441, hash: '0xec803dcef9a1a4c0f64a919b491a226ce22e9d30be225c76a148b0a22b62eb41' }, bitcoin: { relayTip: 974739, reflection: { height: 974721 } }, ethereum: { finalizedSlot: 13450016 } } });
    // the salt pool takes the tab miner's shares: each send is kept, and answered as the pool answers (every salt counted)
    if (u.pathname === '/prover/salt/share' && route.request().method() === 'POST') { const b = JSON.parse(route.request().postData() || '{}'); shares.push(b); const n = (b.salts || []).length, total = shares.reduce((a, x) => a + x.salts.length, 0); return json(route, { ok: true, accepted: n, weight: n, rejected: [], today: { shares: total, weight: total * 4000, best: null } }); }
    // what the address has been paid names it, so the page has it from the API by the private route (ownRoad): the pot's public figures below are the services' own
    if (u.pathname === '/s2/mine') { paidReads.push(u.search); return json(route, { ...POT(), account: { creditedWei: '6000000000000000000' } }); }
    if (u.pathname === '/prover/salt') return json(route, { recent: SALT_FINDS(), pointsPerDay: busy ? 0 : 1500, minBits, ...(market ? { schemes: ['market', 'createx'], shop: '0x' + 'aa'.repeat(20), market: '0x000000000000b361194cfe6312ee3210d53c15aa', nonceMax: 254 } : {}), today: { miners: 2, shares: 30, weight: 400000 }, top: [{ miner: ADDR, shares: 20, weight: 2200 }], live: [{ miner: OTHER, at: Date.now() - 60_000 }, { miner: '0x68575b073de49a94e3e3acf6f3a0d6e3b66267c7', at: Date.now() - 30_000, house: true }, ...Array.from({ length: crowd }, (_, k) => ({ miner: '0x' + (k + 1).toString(16).padStart(40, '0'), at: Date.now() - 45_000 }))], rate: 2_400_000, bank: [{ address: '0x0000000000ab12cd34ef56ab78cd90ef12ab34cd', bits: 41, miner: OTHER }, { address: '0x0000000000cd12cd34ef56ab78cd90ef12ab34cd', bits: 40, miner: '0x68575b073de49a94e3e3acf6f3a0d6e3b66267c7', house: true }] });
    if (u.pathname === '/prover/salt/bank') {
      const bank = SALT_BANK().map((b) => ({ ...b, salt: '0x' + '00'.repeat(32), ...(b.address === DEPLOYED ? { spent: true } : {}) }));
      return noBank ? json(route, {}, 500) : json(route, { bank, free: bank.filter((b) => !b.spent).length });
    }
    return json(route, {}, 404);
  });
  // the public RPC: the page no longer asks it which banked addresses hold code (the bank marks them), so an eth_getCode batch arriving
  // here is a regression and `codeReads` catches it; anything else goes to the network as before
  await page.route('https://ethereum-rpc.publicnode.com/**', (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type' } });
    let b = null; try { b = JSON.parse(req.postData() || 'null'); } catch {}
    // the relay registry's own answers (read from Ethereum: tests/fixtures/relay-registry-ui.json), for the Pay relays card
    if (b && !Array.isArray(b) && b.method === 'eth_call' && String(b.params?.[0]?.to).toLowerCase() === '0x00000000000299f48fb844626ab96c6a20059a01') {
      const d = String(b.params[0].data), R = JSON.parse(readFileSync(new URL('./fixtures/relay-registry-ui.json', import.meta.url), 'utf8')).real;
      const result = d.startsWith('0x06661abd') ? R.count : d.startsWith('0xe1137f19') ? R.relays1 : d.startsWith('0xcf5ad6e6') ? R.urlOf1 : d.startsWith('0x375b3c0a') ? R.minStake : d.startsWith('0x3222012f') ? R.unstakeDelay : '0x';
      registryReads.push(d.slice(0, 10));
      return json(route, { jsonrpc: '2.0', id: b.id, result });
    }
    if (!Array.isArray(b) || !b.length || !b.every((x) => x.method === 'eth_getCode')) return route.fallback();
    codeReads.push(b.length);
    return json(route, b.map((x) => ({ jsonrpc: '2.0', id: x.id, result: String(x.params[0]).toLowerCase() === DEPLOYED ? '0x60806040' : '0x' })));
  });
  // the help desk's public stats: three nodes online and the review record of the page's address
  await page.route('https://tacit-helpdesk.onrender.com/**', (route) => {
    const u = new URL(route.request().url());
    deskReads.push(u.pathname);
    if (u.pathname === '/stats') return json(route, { nodes: { online: 3, miners: [] }, swarm: { findings: { pending: 4 }, reviewers: [{ miner: ADDR.slice(0, 8) + '…' + ADDR.slice(-4), skeptic: { n: 37, right: 22 }, scout: { n: 17, found: 5 } }] }, pay: { paid: reviewPaid, points: { answer: 1, canary: 1, scan: 1, check: 1 }, maxPerDay: 400 } });
    // the day's review points, the points service's tally shape (37 for the address, none on the busy day so its figures stay the pool's and the board's)
    if (u.pathname === '/helpdesk/credits') return json(route, { day: Math.floor(Date.now() / 86400000), over: false, miners: busy ? [] : [{ miner: ADDR.toLowerCase(), proofs: 0, points: 37 }] });
    return json(route, {}, 404);
  });
  // season 1's service, closed: the page reads its total once and adds it to what has been paid out
  await page.route('https://tacit-points.onrender.com/**', (route) => json(route, { enabled: false, pocket: { totalWei: '7500000000000000000000', creditedWei: '100000000000000000000', remainingWei: '0' } }));
  // the ceremony coordinators' heads: open, a few contributions in
  await page.route(/^https:\/\/tacit-p[12]-(ceremony|wrap|pool)\.onrender\.com\//, (route) => json(route, { index: 12, queue: 1, closed: false, sha256: 'a'.repeat(64) }));
  await page.route('https://tacit-txbtc-rounds.onrender.com/**', (route) => json(route, { rounds: [], ready: [] }));
  await page.route('https://tacit-points-s2.onrender.com/**', (route) => { if (/0x/i.test(route.request().url())) named.push(route.request().url()); return json(route, POT()); });
  // (registered after the catch-all above: Playwright takes the last route that matches)
  // `days`: a paid day's public record (GET /mine/day/<n>) by its number; a day it has none for is not found (a day is a record only once it is paid)
  await page.route('https://tacit-points-s2.onrender.com/mine/day/*', (route) => {
    const u = route.request().url(), n = Number(/\/mine\/day\/(\d+)/.exec(u)?.[1]), rec = days ? days(n) : null;
    dayReads.push(u);
    return rec ? json(route, { day: n, sha256: '0'.repeat(64), record: { v: 1, campaign: 'mine', day: n, ...rec } }) : route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, body: 'not paid yet' });
  });
  await ownRoad(page);
  await page.goto(`${ORIGIN}/prove/${hash}`);
  if (more) await page.evaluate(() => document.querySelectorAll('#desk .more, .more.cp').forEach((d) => { d.open = true; }));
  return { page, ctx, errors, posts, codeReads, deskPosts, shares, deskReads, registryReads, dayReads, paidReads, named };
}
const text = (page, s) => page.locator(s).innerText();
// the page's grinding threads, once their number is what is expected (the browser reports a thread started or ended a moment after the page asks)
// (the grinding threads alone: the page's art is drawn by a worker of its own)
const grinders = (page) => page.workers().filter((w) => w.url().includes('/prove/salt-worker.js'));
const threads = async (page, ok, ms = 4000) => { const t0 = Date.now(); while (!ok(grinders(page).length) && Date.now() - t0 < ms) await page.waitForTimeout(50); return ok(grinders(page).length); };
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true }); };

const browser = await chromium.launch();
try {
  // nothing on this computer
  {
    const local = { v: null };
    const { page, ctx, errors, paidReads, named } = await open(browser, local);
    const pay = await page.evaluate(async () => {
      const { drawPay, readClaims } = await import('/prove/txbtc.js');
      const unit = 10n ** 18n, minutes = { make: 107, prove: 56, check: 48 };
      const show = (states, house = 'ready', seatCount = states.length, rounds = [], claims = null) => {
        const holders = [{ house: true, state: house }, ...states.map((state) => ({ state }))];
        const terms = { holders, seatCount, drawn: 5, deposit: 25n * unit, fee: 10n * unit, stake: 1000n * unit };
        return drawPay({ terms, rounds, claims }, minutes);
      };
      const excluded = ['not armed', 'busy', 'next epoch', 'benched', 'out', 'no maker'];
      const seed = '0x' + 'ab'.repeat(32), members = [{ slot: 0 }, { slot: 1 }];
      const rounds = [{ paidEach: 0n }, { seed, paidEach: 15n * unit, members }];
      const word = (n) => '0x' + (n * unit).toString(16).padStart(64, '0');
      let calls;
      const claims = await readClaims(async (c) => { calls = c; return [word(0n), word(12n)]; }, rounds);
      const unknown = await Promise.all([null, [], ['0x', word(0n)], [word(16n), word(0n)]].map((answer) =>
        readClaims(async () => { if (!answer) throw Error('offline'); return answer; }, rounds)));
      return { mixed: show([...excluded, 'ready']), full: show(Array(8).fill('ready')),
        gaps: [show(excluded), show(['ready'], 'not armed'), show(['ready'], 'ready', 301)],
        calls, unknown, history: show([], 'ready', 0, rounds, claims).rows, missing: show([], 'ready', 0, rounds).rows };
    });
    check(pay.mixed.each === '15 TAC' && pay.mixed.sub.includes('if 2') && pay.full.each === '5 TAC', 'only ready makers count, up to the draw cap');
    check(pay.gaps.every((g) => g.each === '—' && !g.rows.includes('Estimated work')), 'no current split without both sides or with a partial sample');
    check(pay.calls.length === 2 && pay.calls.every((c, i) => c.data === '0x814fb3fe' + 'ab'.repeat(32) + String(i).padStart(64, '0')), 'claim reads address the credited seed and slots');
    check(pay.history.includes('15 TAC credited') && pay.history.includes('Slot 0 claimed 0 TAC') && pay.history.includes('Slot 1 claimed 12 TAC'), 'partial claims are distinct from credit');
    check(pay.unknown.every((x) => x === null) && pay.missing.includes('Claims unavailable'), 'missing or malformed claims stay unknown');
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Set up this computer');
    check(await page.locator('#setup').isVisible(), 'not set up: the setup line is shown');
    check(!(await page.locator('#setup .wsl').isVisible()), 'on a Mac, the line alone');
    check((await text(page, '#copy')) === 'Enter your address first' && (await text(page, '#gpu-copy')) === 'Add address', 'with no address the copy buttons ask for one', `${await text(page, '#copy')} | ${await text(page, '#gpu-copy')}`);
    check(!(await page.locator('#go').isVisible()), 'not set up: no start button');
    // the stage's button says what a proof pays and goes to where proving starts: the node's card, at the address field
    await page.waitForFunction(() => document.querySelector('#net-join-pay').textContent.includes('TAC'), null, { timeout: 8000 }).catch(() => {});
    check((await text(page, '#net-join')).replace(/\s+/g, ' ').startsWith('Start proving up to 0.2 TAC a proof'), 'the stage\'s button says what a proof pays', await text(page, '#net-join'));
    await page.waitForFunction(() => document.querySelector('#n-paid').textContent !== '—', null, { timeout: 8000 }).catch(() => {});
    check((await text(page, '#n-paid')) === '391' && (await page.evaluate(() => document.querySelector('#n-paid').previousElementSibling.textContent)) === 'TAC paid out', 'the stage says how much TAC has been paid out so far, both seasons together', await text(page, '#n-paid'));
    await page.click('#net-join');
    await page.waitForFunction(() => document.querySelector('#desk').getBoundingClientRect().top < innerHeight - 200, null, { timeout: 5000 }).catch(() => {});
    check(await page.evaluate(() => document.activeElement.id === 'addr' && document.querySelector('#desk').getBoundingClientRect().top < innerHeight - 200), 'and takes the reader to the node\'s card, at the address field');
    await page.fill('#addr', '0x12');
    check((await text(page, '#addr-bad')).startsWith('That is not an address') && (await page.getAttribute('#addr', 'aria-invalid')) === 'true', 'a half-typed address is told so', await text(page, '#addr-bad'));
    await page.fill('#addr', 'vitalik.eth');
    check((await text(page, '#addr-bad')) === 'Use the 0x address, not the name.', 'a name is told to be an address');
    // an address in mixed capitals has to match its checksum: one letter off is refused, before any TAC is pointed at it (EIP-55's own vector, and the same with its last letter changed)
    await page.fill('#addr', '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAee');
    check((await text(page, '#addr-bad')).startsWith('The capitals in that address do not match its checksum') && (await text(page, '#copy')) === 'Enter your address first', 'a mistyped checksummed address is refused, and nothing can be copied for it', await text(page, '#addr-bad'));
    await page.fill('#addr', '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed');
    check((await text(page, '#addr-bad')) === '' && (await text(page, '#copy')) === 'Copy, then paste in Terminal', 'the same address as its checksum has it is taken', await text(page, '#addr-bad'));
    await page.fill('#addr', '0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaee');
    check((await text(page, '#addr-bad')) === '', 'an address in lower case claims no checksum and is taken', await text(page, '#addr-bad'));
    await page.fill('#addr', 'vitalik.eth');
    await page.click('#copy');
    check(await page.evaluate(() => document.activeElement.id) === 'addr', 'pressing a copy button without an address moves to the field');
    await page.fill('#addr', ADDR);
    check((await text(page, '#addr-bad')) === '' && (await text(page, '#copy')) === 'Copy, then paste in Terminal' && (await text(page, '#gpu-copy')) === 'Copy', 'a good address clears it and the buttons copy', `${await text(page, '#copy')}`);
    check((await text(page, '#setup-hint')).includes('6.2 GB'), 'the setup says how big the first download is', await text(page, '#setup-hint'));
    check(await page.locator('#blocked').isHidden(), 'a prover that is just not installed is not called blocked');
    check((await text(page, '#cmd')).endsWith(ADDR), 'the setup line carries the address', await text(page, '#cmd'));
    await page.waitForFunction(() => document.querySelector('#btc-pay').textContent.includes('TAC'), null, { timeout: 8000 }).catch(() => {});
    check((await page.textContent('#btc-pay')) === '10 TAC a batch, 0.2 a press', 'the GPU card says what a Bitcoin batch and a press pay', await page.textContent('#btc-pay'));
    check((await text(page, '#gpu-cmd')) === `curl -fsSL https://tacit.finance/prove-gpu.sh | sh -s -- ${ADDR}`, 'with the GPU command for the address', await text(page, '#gpu-cmd'));
    await page.waitForFunction(() => document.querySelector('#gpu-n').textContent !== '—', null, { timeout: 8000 }).catch(() => {});
    check((await text(page, '#gpu-n')) === '3 · Tacit\'s included', 'GPUs online: one asked for work just now, one is proving a batch, and Tacit\'s own; one gone a day and a settle-only machine are not', await text(page, '#gpu-n'));
    check((await text(page, '#gpu-me')) === 'waiting for its turn · 3 batches', "the address's own GPU, from its board name", await text(page, '#gpu-me'));
    check((await page.evaluate(() => globalThis.__relayed || [])).some((u) => /\/prover\/board$/.test(u.split('?')[0])), "the board read goes through the private route's fetch, never straight to the API", JSON.stringify(await page.evaluate(() => globalThis.__relayed || [])));
    // The Bitcoin card is the coin, a short name, the pay, the command and one line of needs; the cards and Windows notes sit behind a summary.
    check((await page.locator('[data-card="gpu"] h3 use[href="#tk-btc"]').count()) === 1 && (await text(page, '#h-gpu')) === 'Prove Bitcoin', 'the Bitcoin card has the coin and a short name', await text(page, '#h-gpu'));
    check(!(await page.locator('[data-card="gpu"] .more').evaluate((d) => d.open)) && !(await page.locator('[data-card="gpu"] .more .hint').isVisible()), 'the other cards and Windows are behind a summary, closed');
    await page.locator('[data-card="gpu"] .more summary').click();
    check((await page.locator('[data-card="gpu"] .more .hint').isVisible()) && (await text(page, '[data-card="gpu"] .more .hint')).includes('WSL 2') && (await text(page, '[data-card="gpu"] .more .hint')).includes('--status'), 'and a press opens them, with the Windows note and --status');
    await page.locator('[data-card="gpu"] .more summary').click();
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.click('#copy');
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Waiting for tacit-prover…', null, { timeout: 5000 }).catch(() => {});
    check((await text(page, '#title')) === 'Waiting for tacit-prover…', 'once copied, the page waits for the prover', await text(page, '#title'));
    await page.waitForFunction(() => document.querySelector('#today').textContent.includes('4 pool proofs'));
    check((await text(page, '#pays')).includes('0.2 TAC a proof'), 'what a proof pays is read from the services', await text(page, '#pays'));
    await page.waitForFunction(() => /TAC/.test(document.querySelector('#paid').textContent), null, { timeout: 8000 }).catch(() => {});
    check((await text(page, '#paid')) === '6 TAC · Rewards' && (await page.getAttribute('#paid a', 'href')) === '/rewards/', 'what was paid, with the way to Rewards', await text(page, '#paid'));
    check(named.length === 0 && paidReads.length === 1 && paidReads[0] === `?address=${ADDR.toLowerCase()}`, 'it is asked for once, by the private route, and the points service is never told the address', `${paidReads.join(' ')} | ${named.join(' ')}`);
    await page.waitForFunction(() => document.querySelectorAll('#chain .blk:not(.next):not(.xc)').length === 4);
    check((await text(page, '#height')) === '#9,389', 'the tip is the newest block', await text(page, '#height'));
    check((await text(page, '#last')) === '5 min ago', 'the newest block\'s age is read from Ethereum\'s head', await text(page, '#last'));
    check((await page.locator('#chain .blk:not(.next):not(.xc) .t').first().innerText()) === '5 min ago', 'each block says how long ago it was');
    check((await page.locator('#chain .blk.won').count()) === 2, 'blocks a community prover proved are marked');
    check((await page.locator('#chain .blk.mine').count()) === 1, 'the address\'s own block is picked out');
    await page.waitForFunction(() => document.querySelectorAll('#chain .cube.ghost i.on').length === 2, null, { timeout: 3000 }).catch(() => {});
    check((await page.locator('#chain .cube.ghost i').count()) === 5 && (await page.locator('#chain .cube.ghost i.on').count()) === 2, 'the waiting proofs are drawn in the next block, the leased ones lit');
    check((await page.locator('#pool').count()) === 0, 'and not on a row of their own');
    check((await text(page, '#feed')).includes('+0.2 TAC') && (await text(page, '#feed')).includes('a deposit, proved in 9 min'), 'the feed says who proved what, how fast and what it won', await text(page, '#feed'));
    const mineRank = (await page.locator('#board li.me').innerText()).replace(/\s+/g, ' ');
    check(mineRank.includes('4 pool · 80 pts ≈ 0.8 TAC 9 min each'), 'today\'s contributors separate pool work from GPU work and show the points behind estimated TAC', mineRank);
    check((await text(page, '#board-rate')) === 'Up to 300 TAC a day · 0.01 TAC a point so far · paid after the UTC day ends', 'under them, the daily maximum, provisional point rate and settlement time are explicit', await text(page, '#board-rate'));
    const cols = await page.evaluate(() => [...document.querySelectorAll('#feed li:not(.empty)')].map((li) => Math.round(li.children[1].getBoundingClientRect().right)));
    check(cols.length > 1 && new Set(cols).size === 1, 'the feed\'s TAC column lines up', JSON.stringify(cols));
    check(await page.evaluate(() => [...document.querySelectorAll('.who.gpu')].every((e) => getComputedStyle(e).marginTop === '0px')), 'the Tacit GPU name sits in line (no card style on it)');
    await page.waitForFunction(() => document.querySelector('#crowd-n').textContent === '3 nodes online');
    check((await page.locator('#crowd .pod').count()) === 3, 'the crowd: everyone who proved lately and every node grinding salts, Tacit GPU among them');
    check(await page.locator('#crowd .pod.me').count() === 1, 'with this address picked out');
    const floor = await page.evaluate(() => { const r = document.querySelector('#crowd-row'), b = r.getBoundingClientRect();
      return { standIns: r.querySelectorAll('.sk-pod').length, inside: [...r.children].every((c) => { const x = c.getBoundingClientRect(); return x.top >= b.top - 1 && x.bottom <= b.bottom + 1 && x.left >= b.left - 1 && x.right <= b.right + 1; }), hot: r.querySelectorAll('.pod.hot').length }; });
    check(floor.standIns === 0 && floor.inside, 'the floor draws every node inside its row, with no stand-ins left', JSON.stringify(floor));
    check(floor.hot === 2, 'and rings the nodes whose proof landed in the last few minutes', String(floor.hot));
    check((await text(page, '#crowd-r')).toLowerCase() === '2.4 m salts a second', 'beside the count, how fast the nodes grind salts', await text(page, '#crowd-r'));
    // the stage: what is happening now as a sentence, and the figure for the proofs being made lit with the next block
    check((await text(page, '#net-say-t')) === '2 proofs are being made right now, 3 more waiting.' && (await page.getAttribute('#net-say', 'data-s')) === 'busy', 'the stage says what is happening now', await text(page, '#net-say-t'));
    check((await page.locator('#s-lease.hot').count()) === 1 && (await page.locator('#chain .blk.next.busy').count()) === 1, 'with proofs being made, their figure and the next block are lit');
    check((await page.locator('#chain .sk-blk').count()) === 0, 'and the strip\'s stand-ins are gone once the blocks are read');
    // the newest proofs along a line of time, over the feed's rows
    const tape = await page.evaluate(() => ({ marks: document.querySelectorAll('#tape-l i').length, mine: document.querySelectorAll('#tape-l i.me').length, gpu: document.querySelectorAll('#tape-l i.gpu').length,
      n: document.querySelector('#tape-n').textContent, a: document.querySelector('#tape-a').textContent, label: document.querySelector('#tape').getAttribute('aria-label'),
      inside: [...document.querySelectorAll('#tape-l i')].every((i) => { const x = i.getBoundingClientRect(), b = document.querySelector('#tape-l').getBoundingClientRect(); return x.left >= b.left - 2 && x.right <= b.right + 2; }) }));
    check(tape.marks === 2 && tape.mine === 1 && tape.gpu === 1 && tape.inside && tape.n === 'newest 2 proofs' && tape.a === '2 min ago' && tape.label === 'The newest 2 proofs, from 2 min ago to now', 'the newest proofs are marks along a line of time, this address\'s own picked out', JSON.stringify(tape));
    const bars = await page.evaluate(() => [...document.querySelectorAll('#board > li')].map((li) => li.style.getPropertyValue('--w')));
    check(bars.join() === '100%,25%', 'each of the day\'s provers has a bar as long as its day\'s pay is to the leader\'s', bars.join());
    check((await page.locator('#chain .blk.xc').count()) === 1 && (await text(page, '#chain .blk.xc')).includes('974,721') && (await page.getAttribute('#chain .blk.xc a', 'href')).includes('etherscan.io/tx/0xabab') && (await page.locator('#chain .blk.xc .who').count()) === 1, 'a cross-chain block stands among the settles, with Bitcoin\'s height, its landing and who mined it');
    await page.waitForFunction(() => !document.querySelector('#checkpoint').hidden);
    check((await text(page, '#checkpoint')).includes('#9,441') && (await text(page, '#checkpoint')).includes('Bitcoin 974,721') && (await text(page, '#checkpoint')).includes('Ethereum slot 13,450,016'), 'the day\'s checkpoint: the block, Bitcoin\'s height and where it is kept', await text(page, '#checkpoint'));
    check((await page.locator('#feed li.me').count()) === 1 && !(await text(page, '#feed')).includes('· you'), 'its own proofs in the feed are marked by the row, the name kept short');
    check((await text(page, '#n-done')) === '433' && (await text(page, '#n-provers')) === '11', 'the headline counts are the last 24 hours, not since midnight UTC', `${await text(page, '#n-done')} ${await text(page, '#n-provers')}`);
    const kinds = await page.locator('#chain .blk:not(.next):not(.xc) .k').allInnerTexts();
    check(JSON.stringify(kinds) === JSON.stringify(['Private transfer', 'Deposit', 'Private transfer', 'Private transfer']), 'each block says what it did', JSON.stringify(kinds));
    check((await text(page, '#today')) === '4 pool proofs · 80 points · ≈ 0.8 TAC', 'the rig says which work earned today\'s points and estimated TAC', await text(page, '#today'));
    check((await text(page, '#payout')).startsWith('estimate, settled after the UTC day ends (in '), 'and says the figure is provisional and when it settles', await text(page, '#payout'));
    if (Date.now() % 86400000 >= 7200000) check((await text(page, '#pace')).includes('TAC a day ('), 'and the pace at today\'s rate', await text(page, '#pace'));
    else check(await page.locator('#pace-row').isHidden(), 'no pace in the day\'s first two hours');
    check((await page.locator('#chain .blk.gpu').count()) === 1 && (await page.locator('#chain .blk.gpu').innerText()).includes('Tacit GPU'), 'a block Tacit\'s GPU proved says so');
    const feedText = await text(page, '#feed');
    check((feedText.match(/good salt, 5 zero bytes/g) || []).length === 2 && (feedText.match(/good salt, 4 zero bytes/g) || []).length === 1, 'the feed shows the good salts the nodes mined, in zero bytes', feedText);
    check(!feedText.includes('7 zero bytes') && !feedText.includes(' bits'), 'a send shows its best find once (its 33-bit one is not a second row), a day-old find is not shown, and no bits', feedText);
    check((await page.locator('#feed li').count()) === 5 && (await page.locator('#feed li.salt').count()) === 3, 'proofs and salts share the feed, newest first');
    {
      // the page is two stacks: the node over the salts, the activity over the GPU card; no card sits beside a gap, and a feed row is one line
      const r = await page.evaluate(() => { const b = (s) => { const e = document.querySelector(s).getBoundingClientRect(); return { l: Math.round(e.left), t: Math.round(e.top), b: Math.round(e.bottom), r: Math.round(e.right) }; };
        return { node: b('[data-card="node"]'), salts: b('[data-card="salts"]'), feed: b('[data-card="activity"]'), gpu: b('[data-card="gpu"]'), rows: [...document.querySelectorAll('#feed li:not(.empty)')].map((li) => Math.round(li.getBoundingClientRect().height)) }; });
      check(r.node.l === r.salts.l && r.salts.t - r.node.b === 18, 'the salts card sits right under the node card', JSON.stringify([r.node, r.salts]));
      check(r.feed.l === r.gpu.l && r.gpu.t - r.feed.b === 18 && r.feed.l > r.node.r, 'the GPU card sits right under the activity, which is beside the node', JSON.stringify([r.feed, r.gpu, r.node]));
      const rv = await page.evaluate(() => { const e = document.querySelector('#review').getBoundingClientRect(); return { l: Math.round(e.left), t: Math.round(e.top) }; });
      check(rv.l === r.gpu.l && rv.t - r.gpu.b === 18, 'and the code-review card right under the GPU card', JSON.stringify([rv, r.gpu]));
      check(Math.max(...r.rows) < 70 && Math.max(...r.rows) - Math.min(...r.rows) <= 1, 'a feed row is two lines at most, and every row as tall as the next (the last has no rule under it)', JSON.stringify(r.rows));
    }
    {
      // the shop's deployment is noted in the salts card: the shop named plainly and linked to its page, and the contract linked to its verified source
      const n = await page.evaluate(() => { const p = document.querySelector('[data-card="salts"] #salt-shop'), as = [...(p?.querySelectorAll('a') || [])]; return p ? { text: p.textContent, links: as.map((a) => ({ href: a.getAttribute('href'), target: a.target, rel: a.rel, text: a.textContent })), shown: p.getBoundingClientRect().height > 0 } : null; });
      const [shop, code] = n?.links || [];
      check(n && n.shown && n.links.length === 2 && shop.href === '/shop/' && shop.text === 'the shop' && !shop.target && code.href === 'https://etherscan.io/address/0x00000000000785882df83d4CC6ED45c21eB1176C#code' && code.target === '_blank' && /noopener/.test(code.rel) && code.text === '0x00000000000785882df83d4C…176C' && !/vanity/i.test(n.text), 'the salts card names the shop plainly and links to its page, and to its verified contract', JSON.stringify(n));
      // and says up near the top that the latest version finds addresses for it, in the same card as the mining
      const s = await page.evaluate(() => { const p = document.querySelector('[data-card="salts"] #salt-sell'), a = p?.querySelector('a'), day = document.querySelector('[data-card="salts"] #salt-day'); return p ? { text: p.textContent, href: a?.getAttribute('href'), target: a?.target, shown: p.getBoundingClientRect().height > 0, belowIntro: !!day && !!(day.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING), above: p.getBoundingClientRect().top < (document.querySelector('[data-card="salts"] #salt-bank')?.getBoundingClientRect().top ?? Infinity) } : null; });
      check(s && s.shown && s.belowIntro && s.above && s.href === '/shop/' && !s.target && /latest version/.test(s.text) && /buy one with TAC/.test(s.text) && !/vanity/i.test(s.text), 'the mining section says the latest version finds addresses for the shop, where anyone can buy one with TAC, and links to it', JSON.stringify(s));
    }
    const saltRows = await page.locator('#feed li.salt').allInnerTexts();
    check(saltRows.filter((x) => x.includes('≈ +9.83 TAC')).length === 1 && saltRows.filter((x) => x.includes('< 0.01 TAC')).length === 1, 'a salt shows its part of the day\'s salt pot so far: a 44-bit find 9.83 TAC, a 32-bit one under a cent', saltRows.join(' / '));
    check(saltRows.filter((x) => x.includes('TAC')).length === 2, 'and Tacit\'s own find shows none');
    check((await page.textContent('#salt-best-h')) === 'Best today · 5 leading zero bytes · ≈ +9.83 TAC' && (await page.locator('#salt-best li').count()) === 1, 'the day\'s best find has its own line', await page.textContent('#salt-best-h'));
    check((await text(page, '#pot')) === '7,208 TAC left · 291 paid', 'the prover pot: what is left and what was paid', await text(page, '#pot'));
    check((await text(page, '#typ')) === '9 min' && (await text(page, '#saltpot')) === 'up to 15 TAC, shared by work', 'what a computer can expect: the typical proof and the salt pot', `${await text(page, '#typ')} / ${await text(page, '#saltpot')}`);
    check((await page.locator('#board .spd').allInnerTexts()).includes('–'), 'a prover with no recent proof shows a dash for its speed, not a blank');
    check(await page.locator('#feed-idle').isHidden(), 'no idle line while proofs wait');
    check((await page.locator('#g-prove, [data-card="orders"]').count()) === 0, 'the paid-orders card is gone from the Prove tab');
    check((await page.locator('#tb-bitcoin svg.tk use').getAttribute('href')) === '#tk-btc' && (await page.locator('#tb-relay svg').count()) === 0, 'the Bitcoin tab carries the Bitcoin mark');
    check((await page.locator('#feed li.salt .who.gpu').count()) === 1, 'Tacit\'s GPU is named on its own find');
    const gpuRow = await page.locator('#feed li').first().innerText();
    check(gpuRow.includes('Tacit GPU') && !gpuRow.includes('TAC '), 'the feed shows Tacit\'s GPU, earning nothing', gpuRow);
    check(!(await text(page, '#board')).includes('Tacit GPU'), 'Tacit\'s GPU is never on the leaderboard');
    check((await text(page, '#me')) === '0x66f5…3db5', 'the rig shows the address beside its invader, no NFT number', await text(page, '#me'));
    check(!(await page.content()).includes('zorgz #'), 'no page text names an NFT number');
    check((await text(page, '#next-o')) === '5 pending', 'the next block says how many proofs are waiting or being proved', await text(page, '#next-o'));
    check((await page.locator('#chain .blk .badge img.inv').count()) === 3, 'each proved block wears its prover\'s invader');
    const loaded = await page.locator('img.inv').evaluateAll((xs) => xs.every((x) => x.complete && x.naturalWidth > 0));
    check(loaded, 'every invader image draws');
    await page.click('#chain .blk.mine button');
    const det = await text(page, '#detail');
    check(det.includes('Won') && det.includes('0.2 TAC') && det.includes('you') && det.includes('Deposit') && det.includes('2 new notes · 1 deposit') && det.includes('Make a private deposit'), 'a block opens with what it did, a link to do it, who proved it and what it won', det);
    // a new block lands at the front
    chain.blocks = [blk(9390, { notes: 0, spent: 2 }), ...chain.blocks];
    await page.waitForFunction(() => document.querySelector('#chain .blk:not(.next):not(.xc)')?.dataset.h === '9390', null, { timeout: 12000 });
    check(await page.locator('#chain .blk.new').count() === 1, 'a new block lands with the landing animation');
    check((await page.locator('#chain .blk').first().getAttribute('class')).includes('next'), 'the next block stays at the front');
    check((await text(page, '#height')) === '#9,390', 'the tip moves on');
    check((await text(page, '#net-say-t')) === 'Block #9,390 just landed: a withdrawal.' && (await page.getAttribute('#net-say', 'data-s')) === 'landed', 'and the stage says which block landed and what it was', await text(page, '#net-say-t'));
    await shot(page, 'prove-none');
    // the prover appears (the line was pasted): the page sees it on its own
    const NOW = { threads: 2, background: true, pausedFor: 'not mining' };   // what a prover from v0.6.3 on adds to /mine's salt
    local.v = { mine: { miner: null, on: false, job: null, proved: 0, salt: { on: false, rate: 0, minBits: 26, ...NOW } } };
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Paused', null, { timeout: 8000 });
    check(!(await page.locator('#setup').isVisible()), 'once it answers, the setup line goes');
    local.v = { mine: { miner: null, on: false, job: null, proved: 0 } };
    await page.waitForFunction(() => document.querySelector('#salt-day').textContent.startsWith('Run the setup line again'), null, { timeout: 8000 });
    check(await page.locator('#setup').isVisible(), 'a node from before salt mining is shown the setup line, to update');
    // v0.6.0 to v0.6.2 mine salts but report no `background`: they are told to update too, with what the update brings
    local.v = { mine: { miner: null, on: false, job: null, proved: 0, salt: { on: false, rate: 0, minBits: 26 } } };
    await page.waitForFunction(() => document.querySelector('#salt-day').textContent.includes('more gently'), null, { timeout: 8000 });
    check(await page.locator('#setup').isVisible() && (await text(page, '#salt-day')).startsWith('Run the setup line again'), 'a node from before gentle mining is shown the setup line, to update', await text(page, '#salt-day'));
    await shot(page, 'prove-update-gentle');
    // and a current one is not
    local.v = { mine: { miner: null, on: false, job: null, proved: 0, salt: { on: false, rate: 0, minBits: 26, ...NOW } } };
    await page.waitForFunction(() => !document.querySelector('#salt-day').textContent.startsWith('Run the setup line again'), null, { timeout: 8000 });
    check(!(await page.locator('#setup').isVisible()), 'a current prover is not told to update');
    check(errors.length === 0, 'no page errors', errors.join(' | '));
    await ctx.close();
  }
  // a day with more proof points than its amount covers at the cap: 60,000 points share 300 TAC, 0.005 TAC a point so far, and every figure
  // is at that rate; a proof from an earlier day shows no TAC (its day's rate is not read)
  {
    const { page, ctx, errors } = await open(browser, { v: null }, { busy: true });
    await page.fill('#addr', ADDR);
    await page.waitForFunction(() => document.querySelector('#board-rate').textContent.includes('a point'), null, { timeout: 8000 }).catch(() => {});
    check((await text(page, '#board-rate')) === 'Up to 300 TAC a day · 0.005 TAC a point so far · paid after the UTC day ends', 'a busy day: under the leaderboard, today\'s provisional rate is below the cap', await text(page, '#board-rate'));
    const busyRank = (await page.locator('#board li.me').innerText()).replace(/\s+/g, ' ');
    check(busyRank.includes('4 pool · 1 GPU · 180 pts ≈ 0.9 TAC'), 'the leaderboard at today\'s rate, with unlike pool and GPU work counted separately', busyRank);
    const firstRow = (await page.locator('#board li').first().innerText()).replace(/\s+/g, ' ');
    check(firstRow.includes('2,496 pool · 10 GPU · 59,820 pts') && firstRow.includes('≈ 299.1 TAC'), 'and ranked by what the day pays while keeping the pool and board counts distinct', firstRow);
    check((await text(page, '#today')) === '4 pool proofs · 1 GPU job · 180 points · ≈ 0.9 TAC', 'and the address\'s own day explains its pool work, GPU work, points and estimate', await text(page, '#today'));
    const climb = (await text(page, '#rank')).replace(/\s+/g, ' ');
    check(climb === '#2 of 2 59,641 more points to pass #1' && (await page.locator('#rank .climb').getAttribute('style')) === '--w:0%', 'the address\'s place today, and the points to the next place up', climb);
    await page.waitForFunction(() => document.querySelector('#salt-day').textContent.includes('nothing more today'), null, { timeout: 8000 }).catch(() => {});
    check((await text(page, '#salt-day')) === 'Proofs have used today\'s TAC, so salts pay nothing more today. They pay again from 00:00 UTC. Proofs come first.', 'a day whose proofs used all its TAC says salts pay nothing more today', await text(page, '#salt-day'));
    await page.waitForFunction(() => !document.querySelector('#typ-row').hidden, null, { timeout: 8000 }).catch(() => {});
    check((await text(page, '#typ')) === '5 min to 9 min', 'a typical proof is a range when the newest proofs differ', await text(page, '#typ'));
    check((await text(page, '#pays')) === '0.1 TAC a proof today (up to 0.2), up to 30 a day', 'what a proof pays today, and the most', await text(page, '#pays'));
    check((await text(page, '#net-join-pay')) === '0.1 TAC a proof today', 'and the stage\'s button says what a proof pays today, not the most it could', await text(page, '#net-join-pay'));
    await page.waitForFunction(() => document.querySelector('#btc-pay').textContent.includes('TAC'), null, { timeout: 8000 }).catch(() => {});
    check((await page.textContent('#btc-pay')) === '5 TAC a batch, 0.1 a press', 'a Bitcoin batch and a press at today\'s rate', await page.textContent('#btc-pay'));
    const rows = await page.locator('#feed li:not(.salt)').allInnerTexts();
    check(rows.some((x) => x.includes('proved in 9 min') && x.includes('+0.1 TAC')), 'a proof of today\'s at today\'s rate', rows.join(' / '));
    check(rows.some((x) => x.includes('proved in 5 min') && !x.includes('TAC')), 'a proof of an earlier day shows no TAC', rows.join(' / '));
    await page.waitForFunction(() => document.querySelectorAll('#chain .blk.mine').length === 1, null, { timeout: 8000 }).catch(() => {});
    await page.click('#chain .blk.mine button');
    const det = await text(page, '#detail');
    check(det.includes('Won') && det.includes('0.1 TAC'), 'a block of today\'s won at today\'s rate', det);
    await shot(page, 'prove-busy-day');
    check(errors.length === 0, 'no page errors', errors.join(' | '));
    await ctx.close();
  }
  // nothing queued: the stats say what the nodes do meanwhile
  {
    const { page, ctx } = await open(browser, { v: null }, { idle: true });
    await page.waitForFunction(() => document.querySelector('#l-lease').textContent === 'Salts a second');
    check((await text(page, '#n-wait')) === '0' && (await text(page, '#n-lease')) === '2.4 M', 'with nothing queued, nothing waits and the nodes grind salts this fast', `${await text(page, '#n-wait')} ${await text(page, '#n-lease')}`);
    await page.waitForFunction(() => document.querySelector('#next-o')?.textContent === 'mining salts');
    check(true, 'the next block says the nodes are mining salts meanwhile');
    check((await text(page, '#net-say-t')) === 'No proof is waiting. The nodes mine salts meanwhile, 2.4 M/s.' && (await page.getAttribute('#net-say', 'data-s')) === 'quiet' && (await page.locator('#s-lease.hot').count()) === 0, 'and so does the stage, with nothing lit', await text(page, '#net-say-t'));
    await page.waitForFunction(() => !document.querySelector('#feed-idle').hidden);
    check((await text(page, '#feed-idle')).includes('A private deposit starts the next proof') && (await page.getAttribute('#feed-idle a', 'href')) === '/', 'nothing waiting and no proof for ten minutes: the feed says where the next one comes from');
    await ctx.close();
  }
  // a busy floor: every node is counted, and drawn at the size that fits them in the row; on a phone, as many as fit and the rest as a number
  {
    const { page, ctx, errors } = await open(browser, { v: null }, { crowd: 60 });
    await page.waitForFunction(() => document.querySelector('#crowd-n').textContent === '63 nodes online', null, { timeout: 10000 });
    const f = await page.evaluate(() => { const r = document.querySelector('#crowd-row'), b = r.getBoundingClientRect(), tabs = document.querySelector('.tabs').getBoundingClientRect();
      return { pods: r.querySelectorAll('.pod').length, more: r.querySelector('.more-n')?.textContent || '', px: r.querySelector('.pod img').width, h: Math.round(b.height),
        inside: [...r.children].every((c) => { const x = c.getBoundingClientRect(); return x.top >= b.top && x.bottom <= b.bottom && x.left >= b.left && x.right <= b.right; }), tabs: Math.round(tabs.top + scrollY) }; });
    check(f.pods === 63 && !f.more && f.inside && f.px < 28 && f.px >= 16, 'sixty-three nodes on a wide screen: all drawn, smaller, inside the row', JSON.stringify(f));
    const quiet = await open(browser, { v: null });
    await quiet.page.waitForFunction(() => document.querySelector('#crowd-n').textContent === '3 nodes online');
    const q = await quiet.page.evaluate(() => ({ h: Math.round(document.querySelector('#crowd-row').getBoundingClientRect().height), px: document.querySelector('#crowd-row .pod img').width, tabs: Math.round(document.querySelector('.tabs').getBoundingClientRect().top + scrollY) }));
    check(q.h === f.h && q.px === 28, 'the row is as tall with three nodes as with sixty-three (their faces full size)', JSON.stringify([q, f.h]));
    await quiet.ctx.close();
    check(errors.length === 0, 'a busy floor: no page errors', errors.join(' | '));
    await ctx.close();
    const ph = await open(browser, { v: null }, { phone: true, crowd: 90 });
    await ph.page.waitForFunction(() => document.querySelector('#crowd-n').textContent === '93 nodes online', null, { timeout: 10000 });
    const g = await ph.page.evaluate(() => { const r = document.querySelector('#crowd-row'), b = r.getBoundingClientRect();
      return { pods: r.querySelectorAll('.pod').length, more: r.querySelector('.more-n')?.textContent || '', inside: [...r.children].every((c) => { const x = c.getBoundingClientRect(); return x.top >= b.top && x.bottom <= b.bottom && x.left >= b.left && x.right <= b.right; }),
        over: document.documentElement.scrollWidth > innerWidth }; });
    check(g.pods < 93 && g.more === `+${93 - g.pods}` && g.inside && !g.over, 'ninety-three nodes on a phone: as many as fit, the rest as a number, nothing outside the row or the page', JSON.stringify(g));
    await ph.ctx.close();
  }
  // the pool counts nodes the page cannot name (the ones that asked for work in the last thirty seconds, and the ones proving): they are in the count and drawn as a number after
  // the faces, so a quiet hour of proofs does not make the network look empty; the board's GPUs are named in the row, and this page's own node is in it before it has proved or sent a share
  {
    const box = (page) => page.evaluate(() => { const r = document.querySelector('#crowd-row'), b = r.getBoundingClientRect();
      return { pods: r.querySelectorAll('.pod').length, more: r.querySelector('.more-n')?.textContent || '', px: r.querySelector('.pod img').width,
        inside: [...r.children].every((c) => { const x = c.getBoundingClientRect(); return x.top >= b.top && x.bottom <= b.bottom && x.left >= b.left && x.right <= b.right; }) }; });
    const a = await open(browser, { v: null }, { asking: 700 });
    await a.page.waitForFunction(() => document.querySelector('#crowd-n').textContent === '702 nodes online', null, { timeout: 10000 });
    const qa = await box(a.page);
    check(qa.pods === 3 && qa.more === '+699' && qa.px === 28 && qa.inside, 'seven hundred nodes asking for work, two proving, three named: all counted, the three drawn, the rest a number', JSON.stringify(qa));
    check(a.errors.length === 0, 'asking nodes: no page errors', a.errors.join(' | '));
    await a.ctx.close();
    const g = await open(browser, { v: null }, { boardGpus: 120 });
    await g.page.waitForFunction(() => document.querySelector('#crowd-n').textContent === '123 nodes online', null, { timeout: 10000 });
    const qg = await box(g.page);
    check(qg.pods + (qg.more ? Number(qg.more.slice(1)) : 0) === 123 && qg.pods > 3 && qg.inside, 'a hundred and twenty GPUs on the board join the three: all counted, as many drawn as fit, any rest a number', JSON.stringify(qg));
    await g.ctx.close();
    const b = await open(browser, { v: null }, { boardGpus: 120, asking: 700 });
    await b.page.waitForFunction(() => document.querySelector('#crowd-n').textContent === '702 nodes online', null, { timeout: 10000 });
    const qb = await box(b.page);
    check(qb.pods + (qb.more ? Number(qb.more.slice(1)) : 0) === 702 && qb.pods > 3 && qb.inside, 'the pool\'s count and the board\'s overlap: the larger is taken, the named ones drawn first', JSON.stringify(qb));
    await b.ctx.close();
    const own = await open(browser, { v: { mine: { miner: THIRD, on: true, job: null, proved: 0 } } }, { more: false });
    await own.page.waitForFunction(() => document.querySelector('#crowd-n').textContent === '4 nodes online', null, { timeout: 10000 });
    check(await own.page.locator('#crowd .pod[title^="0x1212"]').count() === 1, 'a prover that is mining is in the crowd before it has proved or sent a share');
    await own.ctx.close();
    const paused = await open(browser, { v: { mine: { miner: THIRD, on: false, job: null, proved: 0 } } }, { more: false });
    await paused.page.waitForFunction(() => document.querySelector('#crowd-n').textContent === '3 nodes online', null, { timeout: 10000 });
    check(await paused.page.locator('#crowd .pod[title^="0x1212"]').count() === 0, 'a prover that is paused is not');
    await paused.ctx.close();
  }
  // the network's API not answering: the stage says so, and keeps the places of what it could not read (nothing is taken away, so nothing moves)
  {
    const { page, ctx, errors } = await open(browser, { v: null }, { apiDown: true });
    const before = await page.evaluate(() => Math.round(document.querySelector('.tabs').getBoundingClientRect().top + scrollY));
    await page.waitForFunction(() => document.querySelector('#net-say-t').textContent === 'The network is not answering. Trying again…', null, { timeout: 20000 });
    const s = await page.evaluate(() => ({ strip: !document.querySelector('#chain').hidden && document.querySelectorAll('#chain .sk-blk').length, floor: document.querySelectorAll('#crowd-row .sk-pod').length, tip: document.querySelector('#height').textContent,
      tabs: Math.round(document.querySelector('.tabs').getBoundingClientRect().top + scrollY), state: document.querySelector('#net-say').dataset.s, over: document.documentElement.scrollWidth > innerWidth }));
    check(s.strip === 8 && s.floor === 18 && s.tip === '—' && s.state === '', 'an API that does not answer: the stage says so, with the strip\'s and the floor\'s stand-ins still there', JSON.stringify(s));
    check(s.tabs === before && !s.over, 'and nothing under the stage has moved', `${before} → ${s.tabs}`);
    check((await text(page, '#title')) === 'Set up this computer' && (await page.locator('#setup').isVisible()), 'the node\'s card still works without it');
    check(errors.length === 0, 'and the page has no errors', errors.join(' | '));
    await ctx.close();
  }
  // a pool that pays a share when a proof is made and the rest when its deposit lands: the page says what is paid now and what waits, and where the address stands
  {
    // the paid days (GET /mine/day/<n>): yesterday ADDR and ADDR2 earned, the day before only ADDR, and the day before that neither
    const ADDR2 = '0x' + '34'.repeat(20), DAYNO = Math.floor(Date.now() / 86400000);
    const paid = (n) => (n === DAYNO - 1 ? { tally: [{ miner: ADDR, proofs: 9, points: 80 }, { miner: ADDR2, proofs: 2, points: 20 }, { miner: OTHER, proofs: 50, points: 900 }], credits: [{ id: 'a', address: ADDR, wei: '320000000000000000' }] }
      : n === DAYNO - 2 ? { tally: [{ miner: ADDR, proofs: 5, points: 40 }], credits: [] } : n === DAYNO - 3 ? { tally: [{ miner: OTHER, proofs: 3, points: 10 }], credits: [] } : null);
    const { page, ctx, errors, dayReads } = await open(browser, { v: null }, { landing: true, days: paid });
    await page.fill('#addr', ADDR);
    await page.waitForFunction(() => document.querySelector('#net-join-pay').textContent.includes('up to'), null, { timeout: 8000 }).catch(() => {});
    check((await text(page, '#net-join-pay')) === '0.05 TAC a proof, up to 0.2', 'the stage\'s button says what a proof pays at once, and the most', await text(page, '#net-join-pay'));
    await page.waitForFunction(() => document.querySelector('#pays').textContent.includes('once its deposit lands'), null, { timeout: 8000 }).catch(() => {});
    check((await text(page, '#pays')) === '0.05 TAC a proof, up to 0.2 once its deposit lands, up to 30 a day', 'the node\'s Pays line says the same', await text(page, '#pays'));
    await page.waitForFunction(() => !document.querySelector('#board-rule').hidden, null, { timeout: 8000 }).catch(() => {});
    check((await text(page, '#board-rule')).endsWith('A quarter is paid when it is proved, the rest when its deposit lands on the pool, within 3 days.'), 'the pay rule says how the two parts are paid', await text(page, '#board-rule'));
    const rows = await page.locator('#feed li:not(.salt)').allInnerTexts();
    check(rows.some((x) => x.includes('proved in 12 s') && x.includes('+0.05 TAC') && x.includes('+0.15 when its deposit lands')), 'a proof whose deposit has not landed shows what it was paid and what is still to come', rows.join(' / '));
    check(rows.some((x) => x.includes('proved in 9 min') && x.includes('+0.2 TAC') && !x.includes('when it lands')), 'and one with nothing waiting says nothing of it', rows.join(' / '));
    await page.waitForFunction(() => document.querySelector('#today').textContent.includes('4 pool proofs'), null, { timeout: 8000 }).catch(() => {});
    const rank = (await text(page, '#rank')).replace(/\s+/g, ' ');
    check(rank === '#1 of 2 ahead by 60 points' && (await page.locator('#rank .climb').getAttribute('style')) === '--w:100%', 'the leader\'s place today, and how far ahead it is', rank);
    await page.waitForFunction(() => document.querySelector('#streak').textContent.includes('3 days'), null, { timeout: 8000 }).catch(() => {});
    const run = (await text(page, '#streak')).replace(/\s+/g, ' ');
    check(run === '3 days kept today', 'days in a row, from the paid days: today and the two before it', run);
    check(dayReads.length === 3 && dayReads.every((u) => !/0x/i.test(u)) && dayReads.some((u) => u.endsWith(`/${DAYNO - 3}`)), 'the paid days are asked for the same way for everyone (no address in a read), back to the first with nothing', dayReads.join(' '));
    await page.fill('#addr', ADDR2);
    await page.waitForFunction(() => document.querySelector('#streak').textContent.includes('prove today'), null, { timeout: 8000 }).catch(() => {});
    const risk = (await text(page, '#streak')).replace(/\s+/g, ' ');
    check(risk === '1 day prove today to keep it', 'a run that ends tonight says so', risk);
    await page.fill('#addr', '0x' + '12'.repeat(20));
    await page.waitForFunction(() => document.querySelector('#today').textContent.includes('No proofs yet'), null, { timeout: 8000 }).catch(() => {});
    const none = (await text(page, '#rank')).replace(/\s+/g, ' ');
    check(none === 'Not yet 2 provers have earned today', 'an address with no work yet is told how many have earned today', none);
    check(await page.locator('#streak-row').isHidden(), 'and has no run to show');
    const seen = dayReads.length;
    await page.fill('#addr', ADDR);
    await page.waitForFunction(() => document.querySelector('#rank').textContent.includes('#1 of 2'), null, { timeout: 8000 }).catch(() => {});
    await page.waitForFunction(() => document.querySelector('#streak').textContent.includes('3 days'), null, { timeout: 8000 }).catch(() => {});
    check(!(await page.locator('#streak-row').isHidden()) && (await page.evaluate((a) => JSON.parse(localStorage.getItem(`tacit-prove-days:${a}`) || '[]').length, ADDR)) >= 3 && dayReads.length === seen, 'coming back to an address asks for no day it has read before: they are kept in this browser', `${dayReads.length} reads, ${seen} before`);
    await shot(page, 'prove-landing');
    await page.fill('#addr', '');
    check(await page.locator('#rank-row').isHidden(), 'with no address there is no place to show');
    check(errors.length === 0, 'and the page has no errors', errors.join(' | '));
    await ctx.close();
  }
  // the network stops answering while the page is open: the stage says what it shows is the last seen, and goes back to live words when it answers again
  {
    const apiCtl = { down: false };
    const { page, ctx, errors } = await open(browser, { v: null }, { apiCtl });
    await page.waitForFunction(() => document.querySelectorAll('#chain .blk:not(.next):not(.xc)').length >= 4, null, { timeout: 45000 });
    const seen = await page.evaluate(() => ({ n: document.querySelectorAll('#chain .blk:not(.next):not(.xc)').length, tip: document.querySelector('#height').textContent }));
    apiCtl.down = true;
    await page.waitForFunction(() => document.querySelector('#net-say').dataset.s === 'lost', null, { timeout: 60000 });
    check((await text(page, '#net-say-t')) === 'Lost the network. Showing what was last seen, trying again…' && (await page.locator('#chain .blk:not(.next):not(.xc)').count()) === seen.n && (await text(page, '#height')) === seen.tip, 'a network that stops answering: said so, and what was seen stays where it was', await text(page, '#net-say-t'));
    apiCtl.down = false;
    await page.waitForFunction(() => document.querySelector('#net-say').dataset.s !== 'lost', null, { timeout: 30000 });
    check((await text(page, '#net-say-t')) !== 'Lost the network. Showing what was last seen, trying again…', 'and it is back to what the network is doing once it answers', await text(page, '#net-say-t'));
    check(errors.length === 0, 'with no page errors', errors.join(' | '));
    await ctx.close();
  }
  // a returning prover is found without a click when the browser has already let this site reach the computer, and not before it has been asked
  {
    // the browser's permission for the computer's own programs, stood in: it is not given until the scenario says (window.__lnaGive), and says so as the real one does, by a change
    const asked = () => {
      Object.defineProperty(navigator, 'userActivation', { value: { hasBeenActive: false }, configurable: true });
      const st = new EventTarget(); let state = 'prompt';
      Object.defineProperty(st, 'state', { get: () => state });
      window.__lnaGive = () => { state = 'granted'; st.dispatchEvent(new Event('change')); };
      navigator.permissions.query = async ({ name }) => (name === 'local-network-access' ? st : Object.assign(new EventTarget(), { state: 'prompt' }));
    };
    const local = { v: { mine: { miner: ADDR, on: false, job: null, proved: 0 } } };
    const a = await open(browser, local, { init: asked });
    await a.page.waitForTimeout(5000);
    check((await text(a.page, '#title')) === 'Set up this computer', 'before a click, with the permission not given, the page does not look for the prover', await text(a.page, '#title'));
    await a.page.evaluate(() => window.__lnaGive());
    await a.page.waitForFunction(() => document.querySelector('#title').textContent === 'Paused', null, { timeout: 2500 }).catch(() => {});
    check((await text(a.page, '#title')) !== 'Set up this computer', 'once the browser says yes, the prover is found with no click', await text(a.page, '#title'));
    check(a.errors.length === 0, 'with no page errors', a.errors.join(' | '));
    await a.ctx.close();
  }
  // a Windows PC: Ubuntu installed first, then the same line pasted in Ubuntu; the switch goes back to Mac or Linux
  {
    const { page, ctx, errors } = await open(browser, { v: null }, { ua: WINDOWS_UA });
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Set up this computer');
    check(await page.locator('#setup .wsl').isVisible(), 'Windows: installing Ubuntu comes first');
    // drawn, not only laid out: no inherited style (such as the reward pop's opacity) hides the steps
    check(await page.evaluate(() => [...document.querySelectorAll('#setup .wsl, #setup .wsl *')].every((e) => getComputedStyle(e).opacity === '1')), 'and its steps are drawn');
    check((await page.getAttribute('#setup [data-os="win"]', 'aria-pressed')) === 'true', 'and the switch says Windows');
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.click('#wsl-copy');
    check((await page.evaluate(() => navigator.clipboard.readText())) === 'wsl --install', 'the first step copies wsl --install');
    await page.fill('#addr', ADDR);
    check((await text(page, '#copy')) === 'Copy, then paste in Ubuntu', 'the line is pasted in Ubuntu', await text(page, '#copy'));
    await page.click('#copy');
    check((await page.evaluate(() => navigator.clipboard.readText())).endsWith(ADDR), 'the second copies the setup line for the address');
    check((await text(page, '#say')).startsWith('Copied. Paste it in Ubuntu'), 'and says where to paste it', await text(page, '#say'));
    const over = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    check(!over, 'no sideways scroll with the Windows steps');
    await shot(page, 'prove-windows');
    await page.click('#setup [data-os="unix"]');
    check(!(await page.locator('#setup .wsl').isVisible()) && (await text(page, '#copy')) === 'Copy, then paste in Terminal', 'the switch goes back to Mac or Linux');
    check(errors.length === 0, 'no page errors on Windows', errors.join(' | '));
    await ctx.close();
  }
  // an older prover: no GET /mine
  {
    const { page, ctx } = await open(browser, { v: { mine: null } });
    await page.waitForFunction(() => document.querySelector('#title').textContent.startsWith('Update'));
    check(await page.locator('#setup').isVisible(), 'an older prover is shown the setup line to update');
    await ctx.close();
  }
  // the full bank not answering: the summary's best addresses are listed, none marked
  {
    const { page, ctx, errors } = await open(browser, { v: null }, { noBank: true });
    await page.waitForFunction(() => document.querySelectorAll('#salt-bank li').length > 0, null, { timeout: 8000 });
    check((await page.locator('#salt-bank li').count()) === 2 && (await page.locator('#salt-bank li.used').count()) === 0 && (await page.textContent('#salt-bank-h')) === 'Banked for deploys · 2', 'without the full list the summary\'s best addresses show', await page.textContent('#salt-bank-h'));
    check(errors.length === 0, 'and the page has no errors', errors.join(' | '));
    await ctx.close();
  }
  // paused, then started from the button, then a proof under way, then paused mid-proof
  {
    const local = { v: { mine: { miner: ADDR, on: false, job: null, proved: 0 } } };
    const { page, ctx, errors, posts, codeReads } = await open(browser, local);
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Paused');
    check((await page.inputValue('#addr')).toLowerCase() === ADDR, 'the prover\'s own address fills the field');
    check((await text(page, '#go')) === 'Start proving', 'paused: the button starts');
    await page.click('#go');
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Waiting for the next proof');
    check(posts.length === 1 && posts[0].on === true && posts[0].miner.toLowerCase() === ADDR, 'Start sends on with the address', JSON.stringify(posts));
    check((await text(page, '#net-join span')) === 'Your node is on', 'and the stage\'s button says the node is on', await text(page, '#net-join span'));
    local.v.mine = { ...local.v.mine, salt: { on: true, rate: 2_400_000, minBits: 26, threads: 2, background: true, pausedFor: null } };
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Mining salts until the next proof');
    await page.waitForFunction(() => document.querySelector('#salt').textContent.includes('M/s'));
    check((await text(page, '#salt')) === '20 shares · 0.08 TAC so far · 2.4 M/s', 'between proofs the node grinds salts: its shares, its part of the day and its speed', await text(page, '#salt'));
    await page.waitForFunction(() => document.querySelector('#salt-bank li.used'), null, { timeout: 8000 });
    check((await page.textContent('#salt-bank-h')) === 'Banked for deploys · 9 · 1 deployed', 'the bank says what it is: how many are banked and how many were deployed to', await page.textContent('#salt-bank-h'));
    check((await text(page, '#salt-pay')).includes('up to 15 TAC today') && (await text(page, '#salt-bank')).includes('Tacit GPU'), 'the salt pot and the addresses banked, Tacit GPU\'s named so', await text(page, '#salt-pay'));
    check((await page.locator('#salt-bank li').count()) === 9, 'every banked address is listed, not the best few', String(await page.locator('#salt-bank li').count()));
    const dep = page.locator('#salt-bank li.used');
    check((await dep.count()) === 1 && (await dep.locator('a.dep').innerText()) === 'Deployed' && (await dep.locator('a.dep').getAttribute('href')) === `https://etherscan.io/address/${DEPLOYED}`
      && (await dep.locator('code').getAttribute('title')) === DEPLOYED && (await dep.locator('code').innerText()).startsWith('0x00000000000a9147'), 'an address with a contract on it says so, with the link to it, and shows the whole address on hover');
    check((await page.locator('#salt-bank li:not(.used) a').count()) === 0, 'the rest carry no link');
    // beside the other cards the list takes the room its column has, its rows kept together; in one column it is a short list that scrolls
    const tall = await page.locator('#salt-bank li').evaluateAll((l) => Math.max(...l.map((e) => e.getBoundingClientRect().height)));
    check(tall < 40, 'a short list is not stretched over the card', String(tall));
    await page.setViewportSize({ width: 800, height: 900 });
    await page.locator('#salt-bank').evaluate((el) => { el.scrollTop = 1; el.scrollTop = 0; }); await page.waitForTimeout(200);
    const box = await page.locator('#salt-bank').evaluate((el) => ({ over: el.scrollHeight > el.clientHeight, y: getComputedStyle(el).overflowY, tab: el.tabIndex, more: el.classList.contains('more'), h: el.clientHeight, last: el.lastElementChild.getBoundingClientRect().top > el.getBoundingClientRect().bottom }));
    check(box.over && box.y === 'auto' && box.tab === 0 && box.more && box.last && box.h < 160, 'the list scrolls (from the keyboard too), shows the first rows with the rest below, and fades at the foot', JSON.stringify(box));
    await page.setViewportSize({ width: 1100, height: 900 });
    await page.locator('#salt-bank').evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await page.waitForFunction(() => !document.querySelector('#salt-bank').classList.contains('more') && document.querySelector('#salt-bank').lastElementChild.getBoundingClientRect().bottom <= document.querySelector('#salt-bank').getBoundingClientRect().bottom + 1);
    check(true, 'scrolled to the end, the last address is in view and the fade is gone');
    check(codeReads.length === 0, 'the page asks no RPC which addresses are spent: the bank says so itself', JSON.stringify(codeReads));
    local.v.mine = { ...local.v.mine, job: { id: 'j1', secs: 120, stage: 'shrink', eta: 360 }, proved: 2 };
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Proving');
    check((await text(page, '#net-join span')) === 'Your node is proving', 'proving: the stage\'s button says so', await text(page, '#net-join span'));
    const forge = await page.evaluate(() => [...document.querySelectorAll('#forge li')].map((li) => { const r = li.getBoundingClientRect(); return `${Math.round(r.top - document.querySelector('#forge ol').getBoundingClientRect().top)}:${Math.round(r.height)}`; }));
    check(forge.length === 4 && new Set(forge).size === 1 && forge[0] === '0:8', 'the proof\'s four stages are four bars on one line', forge.join(' '));
    check((await page.title()) === 'Proving · ≈ 0.8 TAC today · tacit prove', 'a tab left open says it is proving, and what the day has paid so far', await page.title());
    const st = await text(page, '#stage'), steps = await page.locator('#forge li').evaluateAll((ls) => ls.map((l) => l.className));
    check(st === 'Compressing · about 6 min left', 'proving: the stage and the time left', st);
    check(JSON.stringify(steps) === JSON.stringify(['done', 'now spin', '', '']), 'proving: the forge shows the first stage done and the second under way', JSON.stringify(steps));
    check((await text(page, '#run')) === '2', 'proofs since it started', await text(page, '#run'));
    await shot(page, 'prove-proving');
    await page.click('#go');
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Pausing after this proof');
    check(posts[1]?.on === false, 'Pause sends off', JSON.stringify(posts));
    // the proof is taken: the reward it won pops up
    local.v.mine = { ...local.v.mine, job: null, proved: 3 };
    await page.waitForFunction(() => document.querySelector('#win').classList.contains('go'));
    check((await text(page, '#win')) === '+0.2 TAC', 'a proof taken shows what it won', await text(page, '#win'));
    check((await text(page, '#say')).includes('after the proof under way'), 'pausing mid-proof says it finishes that one', await text(page, '#say'));
    check(errors.length === 0, 'no page errors', errors.join(' | '));
    await ctx.close();
  }
  // start with no address: refused in words, nothing sent
  {
    const { page, ctx, posts } = await open(browser, { v: { mine: { miner: null, on: false, job: null, proved: 0 } } });
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Paused');
    await page.click('#go');
    check(posts.length === 0 && (await text(page, '#say')).includes('Enter the address'), 'Start without an address asks for one');
    await ctx.close();
  }
  // the node's jobs as tabs, and the old community ops address sending its visitors to them
  {
    const { page, ctx, errors } = await open(browser, { v: null });
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Set up this computer');
    check(!(await page.locator('#t-relay').isVisible()) && await page.locator('#t-prove').isVisible(), 'the Prove tab opens first');
    await page.click('#tb-relay');
    check(await page.locator('#g-board').isVisible() && !(await page.locator('#t-prove').isVisible()), 'Relay shows the open board and hides Prove');
    check(new URL(page.url()).hash === '#tab=relay', 'the tab is in the address', page.url());
    await shot(page, 'prove-relay');
    await page.keyboard.press('ArrowRight');
    check(await page.locator('#g-advance').isVisible() && (await page.getAttribute('#tb-bitcoin', 'aria-selected')) === 'true', 'the arrow keys move along the tabs to Bitcoin');
    await page.waitForTimeout(1500);
    await shot(page, 'prove-bitcoin');
    await page.click('#tb-prove');
    check(new URL(page.url()).hash === '' && await page.locator('#t-prove').isVisible(), 'back on Prove the address has no tab');
    check(await page.locator('#wallet').isVisible(), 'the wallet chip is in the header');
    check(errors.length === 0, 'no page errors', errors.join(' | '));
    await ctx.close();
  }
  // the Pay relays card: the registry's relays read from the chain, with what it takes to list one, and a way to connect a wallet to manage one
  {
    const { page, ctx, errors, registryReads } = await open(browser, { v: null });
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Set up this computer');
    await page.click('#tb-relay');
    await page.waitForFunction(() => /1,000 TAC · listed/.test(document.querySelector('#pay-box')?.textContent || ''), null, { timeout: 20000 });
    const box = await page.locator('#pay-box').innerText();
    check(/1,000 TAC · listed/.test(box) && /0x7c9f…43d0/i.test(box), 'the Pay relays card lists the relay the registry holds, with its stake and that it is listed', box.slice(0, 200));
    check(/1,000 TAC, 7-day wait to leave/.test(box), 'and says what it takes to list one');
    check(!/onrender|https?:|\.com/.test(box) && (await page.locator('#pay-box img.inv').count()) >= 1, 'each relay is drawn by its mark and short address, with no host shown');
    check(/Connect your wallet to manage a relay you listed/.test(await page.locator('#pay-mine').innerText()), 'with no wallet connected it offers to connect one');
    check(registryReads.includes('0x06661abd') && registryReads.includes('0xe1137f19') && registryReads.includes('0xcf5ad6e6'), 'it read the count, the entry and its address from the registry', registryReads.join());
    check(await page.locator('#g-pay [data-card], #g-pay').first().isVisible() && (await page.locator('#g-pay a[href*="RUN-A-PAY-RELAY"]').count()) === 1, 'the card links the guide to run and list a relay');
    const cmd = await page.locator('#pay-cmd').innerText();
    check(cmd === 'git clone https://github.com/src-company/tacit\ncd tacit/worker-relay && npm ci\nnode scripts/pay-relay.mjs --tunnel', 'the card shows the command, one step to a line, with no owner in it (the command makes a fresh address to hold the stake)', cmd);
    check((await page.locator('#pay-copy').innerText()) === 'Copy' && /cloudflared/.test(await page.locator('#g-pay').innerText()), 'it has a Copy button and says what the command needs (cloudflared for the tunnel)');
    for (const w of [1100, 390]) {
      await page.setViewportSize({ width: w, height: 900 });
      check(await page.locator('#pay-cmd').evaluate((el) => { const p = el.parentElement; return p.scrollWidth <= p.clientWidth + 1; }), `the command is whole on screen at ${w}px wide: it wraps, nothing is cut off`);
    }
    check(errors.length === 0, 'no page errors or policy refusals on the card', errors.join(' | '));
    await ctx.close();
  }
  {
    const { page, ctx, errors } = await open(browser, { v: null });
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Set up this computer');
    for (const [from, tab, extra] of [['#need=970200&why=lock', 'bitcoin', 'need=970200&why=lock'], ['#g-board', 'relay', ''], ['', 'bitcoin', '']]) {
      await page.goto(`${ORIGIN}/weld/keeper/${from}`);
      await page.waitForURL(/\/prove\//, { timeout: 8000 });
      const h = new URLSearchParams(new URL(page.url()).hash.slice(1));
      check(h.get('tab') === tab && (!extra || `need=${h.get('need')}&why=${h.get('why')}` === extra) && await page.locator(`#t-${tab}`).isVisible(),
        `/weld/keeper/${from || ''} goes to the ${tab} tab${extra ? ', keeping what the lock needs' : ''}`, page.url());
    }
    await ctx.close();
  }
  // a browser that refuses the page the computer's prover (Chrome's local network permission) is told so; a connected wallet fills an empty field
  {
    const { page, ctx, errors } = await open(browser, { v: null }, { init: () => {
      const q = navigator.permissions.query.bind(navigator.permissions);
      navigator.permissions.query = (d) => (d.name === 'loopback-network' ? Promise.resolve({ state: 'denied' }) : q(d));
    } });
    await page.waitForFunction(() => !document.querySelector('#blocked').hidden, null, { timeout: 6000 }).catch(() => {});
    check(await page.locator('#blocked').isVisible() && (await text(page, '#blocked')).includes('local network access'), 'a browser that blocks the local prover says how to allow it', await text(page, '#blocked'));
    await page.evaluate((a) => dispatchEvent(new CustomEvent('tacit:prove-wallet', { detail: a })), ADDR);
    check((await page.inputValue('#addr')) === ADDR && (await text(page, '#copy')) === 'Copy, then paste in Terminal', 'a wallet connected on the page fills the empty field');
    await page.evaluate((a) => dispatchEvent(new CustomEvent('tacit:prove-wallet', { detail: a })), OTHER);
    check((await page.inputValue('#addr')) === ADDR, 'and never replaces an address already there');
    check(errors.length === 0, 'no page errors', errors.join(' | '));
    await ctx.close();
  }
  // each card's own link (/prove/#<card>), and the Link on each card that copies it
  {
    const { page, ctx, errors } = await open(browser, { v: null }, { hash: '#gpu', more: false });
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.waitForTimeout(300);
    // the card a link names is brought into the window as the page opens (measured before the presses below scroll the page elsewhere)
    const gpu = page.locator('[data-card="gpu"]');
    check(await page.locator('#t-prove').isVisible() && await gpu.evaluate((el) => el.classList.contains('lit')), '#gpu opens the Prove tab and marks the GPU card');
    await page.waitForTimeout(1200);
    const box = await gpu.boundingBox();
    check(box && box.y >= 0 && box.y + box.height <= page.viewportSize().height, 'and brings it into the window', JSON.stringify(box));
    // rows above that get their height late (a slow network) do not carry the card away: it is put back
    await page.evaluate(() => { const pad = document.createElement('div'); pad.id = 'late-pad'; pad.style.height = '140px'; document.querySelector('.feed').prepend(pad); });
    await page.waitForTimeout(400);
    const grown = await gpu.boundingBox();
    await page.evaluate(() => document.querySelector('#late-pad').remove());
    await page.waitForTimeout(400);
    const shrunk = await gpu.boundingBox();
    check(Math.abs(grown.y - box.y) <= 2 && Math.abs(shrunk.y - box.y) <= 2, 'and keeps it there while the rows above it change height', JSON.stringify({ first: box.y, grown: grown.y, shrunk: shrunk.y }));   // the page ends soon after it, so it cannot always reach the top
    // The node card shows three numbers and keeps the rest behind a summary; the checkpoint is a summary of its own. Both start closed.
    await page.waitForFunction(() => !document.querySelector('#typ-row').hidden && !document.querySelector('#checkpoint').hidden, null, { timeout: 8000 }).catch(() => {});
    check((await text(page, '#desk .more summary')) === 'More numbers' && !(await page.locator('#desk .more').evaluate((d) => d.open)) && !(await page.locator('#typ-row').isVisible()), 'the node keeps its other numbers behind More numbers, closed');
    await page.locator('#desk .more summary').click();
    check((await page.locator('#typ-row').isVisible()) && (await text(page, '#typ-row')).includes('Typical proof'), 'and a press shows them');
    check((await text(page, '.more.cp summary')) === 'Checkpoint' && !(await page.locator('#checkpoint').isVisible()), 'the checkpoint is a summary, closed');
    await page.locator('.more.cp summary').click();
    check((await page.locator('#checkpoint').isVisible()) && (await text(page, '#checkpoint')).startsWith('Block #'), 'and a press shows the block, Bitcoin and the snapshot');
    const cards = await page.locator('[data-card]').count(), links = await page.locator('.card-link').count();
    check(cards >= 10 && links === cards && (await page.locator('[data-share], .share-x, a[href*="x.com/intent"]').count()) === 0, 'every card has its Link and none posts to X', `${links} of ${cards}`);
    await page.evaluate(() => { history.replaceState(null, '', location.pathname); });
    await page.click('[data-card="salts"] .card-link');
    check((await page.evaluate(() => navigator.clipboard.readText())) === 'https://tacit.finance/prove/#salts', "a card's Link copies the card's address", await page.evaluate(() => navigator.clipboard.readText()));
    check(new URL(page.url()).hash === '#salts' && (await text(page, '[data-card="salts"] .card-link')) === 'Copied' && await page.locator('[data-card="salts"]').evaluate((el) => el.classList.contains('lit')), 'and puts it in the address bar, marks the card and says Copied', page.url());
    await page.waitForFunction(() => document.querySelector('[data-card="salts"] .card-link').textContent === 'Link', null, { timeout: 4000 });
    check(true, 'the Link goes back to its name');
    await page.evaluate(() => { location.hash = 'send'; });
    await page.waitForTimeout(400);
    await page.click('[data-card="send"] .card-link');
    check((await page.evaluate(() => navigator.clipboard.readText())) === 'https://tacit.finance/prove/#send', "a Relay card's Link copies its address too");
    check(await page.locator('#t-relay').isVisible() && await page.locator('[data-card="send"]').evaluate((el) => el.classList.contains('lit')), '#send opens the Relay tab at its card');
    await page.click('#tb-bitcoin');
    check(new URL(page.url()).hash === '#tab=bitcoin', 'a tab pressed after a card link puts the tab alone in the address', page.url());
    await page.click('#tb-prove');
    check(new URL(page.url()).hash === '', 'and Prove clears it', page.url());
    check(errors.length === 0, 'no page errors', errors.join(' | '));
    await ctx.close();
  }
  // an API answer carrying markup: dropped before anything is drawn
  {
    const saved = chain.blocks;
    chain.blocks = [{ height: '<img id=pwn src=x>', hash: '0x1', tx: '"><b id=pwn2>', ethBlock: '<i id=pwn3>', notes: 1, spent: 0 }, blk(7, { prover: '<b id=pwn4>x</b>', points: '<b id=pwn5>' })];
    const { page, ctx, errors } = await open(browser, { v: null });
    await page.waitForFunction(() => document.querySelectorAll('#chain .blk:not(.next):not(.xc)').length === 1);
    const pwned = await page.evaluate(() => ['pwn', 'pwn2', 'pwn3', 'pwn4', 'pwn5'].filter((i) => document.getElementById(i)));
    check(pwned.length === 0 && (await page.locator('#chain .blk:not(.next):not(.xc)').first().getAttribute('data-h')) === '7', 'markup in an API answer never reaches the page', JSON.stringify(pwned));
    check(errors.length === 0, 'and nothing breaks', errors.join(' | '));
    chain.blocks = saved;
    await ctx.close();
  }
  // a phone
  {
    const { page, ctx } = await open(browser, { v: null }, { phone: true });
    check(await page.locator('#phone').isVisible() && !(await page.locator('#desk').isVisible()), 'a phone is told to open it on a computer');
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.click('#send-page');
    await page.waitForFunction(() => document.querySelector('#send-page').textContent === 'Link copied', null, { timeout: 3000 }).catch(() => {});
    check((await text(page, '#send-page')) === 'Link copied' && (await page.evaluate(() => navigator.clipboard.readText())) === 'https://tacit.finance/prove/', 'and can send the page on (the link copied where there is no share sheet)', await text(page, '#send-page'));
    const over = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    check(!over, 'no sideways scroll on a phone');
    check(!(await page.locator('#review').isVisible()), 'a phone shows no code-review card (it runs no prover)');
    check(!(await page.locator('#tab-go').isVisible()), 'and is not asked to grind salts');
    await shot(page, 'prove-phone');
    await ctx.close();
  }
  // salt mining in the tab, with nothing installed: started from the card, real threads grind, their shares go to the pool for the address, and it stops
  {
    const { page, ctx, errors, shares } = await open(browser, { v: null }, { more: false, minBits: 16, init: CHARGER });
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Set up this computer');
    check((await text(page, '#tab-main')) === 'Enter your address first' && (await text(page, '#tab-main-say')).startsWith('Nothing to install.') && await page.locator('#setup-more').isVisible() && await page.locator('#copy').evaluate((b) => b.classList.contains('ghost')) && !(await page.locator('#tab-main').evaluate((b) => b.classList.contains('ghost'))),
      'a computer with no prover: the tab is the first step (its button leads), and the setup line is the step after it ("Earn more")', `${await text(page, '#tab-main')} | ${await text(page, '#tab-main-say')}`);
    check((await text(page, '#tab-go')) === 'Enter your address first' && await page.locator('#tab-go').isVisible(), 'tab mining, no address: the button asks for one', await text(page, '#tab-go'));
    await page.click('#tab-go');
    check(await page.evaluate(() => document.activeElement?.id === 'addr') && grinders(page).length === 0, 'and a press takes the reader to the field, starting nothing');
    await page.fill('#addr', ADDR);
    await page.waitForFunction(() => document.querySelector('#tab-go').textContent === 'Mine in this tab');
    check(!(await page.locator('#tab-rows').isVisible()) && (await text(page, '#tab-main')) === 'Start in this tab', 'before it starts there are no numbers, and the node card says Start in this tab', await text(page, '#tab-main'));
    const noGpu = await page.evaluate(async () => !(await navigator.gpu?.requestAdapter?.()));
    await page.click('#tab-go');
    await page.waitForFunction(() => document.querySelector('#tab-go').textContent === 'Stop mining in this tab' && !document.querySelector('#tab-rows').hidden);
    const cores = await page.evaluate(() => navigator.hardwareConcurrency || 2), want = Math.max(1, Math.floor(cores / 4));
    await page.waitForFunction((n) => document.querySelector('#tab-n').textContent.startsWith(`${n} of `), want);
    check(await threads(page, (n) => n === want), 'a press starts a quarter of the cores as grinding threads', `${grinders(page).length} workers, ${cores} cores`);
    if (noGpu) check(!(await page.locator('#tab-gpu-row').isVisible()), 'in a browser with no GPU for the page, no GPU is offered');
    await page.waitForFunction(() => /\d (k|M)\/s$/.test(document.querySelector('#tab-rate').textContent), null, { timeout: 30000 });
    check(true, 'the card shows how fast this tab grinds');
    check((await text(page, '#title')) === 'Mining in this tab' && (await text(page, '#tab-main')) === 'Stop' && await page.locator('#state').evaluate((e) => e.classList.contains('tab')), 'the node card says it is mining in this tab, with a Stop', await text(page, '#title'));
    await page.waitForFunction(() => /^about .+ TAC a day$/.test(document.querySelector('#tab-pace').textContent) && /\/s · about .+ TAC a day$/.test(document.querySelector('#tab-main-say').textContent), null, { timeout: 30000 }).catch(() => {});
    check(/^about (under )?\d[\d.]* TAC a day$/.test(await text(page, '#tab-pace')) && /(k|M)\/s · about .+ TAC a day$/.test(await text(page, '#tab-main-say')), 'and what this pace earns in a day, from the rate the whole network grinds', `${await text(page, '#tab-pace')} | ${await text(page, '#tab-main-say')}`);
    if (cores > 2) {
      await page.click('#tab-more');
      await page.waitForFunction((n) => document.querySelector('#tab-n').textContent.startsWith(`${n} of `), want + 1);
      check(await threads(page, (n) => n === want + 1), 'one more core on a press of +', `${grinders(page).length} workers`);
      await page.click('#tab-less');
      await page.waitForFunction((n) => document.querySelector('#tab-n').textContent.startsWith(`${n} of `), want);
      check(await threads(page, (n) => n === want) && (await page.evaluate(() => localStorage.getItem('tacit-prove-tab-threads'))) === String(want), 'and one fewer on −, the choice kept for the next visit', `${grinders(page).length} workers`);
    }
    // the first send is about 21 s after the start
    const t0 = Date.now(); while (!shares.length && Date.now() - t0 < 40000) await page.waitForTimeout(500);
    const sent = shares[0] || { salts: [] };
    check(shares.length >= 1 && sent.miner === ADDR && sent.client === 'tacit-prove-tab/1' && sent.salts.length >= 1 && sent.salts.length <= 64, 'its shares are sent to the pool for the address, as this page\'s miner', JSON.stringify({ n: shares.length, miner: sent.miner, salts: sent.salts.length }));
    const today = Math.floor(Date.now() / 86400000) % 65536;
    const bits = sent.salts.map((s) => poolSaltAddress(s).bits);
    check(sent.salts.every((s) => /^0x[0-9a-f]{64}$/.test(s) && s.slice(2, 44) === '68575b073de49a94e3e3acf6f3a0d6e3b66267c7' + '00' && [today, (today + 65535) % 65536].includes(parseInt(s.slice(44, 48), 16))) && bits.every((b) => b >= 16) && bits.every((b, i) => i === 0 || b <= bits[i - 1]) && new Set(sent.salts).size === sent.salts.length,
      'every salt is one of Tacit\'s deployer for today that the pool\'s own check counts, the best first', JSON.stringify(bits.slice(0, 8)));
    await page.waitForFunction(() => /^\d[\d,]* shares? · .* TAC so far$/.test(document.querySelector('#tab-today').textContent), null, { timeout: 8000 }).catch(() => {});
    check(/^\d[\d,]* shares? · .* TAC so far$/.test(await text(page, '#tab-today')), 'what the pool counted, and its part of the day\'s points, are shown', await text(page, '#tab-today'));
    await page.click('#tab-go');
    await page.waitForFunction(() => document.querySelector('#tab-go').textContent === 'Mine in this tab');
    check(await threads(page, (n) => n === 0) && !(await page.locator('#tab-rows').isVisible()), 'Stop ends the threads and puts the numbers away', `${grinders(page).length} workers`);
    check(!errors.length, 'tab mining: no page errors (the threads and the WebAssembly are allowed by the page\'s policy)', errors.join(' | '));
    await page.click('#tab-go');
    await page.waitForFunction(() => document.querySelector('#tab-go').textContent === 'Stop mining in this tab');
    await page.waitForFunction(() => /\d (k|M)\/s$/.test(document.querySelector('#tab-rate').textContent), null, { timeout: 30000 });
    await shot(page, 'prove-tabmine');
    // off the charger it waits, as tacit-prover does, unless the person says to go on
    const unplug = (charging) => page.evaluate((c) => { window.__battery.charging = c; window.__battery.dispatchEvent(new Event('chargingchange')); }, charging);
    await unplug(false);
    await page.waitForFunction(() => document.querySelector('#tab-rate').textContent === 'Paused on battery' && !document.querySelector('#tab-battery').hidden);
    check(await threads(page, (n) => n === 0), 'on battery the threads stop, and the card says so and offers to go on', `${grinders(page).length} workers`);
    await unplug(true);
    await page.waitForFunction(() => document.querySelector('#tab-battery').hidden && document.querySelector('#tab-rate').textContent !== 'Paused on battery');
    check(await threads(page, (n) => n >= 1), 'back on the charger they start again', `${grinders(page).length} workers`);
    await unplug(false);
    await page.waitForFunction(() => !document.querySelector('#tab-battery').hidden);
    await page.click('#tab-battery');
    await page.waitForFunction(() => document.querySelector('#tab-battery').hidden);
    check(await threads(page, (n) => n >= 1) && (await text(page, '#tab-rate')) !== 'Paused on battery', '"Mine on battery too" goes on without the charger');
    await ctx.close();
    // from the node card's own button
    const quick = await open(browser, { v: null }, { more: false, minBits: 16, init: CHARGER });
    await quick.page.fill('#addr', ADDR);
    await quick.page.waitForFunction(() => !document.querySelector('#setup').hidden);
    await quick.page.waitForFunction(() => document.querySelector('#tab-main').textContent === 'Start in this tab');
    await quick.page.click('#tab-main');
    await quick.page.waitForFunction(() => document.querySelector('#tab-go').textContent === 'Stop mining in this tab');
    check(await threads(quick.page, (n) => n >= 1) && (await text(quick.page, '#title')) === 'Mining in this tab', 'the node card\'s "Start in this tab" starts it');
    await quick.page.click('#tab-main');
    check(await threads(quick.page, (n) => n === 0) && (await text(quick.page, '#title')) === 'Set up this computer' && (await text(quick.page, '#tab-main')) === 'Start in this tab', 'and its Stop stops it');
    await quick.page.click('#tab-main');
    await quick.page.waitForFunction(() => document.querySelector('#tab-go').textContent === 'Stop mining in this tab');
    check((await text(quick.page, '#say')) === '', 'and no "enter the address" is left on the card');
    // one tab at a time: while another holds the miner's lock, this one says so and starts nothing
    const held = await open(browser, { v: null }, { more: false, minBits: 16, init: CHARGER });
    await held.page.fill('#addr', ADDR);
    await held.page.waitForFunction(() => document.querySelector('#tab-go').textContent === 'Mine in this tab');
    await held.page.evaluate(() => { navigator.locks.request('tacit-prove-tab-miner', () => new Promise((r) => { window.__letGo = r; })); });
    await held.page.waitForTimeout(100);
    await held.page.click('#tab-go');
    await held.page.waitForFunction(() => document.querySelector('#tab-say').textContent === 'Another tab is mining already.');
    check(grinders(held.page).length === 0 && (await text(held.page, '#tab-go')) === 'Mine in this tab', 'while another tab mines, this one says so and starts nothing');
    await held.page.evaluate(() => window.__letGo());
    await held.page.waitForTimeout(100);
    await held.page.click('#tab-go');
    await held.page.waitForFunction(() => document.querySelector('#tab-go').textContent === 'Stop mining in this tab');
    check(await threads(held.page, (n) => n >= 1) && !(await held.page.locator('#tab-say').isVisible()), 'and starts once the other has stopped');
    await held.ctx.close();
    await quick.ctx.close();
    // a prover that is mining grinds already: the tab is not offered
    const mining = await open(browser, { v: { mine: { miner: ADDR, on: true, job: null, proved: 0 } } }, { more: false });
    await mining.page.waitForFunction(() => document.querySelector('#go') && !document.querySelector('#go').hidden);
    check(!(await mining.page.locator('#tab-go').isVisible()) && !(await mining.page.locator('#tab-main').isVisible()), 'with tacit-prover mining on this computer and no GPU for the page, the tab is not offered');
    await mining.ctx.close();
    // a prover that is paused: the tab can mine, and stops when the prover starts
    const local = { v: { mine: { miner: ADDR, on: false, job: null, proved: 0 } } };
    const paused = await open(browser, local, { more: false, minBits: 16, init: CHARGER });
    await paused.page.waitForFunction(() => document.querySelector('#tab-go').textContent === 'Mine in this tab' && !document.querySelector('#tab-go').hidden);
    await paused.page.click('#tab-go');
    await paused.page.waitForFunction(() => document.querySelector('#tab-go').textContent === 'Stop mining in this tab');
    local.v.mine = { ...local.v.mine, on: true };
    await paused.page.waitForFunction(() => document.querySelector('#tab-go').hidden, null, { timeout: 8000 });
    check(await threads(paused.page, (n) => n === 0), 'when the prover starts mining, the tab stops and leaves it to the prover', `${grinders(paused.page).length} workers`);
    await paused.ctx.close();
  }
  // the code-review card: no prover, an older prover, the model not yet fetched, and switching it on (the POST it sends, the record shown)
  {
    const none = await open(browser, { v: null }, { more: false });
    // the help desk is asked for its figures only once the card is in view: a visit that stays at the top of the page says nothing to it
    await none.page.waitForFunction(() => document.querySelector('#height').textContent !== '—');
    await none.page.waitForTimeout(600);
    check(none.deskReads.length === 0 && (await text(none.page, '#review-n')) === '—', 'review card, not yet in view: the help desk has not been asked', JSON.stringify(none.deskReads));
    await none.page.locator('#review').scrollIntoViewIfNeeded();
    await none.page.waitForFunction(() => document.querySelector('#review-n').textContent === '3');
    check(none.deskReads.length >= 1 && none.deskReads.every((x) => x === '/stats' || x === '/helpdesk/credits'), 'and once it is, its public figures are read: its stats and the day\'s review points', JSON.stringify(none.deskReads));
    await none.page.waitForFunction(() => !document.querySelector('#review-pay-row').hidden, null, { timeout: 8000 }).catch(() => {});
    check((await text(none.page, '#review-pay')) === '0.01 TAC a checked review, up to 4 a day' && await none.page.locator('#review-day-row').isHidden(), 'paid review says what a checked review pays at today\'s rate and the most a day; with no address, no day of its own', await text(none.page, '#review-pay'));
    check((await text(none.page, '#review-state')) === 'Needs tacit-prover, above' && !(await none.page.locator('#review-go').isVisible()) && !(await none.page.locator('#review-get').isVisible()), 'review card, no prover: it says what it needs, no button, no line', await text(none.page, '#review-state'));
    await none.ctx.close();
    const old = await open(browser, { v: { mine: { miner: ADDR, on: true, job: null, proved: 0 } } }, { more: false, reviewPaid: false });
    await old.page.waitForFunction(() => document.querySelector('#review-state').textContent === 'Update tacit-prover to turn this on');
    check(!(await old.page.locator('#review-go').isVisible()), 'review card, a prover with no help desk: asked to update, no button');
    await old.page.locator('#review').scrollIntoViewIfNeeded();
    await old.page.waitForFunction(() => document.querySelector('#review-n').textContent === '3');
    check(await old.page.locator('#review-pay-row').isHidden() && await old.page.locator('#review-day-row').isHidden(), 'review that the points service does not pay offers no pay and no day\'s TAC');
    await old.ctx.close();
    const bare = await open(browser, { v: { mine: { miner: ADDR, on: true, job: null, proved: 0 }, desk: { on: false, api: null, miner: ADDR, installed: false, model_running: false, served: 0, job: null } } }, { more: false });
    await bare.page.waitForFunction(() => document.querySelector('#review-state').textContent === 'Get the model first');
    check(await bare.page.locator('#review-get').isVisible() && (await text(bare.page, '#review-cmd')) === 'curl -fsSL https://tacit.finance/helpdesk-fetch.sh | bash' && !(await bare.page.locator('#review-go').isVisible()), 'review card, no model: the line that gets it, and no button yet', await text(bare.page, '#review-cmd'));
    await bare.ctx.close();
    const local = { v: { mine: { miner: ADDR, on: true, job: null, proved: 0 }, desk: { on: false, api: null, miner: ADDR, installed: true, model_running: false, served: 0, job: null } } };
    const { page, ctx, errors, deskPosts } = await open(browser, local, { more: false });
    await page.locator('#review').scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.querySelector('#review-go').textContent === 'Turn on' && !document.querySelector('#review-me-row').hidden);
    await page.waitForFunction(() => !document.querySelector('#review-day-row').hidden, null, { timeout: 8000 }).catch(() => {});
    check((await text(page, '#review-day')) === '37 reviews · 0.37 TAC', 'the prover\'s address: its reviews today and what they earn at today\'s rate', await text(page, '#review-day'));
    check((await text(page, '#review-state')) === 'Off' && (await text(page, '#review-me')) === '22 of 37 checks right · 5 of 17 planted bugs found' && (await text(page, '#review-n')) === '3', 'review card, installed and off: Turn on, the address\'s record and the nodes online', `${await text(page, '#review-state')} | ${await text(page, '#review-me')}`);
    await page.click('#review-go');
    await page.waitForFunction(() => document.querySelector('#review-go').textContent === 'Turn off');
    check(deskPosts.length === 1 && deskPosts[0].on === true && deskPosts[0].api === 'https://tacit-helpdesk.onrender.com', 'Turn on sends the prover on, with the help desk\'s address', JSON.stringify(deskPosts));
    check((await text(page, '#review-state')) === 'On · when this computer is idle and plugged in' && !(await page.locator('#review-say').isVisible()), 'and the card says when it works, with no extra note', await text(page, '#review-state'));
    local.v.desk = { ...local.v.desk, model_running: true, job: { id: 'j', secs: 2 }, served: 4 };
    await page.waitForFunction(() => document.querySelector('#review-state').textContent === 'Reviewing · 4 answered');
    check(true, 'a job under way shows as Reviewing, with the answers so far');
    await page.click('#review-go');
    await page.waitForFunction(() => document.querySelector('#review-go').textContent === 'Turn on');
    check(deskPosts.length === 2 && deskPosts[1].on === false, 'Turn off sends it off');
    check(!errors.length, 'review card: no page errors', errors.join(' | '));
    // a prover that fetches the model itself: one press turns it on, the card follows the download, and a fetch that stops says why and can be tried again
    const TOTAL = 2_740_937_888;
    const fl = { v: { mine: { miner: ADDR, on: true, job: null, proved: 0 }, desk: { on: false, api: null, miner: ADDR, installed: false, model_running: false, served: 0, job: null, fetching: false, fetched: 0, fetch_total: TOTAL, fetch_error: null } } };
    const f = await open(browser, fl, { more: false });
    await f.page.waitForFunction(() => document.querySelector('#review-go').textContent === 'Turn on' && !document.querySelector('#review-go').hidden);
    check((await text(f.page, '#review-state')) === 'Off · turning it on gets a 2.7 GB model, once' && !(await f.page.locator('#review-get').isVisible()), 'review card, a prover that fetches the model: Turn on is offered at once, with no line to paste', await text(f.page, '#review-state'));
    await f.page.click('#review-go');
    await f.page.waitForTimeout(400);
    check(f.deskPosts.length === 1 && f.deskPosts[0].on === true && f.deskPosts[0].api === 'https://tacit-helpdesk.onrender.com', 'the press turns the job on (the prover then fetches what it needs)', JSON.stringify(f.deskPosts));
    fl.v.desk = { ...fl.v.desk, on: true, fetching: true, fetched: 1_150_000_000 };
    await f.page.waitForFunction(() => document.querySelector('#review-state').textContent === 'Getting the model · 1.1 of 2.7 GB');
    check((await text(f.page, '#review-go')) === 'Stop' && !(await f.page.locator('#review-get').isVisible()), 'while it fetches the card says how far it has got, and offers to stop it', await text(f.page, '#review-go'));
    await f.page.click('#review-go');
    await f.page.waitForTimeout(400);
    check(f.deskPosts.length === 2 && f.deskPosts[1].on === false, 'Stop turns the job off (the prover stops the fetch)', JSON.stringify(f.deskPosts));
    fl.v.desk = { ...fl.v.desk, on: false, fetching: false };
    await f.page.waitForFunction(() => document.querySelector('#review-go').textContent === 'Turn on' && !document.querySelector('#review-go').hidden);
    check((await text(f.page, '#review-state')) === 'Off · 1.1 of 2.7 GB of the model is here', 'a stopped fetch says what is here already', await text(f.page, '#review-state'));
    await f.page.click('#review-go');
    await f.page.waitForTimeout(400);
    check(f.deskPosts.length === 3 && f.deskPosts[2].on === true, 'and Turn on carries on with it', JSON.stringify(f.deskPosts));
    fl.v.desk = { ...fl.v.desk, on: true, fetching: true };
    await f.page.waitForFunction(() => document.querySelector('#review-state').textContent.startsWith('Getting the model'));
    fl.v.desk = { ...fl.v.desk, fetching: false, fetched: 600_000_000, fetch_error: 'needs about 4 GB free in /home/x/.tacit-prover/helpdesk' };
    await f.page.waitForFunction(() => document.querySelector('#review-go').textContent === 'Try again' && !document.querySelector('#review-go').hidden);
    check((await text(f.page, '#review-state')) === 'Could not get the model' && (await text(f.page, '#review-say')) === 'needs about 4 GB free in /home/x/.tacit-prover/helpdesk' && await f.page.locator('#review-get').isVisible(), 'a fetch that stopped says why, offers Try again, and shows the line to paste', `${await text(f.page, '#review-state')} | ${await text(f.page, '#review-say')}`);
    await f.page.click('#review-go');
    await f.page.waitForTimeout(400);
    check(f.deskPosts.length === 4 && f.deskPosts[3].on === true, 'Try again turns it on again (not off)', JSON.stringify(f.deskPosts));
    fl.v.desk = { ...fl.v.desk, fetching: true, fetch_error: null };
    await f.page.waitForFunction(() => document.querySelector('#review-state').textContent.startsWith('Getting the model') && document.querySelector('#review-say').hidden);
    check(true, 'and the reason is put away once it is under way again');
    fl.v.desk = { ...fl.v.desk, fetching: false, installed: true, fetched: TOTAL };
    await f.page.waitForFunction(() => document.querySelector('#review-go').textContent === 'Turn off' && !document.querySelector('#review-go').hidden);
    check((await text(f.page, '#review-state')) === 'On · when this computer is idle and plugged in', 'when the model is in place the job is on, with nothing more to do', await text(f.page, '#review-state'));
    check(!f.errors.length, 'one-click fetch: no page errors', f.errors.join(' | '));
    await f.ctx.close();
    await shot(page, 'prove-review');
    await ctx.close();
  }
  // the pool asks for the vanity market's salts (its summary names them first): the tab grinds those, and sends each as `0x<id>:<nonce>` for the pool's own check to count
  {
    const { page, ctx, errors, shares } = await open(browser, { v: null }, { more: false, minBits: 16, init: CHARGER, market: true });
    await page.waitForFunction(() => document.querySelector('#title').textContent === 'Set up this computer');
    await page.fill('#addr', ADDR);
    await page.waitForFunction(() => document.querySelector('#tab-go').textContent === 'Mine in this tab');
    await page.click('#tab-go');
    await page.waitForFunction(() => document.querySelector('#tab-go').textContent === 'Stop mining in this tab');
    const t0 = Date.now(); while (!shares.length && Date.now() - t0 < 120000) await page.waitForTimeout(500);
    const sent = shares[0] || { salts: [] };
    const parts = sent.salts.map((x) => x.split(':')), bits = parts.map(([id, n]) => poolMarketAddress(id, Number(n)).bits), today = Math.floor(Date.now() / 86400000) % 65536;
    check(shares.length >= 1 && sent.miner === ADDR && sent.salts.length >= 1 && sent.salts.length <= 64, 'told the pool wants market salts, the tab sends its shares for the address', JSON.stringify({ n: shares.length, miner: sent.miner, salts: sent.salts.length }));
    check(sent.salts.every((x) => /^0x[0-9a-f]{64}:[0-7]$/.test(x)) && parts.every(([id]) => id.slice(2, 42) === 'aa'.repeat(20) && id.slice(42, 44) === '00' && [today, (today + 65535) % 65536].includes(parseInt(id.slice(44, 48), 16))), 'each one is `0x<id>:<nonce>`, an id of the shop for today', JSON.stringify(sent.salts.slice(0, 2)));
    check(bits.every((b) => b >= 16) && bits.every((b, i) => i === 0 || b <= bits[i - 1]), 'with the zero bits the pool\'s own derivation gives at that nonce, the best first', JSON.stringify(bits.slice(0, 8)));
    check(!sent.salts.some((x) => x.startsWith('0x68575b07')), 'and none of the deployer\'s CreateX salts');
    await page.click('#tab-go');
    await page.waitForFunction(() => document.querySelector('#tab-go').textContent === 'Mine in this tab');
    check(!errors.length, 'market mining: no page errors (the threads and the WebAssembly are allowed by the page\'s policy)', errors.join(' | '));
    await ctx.close();
  }
  // the GPU, in a browser started with WebGPU on (skipped on a machine that has none for it): the shader against the WebAssembly grinder, then the page
  if (process.platform !== 'darwin') console.log('skip - the GPU part starts the browser on Metal: the shader is not run here');
  else {
    const gpuBrowser = await chromium.launch({ args: ['--enable-unsafe-webgpu', '--enable-features=WebGPU', '--use-angle=metal'] });
    try {
      const { page, ctx, errors, shares } = await open(gpuBrowser, { v: null }, { more: false, minBits: 16, init: CHARGER, gpu: true });
      await page.waitForFunction(() => document.querySelector('#title').textContent === 'Set up this computer');
      const has = await page.evaluate(async () => !!(await navigator.gpu?.requestAdapter?.({ powerPreference: 'high-performance' })));
      if (!has) console.log('skip - no GPU for WebGPU in this browser: the shader is not run here');
      else {
        const r = await page.evaluate(async () => {
          const C = await import('/prove/saltcore.js'), G = await import('/prove/saltgpu.js');
          const day = C.utcDay(), prefix = crypto.getRandomValues(new Uint8Array(5)), same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
          const g = await G.makeGpuGrinder({ day, prefix }), w = C.makeWasmGrinder({ day, prefix });
          const a = await g.grind(1 << 20, 16), wa = w.grind(1 << 20, 16);
          const b = await g.grind(1 << 19, 16), wb = w.grind(1 << 19, 16);
          const c = await g.grind(1 << 20, 20), wc = w.grind(1 << 20, 20);   // 20 bits: two zero bytes from the shader, the rest checked here
          const at = g.at() === w.at();
          // a stretch long enough that one dispatch notes more than it can hold: it is walked again in halves, and nothing is lost
          const from = g.at(), t0 = performance.now(), big = await g.grind(1 << 25, 16), ms = performance.now() - t0;
          const head = w.grind(1 << 20, 16), bigHead = big.filter((f) => ((f.n - from) >>> 0) <= (1 << 20));
          const sorted = big.every((f, i) => i === 0 || (f.n >>> 0) > (big[i - 1].n >>> 0));
          // the three-zero-byte mask (the pool's own share size uses it) against the two-byte one over the same salts
          const p2 = crypto.getRandomValues(new Uint8Array(5)), g2 = await G.makeGpuGrinder({ day, prefix: p2 }), g3 = await G.makeGpuGrinder({ day, prefix: p2 });
          const wide = (await g2.grind(1 << 25, 16)).filter((f) => f.bits >= 24), narrow = await g3.grind(1 << 25, 24), narrowNoted = g3.stats().noted, wideNoted = g2.stats().noted;
          let low = false; try { await g.grind(1 << 14, 8); } catch { low = true; }
          // the market's salts: the proxy hash and then one per nonce in the shader, against the same in the module
          const mt = C.termsFrom({ schemes: ['market'], shop: '0x' + 'aa'.repeat(20), market: '0x000000000000b361194cfe6312ee3210d53c15aa' });
          const gm = await G.makeGpuGrinder({ day, prefix, terms: mt }), wm = C.makeWasmGrinder({ day, prefix, terms: mt });
          const ma = await gm.grind(1 << 20, 16), wma = wm.grind(1 << 20, 16), mb = await gm.grind(1 << 19, 16), wmb = wm.grind(1 << 19, 16), mc = await gm.grind(1 << 20, 20), wmc = wm.grind(1 << 20, 20);
          const mk = { first: same(ma, wma), n: ma.length, nonces: ma.filter((f) => f.nonce > 0).length, second: same(mb, wmb), third: same(mc, wmc), n3: mc.length, at: gm.at() === wm.at(), kind: gm.terms?.kind, leads: gm.saltOf(5)[0] === 0xaa };
          gm.close();
          g.close(); g2.close(); g3.close();
          return { market: mk, first: same(a, wa), n1: a.length, second: same(b, wb), third: same(c, wc), n3: c.length, narrowNoted, wideNoted, at, big: big.length, bigHead: same(bigHead, head), sorted, allBits: big.every((f) => f.bits >= 16), mps: +(((1 << 25) / ms) / 1000).toFixed(1), masks: same(wide, narrow), n24: narrow.length, low };
        });
        check(r.first && r.n1 > 4, 'the GPU finds exactly the shares the WebAssembly grinder finds over the same million salts', JSON.stringify(r));
        check(r.second && r.at, 'and goes on from where it stopped, as far as the other', JSON.stringify(r));
        check(r.third && r.n3 < r.n1, 'at a share size that is not whole bytes (20 bits) it reports exactly the shares of that size', JSON.stringify(r));
        check(r.big > 380 && r.big < 660 && r.sorted && r.allBits && r.bigHead, `a stretch that notes more than one dispatch holds is walked again in halves, with nothing lost (${r.big} shares in 33 M salts, ${r.mps} M salts/s here)`, JSON.stringify(r));
        check(r.masks, `the pool's own share size (three zero bytes and more) finds what the wider search finds (${r.n24} of 24 bits)`, JSON.stringify(r));
        check(r.narrowNoted < 40 && r.wideNoted > 300, `and the shader passes on only what has those zero bytes (${r.narrowNoted} notes, against ${r.wideNoted} at two bytes)`, JSON.stringify(r));
        check(r.low, 'a share size under 16 bits is left to the cores');
        check(r.market.first && r.market.n > 4 && r.market.nonces > 0 && r.market.kind === 'market' && r.market.leads, 'the GPU finds exactly the market shares the WebAssembly grinder finds over the same million ids, each at its best nonce', JSON.stringify(r.market));
        check(r.market.second && r.market.at && r.market.third && r.market.n3 < r.market.n, 'and goes on from where it stopped, and at 20 bits reports exactly the shares of that size', JSON.stringify(r.market));
        // the page: the GPU is offered and used, its shares are sent, and it can be turned off and up
        await page.fill('#addr', ADDR);
        await page.waitForFunction(() => document.querySelector('#tab-go').textContent === 'Mine in this tab');
        await page.click('#tab-go');
        await page.waitForFunction(() => !document.querySelector('#tab-gpu-row').hidden && document.querySelector('#tab-gpu-row [data-gpu="half"]').getAttribute('aria-pressed') === 'true');
        const cores = await page.evaluate(() => navigator.hardwareConcurrency || 2), want = Math.max(1, Math.floor(cores / 4));
        check(await threads(page, (n) => n === want + 1), 'with a GPU the page offers it, at half, and starts one more thread for it', `${grinders(page).length} workers`);
        await page.waitForFunction(() => / M\/s$/.test(document.querySelector('#tab-rate').textContent), null, { timeout: 40000 });
        check(true, `the tab then grinds millions of salts a second (${await text(page, '#tab-rate')})`);
        const t0 = Date.now(); while (!shares.length && Date.now() - t0 < 40000) await page.waitForTimeout(500);
        const sent = shares[0] || { salts: [] }, bits = sent.salts.map((s) => poolSaltAddress(s).bits);
        check(sent.salts.length === 64 && bits.every((b) => b >= 16) && bits.every((b, i) => i === 0 || b <= bits[i - 1]) && bits[0] >= 20, 'its shares go to the pool, the best 64 first, each one the pool\'s own check counts', JSON.stringify(bits.slice(0, 6)));
        await page.click('#tab-gpu-row [data-gpu="off"]');
        check(await threads(page, (n) => n === want) && (await page.getAttribute('#tab-gpu-row [data-gpu="off"]', 'aria-pressed')) === 'true', 'Off ends the GPU thread and leaves the cores', `${grinders(page).length} workers`);
        await page.click('#tab-gpu-row [data-gpu="full"]');
        check(await threads(page, (n) => n === want + 1) && (await page.evaluate(() => localStorage.getItem('tacit-prove-tab-gpu'))) === 'full', 'Full starts it again, and the choice is kept', `${grinders(page).length} workers`);
        await shot(page, 'prove-tabmine-gpu');
        await page.click('#tab-go');
        check(await threads(page, (n) => n === 0), 'Stop ends every thread, the GPU\'s too', `${grinders(page).length} workers`);
        check(!errors.length, 'GPU mining: no page errors', errors.join(' | '));
        // beside tacit-prover: the prover has the cores, the tab adds the GPU alone, for the prover's address
        const local = { v: { mine: { miner: ADDR, on: true, job: null, proved: 0 } } };
        const beside = await open(gpuBrowser, local, { more: false, minBits: 16, init: CHARGER, gpu: true });
        await beside.page.waitForFunction(() => document.querySelector('#tab-go').textContent === "Add this computer's GPU" && !document.querySelector('#tab-go').hidden, null, { timeout: 15000 });
        check(!(await beside.page.locator('#tab-main').isVisible()), 'with tacit-prover mining, a browser with a GPU offers to add it', await text(beside.page, '#tab-go'));
        await beside.page.fill('#addr', OTHER);   // another address in the field: the GPU still pays the one the prover pays
        await beside.page.click('#tab-go');
        await beside.page.waitForFunction(() => document.querySelector('#tab-go').textContent === 'Stop the GPU in this tab');
        check(await threads(beside.page, (n) => n === 1) && !(await beside.page.locator('#tab-cores-row').isVisible()) && await beside.page.locator('#tab-gpu-row').isVisible(), 'it starts the GPU thread alone: the cores are the prover\'s', `${grinders(beside.page).length} workers`);
        const bt = Date.now(); while (!beside.shares.length && Date.now() - bt < 40000) await beside.page.waitForTimeout(500);
        check(beside.shares[0]?.miner === ADDR && beside.shares[0]?.client === 'tacit-prove-tab/1+gpu', 'its shares go to the address the prover pays, named as the tab\'s GPU', JSON.stringify({ miner: beside.shares[0]?.miner, client: beside.shares[0]?.client }));
        // one read of the prover with no answer (a busy computer) changes nothing: the tab does not take the cores, or pay the field's address
        const sentBefore = beside.shares.length; local.skip = 1;
        await beside.page.waitForFunction(() => true); while (local.skip > 0) await beside.page.waitForTimeout(200);
        await beside.page.waitForTimeout(3500);
        check(grinders(beside.page).length === 1 && beside.shares.every((b) => b.miner === ADDR) && !(await beside.page.locator('#tab-main').isVisible()), 'a read of the prover that gets no answer changes nothing: the GPU thread alone, still paying the prover\'s address', JSON.stringify({ workers: grinders(beside.page).length, miners: [...new Set(beside.shares.map((b) => b.miner))], sends: beside.shares.length - sentBefore }));
        local.v.mine = { ...local.v.mine, on: false };
        check(await threads(beside.page, (n) => n === want + 1, 30000) && await beside.page.locator('#tab-cores-row').isVisible(), 'when the prover pauses, the tab takes up the cores too', `${grinders(beside.page).length} workers`);
        local.v.mine = { ...local.v.mine, on: true };
        check(await threads(beside.page, (n) => n === 1, 30000), 'and gives them back when it starts again', `${grinders(beside.page).length} workers`);
        await beside.page.click('#tab-gpu-row [data-gpu="off"]');
        await beside.page.waitForFunction(() => document.querySelector('#tab-go').textContent === "Add this computer's GPU");
        check(await threads(beside.page, (n) => n === 0), 'GPU off, beside the prover, stops the tab: there is nothing else for it to do', `${grinders(beside.page).length} workers`);
        check(!beside.errors.length, 'beside the prover: no page errors', beside.errors.join(' | '));
        await beside.ctx.close();
      }
      await ctx.close();
    } finally { await gpuBrowser.close(); }
  }
} finally {
  await browser.close();
  server.close();
}
console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
