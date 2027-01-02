// Private ETH from a swap of BTC, sent on to an Ethereum address once it has arrived (the /btc/ page's "Receive as"): the address checked, the relay's fee
// read before anything is asked, then the note that the swap's claim made (exactly the swap's amount) withdrawn to the address by the relay (the pool
// module's unwrap, as the tETH page withdraws). A choice made for a swap is kept in this browser by key and swap, so a page opened again carries it out.
//
//   checkAddress(text)                       -> { ok, address } | { ok: false, why }      an Ethereum address, its checksum checked when it has one
//   const p = makePayout({ getUx })
//   p.tacitAddress(priv)                     -> the Ethereum address the Tacit key makes (the wallet sheet's; its key can be exported there)
//   p.quote(units)                           -> { fee, net }   pool units (1e-8 ETH): the relay's fee of the withdrawal, and what arrives
//   p.send({ key, units, to, from?, again?, onNote? })    -> { txHash, fee, net }
//        onNote(id) names the note it is about to spend. A try whose end was not seen (`unsure` on its error) may still be carried out, so the next try of the same payment is given
//        that id as `from`: that note and no other is spent, and once it is gone the error is `left` and nothing is sent, for another note would pay a second time.
//        `again`: a retry of a record that does not name its note takes one of exactly the amount, or none.
//   p.sendOnce({ key, units, to })           -> the same, with the note of an unfinished try kept in this browser by address and amount
//   p.largest(key)                           -> the most one withdrawal takes (the largest private ETH amount), pool units
//   p.want(pub, id) / p.choose(pub, id, rec) / p.drop(pub, id)    the choice kept for a swap: { to, at, state: 'waiting' | 'sending' | 'sent' | 'failed' | 'left', from?, tx?, why? }
import { keccak_256, secp, sha256 } from '/vendor/tacit-deps.min.js';
import { makeEvmAccount } from '/evm-account.js';

const KEY = 'tacit-btc-payout-v1:';
const KEEP_MS = 14 * 86400e3;
const ETH_ID = '3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34';
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

// EIP-55: an address in one case is taken as written; one in mixed case must carry its checksum (a mistyped character fails it)
export function checksummed(addr) {
  const a = String(addr).replace(/^0x/i, '').toLowerCase();
  const h = hex(keccak_256(new TextEncoder().encode(a)));
  return '0x' + [...a].map((c, i) => (parseInt(h[i], 16) >= 8 ? c.toUpperCase() : c)).join('');
}
export function checkAddress(text) {
  const t = String(text || '').trim();
  if (!t) return { ok: false, why: 'Enter an Ethereum address.' };
  if (/^(bc1|tb1|[13][a-km-zA-HJ-NP-Z1-9]{20,})/i.test(t)) return { ok: false, why: 'That is a Bitcoin address. This sends ETH: enter an Ethereum address (0x…).' };
  if (/\.eth$/i.test(t)) return { ok: false, why: 'Enter the address itself (0x…), not a name.' };
  if (!/^0x[0-9a-fA-F]{40}$/.test(t)) return { ok: false, why: 'An Ethereum address is 0x and 40 letters and digits.' };
  const body = t.slice(2);
  if (/^0+$/.test(body)) return { ok: false, why: 'That is the zero address: nothing sent there can be spent.' };
  const mixed = body !== body.toLowerCase() && body !== body.toUpperCase();
  if (mixed && checksummed(t) !== t) return { ok: false, why: 'That address fails its checksum: a character is wrong. Copy it again.' };
  return { ok: true, address: checksummed(t) };
}

const readAll = (pub) => { try { const m = JSON.parse(localStorage.getItem(KEY + pub) || '{}'); return m && typeof m === 'object' ? m : {}; } catch { return {}; } };
const writeAll = (pub, m) => { try { localStorage.setItem(KEY + pub, JSON.stringify(m)); } catch { /* the choice is then only this visit's */ } };

export function makePayout({ getUx }) {
  let acct = null;
  const account = () => (acct ||= makeEvmAccount({ secp, keccak256: keccak_256, sha256 }));
  const tacitAddress = (priv) => checksummed(account().deriveEvmAccount(Uint8Array.from(priv), 'mainnet').address);

  // (an amount no note equals is taken out of a larger one, which costs the relay more: the amounts are known once `largest` has read them)
  let amounts = null;
  async function quote(units) {
    const ux = await getUx(), v = BigInt(units);
    const minFee = await ux.quoteOpFee('cETH', !amounts || amounts.includes(v) ? 'unwrap' : 'sendunwrap');
    const { fee, net } = ux.quoteUnwrapFee(v, 'cETH', { minFee });
    return { fee: BigInt(fee), net: BigInt(net) };
  }

  // The key's ETH notes. The pool module names an asset with its 0x (the swap's pair client reads it the same way: fastbridge-evm.js lc); a page that named
  // it bare found none, and a withdrawal waited for ever on a note that was there (the canary of 11-25).
  const ethNotes = (byAsset) => {
    const at = byAsset && (byAsset[`0x${ETH_ID}`] || byAsset[ETH_ID]);
    return (at && at.notes) || [];
  };
  // The swap's note: one of exactly its amount (the claim makes one), withdrawn whole by the relay, which takes its fee from it; what arrives is the rest.
  // With no note of that amount (another page merged or spent it), the amount is withdrawn from the smallest note that holds it, and the rest stays private.
  const idOf = (n) => String(n.leaf || n.cx || '').toLowerCase() || null;
  async function send({ key, units, to, from = null, again = false, onNote = null }) {
    const chk = checkAddress(to);
    if (!chk.ok) throw new Error(chk.why);
    const ux = await getUx(), priv = Uint8Array.from(key.priv), want = BigInt(units);
    const { byAsset } = await ux.balance(priv, { bridge: false, cbtc: false });
    const notes = ethNotes(byAsset), held = notes.reduce((s, n) => s + BigInt(n.value), 0n);
    const note = from ? notes.find((n) => idOf(n) === from)
      : notes.find((n) => BigInt(n.value) === want) || (again ? null : notes.filter((n) => BigInt(n.value) > want).sort((a, b) => (BigInt(a.value) < BigInt(b.value) ? -1 : 1))[0]);
    if (!note) {
      if (from || (again && held >= want)) throw Object.assign(new Error('this ETH has already left your private balance'), { left: true });
      throw Object.assign(new Error(held >= want ? 'your private ETH is in smaller amounts than this swap: send it from the tETH page' : 'the swap’s ETH is not in your private balance yet'), { retry: held < want });
    }
    onNote?.(idOf(note));
    let taken = false;
    const waitOpts = { onJob: () => { taken = true; } };
    const unsure = (cause) => Object.assign(new Error('the relay has not confirmed this withdrawal yet, and it may still go through'), { unsure: true, cause });
    let r;
    try {
      r = BigInt(note.value) === want ? await ux.unwrap({ note, walletPriv: priv, recipient: chk.address, waitOpts }) : await ux.sendUnwrap({ note, walletPriv: priv, recipient: chk.address, amount: want, waitOpts });
    } catch (e) {
      // it landed, and only the memo of what stays private could not be read back
      if (e?.settleResult?.txHash) return { txHash: e.settleResult.txHash, fee: 0n, net: 0n };
      // nothing went out when the relay never took it, or says that its job failed before it was broadcast
      const over = (!taken && !e?.unanswered) || (/^settle failed: /.test(e?.message || '') && !e.broadcastHashes);
      throw over ? e : unsure(e);
    }
    if (r.status && r.status !== 'settled') throw unsure();
    return { txHash: r.txHash || null, fee: BigInt(r.fee ?? 0n), net: BigInt(r.net ?? 0n) };
  }
  async function sendOnce({ key, units, to }) {
    const pub = key.pubHex, id = `send:${String(to).toLowerCase()}:${units}`, was = want(pub, id);
    try {
      const r = await send({ key, units, to, from: was?.from || null, onNote: (from) => choose(pub, id, { to, state: 'sending', from }) });
      drop(pub, id);
      return r;
    } catch (e) { if (!e?.unsure) drop(pub, id); throw e; }
  }

  // the most one withdrawal takes: the largest of the key's private ETH amounts (pool units)
  async function largest(key) {
    const ux = await getUx();
    const { byAsset } = await ux.balance(Uint8Array.from(key.priv), { bridge: false, cbtc: false });
    amounts = ethNotes(byAsset).map((n) => BigInt(n.value));
    return ethNotes(byAsset).reduce((m, n) => (BigInt(n.value) > m ? BigInt(n.value) : m), 0n);
  }

  const want = (pub, id) => { const r = readAll(pub)[id]; return r && Date.now() - Number(r.at || 0) < KEEP_MS ? r : null; };
  const choose = (pub, id, rec) => { const m = readAll(pub); m[id] = { at: Date.now(), ...(m[id] || {}), ...rec }; writeAll(pub, m); return m[id]; };
  const drop = (pub, id) => { const m = readAll(pub); delete m[id]; writeAll(pub, m); };
  return { tacitAddress, quote, send, sendOnce, largest, want, choose, drop, checkAddress };
}
