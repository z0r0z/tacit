#!/usr/bin/env node
// Finishes a deposit of a provider's own TAC (or ETH) that is in the pool but whose SETTLE did not go through: the daemon's refill (or the shield tool) made the deposit,
// then the relay did not answer the settle in time ("settle timed out ... which it may have taken all the same"). The pool holds the deposit as pending: it is cleared only
// by a proof that consumes it, which is this key's own wrap op, so the deposit is safe and recoverable by whoever holds the key. This asks the relay for that settle again.
// It NEVER sends a deposit, so nothing is spent twice.
//
//   FB_LP_KEY=<64 hex> node tools/fastbridge-lp-settle.mjs <the deposit's transaction hash> [--index N] [--max N] [--send] [--self]
//
//   <hash>     the deposit's transaction (the "deposit" in the daemon's alert)
//   --index N  the wrap index of that deposit; without it the first --max (200) indexes of the key are tried until one makes the deposit the pool recorded
//   --self     with --send: the relay only proves, and this address sends the settle itself (a few cents of gas), for when the relay refuses the free settle (its day's budget is used up)
//   --send     ask the relay to settle it. Without it, only checks: that this key made the deposit, that the pool shows it pending, and which index it is
//
// It refuses: a transaction another address sent, one with no Wrap event of the pool, a deposit the pool shows as settled already (nothing to do) or not at all.
// The key is read from the environment and is never printed. Node 22; run from the repository root.

import { pathToFileURL } from 'node:url';
import { DEPOSIT_STATUS, STATUS_NAME, WRAP_SIGNATURE, wrapIn, findIndex, run, wrapTopic } from '../fastbridge-lp/lib/settle-core.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const HASH = /^0x[0-9a-f]{64}$/;
// the checks and the settle are shared with the daemon's refill (lib/settle-core.mjs); this is the by-hand use of them
export { DEPOSIT_STATUS, STATUS_NAME, WRAP_SIGNATURE, wrapIn, findIndex, run };

export const parseTx = (t) => {
  const s = String(t ?? '').trim().toLowerCase();
  if (!HASH.test(s)) throw new Error('the deposit\'s transaction hash must be 0x and 64 hex characters');
  return s;
};

async function main() {
  const args = process.argv.slice(2), flag = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
  const die = (m) => { console.error(m); process.exit(1); };
  const keyHex = String(process.env.FB_LP_KEY || '').trim().replace(/^0x/, '');
  if (!/^[0-9a-f]{64}$/i.test(keyHex)) die('FB_LP_KEY must be 64 hex characters (set it in the environment)');
  delete process.env.FB_LP_KEY;                               // not left in the environment of anything this process starts
  let tx;
  try { tx = parseTx(args.find((a) => /^0x/i.test(a))); } catch (e) { die(`${e.message}\nusage: FB_LP_KEY=<64 hex> node tools/fastbridge-lp-settle.mjs <deposit tx hash> [--index N] [--max N] [--send] [--self]`); }
  for (const n of ['--index', '--max']) if (flag(n) != null && !/^\d+$/.test(flag(n))) die(`${n} must be a whole number`);
  const { makeFileStorage } = await import('../fastbridge-lp/lib/storage.mjs');
  const { settleDeposit } = await import('../fastbridge-lp/lib/shield-core.mjs');
  globalThis.localStorage = makeFileStorage(join(tmpdir(), 'tacit-lp-settle-cache.json'));     // the pool module keeps hints in a localStorage, here a file
  const { secp, sha256, keccak_256, hmac } = await import('../dapp/vendor/tacit-deps.min.js');
  secp.etc.hmacSha256Sync = (k, ...m) => hmac(sha256, k, secp.etc.concatBytes(...m));
  const { makeConfidentialPoolUx } = await import('../dapp/confidential-pool-ux.js');
  const { setActiveNetwork } = await import('../dapp/confidential-deployments.js');
  setActiveNetwork('mainnet');
  const ux = makeConfidentialPoolUx({ secp, keccak256: keccak_256, sha256, fetchImpl: (u, o) => globalThis.fetch(u, o), network: 'mainnet' });
  const key = Uint8Array.from(keyHex.match(/../g).map((x) => parseInt(x, 16)));
  const address = ux.account(key).address;
  console.log(`key's address ${address}; deposit ${tx}; ${args.includes('--send') ? 'will ask the relay to settle it' : 'checking only'}`);
  const topic = wrapTopic(keccak_256);
  const out = await run({
    ux, key, tx, topic, index: flag('--index'), max: flag('--max') ? Number(flag('--max')) : 200, send: args.includes('--send'), say: console.log,
    settle: ({ sent }) => settleDeposit({ ux, key, address, sent, forceSelf: args.includes('--self'), say: console.log }),
  }).catch((e) => die(String((e && e.message) || e).slice(0, 400)));
  const show = (wei) => `${(Number(wei / 10n ** 10n) / 1e8).toLocaleString('en-US', { maximumFractionDigits: 8 })} ${out.ticker}`;
  if (out.did === 'settled-already') { console.log(`nothing to do: ${show(out.amountWei)} is already in the pool as private notes of this key`); process.exit(0); }
  if (out.did === 'checked') { console.log(`checked only: ${show(out.amountWei)} is a pending deposit of this key (wrap ${out.index}); add --send to ask the relay to settle it`); process.exit(0); }
  console.log('settle:', out.result && (out.result.status || ''), out.result && (out.result.txHash || out.result.jobId || ''));
  const bal = await ux.balance(key);
  const tacNotes = Object.entries(bal.byAsset || {}).find(([k]) => k.toLowerCase().includes(String(ux.assetByTicker[out.ticker].assetId).toLowerCase().replace(/^0x/, '').slice(-60)));
  console.log(`private ${out.ticker} in the pool for this key:`, tacNotes ? `${tacNotes[1].notes.length} note(s), ${show(tacNotes[1].notes.reduce((s, n) => s + BigInt(n.value), 0n) * 10n ** 10n)}` : 'none found yet (give it a minute and check again)');
  process.exit(0);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((e) => { console.error(String((e && e.message) || e).slice(0, 400)); process.exit(1); });
