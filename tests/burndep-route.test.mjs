#!/usr/bin/env node
// dapp/burndep-ux.js and dapp/crossout-ux.js on a page that reaches the private route (their `chainRead` dependency): the reads that name the key's own transaction or output go through the route and
// not to the service's /chain or an explorer in the open; a 404 from the route is an answer ("not there") and any other failure (the road, a rate limit) is an error to ask again, never "absent".
// Nothing here reaches the network.
//
// Run: node tests/burndep-route.test.mjs
import assert from 'node:assert';
import { createHash } from 'node:crypto';
import { keccak_256 } from '../node_modules/@noble/hashes/sha3.js';
import { hmac } from '../node_modules/@noble/hashes/hmac.js';
import { sha256 as nobleSha256 } from '../node_modules/@noble/hashes/sha2.js';
import * as secp from '../node_modules/@noble/secp256k1/index.js';
import { makeConfidentialPool } from '../dapp/confidential-pool.js';
import { makeBurnDepositUx } from '../dapp/burndep-ux.js';

let n = 0, failures = 0;
const ok = (c, m) => { if (c) { console.log('  ok -', m); n++; } else { console.error('  FAIL -', m); failures++; } };
const sha256 = (b) => new Uint8Array(createHash('sha256').update(Buffer.from(b)).digest());
const hmacFn = (h, k, ...m) => hmac(nobleSha256, k, Buffer.concat(m.map((x) => Buffer.from(x))));
const pool = makeConfidentialPool({ secp, keccak256: keccak_256, sha256 });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const TXID = '5e'.repeat(32);
const DOWN = 'Bitcoin history is not available right now. Try again in a minute.';
const noop = () => { throw new Error('not used'); };

function make({ chainRead, network = 'mainnet' }) {
  const opened = [];
  const fetchImpl = async (url) => { opened.push(String(url)); return json({ error: 'unexpected' }, 500); };
  const ux = makeBurnDepositUx({
    network, hrp: 'bc', workerBase: 'https://worker.example', fetchImpl, chainRead, storage: { getItem: () => null, setItem() {}, removeItem() {}, length: 0, key: () => null },
    secp, sha256, keccak256: keccak_256, hmac: hmacFn, pool, bridgeMint: {}, chainBindingHex: () => '7c'.repeat(32), tacAssetId: '0x' + 'a5'.repeat(32),
    chain: { getUtxos: noop, pickSafeCommitSats: noop, broadcastWithRetry: noop, getFeeRate: noop },
    encodeCXferBppPayload: noop, computeKernelMsg: noop, deriveChangeBlinding: noop, deriveAmountKeystreamSelf: noop, encryptAmount: noop, signSchnorr: noop, modN: noop,
  });
  return { ux, opened };
}

{
  console.log('burndep-ux: a transaction of the key is read through the route');
  const asked = [];
  const { ux, opened } = make({ chainRead: async (p) => { asked.push(p); return json({ txid: TXID, status: { confirmed: false } }); } });
  ok((await ux.isLive(TXID, 0)) === null, 'an unconfirmed transaction is not live (read from the route)');
  ok(asked.length === 1 && asked[0] === `/tx/${TXID}`, `asked the route for /tx/<txid> (${asked})`);
  ok(opened.length === 0, 'the service\'s /chain and the explorers were not asked');
}
{
  console.log('burndep-ux: a road that fails is an error, never "not there"; a 404 is the answer');
  const down = make({ chainRead: async () => { throw new Error(DOWN); } });
  let err = null; try { await down.ux.isLive(TXID, 0); } catch (e) { err = e; }
  ok(err && err.status === 503 && /could not read Bitcoin from this page just now/.test(err.message), `a failed road throws a 503 "try again" (${err && err.message})`);
  ok(down.opened.length === 0, 'nothing was asked in the open');
  const gone = make({ chainRead: async () => json('not found', 404) });
  err = null; try { await gone.ux.isLive(TXID, 0); } catch (e) { err = e; }
  ok(err && err.status === 404, 'a 404 from the route is a 404 (the route gives it only when two explorers agree)');
  ok(gone.opened.length === 0, 'and no explorer was asked for a second opinion in the open');
  const busy = make({ chainRead: async () => json('busy', 429) });
  err = null; try { await busy.ux.isLive(TXID, 0); } catch (e) { err = e; }
  ok(err && err.status === 429, 'a rate limit is an error, not an absence');
}
{
  console.log('burndep-ux: a page the route does not reach (chainRead gives null) asks the service as before');
  const none = make({ chainRead: async () => null });
  let err = null; try { await none.ux.isLive(TXID, 0); } catch (e) { err = e; }
  ok(none.opened.some((u) => u.startsWith(`https://worker.example/chain/tx/${TXID}`)), 'the service\'s /chain/tx was asked');
  ok(!!err, 'and its failure is an error');
}

console.log(`\n${n} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
