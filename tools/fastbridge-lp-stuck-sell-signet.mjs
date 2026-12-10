#!/usr/bin/env node
// The stuck TAC seller (tools/fastbridge-lp-stuck-sell.mjs) on signet, on a test asset of one's own: the chain parts of its selling, run for real.
//
// Two keys. A is the provider: it holds a note that came to it by transfer, as a provider's stuck notes do, and the seller lists it, lowers it, and books
// its sale. A spends no sats (a listing is a signature, taking it off the book is a call). B is everyone else: it etches the asset, sends A the note, and
// buys it on the book. Only B needs signet coins (100,000 sats is plenty).
//
//   SIGNET_KEY_A=<hex> SIGNET_KEY_B=<hex> node --no-experimental-global-navigator tools/fastbridge-lp-stuck-sell-signet.mjs <step> [--home DIR]
//
//   addresses  the two keys' signet addresses, and B's coins
//   next       the next step that can run now; run it again until it says done (each step waits for the one before it to confirm)
//   report     what was done, with each transaction, and every check
//
// The steps: etch (B makes 100 STKTEST, 8 decimals) -> send (B sends A 10) -> list (the seller, A: lists at its start price) -> lower (the seller, A, ten
// minutes on: one step down, never under the floor) -> take (B buys A's listing) -> settle (the seller, A: books the sale from the chain alone).
// On signet the bridge's trace does not run, so A's note is put in the seller's inventory under a stuck class by this script: that, and buying, which
// rests on the trace, are what this does not try. The keys are read from the environment and never printed; signet coins are worth nothing.

import { existsSync, readFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { writeJsonAtomic } from './fastbridge-lp-stuck-sell.mjs';
import { openHeldNote } from '../fastbridge-lp/lib/note-open.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const API = 'https://api.tacit.finance', EXPLORER = 'https://mempool.space/signet/api', LINK = 'https://mempool.space/signet/tx/';
const args = process.argv.slice(2);
const step = args[0] || 'next';
const flag = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const HOME = resolve(flag('--home', join(homedir(), '.tacit-lp-stuck-sell-signet')));
const RUN = join(HOME, 'run.json'), INV = join(HOME, 'inventory.json'), CFG = join(HOME, 'config.json'), SELLER = join(HOME, 'seller');
const SUPPLY = 100n * 100_000_000n, SENT = 10n * 100_000_000n;
// the seller's config for the run: starts at 2,000 sats for one, lowers by 20% at most every 10 minutes, never under 1,000
const CONFIG = { stuckSell: { floorSatsPerTac: 1000, startSatsPerTac: 2000, stepBps: 2000, stepSecs: 600, expirySecs: 3 * 3600, classes: ['shielded-pool exit'], minNoteTac: '1', minRefTac: '10', maxListedTac: '20', maxOfferedPerDayTac: '40' } };

const keyOf = (name) => {
  const k = String(process.env[name] || '').trim().replace(/^0x/, '');
  if (!/^[0-9a-f]{64}$/i.test(k)) { console.log(`${name} must be 64 hex characters (set it in the environment)`); process.exit(1); }
  return k;
};
const run = existsSync(RUN) ? JSON.parse(readFileSync(RUN, 'utf8')) : { checks: [], tx: {} };
const save = () => writeJsonAtomic(RUN, run);
const check = (ok, what, detail = '') => {
  run.checks.push({ ok: !!ok, what, ...(detail ? { detail: String(detail) } : {}), at: new Date().toISOString() });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? ` (${detail})` : ''}`);
  return !!ok;
};
const get = async (url) => { const r = await fetch(url, { signal: AbortSignal.timeout(30000) }); if (r.status === 404) return null; if (!r.ok) throw new Error(`${url.slice(0, 70)}: HTTP ${r.status}`); return r.json(); };
const confirmed = async (txid) => { const t = await get(`${EXPLORER}/tx/${txid}`); return !!(t && t.status && t.status.confirmed); };
const sales = async () => ((await get(`${API}/assets/${run.asset}/preauth-sales?network=signet`)) || {}).sales || [];
const sellerState = () => (existsSync(join(SELLER, 'state.json')) ? JSON.parse(readFileSync(join(SELLER, 'state.json'), 'utf8')) : null);

// The wallet, loaded as the tools load it, on signet, with one key
async function wallet(keyHex) {
  const { JSDOM } = await import(pathToFileURL(join(REPO, 'tests/_jsdom.mjs')).href);
  const dom = new JSDOM('', { url: 'https://tacit.finance/' });
  const { makeFileStorage } = await import(pathToFileURL(join(REPO, 'fastbridge-lp/lib/storage.mjs')).href);
  const store = makeFileStorage(join(HOME, 'storage-b.json'));
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, localStorage: store, location: dom.window.location, __TACIT_NO_INIT__: true, __TACIT_CHAIN_VIA_WORKER__: true });
  if (!globalThis.navigator) globalThis.navigator = dom.window.navigator;
  globalThis.confirm = dom.window.confirm = () => false; globalThis.prompt = dom.window.prompt = () => null; globalThis.alert = dom.window.alert = () => {};
  store.setItem('tacit-network-v1', 'signet');
  const { secp, bytesToHex } = await import(pathToFileURL(join(REPO, 'dapp/vendor/tacit-deps.min.js')).href);
  const T = await import(pathToFileURL(join(REPO, 'dapp/tacit.js')).href);
  const priv = Uint8Array.from(keyHex.match(/../g).map((x) => parseInt(x, 16)));
  T.wallet.priv = priv; T.wallet.pub = secp.getPublicKey(priv, true);
  return { T, priv, pub: T.wallet.pub, pubHex: bytesToHex(T.wallet.pub), address: T.wallet.address(), secp, bytesToHex };
}
const pubOf = async (keyHex) => {
  const { secp, bytesToHex } = await import(pathToFileURL(join(REPO, 'dapp/vendor/tacit-deps.min.js')).href);
  return bytesToHex(secp.getPublicKey(Uint8Array.from(keyHex.match(/../g).map((x) => parseInt(x, 16))), true));
};
// The seller itself, as a provider runs it, with A's key
function seller(extra) {
  const r = spawnSync(process.execPath, ['--no-experimental-global-navigator', join(REPO, 'tools/fastbridge-lp-stuck-sell.mjs'), 'tick', ...extra,
    '--network', 'signet', '--asset', run.asset, '--config', CFG, '--inventory', INV, '--home', SELLER], { env: { ...process.env, FB_LP_KEY: keyOf('SIGNET_KEY_A'), SIGNET_KEY_A: '', SIGNET_KEY_B: '' }, encoding: 'utf8', timeout: 600_000 });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  console.log(out.split('\n').filter((l) => l.trim()).map((l) => '    | ' + l.slice(0, 220)).join('\n'));
  return { code: r.status, out };
}
const noteKey = () => `${run.tx.send}:${run.sendVout}`;

const STEPS = {
  async etch() {
    const B = await wallet(keyOf('SIGNET_KEY_B'));
    const r = await B.T.etchAsset({ ticker: 'STKTEST', supply: SUPPLY.toString(), decimals: 8, publishSupply: false });
    run.asset = r.assetIdHex; run.tx.etch = r.revealTxid; run.tx.etchCommit = r.commitTxid;
    check(/^[0-9a-f]{64}$/.test(r.assetIdHex), 'B etched 100 STKTEST (8 decimals)', r.assetIdHex);
  },
  async send() {
    const B = await wallet(keyOf('SIGNET_KEY_B')), aPub = await pubOf(keyOf('SIGNET_KEY_A'));
    const r = await B.T.buildAndBroadcastCXfer({ assetIdHex: run.asset, recipientPubHex: aPub, amount: SENT });
    run.tx.send = r.revealTxid;
    check(BigInt(r.sendAmount) === SENT, 'B sent A 10 STKTEST by transfer, as a provider\'s notes come to it', r.revealTxid);
  },
  async inventory() {
    // A's note, opened from the chain with A's key alone (fastbridge-lp/lib/note-open.mjs): its output and its amount
    const { secp } = await import(pathToFileURL(join(REPO, 'dapp/vendor/tacit-deps.min.js')).href);
    const priv = Uint8Array.from(keyOf('SIGNET_KEY_A').match(/../g).map((x) => parseInt(x, 16)));
    const B = await wallet(keyOf('SIGNET_KEY_B'));                                  // only for the decoders: nothing is signed here
    const tx = await get(`${EXPLORER}/tx/${run.tx.send}`);
    let found = null;
    for (let v = 0; v < tx.vout.length && !found; v++) { const n = openHeldNote(B.T, { priv, pub: secp.getPublicKey(priv, true), tx, vout: v }); if (!n.why) found = { vout: v, amount: n.amount }; }
    if (!check(found && found.amount === SENT, 'A opens its note from the chain: 10 STKTEST', found ? `output ${found.vout}` : 'not opened')) return;
    run.sendVout = found.vout;
    // the class the bridge's trace would give a provider's stuck note (the trace reads mainnet only): set here, which is what this run does not test
    writeJsonAtomic(INV, [{ txid: run.tx.send, vout: found.vout, amount: found.amount.toString(), cls: 'shielded-pool exit' }]);
    writeJsonAtomic(CFG, CONFIG);
    check(true, 'the seller\'s inventory holds A\'s note under a stuck class, and its config a floor of 1,000 sats for one');
  },
  async list() {
    const r = seller(['--send']);
    const st = sellerState(), e = st && st.notes[noteKey()];
    check(r.code === 0, 'the seller ran (tick --send)', `exit ${r.code}`);
    if (!check(e && e.status === 'listed' && e.signedLow === 2000, 'it listed A\'s note at its start price: 2,000 sats for one, 20,000 sats', e ? `${e.status} at ${e.signedLow}` : 'not in its state')) return;
    const s = (await sales()).find((x) => x.sale_id === e.saleId);
    check(s && Number(s.min_price_sats) === 20000 && `${s.asset_outpoint.txid}:${s.asset_outpoint.vout}` === noteKey(), 'the book shows the listing: A\'s note for 20,000 sats', e.saleId);
    run.listedAt = Math.floor(Date.now() / 1000); run.firstSale = e.saleId;
  },
  async lower() {
    const wait = run.listedAt + CONFIG.stuckSell.stepSecs + 30 - Math.floor(Date.now() / 1000);
    if (wait > 0) return `wait ${Math.ceil(wait / 60)} more minute(s): the seller lowers a price no sooner than ten minutes after the last`;
    const r = seller(['--send']);
    const st = sellerState(), e = st && st.notes[noteKey()];
    check(r.code === 0, 'the seller ran again (tick --send)', `exit ${r.code}`);
    if (!check(e && e.signedLow === 1600 && e.saleId !== run.firstSale, 'it lowered one step: 1,600 sats for one, 16,000 sats, under a new listing', e ? `${e.signedLow}, ${e.saleId === run.firstSale ? 'same' : 'new'} listing` : 'not in its state')) return;
    const live = (await sales()).filter((x) => `${x.asset_outpoint.txid}:${x.asset_outpoint.vout}` === noteKey());
    check(live.length === 1 && live[0].sale_id === e.saleId && Number(live[0].min_price_sats) === 16000, 'the book shows only the lower listing (the first was taken off)', live.map((x) => x.min_price_sats).join(', '));
    check(e.prices.every((p) => p.satsPerTac >= CONFIG.stuckSell.floorSatsPerTac), 'no price it signed is under the floor', e.prices.map((p) => p.satsPerTac).join(' -> '));
    run.lowered = e.saleId;
  },
  async take() {
    const B = await wallet(keyOf('SIGNET_KEY_B'));
    const s = (await sales()).find((x) => x.sale_id === run.lowered);
    if (!check(!!s, 'B finds A\'s lower listing on the book', run.lowered)) return;
    const r = await B.T.takePreauthSale({ assetIdHex: run.asset, saleIdHex: s.sale_id, sale: s });
    run.tx.take = r.reveal_txid;
    check(/^[0-9a-f]{64}$/.test(r.reveal_txid || ''), 'B bought it: the take is sent', r.reveal_txid);
  },
  async settle() {
    const r = seller([]);
    const st = sellerState(), e = st && st.notes[noteKey()];
    check(r.code === 0, 'the seller ran (tick, nothing to sign)', `exit ${r.code}`);
    check(e && e.status === 'sold' && Number(e.soldFor) >= 16000, 'it booked the sale from the chain: A\'s note sold, for at least its price', e ? `${e.status}${e.soldFor ? ` for ${e.soldFor} sats` : ''}` : 'not in its state');
    check(st && Number(st.proceedsSats) >= 16000, 'the proceeds are counted, for buys that would spend them', st ? `${st.proceedsSats} sats` : '');
    const tx = await get(`${EXPLORER}/tx/${run.tx.take}`);
    const aScript = (await wallet(keyOf('SIGNET_KEY_B'))).T.p2wpkhScript(Uint8Array.from((await pubOf(keyOf('SIGNET_KEY_A'))).match(/../g).map((x) => parseInt(x, 16))));
    const hex = Buffer.from(aScript).toString('hex');
    check(tx.vout[1] && tx.vout[1].scriptpubkey === hex && tx.vout[1].value >= 16000, 'on the chain: the take paid A\'s own address at least 16,000 sats', `${tx.vout[1] && tx.vout[1].value} sats`);
    run.done = true;
  },
};
// what each step waits for before it can run
const ORDER = [
  ['etch', () => !run.tx.etch, async () => null],
  ['send', () => !run.tx.send, async () => ((await confirmed(run.tx.etch)) ? null : 'the etch to confirm')],
  ['inventory', () => run.sendVout == null, async () => ((await confirmed(run.tx.send)) ? null : 'the send to confirm')],
  ['list', () => !run.firstSale, async () => null],
  ['lower', () => !run.lowered, async () => null],
  ['take', () => !run.tx.take, async () => null],
  ['settle', () => !run.done, async () => ((await confirmed(run.tx.take)) ? null : 'the take to confirm')],
];

mkdirSync(HOME, { recursive: true });
if (step === 'addresses') {
  const A = await pubOf(keyOf('SIGNET_KEY_A')), B = await wallet(keyOf('SIGNET_KEY_B'));
  if (A === B.pubHex) { console.log('SIGNET_KEY_A and SIGNET_KEY_B must be two different keys'); process.exit(1); }
  const u = (await get(`${EXPLORER}/address/${B.address}/utxo`)) || [];
  console.log(`A, the provider, needs no coins.\nB: send the signet coins here: ${B.address}\n   it holds ${u.reduce((a, x) => a + x.value, 0)} sats in ${u.length} coins`);
} else if (step === 'report') {
  console.log(`asset ${run.asset || '(not etched yet)'}`);
  for (const [k, t] of Object.entries(run.tx)) console.log(`  ${k.padEnd(11)} ${LINK}${t}`);
  for (const c of run.checks) console.log(`  ${c.ok ? 'ok  ' : 'FAIL'} ${c.what}${c.detail ? ` (${c.detail})` : ''}`);
  console.log(run.done ? (run.checks.every((c) => c.ok) ? 'done: every check passed' : 'done, with failures') : 'not finished');
} else if (step === 'next') {
  const at = ORDER.find(([, todo]) => todo());
  if (!at) console.log('done: run `report`');
  else {
    const waiting = await at[2]();
    if (waiting) console.log(`next is ${at[0]}: waiting for ${waiting} (signet makes a block about every ten minutes)`);
    else {
      console.log(`== ${at[0]}`);
      let said;
      try { said = await STEPS[at[0]](); } catch (e) { console.log(`${at[0]} stopped: ${String((e && e.message) || e).slice(0, 300)}`); save(); process.exit(1); }
      if (said) console.log(said);
      save();
      if (run.checks.some((c) => !c.ok)) { console.log('a check failed: stopped (see report)'); process.exit(1); }
    }
  }
} else { console.log('steps: addresses, next, report'); process.exit(1); }
process.exit(0);
