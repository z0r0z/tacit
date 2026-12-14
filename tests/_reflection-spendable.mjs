// A note a fold leaves live must keep its point: a later spend of a note without one stops the assembler at that block ("live spend has no
// known coords"). Run after a generator's own fold: every live note has coordinates that hash to what the live set holds, and the named
// outputs of the folded transaction are then spent by a transaction in the next block, which retires exactly them.
export async function assertSpendable({ pool, state, coords, header, tx, vouts, height }) {
  const fail = (why) => { console.error(`FATAL: ${why}`); process.exit(1); };
  for (const [key, hash] of state._acc.live.triples()) {
    const co = coords.get(String(key).toLowerCase()) || coords.get(key);
    if (!co || pool.commitmentHash(co.cx, co.cy).toLowerCase() !== String(hash).toLowerCase()) fail(`a live note has no coordinates: ${key}`);
  }
  if (!vouts.length) return;
  for (const vout of vouts) if (!state._acc.live.get(pool.outpointKey(tx.txid, vout))) fail(`output ${vout} was expected live and is not`);
  const live = state.counts().live;
  const spend = { txData: tx.txData, txid: '0x' + 'cd'.repeat(32), vins: vouts.map((vout) => ({ prevTxid: tx.txid, vout })), env: null };
  await pool.assembleReflectionScanInput(state, { anchorHeight: height + 1, headers: ['0x' + Buffer.from(header).toString('hex')], blocks: [{ txs: [spend] }] }, coords);
  if (state.counts().live !== live - vouts.length) fail(`spending outputs ${vouts.join(', ')} did not retire them`);
}
