// The relay's exit desk (server/tide-exit.mjs) over a stand-in for the relay and the chain: what it takes, what it sends and when, that a restart forgets nothing,
// that its box is the page's own, and that its slots are the page's. The same against the live contracts: tests/tide-exit-relay-fork.mjs.
//   node tests/tide-exit.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import * as L from '../dapp/spx/tide-lp.js';
import { keccak_256 } from '../dapp/vendor/tacit-deps.min.js';
import { EXIT_SLOTS, TIDE_CHAIN, SEL, makeTideExits, memExitStore, parseTerms, encodeTerms } from '../server/tide-exit.mjs';
import { Refusal } from '../server/starfish-move.mjs';

let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
const word = (x) => BigInt(x).toString(16).padStart(64, '0');
const RELAY = L.EXIT_RELAYS[0], PAYEE = '0x' + '77'.repeat(20), OTHER = '0x' + '6b'.repeat(20), CODE_HASH = '11'.repeat(32);
const salt = (k) => '0x' + (BigInt(k) + 1n).toString(16).padStart(64, '0');

// the relay and the chain: what boxes hold, gas, a price, the relay's own sends
function world() {
  const w = {
    t: 1_800_000_000_000, held: new Map(), owed: new Map(), base: 10n ** 8n, prio: 10n ** 7n, weiPer: 10n ** 18n, bal: 10n ** 17n, est: 460_000n,
    reverts: null, quoteOut: 10n ** 18n, sends: [], jobs: new Map(), busy: false,
  };
  w.own = {
    call: async (to, data) => {
      const s = data.slice(2, 10), box = '0x' + data.slice(-40);
      if (s === SEL.boxCodeHash) return '0x' + CODE_HASH;
      if (s === SEL.balanceOf) return '0x' + word(w.held.get(box) || 0n);
      if (s === SEL.owed && to === TIDE_CHAIN) return '0x' + word(w.owed.get(box) || 0n);
      if (s === SEL.quoteOut) return '0x' + word(w.quoteOut);
      throw new Error('unexpected read ' + s);
    },
    rpc: async (m, p) => {
      if (m === 'eth_getBalance') return '0x' + w.bal.toString(16);
      if (m === 'eth_estimateGas') { if (w.reverts) throw Object.assign(new Error('execution reverted'), { revert: true }); assert.equal(p[0].from, RELAY); return '0x' + w.est.toString(16); }
      throw new Error('unexpected ' + m);
    },
    gas: async () => ({ base: w.base, prio: w.prio, least: w.base + w.prio, most: 2n * w.base + w.prio }),
    ready: () => true,
    send: async (o) => {
      if (w.busy) throw new Refusal(409, 'the relay has sends in flight');
      const id = 'id' + w.sends.length, job = { id, state: 'sent', txHash: '0x' + (w.sends.length + 1).toString(16).padStart(64, '0') };
      w.sends.push(o); w.jobs.set(id, job); return job;
    },
    job: (id) => w.jobs.get(id),
  };
  w.rows = new Map();
  w.desk = () => makeTideExits({ own: w.own, relay: RELAY, weiPerOf: async () => w.weiPer, store: memExitStore(w.rows), now: () => w.t, passMs: 0, log: () => {} });
  return w;
}
// an exit's terms as a record of the page keeps them
const terms = (w, over = {}) => {
  const t = L.makeTerms({ kind: 'token', recipient: PAYEE, minOut: 1000n, deadline: BigInt(Math.floor(w.t / 1000)) + 7200n, salt: salt(over.k ?? 0), tip: 2n * 10n ** 14n, settler: RELAY });
  const m = { ...t, ...over }; delete m.k;
  return { kind: m.kind, recipient: m.recipient, minOut: String(m.minOut), deadline: String(m.deadline), salt: m.salt, tip: String(m.tip), settler: m.settler };
};
const AMOUNT = 10n ** 16n;

await check('its slots are the page\'s: the same exit boxes, wrappers and zaps, and every slot with an exit box', async () => {
  const src = readFileSync(new URL('../dapp/spx/tide.js', import.meta.url), 'utf8');
  const found = {};
  for (const m of src.matchAll(/^\s{4}(\d): \{ key: '[^']+'[\s\S]*?\},?\s*(?:\/\/[^\n]*)?$/gm)) {
    const b = m[0], pick = (k) => b.match(new RegExp(`\\b${k}: '(0x[0-9a-f]{40})'`))?.[1];
    if (pick('exitBoxes')) found[m[1]] = { exitBoxes: pick('exitBoxes'), wrapper: pick('wrapper'), zap: pick('zap') };
  }
  assert.deepEqual(found, JSON.parse(JSON.stringify(EXIT_SLOTS)));
  assert.ok(src.includes(`chain: '${TIDE_CHAIN}'`));
});

await check('the box it watches is the one the page names, from the same terms', async () => {
  const w = world(), d = w.desk(), t = terms(w);
  const job = await d.submit({ slot: 1, terms: t }, 'a');
  const page = L.boxOfLocal({ ...parseTerms(t), kind: 2 }, { exitBoxes: EXIT_SLOTS[1].exitBoxes, codeHash: '0x' + CODE_HASH, keccak: keccak_256 });
  assert.equal(job.box, page); assert.equal(encodeTerms(parseTerms(t)), L.encodeTerms({ ...parseTerms(t), kind: 2 }));
  assert.equal(job.state, 'waiting'); assert.equal(w.rows.size, 1, 'kept');
});

await check('it takes only exits that name it and pay it, of a pool it serves, with a deadline it can keep', async () => {
  const w = world(), d = w.desk(), now = BigInt(Math.floor(w.t / 1000));
  const no = (body, say) => assert.rejects(d.submit(body, 'a'), (e) => e instanceof Refusal && say.test(e.message));
  await no({ slot: 3, terms: terms(w) }, /does not settle exits of that pool/);
  await no({ slot: 1, terms: terms(w, { settler: OTHER }) }, /does not name this relay/);
  await no({ slot: 1, terms: terms(w, { tip: 0n }) }, /no tip/);
  await no({ slot: 1, terms: terms(w, { deadline: now + 7n * 3600n }) }, /deadline/);
  await no({ slot: 1, terms: terms(w, { deadline: now - 8n * 86400n }) }, /deadline/);
  await no({ slot: 1, terms: terms(w, { tip: 10n ** 12n }) }, /tip does not cover/);
  for (const bad of [null, {}, { ...terms(w), recipient: '0x' + '0'.repeat(40) }, { ...terms(w), kind: 3 }, { ...terms(w), salt: '0x1' }, { ...terms(w), minOut: '-1' }, { ...terms(w), deadline: '1'.repeat(30) }]) await no({ slot: 1, terms: bad }, /not the terms/);
  assert.equal(w.rows.size, 0); assert.equal(w.sends.length, 0);
});

await check('handed over again it is the same job; sent only once its box holds the exit and the tip is worth the gas; then settled', async () => {
  const w = world(), d = w.desk(), t = terms(w);
  const job = await d.submit({ slot: 1, terms: t }, 'a'); assert.equal((await d.submit({ slot: 1, terms: t }, 'a')).box, job.box); assert.equal(w.rows.size, 1);
  await d.pass(); assert.equal(w.sends.length, 0); assert.equal(job.why, 'waiting for its block');
  w.owed.set(job.box, AMOUNT); w.base = 10n ** 12n; await d.pass(); assert.equal(w.sends.length, 0); assert.equal(job.why, 'waiting for cheaper gas');
  w.base = 10n ** 8n; await d.pass();
  assert.equal(w.sends.length, 1); assert.equal(w.sends[0].to, EXIT_SLOTS[1].exitBoxes); assert.equal(w.sends[0].data, `0x${SEL.settle}${encodeTerms(parseTerms(t))}`);
  assert.equal(job.state, 'sending'); await d.pass(); assert.equal(w.sends.length, 1, 'one in flight is not sent again');
  w.jobs.get(job.sendId).state = 'mined'; w.owed.delete(job.box); await d.pass();
  assert.equal(job.state, 'settled'); assert.equal(job.txHash, w.jobs.get(job.sendId).txHash);
});

await check('near its deadline it is sent when the tip covers half the gas; a send that did not land is tried again, a few times at most', async () => {
  const w = world(), d = w.desk();
  // cost = 460k x (base + prio); this tip is worth about 0.6 of it
  w.base = 10n ** 9n; const cost = w.est * (w.base + w.prio), tip = cost * 6n / 10n;
  const job = await d.submit({ slot: 1, terms: terms(w, { tip }) }, 'a'); w.held.set(job.box, AMOUNT);
  await d.pass(); assert.equal(w.sends.length, 0); assert.equal(job.why, 'waiting for cheaper gas');
  w.t += (7200 - 600) * 1000; await d.pass(); assert.equal(w.sends.length, 1);
  for (let i = 1; i < 7; i++) { w.jobs.get(job.sendId).state = 'dropped'; await d.pass(); }
  assert.equal(w.sends.length, 5); assert.match(job.why, /could not settle/);
});

await check('a settle that would not run is not sent, and a price past the limit is said; a busy relay waits; after the deadline it is sent', async () => {
  const w = world(), d = w.desk();
  const job = await d.submit({ slot: 1, terms: terms(w, { minOut: 2n * 10n ** 18n }) }, 'a'); w.held.set(job.box, AMOUNT);
  w.reverts = true; await d.pass(); assert.equal(w.sends.length, 0); assert.match(job.why, /price is past its limit/);
  w.quoteOut = 3n * 10n ** 18n; await d.pass(); assert.equal(job.why, 'Ethereum would not run it just now');
  w.reverts = false; w.busy = true; await d.pass(); assert.equal(job.state, 'waiting'); assert.equal(w.sends.length, 0);
  w.busy = false; w.t += 8000 * 1000; await d.pass(); assert.equal(w.sends.length, 1);
});

await check('an exit the recipient settled is called settled; the same terms paid again are looked at again', async () => {
  const w = world(), d = w.desk(), t = terms(w);
  const job = await d.submit({ slot: 1, terms: t }, 'a'); w.held.set(job.box, AMOUNT); w.busy = true; await d.pass();
  w.held.delete(job.box); await d.pass(); assert.equal(job.state, 'settled'); assert.equal(job.txHash, undefined);
  assert.equal((await d.submit({ slot: 1, terms: t }, 'a')).state, 'settled');
  w.held.set(job.box, AMOUNT); assert.equal((await d.submit({ slot: 1, terms: t }, 'a')).state, 'waiting');
  w.held.delete(job.box); await d.pass(); assert.equal(job.state, 'settled', 'emptied again before the relay sent anything: not left waiting for a block');
});

await check('a restart forgets nothing, and what is long past its deadline is let go', async () => {
  const w = world(), d = w.desk();
  const job = await d.submit({ slot: 1, terms: terms(w) }, 'a');
  const d2 = w.desk(); w.held.set(job.box, AMOUNT); await d2.pass(); assert.equal(w.sends.length, 1);
  w.t += 9 * 86400 * 1000; await d2.pass(); assert.equal(w.rows.size, 0); assert.equal(d2.jobs.size, 0);
});

await check('a full desk lets go the oldest exit that never landed, not one that holds money', async () => {
  const w = world(), d = w.desk();
  const first = await d.submit({ slot: 1, terms: terms(w, { k: 0 }) }, 'c0'); w.held.set(first.box, AMOUNT); w.busy = true; await d.pass();
  let second = null;
  for (let k = 1; k < 500; k++) { w.t += 61_000; const j = await d.submit({ slot: 1, terms: terms(w, { k, deadline: BigInt(Math.floor(w.t / 1000)) + 7200n }) }, `c${k}`); second ||= j; }
  assert.equal(d.jobs.size, 500);
  w.t += 61_000; await d.submit({ slot: 1, terms: terms(w, { k: 900, deadline: BigInt(Math.floor(w.t / 1000)) + 7200n }) }, 'z');
  assert.equal(d.jobs.size, 500); assert.ok(d.jobs.has(first.box), 'the funded one stays'); assert.ok(!d.jobs.has(second.box), 'the oldest unlanded one went');
});

await check('over HTTP: the quote, a submission, a status, and nothing else', async () => {
  const w = world(), d = w.desk();
  const ask = async (method, url, body) => {
    const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]), { method, url, headers: {}, socket: { remoteAddress: '1.2.3.4' } });
    let code = 0, out = '';
    await d.handle(req, { writeHead: (c) => { code = c; }, end: (x) => { out = x || ''; } });
    return [code, out ? JSON.parse(out) : null];
  };
  assert.ok(d.owns({ url: '/tide-move/exit-quote-1' }) && d.owns({ url: '/tide-move/exit' }) && d.owns({ url: `/tide-move/exit/0x${'1'.repeat(40)}` }) && !d.owns({ url: '/tide-move/quote' }) && !d.owns({ url: '/tide-move/complete' }));
  const [qc, q] = await ask('GET', '/tide-move/exit-quote-1'); assert.equal(qc, 200); assert.equal(q.relay, RELAY); assert.ok(q.ready);
  assert.equal(BigInt(q.tip), ((600_000n * (w.base * 3n / 2n + w.prio)) + 10n ** 10n - 1n) / 10n ** 10n * 10n ** 10n);
  w.bal = 0n; w.t += 20_000; assert.equal((await ask('GET', '/tide-move/exit-quote-1'))[1].ready, false, 'a relay with no ETH says so');
  const [sc, s] = await ask('POST', '/tide-move/exit', { slot: 1, terms: terms(w) }); assert.equal(sc, 200); assert.equal(s.state, 'waiting');
  const [gc, g] = await ask('GET', `/tide-move/exit/${s.box}`); assert.equal(gc, 200); assert.equal(g.box, s.box);
  assert.equal((await ask('GET', `/tide-move/exit/0x${'2'.repeat(40)}`))[0], 404);
  assert.equal((await ask('POST', '/tide-move/exit', 'x'))[0], 400);
  assert.equal((await ask('POST', '/tide-move/exit', 'x'.repeat(5000)))[0], 413);
  assert.equal((await ask('GET', '/tide-move/exit-quote-3'))[0], 404);
  assert.equal((await ask('DELETE', '/tide-move/exit'))[0], 404);
  assert.equal((await ask('OPTIONS', '/tide-move/exit'))[0], 204);
});

console.log(`${n} checks passed`);
