// The order board for TacitGasRelay (contracts/src/TacitGasRelay.sol, dapp/gas-relay.js): a holder with no ETH signs an ORDER (a public swap or a
// pool entry paid for in TAC or the token spent) and posts it; the settle relay sends it and is paid the fee. An order is
// { order, signature, data, inPermit, feePermit, p2 }. It holds no secret: the signature authorises exactly this call, from this payer, once.
// The board checks what it can cheaply so the relay does not spend gas on junk: the shape, the deadline, that the call goes to an allowed
// target, that `data` is the signed call, and that the signature recovers to the payer (a contract wallet is not listed: the relay would have
// to simulate to know). The contract is the authority: the relay simulates before it sends.
//
// Storage (KV): gr:order:<digest> (the order, expiring with its deadline) and gr:index (a list of { id, at, until, c, p } newest last, capped;
// c is the posting client's keyed tag, p the payer). The list is served in turns, one order per client per turn, so one client's orders take
// one place in each turn rather than the whole page.
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, hexToBytes, concatBytes } from '@noble/hashes/utils';
import * as secp from '@noble/secp256k1';

// The address that signed `digest`: a 65-byte r, s, v signature, v as 0/1 or 27/28.
export function recoverSigner(digest, sigHex) {
  const sig = sigHex.replace(/^0x/, '');
  let v = parseInt(sig.slice(128, 130), 16);
  if (v >= 27) v -= 27;
  if (v !== 0 && v !== 1) throw new Error('bad recovery id');
  const pub = secp.Signature.fromCompact(sig.slice(0, 128)).addRecoveryBit(v).recoverPublicKey(digest).toRawBytes(false).slice(1);
  return '0x' + bytesToHex(keccak_256(pub).slice(12));
}

export const GAS_RELAY = { maxOrders: 200, maxData: 16384, minTtlSecs: 60, maxTtlSecs: 3600, perClientPerHour: 30, livePerClient: 10, livePerPayer: 4 };
export const GAS_RELAY_ADDR = '0x000000197E8f0B64463B2010e568fF42090Af88d';
export const GAS_TARGETS = [
  '0x000000000000FB114709235f1ccBFfb925F600e4', '0x0000006C96Afa6f1cD4DF8FE19bc0d8B6A6Cd7B5', '0x000000fA029Eaf69840C1490Bf9AA6C094794D5a',
  '0x000000e96fcFf90F220fa65F8b82C6114Cd1Cc30', '0x000000e66C32bEC739180A5eDeeB40A8225c5223', '0xe77D82b9A7B686ADc5F31F4cb83286981AC55FE4',
  '0x5650c850872bc89FC6E22CBB7a51b0e0DAC97198', '0x000000005dA3E3B73726af3c774Deeb9472D4992',
].map((a) => a.toLowerCase());
const TAC = '0xa1313eb9f3a445606d9583bcac3ebeb56a858279';
// The fee tokens the relay values (worker-relay CFG.gasRelayFeeTokens): WETH, USDC, USDT and wstETH, which the settle wallet converts, and TAC,
// which it holds. An order paying in another token is not listed, since no relay would send it.
export const GAS_FEE_TOKENS = ['0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
  '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0', TAC].map((a) => a.toLowerCase());

const H = /^0x[0-9a-fA-F]{64}$/, A = /^0x[0-9a-fA-F]{40}$/, S = /^0x[0-9a-fA-F]{130}$/, NUM = /^\d{1,78}$/, HEX = /^0x([0-9a-fA-F]{2})*$/;
const k = (...p) => keccak_256(concatBytes(...p));
const enc = (s) => new TextEncoder().encode(s);
const word = (x) => { const b = new Uint8Array(32); let n = BigInt(x); for (let i = 31; i >= 0; i--) { b[i] = Number(n & 0xffn); n >>= 8n; } return b; };
const addrWord = (a) => { const b = new Uint8Array(32); b.set(hexToBytes(a.slice(2)), 12); return b; };
const lc = (x) => String(x).toLowerCase();

const ORDER_TYPEHASH = k(enc('Order(address payer,address tokenIn,uint256 amountIn,address feeToken,uint256 fee,address tokenOut,uint256 minOut,address recipient,address target,bytes32 dataHash,uint64 deadline,uint256 nonce)'));
const DOMAIN_TYPEHASH = k(enc('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)'));
export const orderDigest = (o, relay = GAS_RELAY_ADDR, chainId = 1) => {
  const ds = k(DOMAIN_TYPEHASH, k(enc('TacitGasRelay')), k(enc('1')), word(chainId), addrWord(relay));
  const sh = k(ORDER_TYPEHASH, addrWord(o.payer), addrWord(o.tokenIn), word(o.amountIn), addrWord(o.feeToken), word(o.fee), addrWord(o.tokenOut), word(o.minOut), addrWord(o.recipient), addrWord(o.target), hexToBytes(o.dataHash.slice(2)), word(o.deadline), word(o.nonce));
  return k(new Uint8Array([0x19, 0x01]), ds, sh);
};

// The reason an order is refused, or null when the board will list it.
export function checkGasOrder(x, { relay = GAS_RELAY_ADDR, chainId = 1, now = Math.floor(Date.now() / 1000), cfg = GAS_RELAY } = {}) {
  try {
    if (!x || typeof x !== 'object') return 'not an order';
    const { order: o, signature, data, inPermit: ip, feePermit: fp, p2 } = x;
    if (!o || !A.test(o.payer) || !A.test(o.tokenIn) || !A.test(o.feeToken) || !A.test(o.tokenOut) || !A.test(o.recipient) || !A.test(o.target) || !H.test(o.dataHash)) return 'the order is malformed';
    for (const f of ['amountIn', 'fee', 'minOut', 'deadline', 'nonce']) if (!NUM.test(String(o[f]))) return 'the order is malformed';
    if (!S.test(signature || '')) return 'the signature is malformed';
    if (!HEX.test(data || '') || data.length > 2 + 2 * cfg.maxData) return 'the call is malformed or too large';
    for (const p of [ip, fp]) if (!p || !NUM.test(String(p.value)) || !NUM.test(String(p.deadline)) || (BigInt(p.deadline) !== 0n && (!/^\d+$/.test(String(p.v)) || !H.test(p.r) || !H.test(p.s)))) return 'a permit is malformed';
    if (p2 && p2.use && (!HEX.test(p2.sig || '') || !p2.batch || !Array.isArray(p2.batch.details) || p2.batch.details.length > 2)) return 'the Permit2 batch is malformed';
    // Every field a relay reads into the call must read: an entry it cannot read would sit on the board and fail for each relay in turn.
    if (p2 && p2.use && (!A.test(p2.batch.spender) || !NUM.test(String(p2.batch.sigDeadline))
      || p2.batch.details.some((d) => !d || !A.test(d.token) || !NUM.test(String(d.amount)) || !NUM.test(String(d.expiration)) || !NUM.test(String(d.nonce))))) return 'the Permit2 batch is malformed';
    if (BigInt(o.amountIn) === 0n || lc(o.tokenIn) === lc(o.tokenOut)) return 'the swap is empty';
    if (lc(o.feeToken) !== lc(o.tokenIn) && lc(o.feeToken) !== TAC) return 'the fee must be paid in TAC or the token spent';
    if (!GAS_FEE_TOKENS.includes(lc(o.feeToken))) return 'the fee must be paid in TAC, WETH, USDC, USDT or wstETH';
    if (!GAS_TARGETS.includes(lc(o.target))) return 'the call does not go to an allowed contract';
    const dl = Number(o.deadline);
    if (dl < now + cfg.minTtlSecs) return 'the deadline is too near';
    if (dl > now + cfg.maxTtlSecs) return 'the deadline is too far';
    if ('0x' + bytesToHex(keccak_256(hexToBytes(data.slice(2)))) !== lc(o.dataHash)) return 'the call is not the one signed';
    if (lc(recoverSigner(orderDigest(o, relay, chainId), signature)) !== lc(o.payer)) return 'the order is not signed by its payer';
    return null;
  } catch (e) { return `the order could not be read: ${e.message}`; }
}

// Orders in turns: each client (by tag, else by payer) in the order of its oldest waiting order, one order from each per turn, oldest first.
export function takeTurns(idx, limit) {
  const groups = new Map();
  for (const e of idx) { const g = e.c ? `c:${e.c}` : `p:${e.p || e.id}`; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(e); }
  const lists = [...groups.values()], out = [];
  for (let turn = 0; out.length < limit; turn++) {
    let any = false;
    for (const l of lists) { if (turn < l.length) { any = true; out.push(l[turn]); if (out.length >= limit) break; } }
    if (!any) break;
  }
  return out;
}

// Read-modify-write of a JSON list key under the store's lock when it has one (server/kv-store.mjs withJsonLock), so two posts at once
// cannot each write back a list that never saw the other's entry. `fn` gets the list and returns the list to keep.
export async function updateList(kv, key, fn) {
  const norm = (v) => (Array.isArray(v) ? v : []);
  if (typeof kv.withJsonLock === 'function') return kv.withJsonLock(key, [], async (cur) => fn(norm(cur)));
  let cur; try { cur = JSON.parse((await kv.get(key)) || '[]'); } catch { cur = []; }
  const out = await fn(norm(cur));
  await kv.put(key, JSON.stringify(out));
  return out;
}

// `funded(order)`, when given, reads whether the payer holds what the order spends (true, false, or null when the chain could not be read).
export function makeGasBoard({ kv, relay = GAS_RELAY_ADDR, chainId = 1, cfg = GAS_RELAY, now = () => Math.floor(Date.now() / 1000), funded = null } = {}) {
  const readIndex = async () => { const s = await kv.get('gr:index'); try { return JSON.parse(s || '[]') || []; } catch { return []; } };
  return {
    // `client` is the posting client's keyed tag (never an address); orders posted without one count only under their payer.
    async post(x, { client = null } = {}) {
      const why = checkGasOrder(x, { relay, chainId, now: now(), cfg });
      if (why) return { ok: false, error: why };
      const id = '0x' + bytesToHex(orderDigest(x.order, relay, chainId)), until = Number(x.order.deadline), payer = lc(x.order.payer);
      if (await kv.get(`gr:order:${id}`)) return { ok: true, id, existing: true };
      // what the board keeps is the order's own fields, not whatever else the request carried
      const stored = JSON.stringify({ order: x.order, signature: x.signature, data: x.data, inPermit: x.inPermit, feePermit: x.feePermit, p2: x.p2 });
      if (stored.length > 2 * cfg.maxData + 8192) return { ok: false, error: 'the order is too large' };
      // a payer short of what the order spends is not listed; an unreadable chain does not hold a post back (the relay simulates before it sends)
      if (funded && (await funded(x.order).catch(() => null)) === false) return { ok: false, error: 'the payer does not hold what the order spends' };
      let res = null;
      await updateList(kv, 'gr:index', (list) => {
        const idx = list.filter((e) => e.until > now());
        if (idx.some((e) => e.id === id)) res = { ok: true, id, existing: true };
        else if (idx.length >= cfg.maxOrders) res = { ok: false, error: 'the board is full, try again shortly' };
        else if (idx.filter((e) => e.p === payer).length >= cfg.livePerPayer) res = { ok: false, error: 'this payer has as many orders waiting as the board holds for one payer' };
        else if (client && idx.filter((e) => e.c === client).length >= cfg.livePerClient) res = { ok: false, error: 'you have as many orders waiting as the board holds for one client, try again shortly' };
        else { idx.push({ id, at: now(), until, c: client || null, p: payer }); res = { ok: true, id }; }
        return idx.slice(-cfg.maxOrders);
      });
      if (res.ok && !res.existing) await kv.put(`gr:order:${id}`, stored, { expirationTtl: Math.max(60, until - now() + 60) });
      return res;
    },
    async list(limit = 20) {
      const idx = takeTurns((await readIndex()).filter((e) => e.until > now()), limit), out = [];
      for (const e of idx) { const s = await kv.get(`gr:order:${e.id}`); if (s) { try { out.push({ id: e.id, ...JSON.parse(s) }); } catch { /* skip */ } } }
      return out;
    },
    // `by` ({ payer, nonce }), when given, is the order the relay reports used: the stored order has to be that one.
    async remove(id, by = null) {
      id = lc(id);
      if (by) {
        const s = await kv.get(`gr:order:${id}`);
        if (s) {
          let o = null; try { o = JSON.parse(s).order; } catch { o = null; }
          if (!o || lc(o.payer) !== lc(by.payer) || String(o.nonce) !== String(by.nonce)) return { ok: false, error: 'that order is not the one the relay reports used' };
        }
      }
      await kv.delete(`gr:order:${id}`);
      await updateList(kv, 'gr:index', (list) => list.filter((e) => e.id !== id).slice(-cfg.maxOrders));
      return { ok: true };
    },
  };
}
