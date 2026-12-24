// The first screen names the Tacit chain with its live yield: a chip in the row of live numbers under the tile, the same figure as TAC's page (the past 7 days' fees over today's pool,
// compounded daily), read when the page is idle (from the API's newest rollup page, or a week of block pages from an API that does not send it) and kept for six hours. The page's own functions are cut out of front/main.js and run against a stubbed API.
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../dapp/front/main.js', import.meta.url), 'utf8');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok   ' + m); } else { fail++; console.log('FAIL   ' + m); } };

const a = src.indexOf('const CHY = '), z = src.indexOf('setTimeout(chainYieldKick, 0);', a);
ok(a > 0 && z > a, 'the yield functions are found');
const code = src.slice(a, z);

// a synthetic chain: shares constant, the pool grows by `fee` a block, a block every 50 Ethereum blocks
const mkChain = (blocks, fee = 1_000_000n, S = 1_000_000_000_000n) => { const out = []; let pool = (S * 101n) / 100n; for (let h = 1; h <= blocks; h++) { pool += fee; out.push({ height: h, ethBlock: 20_000_000 + h * 50, pool: String(pool), shares: String(S) }); } return out; };
const expected = (chain, headEth) => { const from = headEth - 7 * 7200; let sum = 0n, before = null; for (let i = chain.length - 1; i >= 0; i--) { if (chain[i].ethBlock < from) { before = chain[i]; break; } sum += 1_000_000n; } const per = Number(sum) / Number(chain[chain.length - 1].pool), secs = (headEth - before.ethBlock) * 12; return Math.pow(1 + per * 86400 / secs, 365) - 1; };

function rig({ chain, headEth = null, cache = null, failAt = null, TACPon = false, saveData = false, idle = true, apiYield } = {}) {
  const log = { fetches: [], paints: 0, timers: [], idle: [], stored: null };
  const head = headEth ?? chain[chain.length - 1].ethBlock + 20;
  const store = new Map(cache ? [['tacit-chain-yield-v1', JSON.stringify(cache)]] : []);
  const env = {
    API: 'https://api.test', TACP: { on: TACPon, yld: null }, html: (s, ...v) => ({ s: s.reduce((t, x, i) => t + x + (v[i]?.s ?? v[i] ?? ''), '') }), icoHtml: (i) => `<ico ${i}>`, fmsPaint: () => { log.paints++; },
    navigator: { connection: saveData ? { saveData: true } : undefined }, rpc: async (m) => { log.rpc = (log.rpc || 0) + 1; return '0x' + head.toString(16); },
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v); log.stored = v; } },
    fetch: async (url) => { log.fetches.push(url); if (failAt != null && log.fetches.length === failAt) throw new Error('down'); const m = /before=(\d+)/.exec(url), before = m ? Number(m[1]) : Infinity; const rows = chain.filter((b) => b.height < before).sort((x, y) => y.height - x.height).slice(0, 100); return { ok: true, json: async () => ({ rollup: rows, first: 1, kept: 1200, ...(apiYield !== undefined && !m ? { yield: apiYield } : {}) }) }; },
    requestIdleCallback: idle ? (fn) => { log.idle.push(fn); } : undefined, setTimeout: (fn, ms) => { log.timers.push([fn, ms]); },
  };
  const names = Object.keys(env), fns = new Function(...names, `${code}; return { chainYieldOf, chainYieldLoad, chainYieldKick, chainChip, CHY };`)(...names.map((n) => env[n]));
  return { ...fns, env, log, store };
}

// the figure
{
  const chain = mkChain(1100), r = rig({ chain }), v = await r.chainYieldLoad(), want = expected(chain, chain[chain.length - 1].ethBlock + 20);
  ok(v && Math.abs(v.apy - want) < 1e-12, `a full week of pages gives the figure TAC's page computes (${(v?.apy * 100).toFixed(3)}% vs ${(want * 100).toFixed(3)}%)`);
  ok(r.log.fetches.length <= 12 && r.log.fetches.length >= 2, `read in ${r.log.fetches.length} requests, never more than twelve`);
  ok(JSON.parse(r.log.stored).apy === v.apy, 'and kept');
  const n = r.log.fetches.length; r.env.localStorage.getItem('x'); const again = await r.chainYieldLoad();
  ok(r.log.fetches.length === n && again.apy === v.apy, 'asked again within half an hour it asks nobody');
}
{
  const chain = mkChain(1100), stale = { apy: 0.5, per: 0, at: Date.now() - 6 * 3600e3 - 60e3 }, r = rig({ chain, cache: stale }), v = await r.chainYieldLoad();
  ok(r.log.fetches.length > 0 && v.apy !== 0.5, 'a figure older than six hours (CHY.ttl) is read again');
  const kept = rig({ chain, cache: { apy: 0.5, per: 0, at: Date.now() - 31 * 60e3 } }), kv = await kept.chainYieldLoad();
  ok(kept.log.fetches.length === 0 && kv.apy === 0.5, 'one half an hour old is still kept: nothing is asked');
}
{
  const chain = mkChain(300), r = rig({ chain }), v = await r.chainYieldLoad();
  ok(v === null && r.log.stored === null, 'a chain younger than a week gives nothing, and nothing is kept');
}
{
  const chain = mkChain(1100).filter((b) => b.height !== 600), r = rig({ chain }), v = await r.chainYieldLoad();
  ok(v === null, 'a gap in the blocks gives nothing');
}
{
  const chain = mkChain(1100), r = rig({ chain, failAt: 3 });
  let threw = false; try { await r.chainYieldLoad(); } catch { threw = true; }
  ok(threw && r.log.stored === null, 'a page that fails ends the read, and nothing is kept');
}
{
  const r = rig({ chain: mkChain(10) });
  ok(r.chainYieldOf([], 100) === null && r.chainYieldOf(mkChain(5).reverse(), 0) === null, 'no blocks, or no head, gives nothing');
}

// an API that works the figure out itself and sends it with the newest page
{
  const r = rig({ chain: mkChain(1100), apiYield: { apy: 0.0314, per: 0.0006, head: 20_055_020 } }), v = await r.chainYieldLoad();
  ok(v && v.apy === 0.0314 && v.per === 0.0006, 'the API\'s figure is the one shown');
  ok(r.log.fetches.length === 1 && !r.log.rpc, `one request and no head read for it (${r.log.fetches.length} request${r.log.fetches.length === 1 ? '' : 's'}, ${r.log.rpc || 0} head reads)`);
  ok(JSON.parse(r.log.stored).apy === 0.0314, 'and kept like a figure read from the pages');
  const none = rig({ chain: mkChain(1100), apiYield: null }), nv = await none.chainYieldLoad();
  ok(nv === null && none.log.fetches.length === 1 && none.log.stored === null, 'an API that says there is no figure yet: nothing shown, nothing kept, no week of pages read');
}

// the kick
{
  const chain = mkChain(1100);
  let r = rig({ chain, TACPon: true }); r.chainYieldKick(); ok(r.log.idle.length === 0 && r.log.timers.length === 0 && r.log.paints === 0, 'on TAC’s page it reads nothing (that page has its own, with its chart)');
  r = rig({ chain, saveData: true }); r.chainYieldKick(); ok(r.log.idle.length === 0 && r.log.timers.length === 0, 'with data saver on it reads nothing');
  r = rig({ chain, cache: { apy: 0.021, per: 0, at: Date.now() - 60e3 } }); r.chainYieldKick();
  ok(r.env.TACP.yld?.apy === 0.021 && r.log.paints === 1 && r.log.idle.length === 0, 'a figure kept within half an hour is on the first screen at once, with no request');
  r = rig({ chain }); r.chainYieldKick(); ok(r.log.idle.length === 1 && r.log.fetches.length === 0, 'otherwise it waits for the page to be idle first');
  await r.log.idle[0](); await new Promise((ok_) => setTimeout(ok_, 20));
  ok(r.env.TACP.yld && Number.isFinite(r.env.TACP.yld.apy) && r.log.paints === 1, 'then the figure arrives, is shared with the tile (TACP.yld), and the row is drawn again');
  r = rig({ chain, idle: false }); r.chainYieldKick(); ok(r.log.timers.length === 1 && r.log.timers[0][1] === 2500, 'a browser with no idle callback waits 2.5 s');
}

// the chip
{
  const r = rig({ chain: mkChain(10) }), chip = (yld) => { r.env.TACP.yld = yld; return r.chainChip(); };
  const c = chip({ young: false, apy: 0.0212 });
  ok(c.s.includes('<b class="num">2.1%</b>') && c.s.includes('<small>APY</small>') && c.s.includes('href="/tac/#private"') && c.s.includes('<ico tk-tac>'), 'the chip says 2.1% APY, Tacit chain, and goes to TAC’s Stake tab');
  ok(/not a promise/.test(c.s) && /past 7 days/.test(c.s), 'its hover says what the figure is, and that it is not a promise');
  ok(chip({ young: false, apy: 0.0004 }).s.includes('<0.1%') && chip({ young: false, apy: 0.37 }).s.includes('>37%<'), 'a very small figure is under 0.1%, a large one is rounded');
  ok(chip(null) === '' && chip({ young: true, apy: null, ppm: 5000 }) === '' && chip({ young: false, apy: 0 }) === '', 'no figure, a young chain, or a zero one: no chip');
}
ok(/const view = html`\$\{fmsGrp\('Tide Pool', tideChips\(\)\)\}\$\{fmsGrp\('TAC rollup v1', chainChip\(\)\)\}\$\{fmsGrp\('Precision pool', shown\.map\(/.test(src), 'the row is grouped by where the yield is earned and the two chains’ chips come first, before the farms');
ok(/el\.classList\.toggle\('on', shown\.length > 0 \|\| !!chainChip\(\) \|\| !!view\.s\.includes\('fms-g'\)\)/.test(src), 'the row shows for the chip alone, or for the Starfish chips alone');
ok(/FMS_SHOWN = chips\.filter\(\(c\) => !c\.off\);[\s\S]{0,200}fmsPaint\(\);/.test(src), 'the farms draw through the same function, so the chip is not lost when they load');
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
