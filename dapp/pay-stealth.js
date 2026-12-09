// The Withdraw form's one-time address option on /pay/eth/ (ERC-5564): which way a typed recipient goes, what the form says of it, what the relay is asked to
// price, and the words. The page (dapp/pay/eth/index.html, formWithdraw) draws the form and sends; evm-pool-wallet.js withdrawStealth makes the payment:
// one withdraw-and-call whose escrow pays a fresh address derived from the recipient's meta-address and announces it on the ERC-5564 Announcer in the same
// transaction, so the announcement's caller is the escrow and no wallet of the sender's. A one-time address is for Ethereum here, as the recipient's Private
// receive (stealth-inbox.js) scans Ethereum's Announcer.
import { isMeta, isPqMeta, parseMeta, resolveTarget } from './stealth-withdraw.js';

// The gas the relay is asked to price for it: withdrawAndCall's 450,000 and 250,000 for each of the intent's two calls (the payment and the announcement).
// tests/pay-stealth-withdraw.test.mjs holds this equal to what the wallet asks for.
export const ONE_TIME_GAS = 450_000 + 250_000 * 2;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
export const isAddress = (s) => ADDRESS.test(String(s ?? '').trim());

export const WORDS = {
  look: 'Looking up their one-time address…',
  part: 'A one-time address is st:eth:0x and 132 more characters.',
  bad: 'That one-time address (st:eth:…) does not read. Copy it again, whole.',
  none: 'That address has not registered a one-time address (ERC-6538), so nothing can be sent to one. Ask them for their st:eth: address, or turn this off to withdraw to the address itself.',
  read: 'Could not read their one-time address just now. Try again in a moment.',
  pq: 'That is a post-quantum (ERC-8441) one-time address, which this page does not send to yet.',
  chain: 'One-time addresses are for Ethereum here.',
  how: 'It lands at a fresh address only their keys can find, so their own address is not linked to it.',
};

// Which way a typed recipient goes: 'meta' for a st:eth:0x… meta-address (a one-time payment whatever the option says), 'addr' for an 0x address with the
// option on (it pays what that address registered, ERC-6538), null for an ordinary withdrawal.
export const oneTimeWay = (raw, on) => {
  const v = String(raw ?? '').trim();
  return isMeta(v) ? 'meta' : on && ADDRESS.test(v) ? 'addr' : null;
};

// True when `raw` holds nothing of a meta-address any more: not a st:eth: one (whole, or a part of one being typed or fixed) and not a bare one. The option a pasted
// meta-address ticked is the address's doing, not the reader's, so the form unticks it once this is true (and never one the reader ticked).
export const metaLeft = (raw) => {
  const v = String(raw ?? '').trim();
  return !/^st:eth:/i.test(v) && oneTimeWay(v, false) !== 'meta';
};

// The registrations of the 0x addresses the form has asked after (ERC-6538), kept across its redraws so it does not ask at every keystroke. `get(key, ask)`: the answer for
// `key` as { state: 'wait' | 'ok' | 'none' | 'read' }, reading it through `ask()` (a promise of lookupTarget's answer) when it has not been read or its time is up.
// An answer found (or none) is trusted for `keep` ms. When that is up it STAYS where the form reads it while it is read again, so an address the form has already read does
// not go back to "Looking up…" with its button dark; a read that fails leaves it standing and is tried again after `retry` ms. A state of 'read' is the answer of an
// address that could not be read at all: it is asked again after `retry` ms (and reads as 'wait' while it is). `changed()` is told when an answer arrives.
export function registrations({ keep = 60_000, retry = 8_000, max = 40, now = Date.now, changed = () => {} } = {}) {
  const seen = new Map();
  return {
    get(key, ask) {
      const v = seen.get(key);
      if (v && (v.state === 'wait' || v.busy || now() - v.at < (v.state === 'read' ? retry : keep))) return v;
      const shown = v && (v.state === 'ok' || v.state === 'none') ? v : null;
      if (shown) shown.busy = true;
      else { seen.set(key, { state: 'wait', at: now() }); if (seen.size > max) seen.delete(seen.keys().next().value); }
      let read; try { read = Promise.resolve(ask()); } catch (e) { read = Promise.reject(e); }
      read.then((t) => ({ state: t?.ok ? 'ok' : t?.why || 'read' }), () => ({ state: 'read' })).then((n) => {
        if (shown && n.state === 'read') Object.assign(shown, { busy: false, at: now() - (keep - retry) });
        else seen.set(key, { state: n.state, at: now() });
        changed();
      });
      return shown || seen.get(key);
    },
  };
}

// What the form says of the recipient typed, before an amount: null (nothing to say: the form's ordinary checks speak), { err } for what is wrong,
// { wait } while the address's registration is read, { note } for a meta-address still being pasted, { ok: 'meta' | 'addr' } when it can be paid.
// `on`: the option is on; `reg`: what the lookup of an 0x address has said so far ({ state: 'wait' | 'ok' | 'none' | 'read' }), undefined if not asked yet.
export function recipientSays({ raw, on, chainId, reg }) {
  const v = String(raw ?? '').trim();
  if (!v) return null;
  const meta = isMeta(v), pq = !meta && isPqMeta(v), prefix = /^st:eth:/i.test(v);
  if (meta || pq || prefix) {
    if (chainId !== 1) return { err: WORDS.chain };
    if (pq) return { err: WORDS.pq };
    if (meta) { try { parseMeta(v); } catch { return { err: WORDS.bad }; } return { ok: 'meta' }; }
    return /^st:eth:(0x)?[0-9a-fA-F]{0,131}$/i.test(v) ? { note: WORDS.part } : { err: WORDS.bad };
  }
  if (!on || !ADDRESS.test(v)) return null;
  if (chainId !== 1) return { err: WORDS.chain };
  if (!reg || reg.state === 'wait') return { wait: WORDS.look };
  if (reg.state === 'none') return { err: WORDS.none };
  if (reg.state !== 'ok') return { err: WORDS.read };
  return { ok: 'addr' };
}

// What `raw` pays: { ok: true, meta, from: 'meta' | 'registry' }, or { ok: false, why: 'bad' | 'none' | 'read', text }. A meta-address is read on the spot; an
// address's registration is read from the ERC-6538 registry through `rpc(method, params)`. Never falls back to an ordinary withdrawal: the caller says so.
export async function lookupTarget(raw, rpc) {
  const v = String(raw ?? '').trim();
  if (isMeta(v)) {
    try { return { ok: true, meta: parseMeta(v).meta, from: 'meta' }; } catch { return { ok: false, why: 'bad', text: WORDS.bad }; }
  }
  if (!ADDRESS.test(v)) return { ok: false, why: 'bad', text: WORDS.bad };
  let t;
  try { t = await resolveTarget(v, rpc); } catch { return { ok: false, why: 'read', text: WORDS.read }; }
  return t.meta ? { ok: true, meta: t.meta, from: 'registry' } : { ok: false, why: 'none', text: WORDS.none };
}

// A meta-address as the form's rows show it: st:eth:0x03aa01…e9bbd8
export const metaShort = (raw) => {
  const v = String(raw ?? '').trim().replace(/^st:eth:/i, '');
  return `st:eth:${v.slice(0, 10)}…${v.slice(-6)}`;
};
