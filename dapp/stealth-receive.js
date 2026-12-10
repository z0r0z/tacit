// The receive side of stealth withdrawals (stealth-withdraw.js): the keys a Tacit wallet receives with, the meta-address it registers, the scan of the
// Announcer for what was paid to it, and moving what a one-time address holds without linking it to the recipient's public address.
//
//   keys       derived from the Tacit wallet key (HMAC-SHA256 under two fixed labels), so the wallet's one backup covers them. The viewing key finds
//              payments and can be handed to a scanner; the spending key never leaves the device.
//   register   ERC-6538 registerKeys(1, meta), sent from the public address senders will type. Anyone may instead be given the st:eth: text.
//   scan       eth_getLogs over the Announcer in bounded ranges (a node that refuses a range is asked for half), from a cursor the caller keeps.
//   TAC        re-shielded with no ETH at the one-time address: the one-time key signs an ERC-2612 permit for the shield's inbox and the leader sends
//              TacitBlocks.sweepWithPermit, taking the fee the permit names (tacit-chain-client.js shield, POST /spend `permit`).
//   ETH        (a Pay pool stealth withdrawal) sent on by a transaction the one-time key signs, its gas paid from what it holds.
// Nothing here sends a transaction: it returns calldata or a signed raw transaction, and the page sends it.
import { keccak_256, secp, hmac, sha256 } from './vendor/tacit-deps.min.js';
import * as SW from './stealth-withdraw.js';
import { makeEvmTx as makeEvmTxRaw } from './evm-tx.js';
import { guardSigner } from './deposit-pause.js';
const makeEvmTx = (deps) => guardSigner(makeEvmTxRaw(deps));

if (!secp.etc.hmacSha256Sync) secp.etc.hmacSha256Sync = (k, ...m) => hmac(sha256, k, secp.etc.concatBytes(...m));   // evm-tx.js signs synchronously

const te = new TextEncoder();
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const strip = (h) => String(h).replace(/^0x/, '');
const sel = (sig) => hex(keccak_256(te.encode(sig)).slice(0, 4));
const big = (h) => BigInt('0x' + (strip(h) || '0'));
const N = secp.CURVE.n;

export const KEY_LABELS = { spend: 'tacit/stealth/v1/spend', view: 'tacit/stealth/v1/view' };
export const ETH = 'ETH';

/// The scheme 1 keys a Tacit wallet receives with: { pSpend, pView (0x + 64 hex), meta (0x + 132 hex), st ('st:eth:0x…') }. The same key gives the
/// same keys on every device; another key gives unrelated ones.
export function stealthKeys(walletPriv) {
  const k = typeof walletPriv === 'string' ? Uint8Array.from(strip(walletPriv).match(/../g) || [], (x) => parseInt(x, 16)) : Uint8Array.from(walletPriv || []);
  if (k.length !== 32) throw new Error('stealth: a Tacit key is 32 bytes');
  const one = (label) => {
    for (let i = 0; i < 256; i++) {
      const d = BigInt('0x' + hex(hmac(sha256, k, te.encode(i ? `${label}/${i}` : label))));
      if (d > 0n && d < N) return '0x' + word(d);
    }
    throw new Error('stealth: no key');
  };
  const pSpend = one(KEY_LABELS.spend), pView = one(KEY_LABELS.view);
  const meta = '0x' + hex(secp.getPublicKey(strip(pSpend), true)) + hex(secp.getPublicKey(strip(pView), true));
  return { pSpend, pView, meta, st: 'st:eth:' + meta };
}

/// ERC-6538 registerKeys(1, meta): sent from the address a sender will type into the withdraw form.
export function registerCalldata(meta) {
  const m = strip(SW.parseMeta(meta).meta);
  return '0x' + sel('registerKeys(uint256,bytes)') + word(1) + word(64) + word(66) + m.padEnd(192, '0');
}

/// Whether `address` has `meta` registered (scheme 1): 'same', 'other' (a different meta-address) or 'none'.
export async function registration(address, meta, rpcCall) {
  const now = await SW.metaOf(address, rpcCall);
  return !now ? 'none' : now.toLowerCase() === SW.parseMeta(meta).meta.toLowerCase() ? 'same' : 'other';
}

const tooWide = (e) => /range|too many|limit|exceed|10000|query returned more|block range|response size/i.test(String(e?.message || e));

/// How many of the newest blocks the next scan reads again (the page's scan passes it as `overlap`): the head and the logs of one scan can come from
/// different nodes (the page asks several), so the logs of the last few blocks may be missing from a range that was called read; and a reorg can move an
/// announcement into a block already passed. A payment found twice is one row, so reading the tail twice costs a request and loses nothing.
export const SCAN_OVERLAP = 128;

/// The payments to `keys` announced in [from, to], read in ranges of at most `step` blocks (halved, down to `minStep`, when a node refuses one).
/// → { hits: scanStealth's items, next: the block to start the next scan from, end: the last block read }. `next` is `end + 1`, or `overlap` blocks
/// before that (never before `from`). `onProgress({ at, from, to, found })` after each range.
/// A range that fails for another reason throws, with `next` on the error: what was read before it is in `e.hits`.
/// `filter(from, to)` and `scan(logs)` default to scheme 1 (stealth-withdraw.js); stealth-receive-pq.js passes scheme 3's.
export async function scanAnnouncements({ rpcCall, keys, from, to, step = 50_000, minStep = 500, token = null, overlap = 0, onProgress = () => {}, signal = null, filter = SW.announceFilter, scan = (logs) => SW.scanStealth(logs, keys, { token }) }) {
  const end = typeof to === 'number' ? to : Number(big(await rpcCall('eth_blockNumber', [])));
  const hits = [], seen = new Set();
  let at = Number(from), w = Math.max(minStep, step);
  while (at <= end) {
    if (signal?.aborted) throw Object.assign(new Error('stopped'), { next: at, hits });
    const hi = Math.min(end, at + w - 1);
    let logs;
    try { logs = await rpcCall('eth_getLogs', [filter(at, hi)]); }
    catch (e) {
      if (tooWide(e) && w > minStep) { w = Math.max(minStep, Math.floor(w / 2)); continue; }
      throw Object.assign(e instanceof Error ? e : new Error(String(e)), { next: at, hits });
    }
    for (const h of scan(logs)) {
      const id = `${h.tx}:${h.stealthAddress}`;
      if (!seen.has(id)) { seen.add(id); hits.push(h); }
    }
    onProgress({ at: hi, from: Number(from), to: end, found: hits.length });
    at = hi + 1;
  }
  return { hits, next: Math.max(Number(from), end + 1 - Math.max(0, Number(overlap) || 0)), end };
}

/// What each one-time address of `hits` holds now: { address, tac (TAC wei), eth (wei), owed (TAC wei TacitBlocks still owes it: the exit landed but
/// is not paid out yet), nonce (its ETH transaction count) }. `blocks` is TacitBlocks (optional: Pay pool payments have none).
export async function holdings(hits, { rpcCall, blocks = null, token = SW.TAC_TOKEN }) {
  const addrs = [...new Set(hits.map((h) => SW.checksum(h.stealthAddress)))];
  return Promise.all(addrs.map(async (address) => {
    const a = word(BigInt(address));
    const [tac, eth, owed, nonce] = await Promise.all([
      rpcCall('eth_call', [{ to: token, data: '0x70a08231' + a }, 'latest']).then(big),
      rpcCall('eth_getBalance', [address, 'latest']).then(big),
      blocks ? rpcCall('eth_call', [{ to: blocks, data: '0x' + sel('owed(address)') + a }, 'latest']).then(big) : 0n,
      rpcCall('eth_getTransactionCount', [address, 'latest']).then((x) => Number(big(x))),
    ]);
    return { address, tac, eth, owed, nonce };
  }));
}

/// The ERC-2612 digest under the token's own DOMAIN_SEPARATOR() (read from the chain, so no name or version is assumed).
export function permitDigestWith(domainSeparator, { owner, spender, value, nonce, deadline }) {
  const k = hex(keccak_256(te.encode('Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)')));
  const st = keccak_256(Uint8Array.from((k + word(BigInt(SW.checksum(owner))) + word(BigInt(SW.checksum(spender))) + word(value) + word(nonce) + word(deadline)).match(/../g), (x) => parseInt(x, 16)));
  return keccak_256(Uint8Array.from(('1901' + strip(domainSeparator).padStart(64, '0') + hex(st)).match(/../g), (x) => parseInt(x, 16)));
}
export async function permitFields(rpcCall, owner, token = SW.TAC_TOKEN) {
  const [ds, nonce] = await Promise.all([
    rpcCall('eth_call', [{ to: token, data: '0x3644e515' }, 'latest']),
    rpcCall('eth_call', [{ to: token, data: '0x7ecebe00' + word(BigInt(SW.checksum(owner))) }, 'latest']).then(big),
  ]);
  if (strip(ds).length !== 64 || /^0*$/.test(strip(ds))) throw new Error('stealth: the token has no DOMAIN_SEPARATOR');
  return { domainSeparator: '0x' + strip(ds).toLowerCase(), nonce };
}
export async function signPermitWith(stealthPrivateKey, domainSeparator, fields) {
  const sig = await secp.signAsync(permitDigestWith(domainSeparator, fields), strip(stealthPrivateKey));
  return { v: 27 + sig.recovery, r: '0x' + word(sig.r), s: '0x' + word(sig.s) };
}

/// How much of `held` (TAC wei at the one-time address) a re-shield moves: whole chain units (1e-8 TAC) after the leader's `sweepFee` (TAC wei), with
/// `margin` (a fraction, default a fifth) of the fee kept back for it to rise before the leader sends. `minUnits`: the least the shield itself can
/// carry (tacit-chain-client.js quote's `minUnits`: the chain's own fee and a hair over it), so a fit the shield would refuse is null here, before
/// anything is signed. → { units, value, left } or null when too little.
export function reshieldAmount(held, sweepFee, { margin = 0.2, minUnits = 0n } = {}) {
  const fee = BigInt(sweepFee), room = fee + (fee * BigInt(Math.round(margin * 1000))) / 1000n;
  if (BigInt(held) <= room) return null;
  const units = (BigInt(held) - room) / SW.TAC_UNIT;
  if (units <= 0n || units < BigInt(minUnits)) return null;
  return { units, value: units * SW.TAC_UNIT + fee, left: BigInt(held) - units * SW.TAC_UNIT - fee };
}

// TAC wei as text, rounded UP to `dp` places: a minimum is never shown below what it is
export const tacUp = (wei, dp = 4) => {
  const s = 10n ** BigInt(18 - dp), v = (BigInt(wei) + s - 1n) / s, d = 10n ** BigInt(dp), f = (v % d).toString().padStart(dp, '0').replace(/0+$/, '');
  return `${v / d}${f ? '.' + f : ''}`;
};

/// Re-shields what a one-time address holds into the recipient's Tacit chain notes, with no ETH there. `client`: the recipient's chain client
/// (tacit-chain-client.js, opened with the recipient's own Tacit key: the shield's notes are theirs). `back`: the confidential pool commitment the
/// TAC goes to if no block takes the shield (the front's buildWrap, as for any shield), or `async (units) => back` when it commits to the amount, which
/// is known only here. `units`: whole chain units, or the most that fits.
/// → { units, fee, permit, inbox, submitted, arrives, chainFee } where submitted is the client's submit() promise (resolves when the shield lands;
/// `submitOpts` are its options, such as timeoutMs), `arrives` what reaches the Tacit chain balance once the chain's own fee (`chainFee`) has come off
/// (chain units; null when the client does not say), and `fee` the leader's sweep fee, paid from the one-time address on top of `units`.
export async function reshieldStealth({ client, rpcCall, hit, back, units = null, deadlineSecs = 3600, now = () => Math.floor(Date.now() / 1000), token = SW.TAC_TOKEN, onStatus, submitOpts = {} } = {}) {
  const owner = SW.checksum(hit.stealthAddress);
  const isBack = (x) => /^[0-9a-fA-F]{64}$/.test(strip(x));
  if (typeof back !== 'function' && !isBack(back)) throw new Error('stealth: back is a 32-byte commitment');
  const held = big(await rpcCall('eth_call', [{ to: token, data: '0x70a08231' + word(BigInt(owner)) }, 'latest']));
  const q = await client.quote('shield', 1n);
  // the shield pays the chain's own fee out of what it carries, so the address needs the leader's sweep fee AND that: both are counted before anything is signed
  const minUnits = typeof q.minUnits === 'bigint' ? q.minUnits : 0n;
  let qq = null;
  // the number a refusal names is never under what moving it takes: the chain's fee (when a quote has said it) and a hair over it
  const tooLittle = () => {
    const least = typeof qq?.fee === 'bigint' && qq.fee + 1n > minUnits ? qq.fee + 1n : minUnits, need = SW.moveMinimumWei(q.sweepFee ?? 0n, least);
    return Object.assign(new Error(`stealth: too little TAC at this address: moving it takes at least ${tacUp(need)} TAC, for the leader\u2019s fee and the chain\u2019s`), { held, sweepFee: q.sweepFee, minUnits: least, need });
  };
  const fit = reshieldAmount(held, q.sweepFee ?? 0n, { minUnits });
  if (!fit) throw tooLittle();
  const want = units == null ? fit.units : BigInt(units);
  if (want <= 0n || want > fit.units) throw Object.assign(new Error('stealth: more than this address holds after the leader\u2019s fee'), { most: fit.units });
  qq = await client.quote('shield', want);
  if (typeof qq.arrives === 'bigint' && qq.arrives <= 0n) throw tooLittle();   // the shield would be refused: its fee takes all of it
  const sh = await client.shield(want);
  const fee = BigInt(sh.sweepFee ?? 0n), value = sh.permitValue(fee);
  if (value > held) throw Object.assign(new Error('stealth: the leader\u2019s fee rose past what this address holds; try again'), { held, sweepFee: fee });
  if (typeof back === 'function') { back = await back(want); if (!isBack(back)) throw new Error('stealth: back is a 32-byte commitment'); }
  const inbox = await sh.inbox(back);
  const { domainSeparator, nonce } = await permitFields(rpcCall, owner, token);
  const deadline = BigInt(now() + deadlineSecs);
  const sig = await signPermitWith(hit.stealthPrivateKey, domainSeparator, { owner, spender: inbox, value, nonce, deadline });
  const permit = { owner: owner.toLowerCase(), fee: String(fee), deadline: String(deadline), v: Number(sig.v), r: sig.r, s: sig.s, back: '0x' + strip(back).toLowerCase() };
  const submitted = sh.submit({ ...submitOpts, back: permit.back, permit, onStatus });
  return { units: want, fee, value, permit, inbox, deposit: sh.deposit, submitted, arrives: typeof qq.arrives === 'bigint' ? qq.arrives : null, chainFee: typeof qq.fee === 'bigint' ? qq.fee : null };
}

const BURN = '0x000000000000000000000000000000000000dead';

/// A transaction the one-time key signs sending all its ETH (less the gas) to `to`. `gas` is estimated: a first payment to an empty address costs
/// more than 21,000 on networks that charge for a new account (Sepolia's EIP-8037 asked 204,600). → { raw, txHash, value, gas, maxFeePerGas }.
/// `chainId` is the chain the page signs for, given by the page and never taken from the node (a node that named another chain would have the key sign
/// a transaction for it); the node has to agree before anything is signed. `to` may not be the zero address or the usual burn address.
export async function sweepEthTx({ rpcCall, hit, to, chainId, tipWei = 10n ** 8n, feeHeadroom = 2n }) {
  if (chainId == null || !/^\d+$/.test(String(chainId))) throw new Error('stealth: the chain to sign for is needed');
  const cid = BigInt(chainId);
  const from = SW.checksum(hit.stealthAddress), dest = SW.checksum(to);
  if (dest.toLowerCase() === from.toLowerCase()) throw new Error('stealth: send it to another address');
  if (/^0x0{40}$/i.test(dest) || dest.toLowerCase() === BURN) throw new Error('stealth: that address burns the ETH: type the address of a wallet');
  const [bal, nonce, block, net] = await Promise.all([
    rpcCall('eth_getBalance', [from, 'latest']).then(big),
    rpcCall('eth_getTransactionCount', [from, 'pending']).then((x) => Number(big(x))),
    rpcCall('eth_getBlockByNumber', ['latest', false]),
    rpcCall('eth_chainId', []).then(big),
  ]);
  if (net !== cid) throw new Error('stealth: the node is on another chain than this page signs for, so nothing was signed');
  const base = big(block?.baseFeePerGas ?? '0x0'), maxFeePerGas = base * feeHeadroom + tipWei;
  const poor = (need) => Object.assign(new Error('stealth: too little ETH at this address to pay its own gas'), { bal, need });
  if (bal === 0n) throw poor(null);
  // estimated with a value, so a first payment to an empty address is priced as one (a zero-value call creates no account)
  const gas = big(await rpcCall('eth_estimateGas', [{ from, to: dest, value: '0x1' }, 'latest']).catch((e) => { throw /insufficient funds/i.test(String(e?.message || e)) ? poor(null) : e; }));
  const value = bal - gas * maxFeePerGas;
  if (value <= 0n) throw poor(gas * maxFeePerGas);
  const tx = makeEvmTx({ secp, keccak256: keccak_256 }).signEip1559({ chainId: cid, nonce, maxPriorityFeePerGas: tipWei, maxFeePerGas, gasLimit: gas, to: dest, value, data: '0x' }, strip(hit.stealthPrivateKey));
  return { raw: tx.raw, txHash: tx.txHash, value, gas, maxFeePerGas, from };
}

// The gas kept back for a deposit into the ETH pay pool from a one-time address: about 373,000 is used on mainnet (12-06) and the signer asks for its
// estimate and a tenth more. What is kept back and not spent stays at the address, so it is kept small: the signer pays less than its usual fee when that
// is all there is (never under the base fee and tip), and a deposit the fee went past while it was proved is sized again (stealth-inbox.js depositEth).
export const DEPOSIT_GAS = 420_000n;

// What a one-time address can deposit into the ETH pay pool: its balance less DEPOSIT_GAS at the base fee and a quarter plus the tip, rounded down to a
// whole 10^12 wei (what is left over, with the gas not used, stays at the address). → { amount, fee }, amount 0n when the fee takes it all.
export async function depositRoom({ rpcCall, address, tipWei = 10n ** 8n }) {
  const [bal, block] = await Promise.all([rpcCall('eth_getBalance', [SW.checksum(address), 'latest']).then(big), rpcCall('eth_getBlockByNumber', ['latest', false])]);
  const base = big(block?.baseFeePerGas ?? '0x0'), fee = DEPOSIT_GAS * (base + base / 4n + tipWei);
  const room = bal > fee ? bal - fee : 0n;
  return { amount: room - (room % 10n ** 12n), fee, bal };
}

// The one-time address as a wallet signer (evm-pool-wallet.js `signer`): send({ to, data, value }) prices the call (eth_estimateGas), refuses one
// its balance cannot pay with the gas, signs it with the one-time key (EIP-1559, for `chainId`) and sends it raw. → the transaction hash.
export function oneTimeSigner({ rpcCall, hit, chainId, tipWei = 10n ** 8n, feeHeadroom = 2n }) {
  if (chainId == null || !/^\d+$/.test(String(chainId))) throw new Error('stealth: the chain to sign for is needed');
  const cid = BigInt(chainId), from = SW.checksum(hit.stealthAddress);
  return {
    address: from,
    async send({ to, data = '0x', value = 0n }) {
      const v = BigInt(value);
      const [bal, nonce, block, net] = await Promise.all([
        rpcCall('eth_getBalance', [from, 'latest']).then(big),
        rpcCall('eth_getTransactionCount', [from, 'pending']).then((x) => Number(big(x))),
        rpcCall('eth_getBlockByNumber', ['latest', false]),
        rpcCall('eth_chainId', []).then(big),
      ]);
      if (net !== cid) throw new Error('stealth: the node is on another chain than this page signs for, so nothing was signed');
      const base = big(block?.baseFeePerGas ?? '0x0');
      const est = big(await rpcCall('eth_estimateGas', [{ from, to, data, value: '0x' + v.toString(16) }, 'latest']));
      const gas = est + est / 10n;
      // twice the base fee, or less when that is all the address has left after the value: never under the base fee now plus the tip
      let maxFeePerGas = base * feeHeadroom + tipWei;
      if (bal < v + gas * maxFeePerGas) maxFeePerGas = bal > v ? (bal - v) / gas : 0n;
      if (maxFeePerGas < base + tipWei) throw Object.assign(new Error('stealth: too little ETH at this address to pay its own gas'), { bal, need: v + gas * (base + tipWei), poor: true });
      const tx = makeEvmTx({ secp, keccak256: keccak_256 }).signEip1559({ chainId: cid, nonce, maxPriorityFeePerGas: tipWei, maxFeePerGas, gasLimit: gas, to: SW.checksum(to), value: v, data }, strip(hit.stealthPrivateKey));
      return rpcCall('eth_sendRawTransaction', [tx.raw]);
    },
  };
}

/// The one-time private key of a payment found earlier, from what is kept of it (its ephemeral key and address): the page keeps no private key, it
/// derives this again when one is needed. Throws if these keys do not open that address.
export function oneTimeKey({ pView, pSpend }, ephemeralPublicKey, stealthAddress) {
  const sh = keccak_256(secp.getSharedSecret(strip(pView), strip(ephemeralPublicKey), true));
  const k = (BigInt(pSpend) + BigInt('0x' + hex(sh))) % N;
  const addr = SW.checksum(hex(keccak_256(secp.ProjectivePoint.BASE.multiply(k).toRawBytes(false).slice(1)).slice(12)));
  if (addr !== SW.checksum(stealthAddress)) throw new Error('stealth: these keys do not open that address');
  return '0x' + word(k);
}

/// What is kept of a payment (no private key): { stealthAddress, ephemeralPublicKey, viewTag, token, amount (string), tx, block }, and scheme: 3 for
/// an ERC-8441 one (stealth-receive-pq.js), whose one-time key comes from the post-quantum keys.
export const keptOf = (h) => ({ stealthAddress: SW.checksum(h.stealthAddress), ephemeralPublicKey: h.ephemeralPublicKey, viewTag: h.viewTag, token: h.token ?? null, amount: h.amount == null ? null : String(h.amount), tx: h.tx ?? null, block: h.block ?? null, ...(Number(h.scheme) === 3 ? { scheme: 3 } : {}) });
