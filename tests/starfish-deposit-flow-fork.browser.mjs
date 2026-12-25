// A deposit on the REAL main-site card (dapp/starfish/index.html + card.js, the real wallet module and its wasm) against an anvil fork of the beta chain, a LOCAL
// leader (the real node, stub block provers, fork only) and headless Chrome: the row it has from the press to "Done". For each way of paying that needs only ETH
// (plain ETH, ETH staked into wstETH on the way in, DAI bought with ETH) the page is watched from the press until the wallet has scanned the landed block, and the
// trace is checked: one row for the deposit at every moment, the SAME element from the first step to Done, its bar never started again, nothing counted before the
// transaction is out, the amount counted as arriving from then on, and the balance where it was when the block lands.
// The harness (fork, proxy, leader, browser session) is the walkaway rehearsal fixture: WK_LIB names its lib.mjs, WK_REPO the checkout whose leader it runs.
// Never touches mainnet except the fork's read-only upstream.
//   WK_LIB=/path/to/lib.mjs WK_REPO=$PWD node tests/starfish-deposit-flow-fork.browser.mjs
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { answerAsks } from './helpers/ask-sheet.mjs';
const K = await import(process.env.WK_LIB);
const { out } = K;
const DAPP = new URL('../dapp/', import.meta.url).pathname;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png' };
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
// the leader quotes a tip in a token at the price it is given (starfish-leader/fees.mjs); with none it quotes none, and the card has no estimate to show
for (const [k, v] of [['PRICE_TAC', '950'], ['PRICE_DAI', '1465'], ['PRICE_WSTETH', '0.8']]) process.env[k] ||= v;
// The price of a swap reads every pool it could go through (for DAI some 3,900 slots), which a fork fetches from its upstream one by one, for many minutes. They are
// read here first, at the fork's own block, and written to the fork: the same values, so a price then takes as long as it does on a live node.
const { V2_CONTRACTS: C } = await import('../dapp/starfish/wallet/starfish-v2.js');
const LOADER = '0x5f5b8035548152602001368110600157365ff3';   // stands in for a contract's code in one eth_call: returns sload(key) for each key it is sent
const warm = async () => {
  const word = (x) => BigInt(x).toString(16).padStart(64, '0'), at = '0x' + K.FORK_BLOCK.toString(16); let n = 0;
  const post = async (url, body) => { const j = await (await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(60000) })).json(); if (j.error) throw new Error(j.error.message); return j; };
  const up = async (method, params) => { for (let i = 0; ; i++) try { return (await post(K.FORK_URL, { jsonrpc: '2.0', id: 1, method, params })).result; } catch (e) { if (i === 4) throw e; await new Promise((ok) => setTimeout(ok, 2500)); } };
  for (const [token, base] of [['0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0', 4n * 10n ** 16n], ['0x6B175474E89094C44Da98b954EedeAC495271d0F', 40n * 10n ** 18n]]) {
    const data = `0xe7798987${word(C.swapZap)}${word(1)}${word(0)}${word(token)}${word(base)}${word(30)}${word(Math.floor(Date.now() / 1000) + 1800)}`;
    for (const { address, storageKeys: keys } of (await up('eth_createAccessList', [{ to: C.quoter, data }, at])).accessList) {
      if (!keys.length) continue;
      const got = await up('eth_call', [{ to: address, data: '0x' + keys.map((k) => k.slice(2)).join('') }, at, { [address]: { code: LOADER } }]);
      if (got.length !== 2 + 64 * keys.length) throw new Error(`${address}: not every slot was read`);
      const set = keys.map((k, id) => ({ jsonrpc: '2.0', id, method: 'anvil_setStorageAt', params: [address, k, '0x' + got.slice(2 + 64 * id, 66 + 64 * id)] }));
      for (let i = 0; i < set.length; i += 500) for (const r of await post(K.ANVIL_URL, set.slice(i, i + 500))) if (r.error) throw new Error(r.error.message);
      n += keys.length;
    }
  }
  return n;
};
const t0 = Date.now(); const el = () => ((Date.now() - t0) / 1000).toFixed(0) + 's';
let fx, L, srv, browser, S, proxy, stopTick = () => {}, failed = false;
const check = (name, ok, detail = '') => { out(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`); if (!ok) failed = true; };
try {
  fx = await K.startAnvil(); await K.stubVerifiers(fx); proxy = await K.startProxy(); stopTick = fx.ticker();
  L = await K.startLeader(fx, { fresh: true, tag: 'flow' });
  out(`[${el()}] fork and local leader up, node height`, L.height);
  const slots = await warm(); out(`[${el()}] slots of the swaps' pools read ahead: ${slots}`);
  const payer = K.mkWallet('flow-' + Date.now());
  await fx.rpc('anvil_setBalance', [payer.address, '0x' + (50n * 10n ** 18n).toString(16)]);
  srv = await serve();
  const pageUrl = `http://127.0.0.1:${srv.port}/starfish/`;
  browser = await K.launch();
  const sess = await K.openSession(browser, { settings: {}, payer, pageUrl }); S = sess.S; const { page, ctx } = sess;
  // the page's own hosts: the node API goes to the local leader, the chain reads to the fork (the page's CSP only lets it name these hosts)
  const relay = (to) => async (route) => {
    const r = route.request(), u = new URL(r.url());
    try {
      const target = to === 'leader' ? K.LEADER_URL + u.pathname.replace(/^\/v2-beta/, '') + u.search : K.PROXY_URL;
      const res = await fetch(target, { method: r.method(), headers: r.method() === 'POST' ? { 'content-type': 'application/json' } : {}, body: r.method() === 'POST' ? r.postData() : undefined });
      await route.fulfill({ status: res.status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: Buffer.from(await res.arrayBuffer()) });
    } catch (e) { await route.abort(); }
  };
  await ctx.route((u) => u.host === 'api.tacit.finance' && u.pathname.startsWith('/v2-beta'), relay('leader'));
  await ctx.route((u) => ['tacit-node-gw.onrender.com', 'ethereum-rpc.publicnode.com', 'rpc.mevblocker.io'].includes(u.host), relay('rpc'));
  await ctx.addInitScript(() => { (globalThis.__tacitV2 ||= {}).routeFetch = (u, i) => fetch(u, i); });
  await answerAsks(page, { accept: true, onText: (t) => out(`[${el()}] the page asks: ${t.replace(/\s+/g, ' ')}`) });   // a deposit that swaps is confirmed on the page's own sheet (ask.js)
  await page.goto(pageUrl);
  const txt = async (sel) => ((await page.textContent(sel).catch(() => '')) || '').replace(/\s+/g, ' ').trim();
  const goText = () => txt('#sfc-go');
  for (let i = 0; i < 6 && !/^Deposit$/.test(await goText()); i++) { await page.click('#sfc-go').catch(() => {}); await page.waitForTimeout(6000); out(`[${el()}] connect step: button reads`, await goText(), '| say:', await txt('#sfc-say')); }
  check('wallet opened on the card', /^Deposit$/.test(await goText()), await goText());


  // the page, watched: every change of the activity list, the balances, the button and the status line, with the time it was seen. An element is marked the first
  // time it is seen, so a row that is the same element later has the same mark.
  await page.evaluate(() => {
    const T = window.__trace = []; let last = '', n = 0;
    const snap = () => {
      const rows = [...document.getElementById('sfc-acts').children].map((li) => {
        const g = li.querySelector('.sfc-prog');
        return { mark: (li.__mark ||= ++n), key: li.dataset.key, state: li.dataset.state, head: li.firstElementChild?.textContent || '',
          steps: [...li.querySelectorAll('ol li')].map((x) => `${x.hasAttribute('data-done') ? '+' : x.hasAttribute('aria-current') ? '>' : ' '}${x.textContent}`).join(''),
          bar: g ? (g.hasAttribute('data-done') ? 'done' : g.hasAttribute('data-busy') ? 'busy' : `t0=${g.dataset.t0}${g.hasAttribute('data-sent') ? ' sent' : ''}`) : '', barMark: g ? (g.__mark ||= ++n) : 0,
          label: g?.querySelector('span')?.textContent.replace(/\(.*\)/, '').trim() || '' };
      });
      const s = JSON.stringify({ rows, bal: document.getElementById('sfc-bal').innerText.replace(/\s+/g, ' ').trim(), go: document.getElementById('sfc-go').textContent, say: document.getElementById('sfc-say').textContent });
      if (s !== last) { last = s; T.push({ at: Date.now(), ...JSON.parse(s) }); }
    };
    new MutationObserver(snap).observe(document.getElementById('sf-card'), { subtree: true, childList: true, attributes: true, characterData: true });
    snap();
  });
  const num = (s, sym) => Number((new RegExp(`([\\d.]+) ${sym}\\b`).exec(s) || [])[1] ?? NaN);
  const arriving = (s, sym) => Number((new RegExp(`${sym} (?:\\d+ notes?[^A-Za-z]*)?([\\d.]+) arriving`).exec(s) || [])[1] ?? 0);

  const flow = async (name, sym, set, amount) => {
    await page.click('[data-tab="deposit"]');
    await page.waitForFunction(() => !document.querySelector('#sfc-bal .sfc-load') && !document.getElementById('sfc-bal').hidden, null, { timeout: 180000 });   // the wallet's first scan is done: the balances are figures
    await set();
    await page.fill('#sfc-amt', amount); await page.waitForTimeout(2500);
    // the rows there before the press, by their elements' marks: the deposit's own row is one that is not among them (an older row can leave meanwhile: the rig moves the clock on)
    const before = await page.evaluate(() => window.__trace.length), known = await page.evaluate(() => [...document.getElementById('sfc-acts').children].map((li) => li.__mark));
    const bal0 = num(await txt('#sfc-bal'), sym) || 0, h0 = BigInt(await fx.core('height()'));
    out(`[${el()}] ${name}: line under the form: ${(await txt('#sfc-line')).slice(0, 110)}`);
    const pressed = Date.now() + (await page.evaluate(() => window.__off || 0)) * 1000;
    await page.click('#sfc-go');
    // until the wallet has scanned the landed block: the card reads by itself (every 15 s while a row waits, and when the wallet's receipt says landed)
    let landedBy = 'itself';
    for (let i = 0; i < 150; i++) {
      await page.waitForTimeout(2000);
      const st = await page.evaluate((old) => [...document.getElementById('sfc-acts').children].filter((li) => !old.includes(li.__mark)).map((li) => li.dataset.state), known);
      if (st.includes('landed')) break;
      // (a fork that is fetching a swap's pools from its upstream can stop answering for a while: the height is then left out of the note, the wait goes on)
      if (i % 15 === 14) out(`[${el()}]   ${name}: rows ${JSON.stringify(st)} | chain height ${await fx.core('height()').then((h) => BigInt(h), () => 'not read')} (was ${h0}) | say: ${await txt('#sfc-say')} | leader: ${L.tail(1)[0] || ''}`);
      if (i === 90) { landedBy = 'a forced read'; await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); }
    }
    const T = (await page.evaluate(() => window.__trace)).slice(before);
    const mine = (s) => s.rows.filter((r) => !known.includes(r.mark));   // the rows this deposit added
    const first = T.find((s) => mine(s).length), done = T.find((s) => mine(s)[0]?.state === 'landed');
    const sent = T.find((s) => ['sent', 'waiting'].includes(mine(s)[0]?.state));
    const stages = []; for (const s of T) { const r = mine(s)[0]; if (!r) continue; const k = `${r.state}/${r.label}`; if (stages.at(-1)?.k !== k) stages.push({ k, at: s.at }); }
    out(`[${el()}] ${name}: ${stages.map((x, i) => `${x.k} +${((x.at - pressed) / 1000).toFixed(1)}s`).join('  ->  ')}`);
    check(`${name}: a row from the press`, !!first && mine(first)[0].state === 'flight' && first.at - pressed < 1500, first ? `${mine(first)[0].state} after ${first.at - pressed} ms: ${mine(first)[0].head}` : 'no row');
    check(`${name}: one row for it at every moment`, T.every((s) => mine(s).length <= 1) && !!done, `most rows at once ${Math.max(...T.map((s) => mine(s).length))}`);
    const marks = new Set(T.flatMap((s) => mine(s).map((r) => r.mark))), barMarks = new Set(T.flatMap((s) => mine(s).map((r) => r.barMark)).filter(Boolean));
    check(`${name}: the same element from the first step to Done`, marks.size === 1 && barMarks.size === 1, `row elements ${marks.size}, bar elements ${barMarks.size}`);
    const t0s = new Set(T.flatMap((s) => mine(s).map((r) => (/t0=(\d+)/.exec(r.bar) || [])[1])).filter(Boolean));
    check(`${name}: its bar runs from when it was sent and is never started again`, t0s.size === 1, `start times seen: ${[...t0s].join(', ')}`);
    const order = ['flight', 'sent', 'waiting', 'landed'], seq = T.map((s) => mine(s)[0]?.state).filter(Boolean).map((x) => order.indexOf(x));
    check(`${name}: flight, then sent, then waiting, then landed, never back`, seq.every((x, i) => x >= 0 && (i === 0 || x >= seq[i - 1])) && seq.includes(0) && seq.at(-1) === 3, [...new Set(seq.map((x) => order[x]))].join(' > '));
    const key = mine(done || T.at(-1))[0]?.key, keyAtSent = sent ? mine(sent)[0].key : null;
    check(`${name}: the row carries the node's id once the leader has it, and the wallet's own row has the same`, !!key && key === keyAtSent && !/^flight-/.test(key), `${keyAtSent} then ${key}`);
    const beforeSent = T.filter((s) => mine(s)[0]?.state === 'flight');
    check(`${name}: nothing counted before the transaction is out`, beforeSent.length > 0 && beforeSent.every((s) => (num(s.bal, sym) || 0) === bal0 && !arriving(s.bal, sym)), `balance stayed ${bal0}`);
    const lands = Number((/\+([\d.]+)/.exec(mine(sent || T.at(-1))[0]?.head || '') || [])[1]);
    const afterSent = T.filter((s) => ['sent', 'waiting'].includes(mine(s)[0]?.state));
    check(`${name}: counted as arriving from the moment it is sent, once`, afterSent.length > 0 && afterSent.every((s) => Math.abs(num(s.bal, sym) - (bal0 + lands)) < 2e-6 && Math.abs(arriving(s.bal, sym) - lands) < 2e-6), `${bal0} + ${lands} = ${num(afterSent[0]?.bal || '', sym)} shown, ${arriving(afterSent[0]?.bal || '', sym)} arriving`);
    const end = T.at(-1);
    check(`${name}: when the block lands the balance stays where it was`, !!done && !arriving(end.bal, sym) && Math.abs(num(end.bal, sym) - (bal0 + lands)) < 5e-6, `${num(end.bal, sym)} ${sym} at the end, ${bal0 + lands} while arriving (read by ${landedBy})`);
    check(`${name}: the button is free again once Ethereum has run it`, T.some((s) => s.go === 'Confirming on Ethereum…') && end.go === 'Deposit', `ends as "${end.go}"`);
    await fx.advance(1300); await S.skew(1300);
    await page.waitForTimeout(3000);
  };
  await flow('ETH', 'ETH', async () => { await page.click('#sfc-coins [data-asset="eth"]'); }, '0.05');
  // this wallet holds no wstETH and no DAI: once that is read, "Pay with" is ETH by itself, for wstETH typed as the ETH paid, for DAI as the DAI had
  const side = async (coin, unit) => {
    await page.click(`#sfc-coins [data-asset="${coin}"]`);
    for (let i = 0; i < 40 && !((await txt('#sfc-pay-name')) === 'ETH' && (await txt('#sfc-unit')) === unit); i++) await page.waitForTimeout(500);
    check(`${coin}: paid in ETH by itself, typed in ${unit}`, (await txt('#sfc-pay-name')) === 'ETH' && (await txt('#sfc-unit')) === unit, `pay with ${await txt('#sfc-pay-name')}, ${await txt('#sfc-amt-label')} ${await txt('#sfc-unit')}`);
  };
  await flow('ETH staked into wstETH', 'wstETH', async () => { await side('wsteth', 'ETH'); await page.waitForTimeout(1500); }, '0.05');
  await flow('DAI bought with ETH', 'DAI', async () => { await side('dai', 'DAI'); await page.waitForTimeout(1500); }, '40');
  await page.screenshot({ path: K.W + '/deposit-flow-after.png', fullPage: true });
  out('activity rows:', await txt('#sfc-acts'));
  out('balances:', await txt('#sfc-bal'));
  out('transactions the wallet sent:', S.sent.map((t) => `${t.to} value ${BigInt(t.value || 0)}`));
  out('page errors', S.errors, '| blocked hosts', [...S.blocked.entries()], '| csp', S.csp);
} catch (e) {
  failed = true;
  out('SCRIPT ERROR', e.stack?.split('\n').slice(0, 4).join(' | '));
  try { out('leader log tail:', L?.tail(10)); out('page errors', S?.errors, 'console', S?.consoleAll.slice(-6)); } catch { /* none */ }
} finally {
  stopTick();
  try { await S?.close(); } catch { /* gone */ }
  try { proxy?.close(); } catch { /* gone */ }
  await K.cleanup(browser, srv, fx, L);
  out(failed ? 'RESULT: FAILED' : 'RESULT: all checks passed');
  setTimeout(() => process.exit(failed ? 1 : 0), 500);
}
