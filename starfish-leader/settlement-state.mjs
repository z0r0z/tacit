import { calldata, hexOf } from './abi.mjs';

// A lagging endpoint can show a different parent even when nobody has landed.
// Restart the whole observation on failover. settle continues if nobody answers.
export async function settlementStillCurrent(rpc, blocks, candidateHeight, preState) {
  const until = performance.now() + 18_000;
  let last = Error('no settlement endpoint');
  // Retry only after every endpoint failed. A complete answer ends the check immediately.
  for (const delay of [0, 500, 1000]) {
    if (performance.now() + delay >= until || !rpc.urls.length) break;
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    for (const url of rpc.urls) {
      const now = performance.now();
      if (now >= until) throw last;
      try { return await observe(rpc, url, blocks, candidateHeight, preState, Math.min(until, now + 5000)); }
      catch (error) { last = error; }
    }
  }
  throw last;
}

async function observe(rpc, url, blocks, candidateHeight, preState, deadline) {
  const ask = (method, params) => {
    const timeoutMs = Math.ceil(deadline - performance.now());
    if (timeoutMs <= 0) throw Error('settlement observation timed out');
    return rpc.ask(url, method, params, { tries: 0, timeoutMs });
  };
  const block = async tag => {
    const b = await ask('eth_getBlockByNumber', [tag, false]);
    if (typeof b?.number !== 'string' || !/^0x(0|[1-9a-f][0-9a-f]*)$/i.test(b.number) ||
        typeof b.hash !== 'string' || !/^0x[0-9a-f]{64}$/i.test(b.hash) ||
        (tag !== 'latest' && b.number !== tag)) throw Error('invalid settlement head');
    return b;
  };
  // Re-read the same number, even when the parent matched. A replacement
  // invalidates the whole observation. Retry once within this endpoint's budget.
  for (let attempt = 0; attempt < 2; attempt++) {
    const head = await block('latest');
    const current = await atBlock(ask, blocks, candidateHeight, preState, head.number);
    const again = await block(head.number);
    if (again.hash.toLowerCase() === head.hash.toLowerCase()) return current;
  }
  throw Error('settlement block changed twice');
}

async function atBlock(ask, blocks, candidateHeight, preState, tag) {
  const read = async (name) => {
    const data = hexOf(calldata('TacitBlocksV2', name, []));
    const value = await ask('eth_call', [{ to: blocks, data }, tag]);
    if (typeof value !== 'string' || !/^0x[0-9a-f]{64}$/i.test(value)) throw Error('invalid settlement ' + name);
    return value;
  };
  if ((await read('state')).toLowerCase() === preState.toLowerCase()) return true;
  const height = BigInt(await read('height'));
  if (height >= 1n << 64n) throw Error('invalid settlement height');
  return height < BigInt(candidateHeight);
}
