#!/usr/bin/env node
// Tacit's community ops runner: one key keeps Bitcoin's state moving onto Ethereum and sends the open board's settles for the fees
// their proofs pay. Every call it makes is permissionless on chain, the same ones Tacit's own services and the community ops page
// (tacit.finance/prove/, its Relay and Bitcoin tabs) make, built by the same modules:
//   headers  BitcoinLightRelay.advanceTip, when the next proof is waiting on the relay (dapp/header-relay-advance.js)
//   attest   a proof Tacit's prover has published and not landed, to attestBitcoinStateProven; first advanceReflectionAncestry()
//            while the proofs are more than 2,016 blocks behind the relay (dapp/community-ops.js)
//   settles  the open board's settles whose fee (tETH, or TAC at 80% of the TAC/tETH pool's price) covers their gas with a margin, read
//            from Tacit's API and from public Nostr relays (dapp/nostr-board.js), so it goes on when the API does not; each pass also copies
//            the API's waiting proofs to the relays (dapp/community-ops.js)
//   all      the three, each on its own cadence (the default)
//   mirror   (opt-in, not in `all`, needs no key) only copy the API's waiting proofs to the Nostr relays, so the board stays public
//   forward  (opt-in, not in `all`, needs no key and no ETH) carry other people's private requests to Tacit's EVM pool keepers: a forwarder for the
//            private route (docs/EVM-POOL.md). It sees the sender's address and the size and time of each sealed envelope, never what is in one;
//            it holds no key, forwards nothing of the sender's and keeps nothing. It needs a public HTTPS address (a VPS, or a machine behind a
//            tunnel you run): PORT=10000 FORWARD_URL=https://your.host node tools/community-runner.mjs forward. Send that URL to Tacit to be listed.
//   relay    (opt-in, not in `all`) run a Pay relay from this machine, one command: worker-relay/scripts/pay-relay.mjs (its key, its funds, a tunnel, its place in the relay registry):
//            node tools/community-runner.mjs relay --tunnel (docs/RUN-A-PAY-RELAY.md)
//   relay-check  (opt-in, not in `all`, needs no key) check a Pay relay you run the way a wallet reaches it: its quote, its private route key, its place in the relay registry,
//            and a sealed quote through Tacit's forwarders: node tools/community-runner.mjs relay-check https://relay.example/1/evm-pool/keeper (docs/RUN-A-PAY-RELAY.md)
//   board    (opt-in, not in `all`, needs no key) race Tacit's own prover for the prover board's public jobs: ops whose program input holds
//            no one's secret (a wrap, a staged deposit's swap or payment). Each is proved with tacit-prover beside it; the first proof the
//            relay checks and takes is the one used, and its maker's address is credited on the board (MINER=0x…, default the key's
//            address). A job whose deadline is nearer than this machine's last proof took is passed over: a press is for a fast machine.
// Each transaction is simulated against the latest block before it is signed, and work someone else has done meanwhile is passed
// over. Signed transactions go to SEND_RPC_URL (Flashbots Protect by default, which does not include one that would revert), one at a
// time, each waited for before the next, for up to 3 minutes. The wait ends early once a settle or attest would revert (someone else's
// got there first). A settle not included is skipped for a minute, and the next send at that unused nonce offers higher fees
// (worker-relay/src/lib/nonce-slot.js).
//
//   RUNNER_KEY=0x… node tools/community-runner.mjs [headers|attest|settles|all]
//   node tools/community-runner.mjs mirror                       keep the board public on Nostr, no key
//   DRY_RUN=1 ONCE=1 node tools/community-runner.mjs            what it would send, then exit; with no key it simulates from a throwaway one
//
// Env:
//   RUNNER_KEY          the account that signs, pays the gas and is paid the board's fees (a key holding only ETH for gas)
//   RPC_URL             reads and simulation (default https://ethereum-rpc.publicnode.com)
//   SEND_RPC_URL        where signed transactions go (default https://rpc.flashbots.net/fast?hint=hash)
//   API_BASE            Tacit's API: published proofs, the board, landings (default https://api.tacit.finance)
//   ESPLORA_URL         Bitcoin headers (default https://blockstream.info/api)
//   DRY_RUN=1           print what would be sent, send nothing          ONCE=1    one pass of each mode, then exit
//   HEADERS_SECS=300  ATTEST_SECS=60  SETTLES_SECS=15                   each mode's cadence
//   HEADERS_MIN_BEHIND=3   headers go out once the relay is this many blocks behind Bitcoin's tip less 2 and the next proof waits on it
//   HEADERS_NEED=<height>  carry the relay to this Bitcoin height (a lock's or deposit's block + 24) whatever the pacing
//   ATTEST_AFTER_SECS=120  how long a published proof is left to Tacit's own prover before this key sends it
//   MARGIN_BPS=2000        a settle is sent when its fee pays its gas with this much to spare (2000 = 20%)
//   NOSTR=1                read and copy the board on Nostr (0: the API's board alone). Needs a WebSocket: Node 22, or Node 20 with
//                          --experimental-websocket          NOSTR_RELAYS=wss://…,wss://…   the relays (default dapp/nostr-board.js's)
//   MAX_GAS_GWEI=5         headers, attests and ancestry calls wait while the base fee is above this (0 = no ceiling); settles are
//                          priced by their fee instead
//   PRIORITY_GWEI=0.1      the tip each transaction offers
// docs/COMMUNITY-OPS.md says what each mode costs and earns.

import { pathToFileURL } from 'node:url';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import * as secp from '@noble/secp256k1';
import { makeEvmTx } from '../dapp/evm-tx.js';
import { makeHeaderRelayAdvance } from '../dapp/header-relay-advance.js';
import {
  POOL, SEL_ANCESTRY, SETTLE_GAS, readProof, attestRefusal, encodeAttest, needsAncestry, ancestryCalls, ethText, feeWeiOf, readPrices, feeCovers,
  boardSummary, pickSettle, readBoard, reportLanded, settleCalldata,
} from '../dapp/community-ops.js';
import { makeNostrBoard, mergeBoards, NOSTR_RELAYS } from '../dapp/nostr-board.js';
import { makeNonceSlot, findLanded, awaitSend } from '../worker-relay/src/lib/nonce-slot.js';

secp.etc.hmacSha256Sync = (key, ...m) => hmac(sha256, key, secp.etc.concatBytes(...m));

export const MODES = ['headers', 'attest', 'settles'];
const GWEI = 1_000_000_000n;
const hexToBytes = (h) => Uint8Array.from((String(h).replace(/^0x/, '').match(/../g) || []).map((x) => parseInt(x, 16)));
const bytesToHex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const gweiToWei = (g) => BigInt(Math.round(Number(g) * 1e9));
const gweiText = (wei) => (Number(wei) / 1e9).toFixed(3);

// ── configuration ──
export function readConfig(env = process.env, argv = process.argv.slice(2)) {
  const v = (k, d) => (env[k] != null && String(env[k]).trim() !== '' ? String(env[k]).trim() : d);
  const num = (k, d) => { const n = Number(v(k, d)); if (!Number.isFinite(n) || n < 0) throw new Error(`${k} must be a number of 0 or more`); return n; };
  const mode = String(argv.find((a) => !a.startsWith('-')) || v('MODE', 'all')).toLowerCase();
  if (mode !== 'all' && mode !== 'board' && mode !== 'mirror' && !MODES.includes(mode)) throw new Error(`unknown mode "${mode}": headers, attest, settles, board, mirror or all`);
  const need = v('HEADERS_NEED', null);
  if (need != null && !/^\d{1,8}$/.test(need)) throw new Error('HEADERS_NEED must be a Bitcoin block height');
  const dryRun = v('DRY_RUN', '0') === '1', key = v('RUNNER_KEY', null);
  const miner = v('MINER', null);
  if (miner != null && !/^0x[0-9a-fA-F]{40}$/.test(miner)) throw new Error('MINER must be the 0x address the board credits');
  if (mode === 'board' && !key && !miner) throw new Error('set MINER=0x<the address the board credits>');
  if (!key && !dryRun && mode !== 'board' && mode !== 'mirror') throw new Error('set RUNNER_KEY=0x<a key holding a little ETH for gas>, or DRY_RUN=1 to see what would be sent');
  return {
    modes: mode === 'all' ? MODES.slice() : [mode], dryRun, once: v('ONCE', '0') === '1', key, miner,
    rpcUrl: v('RPC_URL', 'https://ethereum-rpc.publicnode.com'), sendRpcUrl: v('SEND_RPC_URL', 'https://rpc.flashbots.net/fast?hint=hash'),
    api: v('API_BASE', 'https://api.tacit.finance').replace(/\/+$/, ''), esplora: v('ESPLORA_URL', 'https://blockstream.info/api').replace(/\/+$/, ''),
    secs: { headers: num('HEADERS_SECS', 300), attest: num('ATTEST_SECS', 60), settles: num('SETTLES_SECS', 15), board: num('BOARD_SECS', 5), mirror: num('MIRROR_SECS', 60) },
    nostr: v('NOSTR', '1') !== '0', nostrRelays: v('NOSTR_RELAYS', NOSTR_RELAYS.join(',')).split(',').map((x) => x.trim()).filter((x) => /^wss:\/\//.test(x)),
    deviceProver: v('DEVICE_PROVER', 'http://127.0.0.1:47815').replace(/\/+$/, ''),
    headersMinBehind: num('HEADERS_MIN_BEHIND', 3), headersNeed: need == null ? null : Number(need),
    attestAfterMs: num('ATTEST_AFTER_SECS', 120) * 1000, marginBps: BigInt(Math.round(num('MARGIN_BPS', 2000))),
    maxGasWei: gweiToWei(num('MAX_GAS_GWEI', 5)), priorityWei: gweiToWei(num('PRIORITY_GWEI', 0.1)),
  };
}

// ── what each mode does with what it reads ──
// Headers: sent when the next proof waits on the relay and the relay has fallen HEADERS_MIN_BEHIND blocks behind (Tacit's own relay
// keeps it within a block or two), or whenever HEADERS_NEED names a height past the relay.
export function headersVerdict(st, pl, { minBehind = 3, need = null } = {}) {
  if (pl.action !== 'advance') {
    if (need != null && need <= st.relayTip) return { go: false, why: `the relay already has block ${need}` };
    return { go: false, why: `the relay is at ${st.relayTip} (Bitcoin ${st.btcTip}): nothing to advance` };
  }
  if (need != null) return { go: true, why: `${pl.pending} header(s), ${pl.from} to ${pl.to}, toward block ${need}` };
  if (pl.useless) return { go: false, why: `the relay confirms Bitcoin to ${st.relayTip - st.confirmations}, past the proven block ${st.attested}: the next proof is not waiting on it` };
  const behind = st.btcTip - 2 - st.relayTip;
  if (behind < minBehind) return { go: false, why: `the relay is ${behind} block(s) behind, under HEADERS_MIN_BEHIND=${minBehind}: left to Tacit's relay` };
  return { go: true, why: `${pl.pending} header(s), ${pl.from} to ${pl.to}: the next proof is waiting on them` };
}
// Attests: a published proof that still builds on the pool's digest, once Tacit's prover has had ATTEST_AFTER_SECS to land it.
export function attestVerdict({ rec, offer }, { nowMs = Date.now(), afterMs = 120_000 } = {}) {
  if (offer === 'none') return { go: false, why: 'no published proof is waiting' };
  if (offer === 'malformed') return { go: false, why: 'the published proof is not in the form the pool takes' };
  if (offer === 'spent') return { go: false, why: `the latest proof (Bitcoin to ${rec.attestedTo}) is on chain, or the pool has moved past it` };
  const age = Number.isFinite(rec.at) ? nowMs - rec.at : Infinity;
  if (age < afterMs) return { go: false, why: `the proof for Bitcoin to ${rec.attestedTo} was published ${Math.round(age / 1000)} s ago: left to Tacit's prover for ${Math.round(afterMs / 1000)} s` };
  return { go: true, why: `the proof for Bitcoin to ${rec.attestedTo}${Number.isFinite(age) ? `, published ${Math.round(age / 60000)} min ago,` : ''} is not on chain` };
}
// The unpaid work waits for a base fee at or under the ceiling (0 = none).
export const gasAllows = (baseWei, maxWei) => !maxWei || BigInt(baseWei) <= BigInt(maxWei);

// ── the key ──
export function makeSigner(keyHex) {
  const priv = String(keyHex).replace(/^0x/, '');
  if (!/^[0-9a-fA-F]{64}$/.test(priv)) throw new Error('RUNNER_KEY must be 32 bytes of hex');
  const evmTx = makeEvmTx({ secp, keccak256: keccak_256 });
  const address = '0x' + bytesToHex(keccak_256(secp.getPublicKey(hexToBytes(priv), false).slice(1)).slice(-20));
  // signEip1559 takes the key as hex; the transaction's hash is the keccak of its signed bytes.
  const sign = (tx) => { const { raw } = evmTx.signEip1559(tx, priv); return { raw, hash: '0x' + bytesToHex(keccak_256(hexToBytes(raw))) }; };
  return { address, sign };
}
export const throwawayKey = () => '0x' + bytesToHex(secp.utils.randomPrivateKey());

class DryRun extends Error {}
// How long a job is skipped here: one the pool or the margin refuses, and one whose send was not included.
const SKIP_REFUSED_MS = 10 * 60_000, SKIP_UNLANDED_MS = 60_000;
const clock = (ms) => `${new Date(ms).toISOString().slice(11, 19)} UTC`;

export function makeRunner(cfg, { log = (...a) => console.log(`[runner ${new Date().toISOString()}]`, ...a), fetchImpl = (...a) => globalThis.fetch(...a), WS = globalThis.WebSocket,
  now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const signer = makeSigner(cfg.key || throwawayKey());
  const from = signer.address;
  async function rpcAt(url, method, params) {
    const res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    let j = null;
    try { j = await res.json(); } catch { /* the status below */ }
    if (j?.error) throw new Error(`${method}: ${j.error.message}${typeof j.error.data === 'string' ? ` ${j.error.data}` : ''}`);
    if (!res.ok || !j) throw new Error(`${method}: HTTP ${res.status}`);
    return j.result;
  }
  const rpc = (method, params) => rpcAt(cfg.rpcUrl, method, params);
  const call = (to, data) => rpc('eth_call', [{ to, data }, 'latest']);
  const advance = makeHeaderRelayAdvance({ rpcUrl: cfg.rpcUrl, esploraUrl: cfg.esplora, statusUrl: `${cfg.api}/reflection/status?network=mainnet`, fetchImpl });
  const latestBlock = () => rpc('eth_getBlockByNumber', ['latest', false]);
  const baseFee = async () => BigInt((await latestBlock()).baseFeePerGas);
  // The call run from this key against the latest block: a revert throws, and nothing is signed.
  async function simulate(to, data, value = 0n) {
    const v = value ? { value: '0x' + value.toString(16) } : {};
    await rpc('eth_call', [{ from, to, data, ...v }, 'latest']);
    return BigInt(await rpc('eth_estimateGas', [{ from, to, data, ...v }]));
  }
  // The unpaid modes' gas ceiling, said once per mode while it holds them back.
  async function gasOk(mode) {
    if (!cfg.maxGasWei) return true;
    const base = await baseFee();
    if (gasAllows(base, cfg.maxGasWei)) return true;
    say(mode, `base fee ${gweiText(base)} gwei is above MAX_GAS_GWEI=${gweiText(cfg.maxGasWei)}: waiting`);
    return false;
  }

  // One transaction at a time from this key: the nonce is read once the previous one has its receipt (or its wait ran out). A send
  // whose wait ran out left its nonce unused, so the next takes it again at higher fees, and whichever of them lands is recognised.
  const receipts = new Map(), outcomes = new Map();
  const slot = makeNonceSlot({ now });
  const getNonce = () => rpc('eth_getTransactionCount', [from, 'latest']);
  const getReceipt = (hash) => rpc('eth_getTransactionReceipt', [hash]);
  const feesAt = (nonce, base) => slot.fees(nonce, { maxFeePerGas: base * 2n + cfg.priorityWei, maxPriorityFeePerGas: cfg.priorityWei });
  // The call would revert if mined now (a node that cannot say is not a revert).
  const reverting = (to, data, value) => rpc('eth_call', [{ from, to, data, ...(value ? { value: '0x' + value.toString(16) } : {}) }, 'latest'])
    .then(() => false, (e) => /execution reverted/i.test(String(e.message)));
  // A send from an earlier turn that has landed since.
  async function late({ tag, hash, receipt }) {
    log(`${tag.label}: ${hash}, sent earlier, ${ok(receipt) ? 'landed' : 'reverted'} in block ${BigInt(receipt.blockNumber)}`);
    if (tag.onLanded && ok(receipt)) await tag.onLanded(hash, receipt);
  }
  // (not while a send is waiting: it looks for its own)
  let sending = false;
  async function reconcile() {
    if (sending || slot.nonce() == null || BigInt(await getNonce()) <= slot.nonce()) return;
    const found = await findLanded(slot.sends(), getReceipt);
    slot.clear();
    if (found) await late(found);
  }
  let queue = Promise.resolve();
  // `onLanded(hash, receipt)` is for a send found included after its own turn ended. `endsOnRevert` marks a call that reverts once
  // someone else has done its work (a settle, an attest), so the wait on it can end early.
  function sendTx({ to, data, gas, label, value = 0n, onLanded = null, endsOnRevert = false }) {
    if (cfg.dryRun) {
      log(`DRY_RUN would send ${label} to ${to}: ${(data.length - 2) / 2} bytes of data, gas limit ${gas}`);
      return Promise.reject(new DryRun());
    }
    const run = async () => {
      await reconcile();
      sending = true;
      const [nonce, base] = await Promise.all([getNonce(), baseFee()]);
      const fees = feesAt(nonce, base);
      const tx = { chainId: 1n, nonce: BigInt(nonce), ...fees, gasLimit: gas, to, value, data };
      const { raw, hash } = signer.sign(tx);
      const got = await rpcAt(cfg.sendRpcUrl, 'eth_sendRawTransaction', [raw]);
      if (got && String(got).toLowerCase() !== hash) log(`${label}: the send endpoint answered ${got} for ${hash}`);
      const higher = fees.maxPriorityFeePerGas > cfg.priorityWei ? `, tip raised to ${gweiText(fees.maxPriorityFeePerGas)} gwei over the one not included` : '';
      log(`${label}: sent ${hash} (nonce ${BigInt(nonce)}, gas limit ${gas}${higher})`);
      slot.sent(nonce, fees, hash, { data, label, onLanded });
      const r = await awaitSend({ sends: slot.sends(), nonce, getReceipt, getNonce, now, sleep,
        wouldRevert: endsOnRevert ? () => reverting(to, data, value) : null });
      if (r.state === 'landed' || r.state === 'taken') slot.clear();
      // an earlier send at this nonce can be the one that landed: this call's own did not, unless it was the same call
      if (r.state === 'landed' && r.tag.data !== data) { await late(r); r.state = 'taken'; }
      const mine = r.state === 'landed' ? r.hash : hash;
      receipts.set(mine, r.state === 'landed' ? r.receipt : null);
      outcomes.set(mine, r.state);
      return mine;
    };
    const p = queue.then(run, run);
    queue = p.catch(() => {}).then(() => { sending = false; });
    return p;
  }
  async function waitReceipt(hash, ms = 180_000) {
    for (const t0 = now(); now() - t0 < ms;) {
      const r = await getReceipt(hash).catch(() => null);
      if (r) return r;
      await sleep(4000);
    }
    return null;
  }
  const ok = (r) => r?.status === '0x1' || r?.status === 1;

  // Each mode's state line is said when it changes, so a quiet loop stays quiet.
  const said = new Map();
  function say(mode, msg) { if (cfg.once || said.get(mode) !== msg) { said.set(mode, msg); log(`${mode}: ${msg}`); } }

  async function headers() {
    const st = await advance.status();
    const pl = advance.plan({ ...st, need: cfg.headersNeed });
    const v = headersVerdict(st, pl, { minBehind: cfg.headersMinBehind, need: cfg.headersNeed });
    say('headers', v.why);
    if (!v.go || !(await gasOk('headers'))) return false;
    try {
      const r = await advance.runAdvance({
        need: cfg.headersNeed, fromAddress: from,
        send: ({ to, data, gas }) => sendTx({ to, data, gas, label: 'advanceTip' }),
        waitReceipt: async (h) => (receipts.has(h) ? receipts.get(h) : waitReceipt(h)),
        onBatches: (bs) => log(`headers: ${bs.length} batch(es): ${bs.map((b) => `${b.from} to ${b.to}`).join(', ')}`),
        onProgress: (p) => { if (p.skipped) log(`headers: ${p.from} to ${p.to} already on chain, passed over`); },
      });
      if (r.sent.length) log(`headers: the relay has block ${r.sent[r.sent.length - 1].to} (${r.sent.length} transaction(s))`);
      return r.sent.length > 0;
    } catch (e) {
      if (e instanceof DryRun) return false;
      throw e;
    }
  }

  async function attest() {
    const st = await advance.status();
    if (needsAncestry(st.reflectionLag)) {
      say('attest', `the proofs are ${st.reflectionLag} blocks behind the relay: ${ancestryCalls(st.reflectionLag)} advanceReflectionAncestry() call(s) set the checkpoint first`);
      if (!(await gasOk('attest'))) return false;
      let gas;
      try { gas = await simulate(POOL, SEL_ANCESTRY); } catch (e) { say('attest', `the pool would not take advanceReflectionAncestry() now (${String(e.message).slice(0, 140)})`); return false; }
      return sent('attest', 'advanceReflectionAncestry()', await settled(sendTx({ to: POOL, data: SEL_ANCESTRY, gas: (gas * 125n) / 100n, label: 'advanceReflectionAncestry()' })));
    }
    const read = await readProof({ api: cfg.api, call, fetchImpl });
    const v = attestVerdict(read, { afterMs: cfg.attestAfterMs });
    say('attest', v.why);
    if (!v.go || !(await gasOk('attest'))) return false;
    const data = encodeAttest(read.rec.publicValues, read.rec.proof);
    let gas;
    try { gas = await simulate(POOL, data); } catch (e) { say('attest', `the pool would not take it: ${attestRefusal(e.message) || String(e.message).slice(0, 140)}`); return false; }
    return sent('attest', `attestBitcoinStateProven (Bitcoin to ${read.rec.attestedTo})`, await settled(sendTx({ to: POOL, data, gas: (gas * 125n) / 100n, label: 'attestBitcoinStateProven', endsOnRevert: true })));
  }

  // The board on Nostr (nostr-board.js), read at most once a minute; TAC's worth to a sender (community-ops.js readPrices), likewise.
  const nb = cfg.nostr && typeof WS === 'function' ? makeNostrBoard({ pool: POOL, relays: cfg.nostrRelays, WS }) : null;
  if (cfg.nostr && !nb && (cfg.modes.includes('settles') || cfg.modes.includes('mirror'))) log('Nostr board off: this Node has no WebSocket (use Node 22, or run with --experimental-websocket); the API\'s board alone');
  let nostrAt = 0, nostrJobs = null, pricesAt = 0, prices = null;
  async function nostrRead() {
    if (nb && Date.now() - nostrAt > 60_000) { nostrAt = Date.now(); nostrJobs = await nb.read().catch(() => nostrJobs); }
    return nostrJobs;
  }
  async function priced() {
    if (Date.now() - pricesAt > 60_000) { pricesAt = Date.now(); prices = await readPrices({ call }).catch(() => prices); }
    return prices;
  }
  // The API's board and Nostr's as one; either may be missing, not both.
  async function boards() {
    const [a, n] = await Promise.allSettled([readBoard({ api: cfg.api, fetchImpl }), nostrRead()]);
    const api = a.status === 'fulfilled' ? a.value.jobs : null, nostr = n.status === 'fulfilled' ? n.value : null;
    if (!api && !nostr) throw new Error(`neither the API's board nor the Nostr relays answered (${a.reason?.message || 'no relay'})`);
    return { api, nostr, jobs: mergeBoards(api, nostr) };
  }
  // The API's open jobs that no relay carries yet, posted from here: up to four a pass, each once an hour.
  const mirrored = new Map();
  async function mirrorJobs(api, nostr) {
    if (!nb || !api || !nostr) return 0;
    const on = new Set(nostr.map((j) => j.publicValues.toLowerCase())), now = Date.now();
    for (const [k, at] of mirrored) if (now - at > 3600_000) mirrored.delete(k);
    let n = 0;
    for (const j of api.filter((x) => x.status === 'open' && x.publicValues && x.proof && Array.isArray(x.memos) && !on.has(x.publicValues.toLowerCase()) && !mirrored.has(x.publicValues.toLowerCase())).slice(0, 4)) {
      mirrored.set(j.publicValues.toLowerCase(), now);
      if (cfg.dryRun) { log(`DRY_RUN would post job ${String(j.jobId).slice(0, 10)} (${j.type}) to ${nb.relays.length} Nostr relays`); n++; continue; }
      const r = await nb.post(j).catch(() => null);
      if (r?.relays.length) { n++; log(`mirror: job ${String(j.jobId).slice(0, 10)} (${j.type}) posted to ${r.relays.length} of ${nb.relays.length} Nostr relays`); }
    }
    return n;
  }
  async function mirror() {
    const { api, nostr } = await boards();
    if (!nb) { say('mirror', 'Nostr board off: nothing to copy to'); return false; }
    const n = await mirrorJobs(api, nostr);
    if (!n) say('mirror', api ? `the API's ${api.length} job(s) are on Nostr already, or none is open` : 'the API\'s board did not answer');
    return false;                                                   // (each pass waits its cadence: the relays are read at most once a minute)
  }

  const tried = new Map();                                          // jobId -> { until, why }: passed over here until then
  const skipJob = (jobId, ms, why) => tried.set(jobId, { until: now() + ms, why });
  // (a job read from Nostr alone has no API record: the chain is its record)
  async function landedSettle(job, fee, hash, receipt) {
    const rep = job.via === 'nostr' ? { ok: true, nostr: true } : await reportLanded({ api: cfg.api, fetchImpl, jobId: job.jobId, txHash: hash }).catch((e) => ({ ok: false, status: e.message }));
    log(`settles: job ${job.jobId.slice(0, 10)} landed in block ${BigInt(receipt.blockNumber)}, ${ethText(fee)} ETH of fees to ${from}; ${rep.nostr ? 'read from Nostr' : `reported ${rep.ok ? 'and recorded' : `(the API answered ${rep.status})`}`}`);
  }
  async function settles() {
    await reconcile();
    const b = await boards(), jobs = b.jobs, px = await priced();
    mirrorJobs(b.api, b.nostr).catch(() => {});
    if (!jobs.length) { say('settles', 'nothing waiting on the board'); return false; }
    // Deadlines are the chain's: a job is judged by the latest block's time, as the pool judges it.
    // The price of a send now, with the higher tip one at an unused nonce would offer.
    const blk = await latestBlock(), nowMs = Number(BigInt(blk.timestamp)) * 1000, base = BigInt(blk.baseFeePerGas), at = now();
    const unit = base + (slot.nonce() == null ? cfg.priorityWei : feesAt(await getNonce(), base).maxPriorityFeePerGas);
    const s = boardSummary(jobs, { nowMs, prices: px });
    if (!s.waiting) { say('settles', `${jobs.length} on the board, none open to send`); return false; }
    for (const [id, t] of tried) if (t.until <= at) tried.delete(id);
    const pick = { costWei: SETTLE_GAS * unit, marginBps: cfg.marginBps, nowMs, prices: px };
    const job = pickSettle(jobs, { ...pick, skip: new Set(tried.keys()) });
    if (!job) {
      const held = tried.size ? pickSettle(jobs, pick) : null, t = held && tried.get(held.jobId);
      say('settles', t ? `job ${held.jobId.slice(0, 10)} pays but is skipped here until ${clock(t.until)} (${t.why})`
        : `${s.waiting} waiting (${ethText(s.feeWei)} ETH in fees): none pays its gas at ${gweiText(unit)} gwei with MARGIN_BPS=${cfg.marginBps} to spare`);
      return false;
    }
    const data = settleCalldata(job), fee = feeWeiOf(job.publicValues, px);
    let gas;
    try { gas = await simulate(POOL, data); } catch (e) { skipJob(job.jobId, SKIP_REFUSED_MS, 'the pool refused it'); say('settles', `job ${job.jobId.slice(0, 10)}: the pool would not take it now (${String(e.message).slice(0, 120)})`); return true; }
    if (!feeCovers(fee, gas * unit, cfg.marginBps)) { skipJob(job.jobId, SKIP_REFUSED_MS, 'its fee does not cover its gas'); say('settles', `job ${job.jobId.slice(0, 10)}: at its own estimate of ${gas} gas its fee of ${ethText(fee)} ETH no longer pays with the margin`); return true; }
    say('settles', `job ${job.jobId.slice(0, 10)} (${job.type}): pays ${ethText(fee)} ETH, about ${ethText(gas * unit)} ETH of gas`);
    const r = await settled(sendTx({ to: POOL, data, gas: (gas * 12n) / 10n, label: `settle ${job.jobId.slice(0, 10)}`,
      endsOnRevert: true, onLanded: (hash, receipt) => landedSettle(job, fee, hash, receipt) }));
    if (!r || !ok(r.receipt)) {
      const unlanded = !!r && !r.receipt && r.state !== 'dead';
      skipJob(job.jobId, unlanded ? SKIP_UNLANDED_MS : SKIP_REFUSED_MS, unlanded ? 'its send was not included' : 'it would revert');
      const did = sent('settles', `settle ${job.jobId.slice(0, 10)}`, r);
      if (r) log(`settles: job ${job.jobId.slice(0, 10)} is skipped here until ${clock(tried.get(job.jobId).until)}`);
      return did;
    }
    await landedSettle(job, fee, r.hash, r.receipt);
    return true;
  }

  const jget = async (url, init) => { const r = await fetchImpl(url, init); const b = await r.json().catch(() => ({})); if (!r.ok) throw new Error(b.error || `${url} answered ${r.status}`); return b; };

  // The board's public jobs, raced against Tacit's own prover: claim one, prove it beside this runner, hand the proof back. The board keeps
  // it as a candidate; the relay checks it and takes the first that passes.
  const miner = (cfg.miner || from).toLowerCase();
  let lastProveMs = null;
  const boardPost = (path, body) => jget(`${cfg.api}/prover/community/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ miner, ...body }) });
  async function board() {
    const { job } = await boardPost('claim', {});
    if (!job) return false;
    const left = job.deadline * 1000 - Date.now();
    if (lastProveMs != null && lastProveMs > left) {
      log(`board: ${job.label || 'a job'} is due in ${Math.round(left / 1000)} s and this machine's last proof took ${Math.round(lastProveMs / 1000)} s: left to a faster one`);
      await boardPost('result', { jobId: job.jobId, error: 'too slow for its deadline' }).catch(() => {});
      return false;
    }
    const t0 = Date.now();
    try {
      const stdinHex = '0x' + Buffer.from(job.stdin, 'base64').toString('hex');
      const { id } = await jget(`${cfg.deviceProver}/prove`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ stdin: stdinHex }) });
      for (;;) {
        await new Promise((r) => setTimeout(r, 2000));
        const s = await jget(`${cfg.deviceProver}/job?id=${encodeURIComponent(id)}`);
        if (s.status === 'done') {
          lastProveMs = Date.now() - t0;
          const r = await boardPost('result', { jobId: job.jobId, publicValues: s.publicValues, proof: s.proof });
          log(`board: ${job.label || job.jobId.slice(0, 10)} proved in ${Math.round(lastProveMs / 1000)} s: ${r.status || r.error}`);
          return true;
        }
        if (s.status === 'failed') throw new Error(s.error || 'tacit-prover could not make the proof');
        if (Date.now() > job.deadline * 1000) throw new Error('its deadline passed while it was proved');
      }
    } catch (e) {
      log(`board: ${job.label || job.jobId.slice(0, 10)}: ${e.message}`);
      await boardPost('result', { jobId: job.jobId, error: String(e.message).slice(0, 200) }).catch(() => {});
      return false;
    }
  }

  // A send's outcome: null for a dry run, else { hash, receipt, state } (receipt null when it was not included; state says why).
  async function settled(p) {
    try { const hash = await p; return { hash, receipt: receipts.get(hash) ?? null, state: outcomes.get(hash) }; }
    catch (e) { if (e instanceof DryRun) return null; throw e; }
  }
  function sent(mode, label, r) {
    if (!r) return false;
    if (r.state === 'dead') log(`${mode}: ${label} ${r.hash} would revert now (someone else's got there first, or the chain moved): not waiting for it`);
    else if (r.state === 'taken') log(`${mode}: ${label} ${r.hash} was not included: another transaction used its nonce`);
    else if (!r.receipt) log(`${mode}: ${label} ${r.hash} not included within 3 minutes; it may still land`);
    else if (!ok(r.receipt)) log(`${mode}: ${label} ${r.hash} reverted`);
    else log(`${mode}: ${label} landed in block ${BigInt(r.receipt.blockNumber)} (${r.hash})`);
    return !!r.receipt;
  }

  async function start() {
    const [chain, bal, code] = await Promise.all([rpc('eth_chainId', []), rpc('eth_getBalance', [from, 'latest']), rpc('eth_getCode', [from, 'latest'])]);
    if (Number(chain) !== 1) throw new Error(`RPC_URL is on chain ${Number(chain)}, not Ethereum mainnet`);
    log(`${cfg.dryRun ? 'DRY_RUN: nothing is sent. ' : ''}${cfg.key ? 'key' : 'throwaway key'} ${from}, ${ethText(BigInt(bal))} ETH; modes ${cfg.modes.join(', ')}; sends to ${new URL(cfg.sendRpcUrl).host}`);
    if (!cfg.dryRun && BigInt(bal) === 0n && cfg.modes.some((m) => m !== 'mirror' && m !== 'board')) log('this key holds no ETH: every send would fail until it has some for gas');
    // The board pays its fees in ETH to the sending account; an account with code (an EIP-7702 delegation) runs that code on them.
    if (code && code !== '0x') log(`${from} has code (${code.slice(0, 10)}…): the board's ETH fees go to that code. Use a fresh key`);
  }

  return { from, start, passes: { headers, attest, settles, board, mirror } };
}

// `forward`: a forwarder for the private route, run beside the other modes' machine or alone. No key, no chain: it carries sealed envelopes.
async function forwardMain() {
  const { makeForwarder } = await import('../worker-relay/src/lib/evm-pool-forwarder.js');
  const { gatewaysOf } = await import('../worker-relay/src/evm-pool-forwarder.js');
  const { createServer } = await import('node:http');
  const log = (...a) => console.log(`[forward ${new Date().toISOString()}]`, ...a);
  const KEEPERS = 'https://tacit-evm-pool-keepers.onrender.com';
  const gateways = gatewaysOf(process.env.FORWARDER_GATEWAYS || JSON.stringify({ k: `${KEEPERS}/sealed` }));
  const port = Number(process.env.PORT || 10000), ratePerMin = Number(process.env.FORWARDER_RATE_PER_MIN || 60);
  createServer(makeForwarder({ gateways, ratePerMin })).listen(port);
  log(`listening on :${port}, carrying ${Object.keys(gateways).join(', ')} (${ratePerMin} requests a minute per sender); it keeps nothing and holds no key`);
  const pub = (process.env.FORWARD_URL || '').trim().replace(/\/+$/, '');
  if (!pub) { log('set FORWARD_URL=https://<your public address> and I will check it end to end'); return new Promise(() => {}); }
  if (!/^https:\/\//.test(pub)) { console.error('FORWARD_URL must be https: a page will not use a plain-http forwarder'); process.exit(2); }
  // Does a sealed read reach the keeper through this public address? The check a person listing it would run.
  const check = async () => {
    try {
      const info = await (await fetch(`${KEEPERS}/1/evm-pool/keeper/info`, { signal: AbortSignal.timeout(15000) })).json();
      const gateway = info?.sealed?.key;
      if (!gateway) throw new Error('the keepers do not publish a gateway key');
      const { makeSealedFetch } = await import('../dapp/sealed-request.js');
      const f = await makeSealedFetch({ keeper: KEEPERS, chainId: 'k', gateway, forwarders: [pub] });
      const r = await f(`${KEEPERS}/1/evm-pool/keeper/head`);
      const cors = (await fetch(`${pub}/health`, { signal: AbortSignal.timeout(10000) })).headers.get('access-control-allow-origin');
      log(r.status === 200 && cors ? `ok: a sealed read came back through ${pub} (CORS ${cors}). Send this address to Tacit to be listed.` : `not yet: the read answered ${r.status}, CORS ${cors || 'missing'}`);
    } catch (e) { log(`not reachable through ${pub} yet: ${e.message}`); }
  };
  await check();
  setInterval(check, 15 * 60e3).unref?.();
  return new Promise(() => {});
}

async function main() {
  if (process.argv.slice(2).find((a) => !a.startsWith('-'))?.toLowerCase() === 'forward') return forwardMain();
  if (process.argv.slice(2).find((a) => !a.startsWith('-'))?.toLowerCase() === 'relay') {
    const { spawnSync } = await import('node:child_process');
    const rest = process.argv.slice(2).filter((a, i, all) => !(i === all.findIndex((x) => !x.startsWith('-'))));
    return process.exit(spawnSync(process.execPath, [new URL('../worker-relay/scripts/pay-relay.mjs', import.meta.url).pathname, ...rest], { stdio: 'inherit' }).status ?? 1);
  }
  if (process.argv.slice(2).find((a) => !a.startsWith('-'))?.toLowerCase() === 'relay-check') return process.exit(await (await import('./relay-check.mjs')).main());
  let cfg;
  try { cfg = readConfig(); } catch (e) { console.error(e.message); process.exit(2); }
  const runner = makeRunner(cfg);
  await runner.start();
  let failed = 0;
  // Each mode its own loop: a pass that did something goes again at once, one that did not waits its cadence.
  await Promise.all(cfg.modes.map(async (mode) => {
    for (;;) {
      let worked = false;
      try { worked = await runner.passes[mode](); } catch (e) { failed++; console.log(`[runner ${new Date().toISOString()}] ${mode}: pass failed: ${e.message}`); }
      if (cfg.once) return;
      if (!worked) await new Promise((r) => setTimeout(r, cfg.secs[mode] * 1000));
    }
  }));
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((e) => { console.error(e.message); process.exit(1); });
