// The tripwire card's live check: where its lock output, its trigger coin and its trigger transaction stand on Bitcoin right now, read-only. `get(path)` is one read of an
// esplora path ('/tx/<txid>') that answers { value } or throws an error carrying the explorer's `status` (404: it does not know that transaction); app.js gives it
// the site's esplora route (esplora-route.js), so these reads go the way every other Bitcoin read on the site goes. Nothing here writes anything.
// A transaction is always read in full ('/tx/<txid>', which carries its own status) and never through '/tx/<txid>/status': the site's relay answers {"confirmed":false} there
// for a txid it has never seen, which would read as "in the mempool".

const TXID = /^[0-9a-f]{64}$/;
const known = (id) => TXID.test(String(id || ''));

// a transaction: none (not seen), mempool, or confirmed in a block; `tx` is the explorer's own record of it
export async function txState(get, txid) {
  if (!known(txid)) return { state: 'unset' };
  try {
    const { value: t } = await get(`/tx/${txid}`);
    if (!t || typeof t !== 'object' || !Array.isArray(t.vout)) return { state: 'error' };
    const s = t.status;
    return s?.confirmed ? { state: 'confirmed', block: s.block_height ?? null, time: s.block_time ?? null, tx: t } : { state: 'mempool', tx: t };
  } catch (e) {
    return e?.status === 404 ? { state: 'none' } : { state: 'error' };
  }
}

// an output: unspent, or spent by which transaction (and whether that is confirmed, in which block)
export async function spendState(get, txid, vout) {
  if (!known(txid) || !Number.isInteger(vout) || vout < 0) return { state: 'unset' };
  try {
    const { value: o } = await get(`/tx/${txid}/outspend/${vout}`);
    if (!o?.spent) return { state: 'unspent' };
    return { state: o.status?.confirmed ? 'spent-confirmed' : 'spent-mempool', by: o.txid, block: o.status?.block_height ?? null };
  } catch (e) {
    return e?.status === 404 ? { state: 'none' } : { state: 'error' };
  }
}

// the funding transaction: seen or not, and whether its output pays the lock address and how much
export async function fundingState(get, txid, vout, address) {
  const { tx, ...base } = await txState(get, txid);
  if (!tx) return base;
  const out = tx.vout[vout];
  return { ...base, pays: !!out && out.scriptpubkey_address === address, sats: out?.value ?? null };
}

// the trigger transaction: seen or not, and whether it really spends the trigger coin the card is waiting on
export async function triggerState(get, txid, coin) {
  const { tx, ...base } = await txState(get, txid);
  if (!tx) return base;
  const has = Array.isArray(tx.vin) && !!coin && tx.vin.some((v) => v?.txid === coin.txid && v?.vout === coin.vout);
  return { ...base, spendsCoin: has };
}

// a spend of the lock output: opened (one 64-byte key-path signature) or refunded (the script path)
export async function sweepKind(get, txid, vin) {
  try {
    const { value: t } = await get(`/tx/${txid}`);
    const w = t?.vin?.[vin]?.witness;
    if (Array.isArray(w) && w.length === 1 && String(w[0]).length === 128) return 'opened';
    if (Array.isArray(w) && w.length >= 3) return 'refunded';
  } catch { /* unknown */ }
  return 'spent';
}

// everything the card shows, in one pass. -> { at, funding, coin, trigger, sweep }
export async function checkWatch(get, w, now = () => Date.now()) {
  const fv = Number.isInteger(w.fundingVout) ? w.fundingVout : 0;
  const [funding, coin, trigger] = await Promise.all([
    fundingState(get, w.fundingTxid, fv, w.lockAddress),
    spendState(get, w.coin?.txid, w.coin?.vout),
    triggerState(get, w.triggerTxid, w.coin),
  ]);
  let sweep = { state: 'unset' };
  if (funding.state === 'confirmed' || funding.state === 'mempool') {
    sweep = await spendState(get, w.fundingTxid, fv);
    if (sweep.state === 'spent-confirmed' || sweep.state === 'spent-mempool') {
      const o = await get(`/tx/${w.fundingTxid}/outspend/${fv}`).then((r) => r.value).catch(() => null);
      sweep.kind = await sweepKind(get, sweep.by, o?.vin ?? 0);
    }
  }
  // explorers lag one another: when the planned trigger is seen and does spend the coin, the coin row follows it instead of saying "unspent"
  if (coin.state === 'unspent' && (trigger.state === 'mempool' || trigger.state === 'confirmed') && trigger.spendsCoin) {
    Object.assign(coin, { state: trigger.state === 'confirmed' ? 'spent-confirmed' : 'spent-mempool', by: w.triggerTxid, block: trigger.block ?? null });
  }
  // the coin spent by some other transaction than the planned trigger is worth saying
  if ((coin.state === 'spent-confirmed' || coin.state === 'spent-mempool') && known(w.triggerTxid) && coin.by !== w.triggerTxid) coin.other = true;
  return { at: now(), funding, coin, trigger, sweep };
}

// ---- what the card says of that, in words: [{ key, label, text, tone, ref }]
const when = (s) => (s.block ? `in block ${s.block.toLocaleString('en-US')}` : 'in a block');
export function watchRows(r, w) {
  const f = r.funding, c = r.coin, t = r.trigger, s = r.sweep;
  const rows = [];
  rows.push({ key: 'funding', label: 'Lock output',
    text: f.state === 'confirmed' ? `funded, confirmed ${when(f)}${f.pays === false ? ' (but it does not pay the lock address: check the data file)' : ''}`
      : f.state === 'mempool' ? 'funded, seen in the mempool: waiting for a block'
      : f.state === 'none' ? 'not seen on the chain yet'
      : f.state === 'unset' ? 'not set yet' : 'could not be read right now',
    tone: f.state === 'confirmed' ? 'done' : f.state === 'mempool' ? 'active' : 'pending', ref: { tx: w.fundingTxid } });
  rows.push({ key: 'coin', label: 'Trigger coin',
    text: c.state === 'unspent' ? 'still unspent: waiting to be spent'
      : c.state === 'spent-mempool' ? `spent, in the mempool${c.other ? ' by a transaction that is not the planned one' : ''}`
      : c.state === 'spent-confirmed' ? `spent ${when(c)}${c.other ? ' by a transaction that is not the planned one' : ''}`
      : c.state === 'none' ? 'not found: check the data file'
      : c.state === 'unset' ? 'not set yet' : 'could not be read right now',
    tone: c.state === 'spent-confirmed' ? 'done' : c.state === 'spent-mempool' ? 'active' : 'pending', ref: { tx: w.coin?.txid } });
  rows.push({ key: 'trigger', label: 'Trigger spend',
    text: (t.state === 'confirmed' || t.state === 'mempool') && t.spendsCoin === false ? 'a transaction with this id is on the chain, but it does not spend the trigger coin: check the data file'
      : t.state === 'confirmed' ? `confirmed ${when(t)}; ${w.minConfs || 2} confirmations are needed, the block and ${(w.minConfs || 2) - 1} after it`
      : t.state === 'mempool' ? 'sent, seen in the mempool'
      : t.state === 'none' ? 'not sent yet'
      : t.state === 'unset' ? 'not set yet' : 'could not be read right now',
    tone: t.spendsCoin === false ? 'pending' : t.state === 'confirmed' ? 'done' : t.state === 'mempool' ? 'active' : 'pending', ref: { tx: w.triggerTxid } });
  rows.push({ key: 'sweep', label: 'Lock output spent',
    text: s.state === 'spent-confirmed' ? `${s.kind === 'opened' ? 'opened and swept' : s.kind === 'refunded' ? 'taken back through the refund leaf' : 'spent'} ${when(s)}`
      : s.state === 'spent-mempool' ? `${s.kind === 'opened' ? 'opened and swept' : s.kind === 'refunded' ? 'taken back through the refund leaf' : 'spent'}, in the mempool`
      : s.state === 'unspent' ? 'not yet'
      : s.state === 'unset' ? 'after the lock is funded' : 'could not be read right now',
    tone: s.state === 'spent-confirmed' ? 'done' : s.state === 'spent-mempool' ? 'active' : 'pending', ref: { tx: s.by || null } });
  return rows;
}

// the card's steps with the live reads laid over them: a step that carries a `watch` key takes its state (and block) from the reads; the others stay as the data file has them.
// Only while the demo is running: a finished demo shows its file as it is.
export function overlay(steps, r, w) {
  const tx = { funding: w.fundingTxid, trigger: w.triggerTxid };
  return steps.map((s) => {
    const x = s.watch && r[s.watch];
    if (!x) return s;
    if (s.watch === 'sweep') {
      if (x.state === 'spent-confirmed') return { ...s, state: 'done', btc: { tx: x.by, block: x.block }, live: true };
      if (x.state === 'spent-mempool') return { ...s, state: 'active', note: 'seen in the mempool', btc: { tx: x.by }, live: true };
      return s;
    }
    if (x.pays === false || x.spendsCoin === false) return s; // a transaction that is not the one the card is about says nothing about its steps
    if (x.state === 'confirmed') return { ...s, state: 'done', btc: { tx: tx[s.watch], block: x.block }, live: true };
    if (x.state === 'mempool') return { ...s, state: 'active', note: 'seen in the mempool, waiting for a block', btc: { tx: tx[s.watch] }, live: true };
    return s;
  });
}
