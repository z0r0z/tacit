// Completes a deposit box of this wallet (ETH, TAC, DAI or wstETH) into Starfish: the Receive tab's box and the Tornado move's box.
//
// The relay's way is the default and the private one: the relay sends the completion, pays its gas and takes its tip out of the box, and the box is its
// own refund address, so no Ethereum account is named anywhere. If the relay cannot be reached, or the owner asks for it, the connected wallet may send the
// completion instead: it pays the gas and the transaction shows that wallet, so that road is asked about first and is never taken on its own.
const UNIT = 10n ** 10n;
const said = (message, extra = {}) => Object.assign(new Error(message), extra);
const show = (wei) => { const s = (Number(wei) / 1e18).toFixed(6).replace(/0+$/, '').replace(/\.$/, ''); return s === '' || s === '0' ? '0' : s; };

/// w: the wallet (completeBox). index: the box's index in it. address: the box. held: what it holds now, in wei.
/// quote(): the relay's { relay, tip } or a throw. submit(data, { onSent }): hands the signed call to the relay, answers its transaction hash.
/// room: wei Starfish takes now, or null. self: complete from the connected wallet (asks first). auto: never ask, so a relay that is down just ends it.
/// confirm(text): true to go on (the answer may be a promise). spend: the wallet's own question before it proves (optional).
/// maxFee: the most Starfish fee, in units, the owner agreed to where it is over the wallet's share-of-amount limit (optional). → what the wallet's completeBox answers.
export async function completeEthBox({ w, index, address, held, asset = 1, sym = 'ETH', quote, submit, room = null, self = false, auto = false, confirm = () => false, spend = null, maxFee = null, say = () => {}, onStage = () => {}, read = undefined }) {
  held = BigInt(held);
  let q = null, down = '';
  if (!self) { try { q = await quote(); } catch (e) { down = String(e?.message || 'The relay is not answering right now.'); } }
  const extra = { refund: address, timeoutMs: 1, onStage, ...(read ? { read } : {}), ...(spend ? { confirm: spend } : {}), ...(maxFee == null ? {} : { maxTip: maxFee }) };
  if (q) {
    const units = (held - q.tip) / UNIT;
    if (held <= q.tip || units <= 0n) throw said(`The box holds ${show(held)} ${sym} and the relay takes ${show(q.tip)}. It waits here until gas comes down.`);
    if (room != null && units * UNIT > room) throw said(`Starfish has room for ${show(room)} ${sym} right now. Your ${sym} waits in your box until there is room.`);
    if (q.tip * 20n > held && (auto || !(await confirm(`Gas is high: the relay takes ${show(q.tip)} of the ${show(held)} ${sym} in your box. Continue?`)))) throw said(`Your ${sym} stays in your box. Press again whenever you like.`);
    say('Proving on this device…');
    return w.completeBox(index, asset, units, { ...extra, onStage: (stage, info = {}) => onStage(stage, { ...info, relay: true }), tip: q.tip, tipTo: q.relay, submit: (data) => submit(data, { onSent: () => say('Sent. Waiting for Ethereum to confirm…') }) });
  }
  if (auto) throw said(down || 'The relay is not answering right now.');
  const units = held / UNIT;
  if (units <= 0n) throw said('The box is empty.');
  if (room != null && units * UNIT > room) throw said(`Starfish has room for ${show(room)} ${sym} right now. Your ${sym} waits in your box until there is room.`);
  const why = self ? 'You chose to complete this from your connected wallet.' : `${down}\n\nYou can complete this from your connected wallet instead.`;
  if (!(await confirm(`${why}\n\nThat wallet sends the transaction and pays its gas, so its address shows on this deposit. Waiting for the relay keeps it private. Continue with your wallet?`))) {
    throw said(self ? `Nothing was sent. Your ${sym} stays in your box.` : `${down} Your ${sym} stays in your box. Press again when the relay is back.`);
  }
  say('Proving on this device…');
  return w.completeBox(index, asset, units, extra);
}
