#!/usr/bin/env node
// The stuck TAC loop on signet: real sales on the real order book, paid for in signet bitcoin by a second key, and a real purchase by the loop.
//
// It makes a test token, gives a "provider" two notes of it, lists two lots from a "trader", then runs the loop. The trader buys what the loop offers; the loop
// must see itself paid, leave the cheaper lot (said to be stuck) and buy the other one.
// Stand-ins, because the bridge has no signet state: which notes are stuck (own, trace), and the bridge home. The way through ETH is not part of this.
//
//   STUCK_SIGNET_SEED   any secret text of 32 characters or more; both throwaway keys come from it. Never printed or written to disk.
//   node tests/fastbridge-lp-stuck-signet.mjs address --dir DIR     the address to send signet coins to (reads and sends nothing)
//   node tests/fastbridge-lp-stuck-signet.mjs run --dir DIR         runs until done, a look a minute; stop and start it as you like. Writes DIR/report.json
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { secp, keccak_256, hmac, sha256 } from '../dapp/vendor/tacit-deps.min.js';
import { makeBtcWallet } from '../dapp/bitcoin-taproot-wallet.js';

secp.etc.hmacSha256Sync = (k, ...m) => hmac(sha256, k, secp.etc.concatBytes(...m));
const ONE = 10n ** 8n, hex = (b) => Buffer.from(b).toString('hex'), API = 'https://api.tacit.finance';
const LOCAL = 'http://localhost:8545', SEPOLIA = ['https://ethereum-sepolia-rpc.publicnode.com', 'https://sepolia.drpc.org'];
export const BASES = ['https://mempool.space/signet/api', 'https://blockstream.info/signet/api'];
// amounts in whole tokens, prices in sats for one: small enough for one 20,000 sat drip of the faucet at 1 sat/vB
export const PLAN = Object.freeze({ supply: 100n, notes: [18n, 18n], lot: 18n, lotUnit: 75, stuckUnit: 70, providerSats: 3_500, needSats: 20_000 });
export const LOOP = Object.freeze({ mode: 'on', floor: 60, ceiling: 100, minRefTac: 1, feeReserveSats: 1000, maxHeldSats: 20_000, maxBuySats: 5_000, maxBuyPerDaySats: 10_000, viaEth: false });

export function people(seed) {
  if (typeof seed !== 'string' || seed.trim().length < 32) throw new Error('STUCK_SIGNET_SEED must be a secret text of 32 characters or more');
  const one = (name) => { const priv = hmac(sha256, new TextEncoder().encode(seed.trim()), new TextEncoder().encode('stuck-signet/' + name)), { prims } = makeBtcWallet({ priv, hrp: 'tb', fetchUtxos: async () => [], broadcastTx: async () => { throw new Error('not used'); }, fetchFeeRate: async () => 1 }); return { name, priv, prims, pub: prims.wallet.pub, address: prims.wallet.address(), script: hex(prims.p2wpkhScript(prims.wallet.pub)) }; };
  return { provider: one('provider'), trader: one('trader') };
}
// Nothing leaves for another network: a transaction is only ever handed to a signet address
export function signetOnly(fetchImpl, hosts = new Set()) {
  return async (input, init) => {
    const u = new URL(String(input?.url ?? input)), post = String(init?.method || 'GET').toUpperCase() !== 'GET';
    if (post && (/\/tx$/.test(u.pathname) || /slipstream|mara/i.test(u.host)) && !/^\/signet\//.test(u.pathname)) throw new Error(`refused: a transaction for ${u.host}${u.pathname}, which is not signet`);
    if (u.origin === LOCAL) {
      let last; for (const n of SEPOLIA) { try { hosts.add(new URL(n).host); const r = await fetchImpl(n, init); if (r.ok) return r; last = r; } catch (e) { last = e; } }
      if (last instanceof Error) throw last; return last;
    }
    hosts.add(u.host);
    return fetchImpl(input, init);
  };
}

// `tacit` is the wallet module loaded for signet; `lp` the daemon's own modules. One call of the result is one look: it returns the report once everything is done.
export function makeRun({ seed, dir, tacit, lp, pool, storage, log = () => {}, hosts = new Set() }) {
  const { provider, trader } = people(seed), file = join(dir, 'plan.json');
  if (tacit.NET.name !== 'signet' || !provider.address.startsWith('tb1') || !trader.address.startsWith('tb1')) throw new Error('not on signet');
  let plan; try { plan = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; plan = { trader: trader.address, provider: provider.address, sold: [], bought: null }; }
  if (plan.trader !== trader.address) throw new Error(`${file} belongs to another seed`);
  const save = () => { writeFileSync(file + '.new', JSON.stringify(plan, null, 2)); renameSync(file + '.new', file); };
  const btc = lp.makeNodeBtcChain({ bases: BASES, tacit, prims: provider.prims, builder: {}, pool, secp, log: () => {} });
  // the wallet is never left without a key: its own background reads would then ask for one in a browser prompt, which never ends in Node
  tacit.wallet.priv = trader.priv; tacit.wallet.pub = trader.pub;
  const as = async (who, fn) => { const was = [tacit.wallet.priv, tacit.wallet.pub]; tacit.wallet.priv = who.priv; tacit.wallet.pub = who.pub; try { return await fn(); } finally { [tacit.wallet.priv, tacit.wallet.pub] = was; storage.flush?.(); } };
  const confirmed = async (txid) => !!(await btc.fetchTx(txid))?.status?.confirmed;
  // a send that is not repeated: cut short after it began, it stops the run instead
  const once = async (name, fn) => {
    const r = await as(trader, () => fn((s) => { if (s === 'commit-start') { plan.sending = name; save(); } }));
    delete plan.sending; return r;
  };
  const swaps = lp.makeMemoryStore(), kv = lp.makeFileStore(resolve(dir, 'stuck')), cfg = lp.stuckConfig({ ...LOOP }, {});
  let io = null, loop = null;
  const start = async () => {
    await swaps.put({ id: 'took', phase: 'done', take: { txid: plan.split } });
    const real = lp.makeStuckIo({ cfg, asset: plan.asset, tacit, key: provider.priv, pub: provider.pub, script: provider.script, btc, swaps, kv, api: API, network: 'signet', storage });
    const kind = async ({ txid, vout }) => (await confirmed(txid)) ? (txid === plan.split && vout === plan.lots.good.vout ? { cls: 'clean', hops: 2 } : { cls: 'pool', hops: null }) : null;
    io = { ...real,
      own: kind, trace: kind,                                                                                                                                               // stand-ins
      home: async () => ({ done: true, held: false, stage: 'stand-in: no bridge on signet' }),                                                                               // stand-in
      take: async (ask) => { plan.tried = [...(plan.tried || []), `${ask.txid}:${ask.vout}`]; save(); return real.take(ask); } };
    loop = lp.makeStuckLoop({ cfg, io, script: provider.script, load: () => kv.get('loop'), save: (s) => kv.put({ ...s, id: 'loop' }), log: (o) => log(`loop: ${JSON.stringify(o)}`), alert: (o) => log(`loop alert: ${JSON.stringify(o)}`) });
  };
  const sats = (u) => u.reduce((s, x) => s + x.value, 0);

  async function look() {
    if (plan.sending) throw Object.assign(new Error(`"${plan.sending}" was cut short after it began. Look at ${trader.address} on an explorer, then start again with a new --dir`), { stop: true });
    if (!plan.etch) {
      const have = sats(await as(trader, () => tacit.getUtxos(trader.address)));
      if (have < PLAN.needSats) return void log(`waiting for signet coins: ${trader.address} holds ${have} of ${PLAN.needSats} sats`);
      const r = await once('etch', (onProgress) => tacit.buildAndBroadcastCEtch({ ticker: 'STUCKT', supplyBase: PLAN.supply * ONE, decimals: 8, onProgress }));
      plan.asset = r.assetIdHex; plan.etch = r.revealTxid; save();
      return void log(`test token made: ${plan.asset} in ${plan.etch}`);
    }
    if (!plan.split) {
      if (!(await confirmed(plan.etch))) return void log('waiting for a block: the test token');
      const to = (who, n) => ({ pubHex: hex(who.pub), amount: n * ONE });
      const r = await once('split', (onProgress) => tacit.buildAndBroadcastCXferMulti({ assetIdHex: plan.asset, allowDuplicateRecipients: true, recipients: [...PLAN.notes.map((n) => to(provider, n)), to(trader, PLAN.lot), to(trader, PLAN.lot)], onProgress }));
      plan.split = r.revealTxid; plan.lots = { good: { vout: PLAN.notes.length, unit: PLAN.lotUnit }, stuck: { vout: PLAN.notes.length + 1, unit: PLAN.stuckUnit } }; save();
      return void log(`notes made: ${plan.split}`);
    }
    if (!plan.funded) {
      if (!(await confirmed(plan.split))) return void log('waiting for a block: the notes');
      // read before it is sent, so one that was cut short is seen and not sent twice
      if (!(await as(provider, () => tacit.getUtxos(provider.address))).some((u) => u.value === PLAN.providerSats)) { await as(trader, () => tacit.buildAndBroadcastSatsSend({ recipientAddr: provider.address, amountSats: PLAN.providerSats })); return void log('coins for fees sent to the provider'); }
      plan.funded = true; save();
    }
    const now = Math.floor(Date.now() / 1000);
    if (!loop) await start();
    if (!plan.listed) {
      const tx = await btc.fetchTx(plan.split), mine = (await io.asks()).map((a) => `${a.txid}:${a.vout}`);
      for (const l of Object.values(plan.lots)) {
        if (mine.includes(`${plan.split}:${l.vout}`)) continue;
        await as(trader, async () => {
          const n = lp.openNote(tacit, { tx, vout: l.vout, asset: plan.asset });
          if (!n) throw new Error('a lot of the trader did not open');
          await tacit.publishPreauthSale({ utxoTxid: plan.split, utxoVout: l.vout, minPriceSats: lp.saleSats(n.amount, l.unit), expiry: now + 7 * 86400, preResolvedAssetIdHex: plan.asset, preResolvedTarget: { utxo: { txid: plan.split, vout: l.vout, value: n.value }, amount: n.amount, blinding: n.blinding, ticker: 'STUCKT', decimals: 8 } });
        });
      }
      plan.listed = true; save(); log('the trader listed two lots: one the bridge "can carry", and a cheaper one it "cannot"');
    }
    await loop.step();
    const st = await kv.get('loop');
    if (BigInt(st?.totals?.homeTac || 0) >= PLAN.lot * ONE) return finish(st);
    // the trader buys one note of the provider's a look
    const offer = (await io.asks()).filter((a) => a.mine && a.expiry > now && !plan.sold.some((s) => s.note === `${a.txid}:${a.vout}`)).sort((a, b) => a.sats - b.sats)[0];
    if (offer && (await io.spend(offer.txid, offer.vout)) === null) {
      const note = `${offer.txid}:${offer.vout}`;
      const sale = await as(trader, async () => { const s = await tacit.fetchPreauthSale({ assetIdHex: plan.asset, saleIdHex: offer.id }); await tacit.takePreauthSale({ assetIdHex: plan.asset, saleIdHex: offer.id, sale: s, _skipApiFailurePrompt: true }); return s; });
      plan.sold.push({ note, sats: offer.sats, saleId: sale.sale_id }); save(); log(`the trader bought ${note} for ${offer.sats} sats`);
    } else log(`waiting for a block: ${plan.sold.length} of ${PLAN.notes.length} notes bought, the loop holds ${lp.heldSats(st)} sats to spend${st.buy ? ', its purchase is on the way' : ''}`);
  }

  // What happened, read again from the chain and not from the loop
  async function finish(st) {
    const checks = [], check = (what, ok, saw) => checks.push({ what, ok: !!ok, saw });
    const paid = [];
    for (const [vout, n] of PLAN.notes.entries()) {
      const by = await io.spend(plan.split, vout);
      if (!by) continue;
      const to = by.vout.filter((o) => o.script === provider.script).reduce((s, o) => s + o.sats, 0), floor = lp.saleSats(n * ONE, cfg.floor);
      paid.push({ note: `${plan.split}:${vout}`, txid: by.txid, confirmed: by.confirmed, sats: to, floor });
    }
    check('every note sold paid the provider its floor or more', paid.length && paid.every((p) => p.sats >= p.floor), paid);
    const confirmedSats = paid.filter((p) => p.confirmed).reduce((s, p) => s + p.sats, 0);
    check('the loop counted what the chain paid, and no more', st.proceeds === confirmedSats, { loop: st.proceeds, chain: confirmedSats });
    const good = await io.spend(plan.split, plan.lots.good.vout), bad = await io.spend(plan.split, plan.lots.stuck.vout), price = lp.saleSats(PLAN.lot * ONE, plan.lots.good.unit);
    const note = good && await as(provider, async () => lp.openNote(tacit, { tx: await btc.fetchTx(good.txid), vout: 0, asset: plan.asset }));
    check('the provider holds the lot it bought', good?.confirmed && note?.amount === PLAN.lot * ONE, { txid: good?.txid, amount: String(note?.amount ?? '') });
    check('the trader was paid the price that was asked', good?.vout.some((o) => o.script === trader.script && o.sats === price), { price });
    check('it was paid for from sales only', price + cfg.feeReserveSats <= confirmedSats, { price, reserve: cfg.feeReserveSats, sales: confirmedSats });
    check('the cheaper lot the bridge "cannot carry" was never touched', bad === null && !(plan.tried || []).includes(`${plan.split}:${plan.lots.stuck.vout}`), { asked: lp.saleSats(PLAN.lot * ONE, plan.lots.stuck.unit) });
    for (const a of await io.asks()) if (a.txid === plan.split || a.mine) await as(a.mine ? provider : trader, () => tacit.cancelPreauthSale({ assetIdHex: plan.asset, saleIdHex: a.id })).catch((e) => log(`a sale is still listed (${e.message})`));
    const report = { network: 'signet', ok: checks.every((c) => c.ok), at: new Date().toISOString(), asset: plan.asset, transactions: { etch: plan.etch, notes: plan.split, sales: paid.map((p) => p.txid), purchase: good?.txid }, checks, settings: cfg, hosts: [...hosts].sort(),
      standIns: ['which notes are stuck (the bridge keeps no state for signet)', 'the bridge home'], notRun: ['the way through ETH'] };
    writeFileSync(join(dir, 'report.json'), JSON.stringify(report, null, 2));
    return report;
  }
  return { look, plan: () => plan };
}

export async function loadLp() {
  const [a, b, c, d] = await Promise.all([import('../fastbridge-lp/lib/stuck.mjs'), import('../fastbridge-lp/lib/stuck-live.mjs'), import('../fastbridge-lp/lib/store.mjs'), import('../fastbridge-lp/lib/btc-chain.mjs')]);
  return { ...a, ...b, ...c, ...d };
}
// As server.mjs loads the wallet module for the loop, for signet
export async function loadSignet(storage) {
  globalThis.__TACIT_WORKER_BASE__ = API; globalThis.__TACIT_CHAIN_VIA_WORKER__ = true;
  globalThis.__TACIT_NO_STEALTH_AUTOSCAN__ = true;   // the wallet's own switch: no scan for payments runs on under a key that is swapped
  await import('../fastbridge-lp/lib/page-imports.mjs');
  // what the wallet asks Ethereum about the key's own coins goes by a private route that may not serve Sepolia. These keys have nothing to hide, so a public node is asked (signetOnly)
  const { CONFIDENTIAL_DEPLOYMENTS } = await import('../dapp/confidential-deployments.js'); CONFIDENTIAL_DEPLOYMENTS.signet.rpcs = [LOCAL];
  const { loadTacit } = await import('../worker-relay/src/lib/btc-pool-transparent.js'), tacit = await loadTacit('signet', { livePool: true });
  // the module asks the old storage which network it is on as long as it runs
  storage.setItem('tacit-network-v1', 'signet'); globalThis.localStorage = storage; delete globalThis.location;
  return tacit;
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2), at = rest.indexOf('--dir'), dir = at >= 0 && rest[at + 1] ? resolve(rest[at + 1]) : null;
  const seed = process.env.STUCK_SIGNET_SEED; delete process.env.STUCK_SIGNET_SEED;
  if (!['address', 'run'].includes(cmd) || !dir) { console.error('usage: STUCK_SIGNET_SEED in the environment; address|run --dir DIR'); process.exit(2); }
  const { trader } = people(seed);
  if (cmd === 'address') { console.log(trader.address); return; }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const hosts = new Set(); globalThis.fetch = signetOnly(globalThis.fetch, hosts);
  const { makeFileStorage } = await import('../fastbridge-lp/lib/storage.mjs'), { makeConfidentialPool } = await import('../dapp/confidential-pool.js');
  const storage = makeFileStorage(join(dir, 'wallet-cache.json')), tacit = await loadSignet(storage), lp = await loadLp();
  const log = (s) => console.log(new Date().toISOString().slice(11, 19), s);
  const run = makeRun({ seed, dir, tacit, lp, pool: makeConfidentialPool({ secp, keccak256: keccak_256, sha256 }), storage, log, hosts });
  for (;;) {
    const r = await run.look().catch((e) => { log(`${e.stop ? 'stopped' : 'this look failed, trying again'}: ${e.message}`); if (e.stop) process.exit(1); });
    if (r) { for (const c of r.checks) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.what}`); console.log(`report: ${join(dir, 'report.json')}`); process.exit(r.ok ? 0 : 1); }
    await new Promise((f) => setTimeout(f, 60_000));
  }
}
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) main().catch((e) => { console.error(e.message); process.exit(1); });
