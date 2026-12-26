// A node-backed stand-in for the explorer reads the points indexer makes (Blockscout's address logs, a transaction's logs, a transaction's internal
// transfers), used when the explorer does not answer: its public API sits behind a Cloudflare challenge at times and then answers every request 403.
// The answers have the shape the scans already read (a page of items newest first, `decoded.method_call` and `decoded.parameters`, a next-page
// cursor), so a scan does not know which source it was served from.
import { parseAbi, decodeEventLog, toEventSelector } from 'viem';

const MIN_SPAN = 10n;

// Reads the logs of one address newest first from the node: windows of blocks walking down from `to` to `floor`, the window halved when the
// node refuses its size. A window with no logs is walked past inside the call, so a page is never empty before the walk has ended (the scans
// stop at an empty page).
//   events: human readable event signatures (the ABI of what the scan reads); logs of any other event are returned undecoded.
//   cursor: '' for the first page, else the `?rpc_to=<block>` an earlier page returned.
export function makeRpcAddressLogs({ client, confirmations = 12, startSpan = 10000n, log = () => {} }) {
  let span = BigInt(startSpan);
  const stamps = new Map();
  const stampOf = async (blockNumber) => {
    const k = blockNumber.toString();
    if (!stamps.has(k)) {
      if (stamps.size > 5000) stamps.clear();
      stamps.set(k, Number((await client.getBlock({ blockNumber })).timestamp));
    }
    return stamps.get(k);
  };
  return async function page({ address, events, cursor = '', floor }) {
    const abi = parseAbi(events);
    const byTopic = new Map(abi.map((e) => [toEventSelector(e), e]));
    let to;
    if (cursor) {
      const v = new URLSearchParams(cursor.replace(/^\?/, '')).get('rpc_to');
      if (v == null || !/^\d+$/.test(v)) throw new Error(`rpc logs: bad cursor ${cursor}`);
      to = BigInt(v);
    } else {
      to = BigInt(await client.getBlockNumber()) - BigInt(confirmations);
    }
    const lo = BigInt(floor);
    while (to >= lo) {
      const from = to - span + 1n > lo ? to - span + 1n : lo;
      let logs;
      try {
        logs = await client.getLogs({ address, fromBlock: from, toBlock: to });
      } catch (err) {
        // A node that caps the span (or the size of an answer) says so with an error: narrow the window and retry, down to a floor.
        if (span > MIN_SPAN) { span = span / 2n > MIN_SPAN ? span / 2n : MIN_SPAN; log(`rpc logs ${address}: ${err?.shortMessage || err?.message || err}; trying ${span} blocks per call`); continue; }
        throw err;
      }
      if (logs.length) {
        logs.sort((a, b) => (a.blockNumber === b.blockNumber ? Number(b.logIndex) - Number(a.logIndex) : a.blockNumber < b.blockNumber ? 1 : -1));
        // The block times of this page, a few at a time.
        const blocks = [...new Set(logs.filter((l) => l.blockNumber != null).map((l) => l.blockNumber.toString()))];
        for (let i = 0; i < blocks.length; i += 8) await Promise.all(blocks.slice(i, i + 8).map((b) => stampOf(BigInt(b))));
        const items = [];
        for (const l of logs) {
          if (l.blockNumber == null || l.logIndex == null) continue;   // a pending log: nothing to score yet
          let decoded = null;
          const ev = byTopic.get(l.topics?.[0]);
          if (ev) {
            try {
              const d = decodeEventLog({ abi: [ev], data: l.data, topics: l.topics });
              decoded = {
                method_call: `${ev.name}(${ev.inputs.map((i) => `${i.type}${i.indexed ? ' indexed' : ''} ${i.name}`).join(', ')})`,
                parameters: ev.inputs.map((i) => ({ name: i.name, type: i.type, value: String(d.args[i.name]) })),
              };
            } catch { decoded = null; }
          }
          items.push({
            block_number: Number(l.blockNumber),
            block_timestamp: new Date((await stampOf(l.blockNumber)) * 1000).toISOString(),
            transaction_hash: l.transactionHash,
            index: Number(l.logIndex),
            address: { hash: l.address },
            topics: l.topics,
            data: l.data,
            decoded,
          });
        }
        return { items, next_page_params: from > lo ? { rpc_to: String(from - 1n) } : null };
      }
      to = from - 1n;
    }
    return { items: [], next_page_params: null };
  };
}

// The logs of one transaction, in the same shape (for the scan that reads a helper's event out of the transaction that emitted it).
export function makeRpcTxLogs({ client }) {
  return async function txLogs({ txHash }) {
    const rc = await client.getTransactionReceipt({ hash: txHash });
    return {
      items: rc.logs.map((l) => ({
        block_number: Number(l.blockNumber), transaction_hash: l.transactionHash, index: Number(l.logIndex),
        address: { hash: l.address }, topics: l.topics, data: l.data, decoded: null,
      })),
      next_page_params: null,
    };
  };
}

// The value-carrying calls inside one transaction, as Blockscout lists internal transactions ({ success, from: { hash }, to: { hash }, value }),
// read from the node's own call trace. The transaction's top-level call is not one (the explorer does not list it either). A trace is a
// definite answer, so an empty list from it is a real "no internal transfers", unlike an explorer that has not indexed the transaction yet.
export function internalFromCallTrace(trace) {
  const out = [];
  const walk = (c, failedAbove) => {
    for (const s of c.calls || []) {
      const failed = failedAbove || Boolean(s.error);
      let value = 0n;
      try { value = BigInt(s.value || 0); } catch { value = 0n; }
      if (value > 0n && s.from && s.to) out.push({ success: !failed, from: { hash: s.from }, to: { hash: s.to }, value: value.toString() });
      walk(s, failed);
    }
  };
  walk(trace, Boolean(trace?.error));
  return out;
}
export function makeRpcInternalTxs({ client }) {
  return async function internalTxs({ txHash }) {
    const trace = await client.request({ method: 'debug_traceTransaction', params: [txHash, { tracer: 'callTracer', tracerConfig: { onlyTopCall: false } }] });
    if (!trace || typeof trace !== 'object') throw new Error(`no call trace for ${txHash}`);
    return internalFromCallTrace(trace);
  };
}
