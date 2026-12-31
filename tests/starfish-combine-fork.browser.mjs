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
  L = await K.startLeader(fx, { fresh: true, tag: 'combine' });
  out(`[${el()}] fork and local leader up, node height`, L.height);
  const payer = K.mkWallet('combine-' + Date.now());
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

  // four small deposits, each landed by the local leader before the next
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
  for (const a of ['0.05', '0.04', '0.03', '0.02']) { await deposit(a); out(`[${el()}] deposited ${a}; balance line: ${await txt('#sfc-bal')}`); }
  const refresh = async (until, ms = 120000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); if (await until()) return true; await page.waitForTimeout(3000); }
    return false;
  };
  const noteLine = async () => ({ bal: await txt('#sfc-bal'), combine: (await page.$('#sfc-combine:not([hidden])')) ? await txt('#sfc-combine') : '(hidden)' });
  const four = await refresh(async () => /4 private notes/.test(await txt('#sfc-bal')));
  check('where nothing is spent, the control is not shown', (await noteLine()).combine === '(hidden)');
  await page.click('[data-tab="withdraw"]');
  const before = await noteLine();
  out(`[${el()}] BEFORE`, before);
  check('the card shows 4 notes next to the balance', four && /4 private notes/.test(before.bal), before.bal);
  check('on Withdraw the quiet control is shown with the split', /4 ETH notes: .*\+ 1 smaller\. One payment uses up to two\.\s*Combine notes$/.test(before.combine), before.combine);
  await page.screenshot({ path: K.W + '/combine-before.png', fullPage: true });
  const num = (s) => Number((s.match(/([\d.]+)\s*ETH/) || [])[1]);
  const balBefore = num(before.bal);

  // a withdrawal no two notes cover: the error names the count and offers the fix
  await page.click('[data-tab="withdraw"]'); await page.fill('#sfc-to', payer.address); await page.fill('#sfc-amt', '0.12'); await page.waitForTimeout(800);
  S.dialogs.length = 0;
  await page.click('#sfc-go'); await page.waitForTimeout(1000);
  let say = '';
  for (let i = 0; i < 60; i++) { say = await txt('#sfc-say'); if (/You hold|Cancelled|more than/.test(say)) break; await page.waitForTimeout(2000); }
  out(`[${el()}] ERROR TEXT:`, say);
  check('the error counts the notes and offers "Combine your notes first"', /You hold 4 notes; one payment uses up to two, and no two cover this amount and its fee\. Try a smaller amount\.\s*Combine your notes first$/.test(say), say);
  await page.screenshot({ path: K.W + '/combine-error.png', fullPage: true });

  // combine 1: from the error's button; the confirmation shows the fee
  S.dialogs.length = 0;
  await page.click('#sfc-say [data-combine]');
  const landed = async (n) => refresh(async () => new RegExp(`${n} notes?`).test(await txt('#sfc-bal')) && !/leaving|arriving/.test(await txt('#sfc-bal')), 240000);
  for (let i = 0; i < 80 && !/Sent\./.test(await txt('#sfc-say')); i++) await page.waitForTimeout(3000);
  out(`[${el()}] CONFIRM 1:`, S.dialogs[0], '| say:', await txt('#sfc-say'));
  check('the confirmation shows the new note, the fee and 4 → 3', /Combine your two largest ETH notes into one/.test(S.dialogs[0] || '') && /Fee: [\d.]+ ETH/.test(S.dialogs[0] || '') && /Notes: 4 → 3/.test(S.dialogs[0] || ''), S.dialogs[0]);
  const fee1 = Number((S.dialogs[0].match(/Fee: ([\d.]+) ETH/) || [])[1]);
  await fx.advance(1300); await S.skew(1300);   // the next block is outside the turn leader's WINDOW, as in a live chain after a quiet spell
  await landed(3);
  const mid = await noteLine(); out(`[${el()}] AFTER 1`, mid);
  check('after the first merge: 3 notes and the control stays', /3 private notes/.test(mid.bal) && /3 ETH notes/.test(mid.combine), JSON.stringify(mid));
  const balMid = num(mid.bal);
  check('balance preserved less the fee', Math.abs((balBefore - fee1) - balMid) < 0.0000015, `before ${balBefore} - fee ${fee1} = ${balBefore - fee1}, shown ${balMid}`);

  // combine 2: the quiet control, on its own click
  S.dialogs.length = 0;
  await page.click('#sfc-combine [data-combine]');
  for (let i = 0; i < 80 && !/Sent\./.test(await txt('#sfc-say')); i++) await page.waitForTimeout(3000);
  out(`[${el()}] CONFIRM 2:`, S.dialogs[0]);
  const fee2 = Number(((S.dialogs[0] || '').match(/Fee: ([\d.]+) ETH/) || [])[1]);
  await fx.advance(1300); await S.skew(1300);
  await landed(2);
  const after = await noteLine(); out(`[${el()}] AFTER 2`, after);
  check('after the second merge: 2 notes and the control is gone', /2 private notes/.test(after.bal) && after.combine === '(hidden)', JSON.stringify(after));
  check('balance preserved less both fees', Math.abs((balBefore - fee1 - fee2) - num(after.bal)) < 0.000003, `before ${balBefore} - ${fee1} - ${fee2}, shown ${num(after.bal)}`);
  await page.screenshot({ path: K.W + '/combine-after.png', fullPage: true });
  out('activity rows:', await txt('#sfc-acts'));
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
