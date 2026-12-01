// The chain-TAC vote is built in the browser (dapp/tacit-chain-wallet.js) and checked by the API (worker/src/gov-chain.js). What the proof's
// owners sign, and how many shares a tier takes, must be the same bytes and the same numbers on both sides: a difference is a vote the API
// can never accept. The fixture's proofs were made from the worker's copy; the dapp's body for the same inputs must hash to the proof's own public.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

import { voteBodyBytes, needShares, VOTE_BODY_DOMAIN } from '../dapp/tacit-chain-wallet.js';
import { bodyHash } from '../dapp/btc-pool-zk.js';
import { govChainBodyBytes, govChainNeedShares, GOV_CHAIN_BODY_DOMAIN } from '../worker/src/gov-chain.js';

const fx = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/gov-chain-vote-2026-11-30.json', import.meta.url)), 'utf8'));
const hex = (b) => Buffer.from(b).toString('hex');
const rnd = (n) => new Uint8Array(randomBytes(n));

test('the vote body is the same bytes in the page and the API', () => {
  assert.equal(hex(VOTE_BODY_DOMAIN), hex(GOV_CHAIN_BODY_DOMAIN));
  const cases = [
    { chain: '0x' + '11'.repeat(32), id: '22'.repeat(32), choice: 1, issued: 1795973661, exitShares: 9876543210n },
    { chain: '0x' + '00'.repeat(32), id: 'ff'.repeat(32), choice: 0, issued: 1, exitShares: 1n },
    { chain: '0x' + 'ab'.repeat(32), id: '01'.repeat(32), choice: 255, issued: 2 ** 40, exitShares: (1n << 64n) - 1n },
    ...Array.from({ length: 50 }, () => ({ chain: '0x' + hex(rnd(32)), id: hex(rnd(32)), choice: rnd(1)[0], issued: 1 + (rnd(4).reduce((a, b) => a * 256 + b, 0)), exitShares: BigInt('0x' + hex(rnd(8))) || 1n })),
  ];
  for (const c of cases) assert.equal(hex(voteBodyBytes(c)), hex(govChainBodyBytes(c)), `choice ${c.choice} issued ${c.issued} shares ${c.exitShares}`);
  // bytes in, bytes out: the page may hand the chain as bytes
  const c = cases[0];
  assert.equal(hex(voteBodyBytes({ ...c, chain: Uint8Array.from(Buffer.from(c.chain.slice(2), 'hex')) })), hex(govChainBodyBytes(c)));
});

test('the page refuses what the API would: a short chain or id, a choice or a time out of range, no shares', () => {
  const ok = { chain: '0x' + '11'.repeat(32), id: '22'.repeat(32), choice: 1, issued: 1795973661, exitShares: 5n };
  assert.doesNotThrow(() => voteBodyBytes(ok));
  for (const bad of [{ chain: '0x11' }, { id: '22' }, { choice: 256 }, { choice: -1 }, { choice: 1.5 }, { issued: 0 }, { exitShares: 0n }, { exitShares: 1n << 64n }]) {
    assert.throws(() => voteBodyBytes({ ...ok, ...bad }), undefined, Object.keys(bad)[0]);
  }
});

test('the fixture proofs carry the body hash the page\'s own body gives for the same vote', () => {
  for (const [k, pr] of Object.entries(fx.proofs)) {
    const body = voteBodyBytes({ chain: fx.chain, id: fx.id, choice: fx.choice, issued: fx.issued, exitShares: BigInt(pr.exit.v) });
    assert.equal(bodyHash(body).toString(), pr.publics[1], `proof ${k}`);
  }
});

test('shares for a tier: the page and the API count the same at any rate', () => {
  const rates = [[0n, 0n], [1n, 1n], [52458411551843n, 51572950353496n], [10n ** 12n, 10n ** 11n], [10n ** 11n, 7n * 10n ** 11n], [123456789012345n, 98765432109876n]];
  for (let i = 0; i < 40; i++) rates.push([BigInt('0x' + hex(rnd(6))), BigInt('0x' + hex(rnd(6)))]);
  const tiers = [1n, 10n, 100n, 1000n, 10000n, 100000n].map((t) => t * 100_000_000n);
  for (const [pool, shares] of rates) {
    for (const t of tiers) assert.equal(needShares(t, { pool, shares }), govChainNeedShares(t, pool, shares), `${pool}/${shares} tier ${t}`);
  }
});
