// The relay settling private exits, end to end on a mainnet FORK, against the LIVE LpExitBoxes, LpZap, wrappers and TidePool: the page's own planning, hand-over and
// recovery (dapp/spx/tide-lp.js, tide.js) and the relay's own code (server/tide-move.mjs `makeTideMove`, so server/tide-exit.mjs), over HTTP.
//   node tests/tide-exit-relay-fork.mjs        (anvil; FORK_URL, FORK_PORT; Node 22)
// What is not real: the exit's block. A pool block cannot be proved on a fork, so the credit it would leave is written into the pool's storage (`owed` and
// `totalOwed`, found with eth_createAccessList). The wallet's trim and salt are stand-ins, and the relay's key is a throwaway, so the page library is loaded
// with that address in place of the live relay's. Throwaway keys only; nothing touches mainnet. Kills only the anvil it started.
import { spawn } from 'node:child_process';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { randomBytes } from 'node:crypto';

const PORT = Number(process.env.FORK_PORT || 18964);
const FORK_URL = process.env.FORK_URL || 'https://node.tacit.finance/eth';
const LOCAL = `http://127.0.0.1:${PORT}`;
const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); }, key: () => null, length: 0 };

let fail = 0;
const check = (what, ok, extra = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} - ${what}${extra ? ` (${extra})` : ''}`); if (!ok) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let id = 1;
const rpc = async (method, params = []) => {
  const j = await (await fetch(LOCAL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: id++, method, params }) })).json();
  if (j.error) throw Object.assign(new Error(j.error.message), { code: j.error.code, data: j.error.data });
  return j.result;
};
const hexn = (n) => '0x' + BigInt(n).toString(16);
const word = (x) => BigInt(x).toString(16).padStart(64, '0');
const addrWord = (a) => a.slice(2).toLowerCase().padStart(64, '0');
const call = (to, data) => rpc('eth_call', [{ to, data }, 'latest']);
const receipt = async (hash) => { for (let i = 0; i < 100; i++) { const r = await rpc('eth_getTransactionReceipt', [hash]); if (r) return r; await sleep(100); } return null; };

const anvil = spawn('anvil', ['--fork-url', FORK_URL, '--port', String(PORT), '--silent', '--no-rate-limit'], { stdio: ['ignore', 'ignore', 'inherit'] });
const cleanup = () => { try { anvil.kill('SIGTERM'); } catch { /* gone */ } };
process.on('exit', cleanup);
for (let i = 0; ; i++) { try { await rpc('eth_blockNumber'); break; } catch { if (i > 120) { console.error('anvil did not start'); process.exit(1); } await sleep(500); } }

const deps = await import('../dapp/vendor/tacit-deps.min.js');
const { secp, keccak_256 } = deps;
const sel4 = (sig) => '0x' + Buffer.from(keccak_256(new TextEncoder().encode(sig))).toString('hex').slice(0, 8);
const KEY = randomBytes(32).toString('hex');
const relayAddr = '0x' + Buffer.from(keccak_256(secp.getPublicKey(Uint8Array.from(Buffer.from(KEY, 'hex')), false).slice(1))).toString('hex').slice(24);
await rpc('anvil_setBalance', [relayAddr, hexn(10n ** 18n)]);
const fresh = () => '0x' + randomBytes(20).toString('hex');
const ME = fresh(); await rpc('anvil_setBalance', [ME, hexn(10n ** 21n)]);

// the relay, as the API serves it, over HTTP
let skew = 0; const rows = new Map();
const { makeTideMove } = await import('../server/tide-move.mjs');
const { memExitStore } = await import('../server/tide-exit.mjs');
const env = { TIDE_MOVE_RELAY_KEY: KEY, TIDE_MOVE_BOXES: '0xb71780e9333b7777b4eba3b0f1ae5af29e58057c', TIDE_MOVE_FREE_PER_DAY: '0', TIDE_MOVE_RECLAIM_MS: '0' };
// the relay reads and sends on the fork; only the priority fee is mainnet's (a fork node answers 1 gwei, a hundred times what mainnet asks now)
const PRIO = '0xb';
const relayRpc = async (method, params) => {
  if (method === 'eth_maxPriorityFeePerGas') return PRIO;
  try { return await rpc(method, params); } catch (e) { throw Object.assign(e, { revert: e.code === 3 || /revert/i.test(e.message) }); }
};
const relayOn = () => makeTideMove({ env, rpc: relayRpc, now: () => Date.now() + skew, pollMs: 200, exitStore: memExitStore(rows), exitPassMs: 0, log: (m) => console.log(`     relay: ${m}`) });
let tide = relayOn();
const server = http.createServer((req, res) => { tide(req, res); });
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${server.address().port}`;

// the page's own code, with the throwaway relay in place of the live one
globalThis.__tacitTide = { deployment: { relayAddress: relayAddr }, relayFetch: (url, init) => fetch(url.replace('https://api.tacit.finance', base), init) };
const T = await import('../dapp/spx/tide.js');
const lpSrc = readFileSync(new URL('../dapp/spx/tide-lp.js', import.meta.url), 'utf8');
const relayLine = /export const EXIT_RELAYS = Object\.freeze\(\['0x[0-9a-f]{40}'\]\);/;
if (!relayLine.test(lpSrc)) { console.error('the relay constant is not where this test swaps it'); process.exit(1); }
const L = await import('data:text/javascript;base64,' + Buffer.from(lpSrc.replace(relayLine, `export const EXIT_RELAYS = Object.freeze(['${relayAddr}']);`)).toString('base64'));
const dep = T.TIDE, slots = L.slotsOf(dep), sel = L.selectorsWith(keccak_256), c = { rpc, read: call };

// a box's credit, as a landed block leaves it
const keysOf = async (to, data) => (await rpc('eth_createAccessList', [{ from: ME, to, data }, 'latest'])).accessList.find((a) => a.address.toLowerCase() === to)?.storageKeys || [];
const read = async (to, data) => BigInt(await call(to, data));
const credit = async (slotId, box, amount) => {
  const owedData = `${sel4('owed(bytes32,address)')}${word(slotId)}${addrWord(box)}`, totalData = `${sel4('totalOwed(bytes32)')}${word(slotId)}`;
  const [k1] = await keysOf(dep.chain, owedData), [k2] = await keysOf(dep.chain, totalData);
  const total = await read(dep.chain, totalData);
  await rpc('anvil_setStorageAt', [dep.chain, k1, '0x' + word(amount)]);
  await rpc('anvil_setStorageAt', [dep.chain, k2, '0x' + word(total + amount)]);
  if ((await read(dep.chain, owedData)) !== amount) throw new Error('the credit did not write');
};
const bal = (token, who) => read(token, `${sel4('balanceOf(address)')}${addrWord(who)}`);
const holds = async (slot, box) => (await bal(slot.wrapper, box)) + (await read(dep.chain, `${sel4('owed(bytes32,address)')}${word(slot.id)}${addrWord(box)}`));
const trim = (u, mod, r) => { const paid = u - ((((u - r) % mod) + mod) % mod); return paid > 0n ? { shares: paid, paid, heldShares: u - paid, heldUnits: u - paid } : null; };
const SEED = randomBytes(8).toString('hex');
const saltOf = (k) => '0x' + Buffer.from(keccak_256(new TextEncoder().encode(`${SEED}:${k}`))).toString('hex');
let nextK = 0;
// the page's planning, with the relay's own quote
const plan = async (slotId, kind, units, recipient, over = {}) => {
  const q = await T.exitQuote(slotId);
  return L.planLeave({ c, dep, slot: slots[slotId], units, kind, recipient, settler: ME, relay: { address: q.relay, need: q.tip }, trim, saltOf, k: nextK++, keccak: keccak_256, sel, ...over });
};
const handOver = (p, slotId) => T.exitSubmit(slotId, L.exitRecord(slots[slotId], p).terms);
// one pass of the relay, its send mined and its watch run, and a pass that reads the result
// passes until nothing is mid-send: the first run of a slot on a fork fetches its state over the network, so its block can take seconds
const turn = async () => { await tide.exits.pass(); for (let i = 0; i < 60; i++) { await sleep(900); await tide.exits.pass(); if (![...tide.exits.jobs.values()].some((j) => j.state === 'sending')) return; } };
const paidToken = async (slot, kind, who) => (kind === 'eth' ? BigInt(await rpc('eth_getBalance', [who, 'latest'])) : bal(kind === 'lp' ? slot.lp : slot.token, who));

// 1. every slot and kind: planned by the page, handed over, landed, settled by the relay alone
const gasUsed = [];
// the PEPE slot holds only dust today: too small a share of it to pay a relay, which the plan says
{
  const p = await plan(2, 'token', 50_000_000n, fresh());
  check('an exit too small to pay the relay is not named to it, and the plan says so', !p.relayed && p.small && p.tip === 0n && p.terms.settler === ME, `${p.amount}`);
  // so that the relayed path is exercised for its contracts too, the pool is given LP to pay it with
  const [k] = await keysOf(slots[2].wrapper, `${sel4('balanceOf(address)')}${addrWord(dep.chain)}`);
  await rpc('anvil_setStorageAt', [slots[2].wrapper, k, '0x' + word(10n ** 22n)]);
}
for (const [slotId, kind, units] of [[1, 'token', 1_500_000n], [1, 'eth', 700_000n], [1, 'lp', 500_000n], [4, 'token', 500_000n], [2, 'token', 500_000_000_000n]]) {
  const slot = slots[slotId], who = fresh(), label = `slot ${slotId} ${kind}`;
  try {
    const p = await plan(slotId, kind, units, who);
    check(`${label}: the page names the relay, with a tip that is a share of the exit`, p.relayed && p.terms.settler === relayAddr && p.tip === p.terms.tip && p.tip > 0n, `tip ${p.tip} of ${p.amount}`);
    const first = await handOver(p, slotId);
    check(`${label}: the relay holds it before its block`, first.state === 'waiting' && first.box === p.box, first.why);
    await turn();
    check(`${label}: nothing is sent while the box is empty`, (await T.exitStatus(p.box)).state === 'waiting' && (await bal(slot.wrapper, relayAddr)) >= 0n);
    await credit(slotId, p.box, p.amount);
    const tipBefore = await bal(slot.wrapper, relayAddr), meBefore = await rpc('eth_getTransactionCount', [ME, 'latest']);
    await turn();
    const s = await T.exitStatus(p.box);
    const r = s.txHash ? await receipt(s.txHash) : null;
    check(`${label}: the relay settled it`, s.state === 'settled' && r?.status === '0x1' && r.from.toLowerCase() === relayAddr, `${s.state} ${s.why || ''}`);
    if (r) gasUsed.push([label, BigInt(r.gasUsed)]);
    const got = await paidToken(slot, kind, who);
    check(`${label}: the payee got at least the minimum`, got >= p.terms.minOut, `${got} >= ${p.terms.minOut}`);
    check(`${label}: the relay got exactly the tip, the box is empty, and the account that planned it sent nothing`,
      (await bal(slot.wrapper, relayAddr)) - tipBefore === p.tip && (await holds(slot, p.box)) === 0n && (await rpc('eth_getTransactionCount', [ME, 'latest'])) === meBefore);
  } catch (e) { check(label, false, String(e?.stack || e).slice(0, 400)); }
}
console.log('     gas used:', gasUsed.map(([k, g]) => `${k} ${g}`).join(', '));

// 2. the recovery finds a relayed exit again from the key and the chain alone, with the same terms
{
  const who = fresh(), slot = slots[1];
  const p = await plan(1, 'token', 600_000n, who);
  await credit(1, p.box, p.amount);
  const body = word(1) + word(p.paid) + addrWord(p.box);
  const tails = [0, 1, 2, 3, 4].map(() => word(0)).concat([word(BigInt(body.length / 2)) + body], [6, 7, 8].map(() => word(0)));
  let at = 9 * 32; const heads = tails.map((t) => { const h = word(at); at += t.length / 2; return h; });
  const log = { topics: [L.PUBLISHED_TOPIC, '0x' + word(77)], blockNumber: hexn(p.ref + 20n), data: '0x' + word(0x40) + word(0x60) + word(0) + heads.join('') + tails.join('') };
  const found = await L.recoverExits({ c, dep, slots: { 1: slot }, saltOf, accounts: [who], heights: [77], getLogs: async () => [log], keccak: keccak_256, sel, gap: nextK + 2 });
  check('recovery finds the relayed exit with the same box and terms', found.found.length === 1 && found.found[0].box === p.box && JSON.stringify(found.found[0].terms) === JSON.stringify(L.exitRecord(slot, p).terms), JSON.stringify(found).slice(0, 200));
  await handOver(p, 1); await turn();
  check('and the relay settles it from those terms', (await T.exitStatus(p.box)).state === 'settled' && (await holds(slot, p.box)) === 0n);
}

// 3. gas too dear: the relay waits, and settles when it is cheap again
{
  const who = fresh(), slot = slots[1];
  const p = await plan(1, 'token', 400_000n, who);
  await handOver(p, 1); await credit(1, p.box, p.amount);
  const base0 = BigInt((await rpc('eth_getBlockByNumber', ['latest', false])).baseFeePerGas);
  await rpc('anvil_setNextBlockBaseFeePerGas', [hexn(2_000_000_000_000n)]); await rpc('anvil_mine', ['0x1']);
  await turn();
  const s = await T.exitStatus(p.box);
  check('with gas far above the tip, it waits', s.state === 'waiting' && /cheaper gas/.test(s.why || '') && (await holds(slot, p.box)) > 0n, s.why);
  await rpc('anvil_setNextBlockBaseFeePerGas', [hexn(base0)]); await rpc('anvil_mine', ['0x1']);
  await turn();
  check('and settles once gas is back', (await T.exitStatus(p.box)).state === 'settled');
}

// 4. a restart: a new relay with the same store still holds the exit and settles it
{
  const who = fresh(), slot = slots[1];
  const p = await plan(1, 'token', 300_000n, who);
  await handOver(p, 1);
  tide.exits.stop(); tide = relayOn();
  await credit(1, p.box, p.amount); await turn();
  check('a restarted relay settles what it held', (await T.exitStatus(p.box)).state === 'settled' && (await holds(slot, p.box)) === 0n);
}

// 5. the price past the limit: it waits; after the deadline the contract pays it as LP and the relay sends that
{
  const who = fresh(), slot = slots[1];
  const p = await plan(1, 'token', 500_000n, who);
  await handOver(p, 1);
  // a large buy of the token: the ETH side of the exit now buys fewer of it than the exit's minimum needs
  const ROUTER = '0x7a250d5630b4cf539739df2c5dacb4c659f2488d', WETH = dep.weth;
  const buy = `0x7ff36ab5${word(0)}${word(128)}${addrWord(ME)}${word(4_000_000_000)}${word(2)}${addrWord(WETH)}${addrWord(slot.token)}`;
  await rpc('anvil_impersonateAccount', [ME]);
  const bought = await receipt(await rpc('eth_sendTransaction', [{ from: ME, to: ROUTER, data: buy, value: hexn(500n * 10n ** 18n), gas: hexn(400_000) }]));
  await credit(1, p.box, p.amount); await turn();
  const s = await T.exitStatus(p.box);
  check('a price past the limit is waited out, and said', bought?.status === '0x1' && s.state === 'waiting' && /price is past its limit/.test(s.why || ''), s.why);
  await rpc('evm_increaseTime', [3 * 3600]); await rpc('anvil_mine', ['0x1']); skew = 3 * 3600e3;
  const lpBefore = await bal(slot.lp, who);
  await turn();
  const after = await T.exitStatus(p.box);
  check('after the deadline the relay settles it, and the payee has it as LP', after.state === 'settled' && (await bal(slot.lp, who)) > lpBefore && (await holds(slot, p.box)) === 0n, `${after.state} ${after.why || ''}`);
  skew = 0;
}

// 6. what the relay will not take
{
  const q = await T.exitQuote(1);
  const p = await L.planLeave({ c, dep, slot: slots[1], units: 300_000n, kind: 'token', recipient: fresh(), settler: ME, trim, saltOf, k: nextK++, keccak: keccak_256, sel });
  const no = await T.exitSubmit(1, L.exitRecord(slots[1], p).terms).then(() => '', (e) => e.message);
  check('an exit naming another settler is refused', /does not name this relay/.test(no), no);
  const cheap = await L.planLeave({ c, dep, slot: slots[1], units: 300_000n, kind: 'token', recipient: fresh(), settler: ME, relay: { address: q.relay, need: 1n }, trim, saltOf, k: nextK++, keccak: keccak_256, sel });
  const poor = await T.exitSubmit(1, L.exitRecord(slots[1], cheap).terms).then(() => '', (e) => e.message);
  check('a tip that could never pay the gas is refused', /tip does not cover/.test(poor), poor);
}

server.close(); tide.exits.stop();
cleanup();
console.log(fail ? `${fail} FAILED` : 'all passed');
process.exit(fail ? 1 : 0);
