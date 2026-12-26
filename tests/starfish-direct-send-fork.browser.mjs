// DIRECT SEND on the REAL main-site card ("Skip leaders"), with a leader UP: the spend is proven on the page, no leader is asked, and it is posted to the fork's core with the escrow.
// (harness: see tests/starfish-combine-fork.browser.mjs; it was copied from there)
// Combine notes on the REAL main-site card (dapp/starfish/index.html + card.js) against an anvil fork of the beta chain, a LOCAL leader (the real node,
// stub block provers, fork only) and headless Chrome. A throwaway account makes four small ETH deposits, tries a withdrawal no two notes cover (the error
// offers "Combine your notes first"), merges twice (once from the error, once from the quiet control), and the notes and balance are read off the page.
// The harness (fork, proxy, leader, browser session) is the walkaway rehearsal fixture: WK_LIB names its lib.mjs. Never touches mainnet except the fork's read-only upstream.
//   WK_LIB=/path/to/lib.mjs node tests/starfish-combine-fork.browser.mjs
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
const t0 = Date.now(); const el = () => ((Date.now() - t0) / 1000).toFixed(0) + 's';
let fx, L, srv, browser, S, proxy, stopTick = () => {}, failed = false;
const check = (name, ok, detail = '') => { out(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`); if (!ok) failed = true; };
try {
  fx = await K.startAnvil(); await K.stubVerifiers(fx); proxy = await K.startProxy(); stopTick = fx.ticker();
  L = await K.startLeader(fx, { fresh: true, tag: 'direct' });
  out(`[${el()}] fork and local leader up, node height`, L.height);
  const payer = K.mkWallet('direct-' + Date.now());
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
  await answerAsks(page, { accept: true, onText: (t) => S.dialogs.push(t.replace(/\s+/g, ' ')) });   // the page asks on its own sheet (ask.js): its words are kept with the browser's boxes
  await page.goto(pageUrl);
  const txt = async (sel) => ((await page.textContent(sel).catch(() => '')) || '').replace(/\s+/g, ' ').trim();
  const goText = () => txt('#sfc-go');
  for (let i = 0; i < 6 && !/^Deposit$/.test(await goText()); i++) { await page.click('#sfc-go').catch(() => {}); await page.waitForTimeout(6000); out(`[${el()}] connect step: button reads`, await goText(), '| say:', await txt('#sfc-say')); }
  check('wallet opened on the card', /^Deposit$/.test(await goText()), await goText());

  // one deposit, landed by the local leader
  const deposit = async (eth) => {
    const h0 = BigInt(await fx.core('height()'));
    await page.click('[data-tab="deposit"]'); await page.fill('#sfc-amt', eth); await page.waitForTimeout(1500);
    await page.click('#sfc-go');
    for (let i = 0; i < 100; i++) {
      await page.waitForTimeout(3000);
      if (BigInt(await fx.core('height()')) > h0) break;
      if (i % 10 === 9) out(`[${el()}]   waiting for ${eth} ETH to land | say: ${await txt('#sfc-say')} | leader: ${L.tail(1)[0] || ''}`);
    }
    await fx.advance(1300); await S.skew(1300);
    await page.waitForTimeout(4000);
  };
  await deposit('0.05'); out(`[${el()}] deposited; balance line: ${await txt('#sfc-bal')}`);
  const refresh = async (until, ms = 120000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); if (await until()) return true; await page.waitForTimeout(3000); }
    return false;
  };
  await refresh(async () => /0\.05/.test(await txt('#sfc-bal')));
  const visible = async (sel) => !!(await page.$(`${sel}:not([hidden])`));
  await page.click('[data-tab="send"]'); await page.waitForTimeout(500);
  check('the control shows under Send', await visible('#sfc-direct'), await txt('#sfc-direct'));
  await page.click('[data-tab="deposit"]'); await page.waitForTimeout(500);
  check('the control is gone under Deposit', !(await visible('#sfc-direct')));
  await page.click('[data-tab="withdraw"]'); await page.waitForTimeout(500);
  check('the control shows under Withdraw', await visible('#sfc-direct'));
  const label = await txt('#sfc-direct');
  check('label', label === 'Skip leaders: post it to Ethereum yourself', label);
  await page.screenshot({ path: K.W + '/direct-before.png', fullPage: true });

  // the leader is UP (the stub prover leader is running): note what it has, then withdraw directly
  const leaderBefore = (await L.get('/state')).body;
  const queued0 = BigInt(await fx.core('queued()')), coreBal0 = BigInt(await fx.rpc('eth_getBalance', [K.CORE, 'latest']));
  const payerBal0 = BigInt(await fx.rpc('eth_getBalance', [payer.address, 'latest']));
  out(`[${el()}] leader up: height ${leaderBefore?.height} pending ${leaderBefore?.pending}; queued ${queued0}; core ETH ${coreBal0}`);
  await page.fill('#sfc-to', payer.address); await page.fill('#sfc-amt', '0.01'); await page.waitForTimeout(800);
  S.dialogs.length = 0;
  await page.click('#sfc-direct');
  for (let i = 0; i < 120; i++) { await page.waitForTimeout(2000); if (S.dialogs.some((d) => /Post this spend to Ethereum yourself/.test(d)) && /Posted to Ethereum/.test(await txt('#sfc-say'))) break; if (i % 10 === 9) out(`[${el()}]   say: ${await txt('#sfc-say')}`); }
  out(`[${el()}] DIALOGS`, S.dialogs);
  out(`[${el()}] SAY:`, await txt('#sfc-say'));
  const confirmText = S.dialogs.find((d) => /Post this spend to Ethereum yourself/.test(d)) || '';
  check('the review dialog and the direct confirm were shown', S.dialogs.length >= 2 && !!confirmText, String(S.dialogs.length));
  check('confirm: gas, escrow from the chain, public and linked, order', /Gas: you pay Ethereum gas/.test(confirmText) && /Escrow: [\d.]+ ETH, read from the chain/.test(confirmText) && /public and linked to your Ethereum address/.test(confirmText) && /blocks must take posted spends in order/.test(confirmText), confirmText);
  await fx.advance(2); await page.waitForTimeout(2000);
  const queued1 = BigInt(await fx.core('queued()')), coreBal1 = BigInt(await fx.rpc('eth_getBalance', [K.CORE, 'latest']));
  const escrow = Number((confirmText.match(/Escrow: ([\d.]+) ETH/) || [])[1]);
  out(`[${el()}] queued ${queued0} -> ${queued1}; core ETH ${coreBal0} -> ${coreBal1} (delta ${coreBal1 - coreBal0}); escrow shown ${escrow} ETH`);
  check('queued count went up by one', queued1 === queued0 + 1n, `${queued0} -> ${queued1}`);
  check('the escrow shown was taken by the core', Math.abs(Number(coreBal1 - coreBal0) / 1e18 - escrow) < 1e-9, `${Number(coreBal1 - coreBal0) / 1e18} vs ${escrow}`);
  check('the page says it posted', /Posted to Ethereum\. A block must now take it/.test(await txt('#sfc-say')), await txt('#sfc-say'));
  const leaderAfter = (await L.get('/state')).body;
  check('the leader was up the whole time and was not sent the spend', leaderAfter?.height != null && String(leaderAfter.pending ?? 0) === String(leaderBefore?.pending ?? 0), `pending ${leaderBefore?.pending} -> ${leaderAfter?.pending}`);
  const rows = await page.evaluate(() => Object.keys(localStorage).filter((k) => /^tacit-v2-pending:/.test(k)).map((k) => JSON.parse(localStorage.getItem(k)).map((r) => ({ id: r.id, kind: r.kind, status: r.status, forced: r.forced, forcedTx: r.forcedTx, forcedOutcome: r.forcedOutcome, payloadBytes: String(r.payload || '').length / 2 - 1 }))));
  out('pending rows', rows);
  const row = rows.flat()[0];
  check('the pending row is a normal forced spend (forced, tx, mined, payload kept)', row?.forced === true && /^0x[0-9a-f]{64}$/.test(row.forcedTx || '') && row.forcedOutcome === 'mined' && row.payloadBytes > 1000, JSON.stringify(row));
  await refresh(async () => /Sent|waiting|Waiting|Done/i.test(await txt('#sfc-acts')), 60000);
  out('activity rows:', await txt('#sfc-acts'));
  check('the activity list shows the spend', (await txt('#sfc-acts')).length > 0 && /0\.01/.test(await txt('#sfc-acts')), await txt('#sfc-acts'));
  await page.screenshot({ path: K.W + '/direct-after.png', fullPage: true });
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
