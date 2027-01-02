// The signet runner (../fastbridge-lp-stuck-signet.mjs) offline, on the simulated chain and order book of stuck-chain.mjs, which answers for the bridge as signet does: with nothing.
// Used by tests/fastbridge-lp-stuck-signet.test.mjs and fastbridge-lp-stuck-signet-guards.test.mjs.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useRoute, sim, realNow, hex, te, sha256, addressOf, scripts, chain, voutOf, pool, mine, unhandled } from './stuck-chain.mjs';
import { makeRun, people, signetOnly, loadSignet, loadLp, PLAN } from '../fastbridge-lp-stuck-signet.mjs';

const TRACE = !!process.env.TRACE, hosts = new Set(); sim.noPool = true; sim.fee = 1;
globalThis.fetch = signetOnly(globalThis.fetch, hosts);
const mem = new Map(), storage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => { mem.set(String(k), String(v)); }, removeItem: (k) => { mem.delete(k); }, key: (i) => [...mem.keys()][i] ?? null, get length() { return mem.size; } };
const tacit = await loadSignet(storage); useRoute((await import('../../dapp/private-route.js')).ROUTE); const lp = await loadLp();
let serial = 0; const fresh = () => hex(sha256(te('stuck-signet/tx' + serial++)));
const fund = (p, value) => { const txid = fresh(); chain.txs.set(txid, { txid, height: chain.tip, fee: 300, vin: [{ txid: fresh(), vout: 0, witness: ['30'.repeat(71), hex(p.pub)], prevout: { scriptpubkey: p.script, scriptpubkey_type: 'v0_p2wpkh', value } }], vout: [voutOf({ value, script: Buffer.from(p.script, 'hex') })] }); };
function setup(name, sats = PLAN.needSats) {
  const seed = `${name} `.padEnd(40, 'x'), who = people(seed), dir = mkdtempSync(join(tmpdir(), 'signet-')), logs = [];
  for (const p of Object.values(who)) { scripts.set(p.address, p.script); addressOf.set(p.script, p.address); }
  if (sats) fund(who.trader, sats);
  const make = (o = {}) => makeRun({ seed, dir, tacit, lp, pool, storage, hosts, log: (s) => { logs.push(s); if (TRACE) console.log('   ', s); }, ...o });
  return { seed, who, dir, logs, make };
}
async function go(s, { restart = false, looks = 40, wrap = (f) => f() } = {}) {
  let run = s.make(), r = null, i = 0;
  for (; i < looks && !r; i++) { r = await wrap(() => run.look()).catch((e) => { s.logs.push('ERR ' + e.message); if (TRACE) console.log('    ERR', e.stack); if (e.stop) throw e; return null; }); if (i % 2) mine(1); if (restart) run = s.make(); }
  return { r, i, plan: run.plan() };
}
let n = 0, failed = 0;
const test = async (name, fn) => { if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return; const t0 = realNow(); try { await fn(); n++; console.log(`  ok - ${name} (${((realNow() - t0) / 1000).toFixed(1)}s)`); } catch (e) { failed++; console.error(`  FAIL - ${name}\n${e.stack}`); } };
const why = (s) => s.logs.slice(-8).join('\n').slice(0, 2500);

const done = () => {
  if (unhandled.size) console.log('  not simulated:', [...unhandled].join(', '));
  console.log('  hosts:', [...hosts].join(', '));
  console.log(`\n${n} passed, ${failed} failed`);
  process.exit(failed || !n ? 1 : 0);   // (nothing run is not a pass)
};

export { mem, tacit, lp, setup, go, test, why, done };
