// Everything the header feeder talks to, on one local port, so its whole cycle runs with nothing real behind it:
//   /rpc       an Ethereum node (JSON-RPC) that holds a model of the relay contract and takes signed transactions
//   /esplora   a Bitcoin explorer (the Esplora paths the feeder asks)
//   /reflection/state, /reflection/wait   the control plane the V1 feeder paces against
//   /alert     the alert webhook
// The relay model keeps what the feeder depends on: blocks keyed by hash with a parent and a cumulative work, a tip that moves only
// to a chain with more work, and (for a relay that has them) fedUntil and quarantineEnd, moved as BitcoinHeaderRelay._noteFeeding does.
// A block here is (branch, height): 'cc' the chain the explorer shows, 'bb' a branch it has abandoned. Its 80-byte header is its
// id left-padded, which is all the model needs; nothing checks proof of work.
import { createServer } from 'node:http';
import { keccak256, parseTransaction, toFunctionSelector, decodeFunctionData, parseAbi } from 'viem';

export const RELAY = '0x00000000000000000000000000000000000f33d0';
const ABI = parseAbi([
  'function tipHeight() view returns (uint256)', 'function tip() view returns (bytes32)',
  'function blockParent(bytes32) view returns (bytes32)', 'function blockWork(bytes32) view returns (uint256)',
  'function fedUntil() view returns (uint64)', 'function quarantineEnd() view returns (uint64)',
  'function advanceTip(bytes headers)',
]);
const SEL = Object.fromEntries(ABI.map((f) => [toFunctionSelector(f), f.name]));
const hex = (n) => `0x${BigInt(n).toString(16)}`;
const word = (n) => `0x${BigInt(n).toString(16).padStart(64, '0')}`;
const rev = (h) => h.match(/../g).reverse().join('');

// A block's id as the explorer shows it, and the key the relay stores it under (the same bytes reversed).
export const blockId = (branch, height) => `${branch}${height.toString(16).padStart(8, '0')}`.padStart(64, '0');
const keyOf = (id) => `0x${rev(id)}`;
const headerOf = (id) => id.padStart(160, '0');
const idOfHeader = (h) => h.slice(96);
const heightOf = (id) => parseInt(id.slice(56), 16);
const branchOf = (id) => id.slice(54, 56);

// One world serves a whole suite (the feeder reads its addresses once, when it is loaded); `set` puts it in the state a case starts from.
//   relayTip   the height the relay starts at, on the explorer's chain from `first`
//   branch     { fork, tip }: the relay's tip is on an abandoned branch instead, forking after `fork`
//   plain      the relay has fedUntil and quarantineEnd; fedMinutes: the fed time it starts with; fresh: new tips earn fed time
//   leavePending   this many offers are taken into the pool and never mined, as when the offer is too low
//   explorerDown   the explorer answers 503 to everything
export async function startWorld({ chainId = 31337 } = {}) {
  const w = { eth: { number: 5_000_000, timestamp: 1_800_000_000 }, nonce: 0, receipts: new Map(), txs: new Map() };
  w.set = ({
    first = 900, relayTip = 1000, branch = null, btcTip = 1000, plain = false, fedMinutes = 170, fresh = true, quarantineBlocks = 0,
    reflection = null, balance = 10n ** 18n, baseFee = 50_000_000n, historyBaseFee = baseFee,
    tips = { cheap: 1_000_000n, market: 20_000_000n }, gasBase = 150_000n, gasPerHeader = 111_000n, leavePending = 0, explorerDown = false,
  } = {}) => {
    Object.assign(w, { btcTip, branch, plain, fresh, reflection, balance, baseFee, historyBaseFee, tips, gasBase, gasPerHeader, leavePending, explorerDown });
    Object.assign(w, { blocks: new Map(), sent: [], alerts: [], asked: [] });
    w.fedUntil = w.eth.timestamp + fedMinutes * 60;
    w.quarantineEnd = quarantineBlocks ? w.eth.number + quarantineBlocks : 0;
    for (let h = first; h <= (branch ? branch.fork : relayTip); h++) store(blockId('cc', h));
    if (branch) for (let h = branch.fork + 1; h <= branch.tip; h++) store(blockId('bb', h));
    w.tip = keyOf(blockId(branch ? 'bb' : 'cc', branch ? branch.tip : relayTip));
    return w;
  };
  // the block under a block: on the abandoned branch down to the fork, on the explorer's chain below it
  const parentId = (id) => { const h = heightOf(id); return blockId(branchOf(id) === 'bb' && w.branch && h - 1 > w.branch.fork ? 'bb' : 'cc', h - 1); };
  const store = (id) => { const p = w.blocks.get(keyOf(parentId(id))); w.blocks.set(keyOf(id), { id, height: heightOf(id), work: (p ? p.work : heightOf(id) - 1) + 1 }); };
  w.relayTip = () => w.blocks.get(w.tip);

  class Revert extends Error {}
  // advanceTip: the headers link, the first extends a stored block; the tip moves only to more work. `dry`: check, store nothing.
  function advance(data, dry) {
    const { args } = decodeFunctionData({ abi: ABI, data });
    const raw = args[0].slice(2);
    if (!raw.length || raw.length % 160) throw new Revert('InvalidChainLength');
    const ids = raw.match(/.{160}/g).map(idOfHeader);
    if (!w.blocks.has(keyOf(parentId(ids[0])))) throw new Revert('UnknownParent');
    for (let i = 1; i < ids.length; i++) if (parentId(ids[i]) !== ids[i - 1]) throw new Revert('InvalidHeaderChain');
    if (dry) return ids;
    for (const id of ids) store(id);
    const last = w.blocks.get(keyOf(ids[ids.length - 1])), tip = w.relayTip();
    if (last.work > tip.work) {
      const now = w.eth.timestamp, gained = Math.max(0, last.height - tip.height);
      let fed = w.fedUntil;
      if (now > fed) { w.quarantineEnd = w.eth.number + 7200; fed = now + 10800; }
      if (w.fresh) fed += gained * 1800;
      w.fedUntil = Math.min(fed, now + 10800);
      w.tip = keyOf(last.id);
    }
    return ids;
  }

  const block = () => ({
    number: hex(w.eth.number), hash: word(w.eth.number), parentHash: word(w.eth.number - 1), timestamp: hex(w.eth.timestamp),
    baseFeePerGas: hex(w.baseFee), gasUsed: hex(15_000_000), gasLimit: hex(30_000_000), transactions: [], uncles: [],
    difficulty: '0x0', totalDifficulty: '0x0', size: '0x1', nonce: '0x0000000000000000', extraData: '0x', miner: RELAY,
    logsBloom: `0x${'00'.repeat(256)}`, mixHash: word(0), sha3Uncles: word(0), stateRoot: word(0), receiptsRoot: word(0), transactionsRoot: word(0),
  });
  function rpc(method, p) {
    w.asked.push(method === 'eth_call' ? `eth_call ${p[0].to.toLowerCase() === RELAY ? SEL[p[0].data.slice(0, 10)] || p[0].data.slice(0, 10) : p[0].to}`
      : method === 'eth_feeHistory' ? `eth_feeHistory ${Number(p[0])}` : method);
    switch (method) {
      case 'eth_chainId': return hex(chainId);
      case 'eth_blockNumber': return hex(w.eth.number);
      case 'eth_getBlockByNumber': return block();
      case 'eth_gasPrice': return hex(w.baseFee + w.tips.market);
      case 'eth_maxPriorityFeePerGas': return hex(w.tips.market);
      case 'eth_getBalance': return hex(w.balance);
      case 'eth_getTransactionCount': return hex(w.nonce);
      case 'eth_getLogs': return [];
      case 'eth_feeHistory': {
        const n = Number(p[0]);
        return {
          oldestBlock: hex(w.eth.number - n), gasUsedRatio: Array(n).fill(0.5), baseFeePerGas: Array(n + 1).fill(hex(w.historyBaseFee)),
          ...(p[2]?.length && { reward: Array(n).fill(p[2].map((pct) => hex(pct <= 10 ? w.tips.cheap : w.tips.market))) }),
        };
      }
      case 'eth_call': {
        const { to, data } = p[0], fn = to.toLowerCase() === RELAY ? SEL[data.slice(0, 10)] : null, arg = `0x${data.slice(10)}`;
        if (fn === 'tipHeight') return word(w.relayTip().height);
        if (fn === 'tip') return w.tip;
        if (fn === 'blockParent') { const b = w.blocks.get(arg); return b ? keyOf(parentId(b.id)) : word(0); }
        if (fn === 'blockWork') return word(w.blocks.get(arg)?.work ?? 0);
        if (w.plain && fn === 'fedUntil') return word(w.fedUntil);
        if (w.plain && fn === 'quarantineEnd') return word(w.quarantineEnd);
        throw new Revert('execution reverted');
      }
      case 'eth_estimateGas': return hex(w.gasBase + BigInt(advance(p[0].data, true).length) * w.gasPerHeader);
      case 'eth_sendRawTransaction': {
        const tx = parseTransaction(p[0]), hash = keccak256(p[0]);
        const rec = { hash, nonce: tx.nonce, tip: tx.maxPriorityFeePerGas, feeCap: tx.maxFeePerGas, gas: tx.gas, mined: false };
        w.txs.set(hash, rec);
        // `leavePending` offers are taken into the pool and never mined, as when the offer is too low
        if (w.leavePending > 0) { w.leavePending--; w.sent.push({ ...rec, pending: true }); return hash; }
        w.eth.number++; w.eth.timestamp += 12;                 // the block the transaction lands in
        const ids = advance(tx.data, false);
        rec.mined = true; w.nonce = tx.nonce + 1;
        w.receipts.set(hash, w.eth.number);
        w.sent.push({ ...rec, from: heightOf(ids[0]), to: heightOf(ids[ids.length - 1]), branch: branchOf(ids[0]) });
        return hash;
      }
      case 'eth_getTransactionByHash': {
        const t = w.txs.get(p[0]); if (!t) return null;
        const at = w.receipts.get(p[0]);
        return {
          hash: t.hash, nonce: hex(t.nonce), from: RELAY, to: RELAY, gas: hex(t.gas), input: '0x', value: '0x0', type: '0x2', chainId: hex(chainId),
          maxFeePerGas: hex(t.feeCap), maxPriorityFeePerGas: hex(t.tip), accessList: [], v: '0x0', r: '0x1', s: '0x1',
          blockHash: at ? word(at) : null, blockNumber: at ? hex(at) : null, transactionIndex: at ? '0x0' : null,
        };
      }
      case 'eth_getTransactionReceipt': {
        const at = w.receipts.get(p[0]); if (!at) return null;
        return {
          transactionHash: p[0], blockHash: word(at), blockNumber: hex(at), transactionIndex: '0x0', status: '0x1', type: '0x2', from: RELAY, to: RELAY,
          contractAddress: null, cumulativeGasUsed: '0x1', gasUsed: '0x1', effectiveGasPrice: hex(w.baseFee), logs: [], logsBloom: `0x${'00'.repeat(256)}`,
        };
      }
      default: throw new Error(`the method ${method} does not exist/is not available`);
    }
  }
  const answer = (q) => {
    try { return { jsonrpc: '2.0', id: q.id, result: rpc(q.method, q.params || []) }; }
    catch (e) { return { jsonrpc: '2.0', id: q.id, error: e instanceof Revert ? { code: 3, message: `execution reverted: ${e.message}`, data: '0x' } : { code: -32601, message: e.message } }; }
  };

  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const send = (code, text, type = 'text/plain') => { res.writeHead(code, { 'content-type': type }); res.end(text); };
      const path = req.url.split('?')[0];
      if (path === '/rpc') { const q = JSON.parse(body); return send(200, JSON.stringify(Array.isArray(q) ? q.map(answer) : answer(q)), 'application/json'); }
      w.asked.push(`${req.method} ${path}`);
      if (path === '/alert') { w.alerts.push(JSON.parse(body)); return send(200, 'ok'); }
      if (path === '/reflection/state') return w.reflection == null ? send(503, 'down') : send(200, JSON.stringify({ attestedHeight: w.reflection }), 'application/json');
      if (path === '/reflection/wait') return send(200, JSON.stringify({ waits: [] }), 'application/json');
      let m;
      if (w.explorerDown && path.startsWith('/esplora/')) return send(503, 'down');
      if (path === '/esplora/blocks/tip/height') return send(200, String(w.btcTip));
      if ((m = path.match(/^\/esplora\/block-height\/(\d+)$/))) return Number(m[1]) <= w.btcTip ? send(200, blockId('cc', Number(m[1]))) : send(404, 'Block not found');
      if ((m = path.match(/^\/esplora\/block\/([0-9a-f]{64})\/header$/))) return send(200, headerOf(m[1]));
      return send(404, 'not found');          // block pages included: the feeder then asks one block at a time
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  w.base = `http://127.0.0.1:${server.address().port}`;
  w.close = () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); });
  w.set();
  // what the feeder needs in its environment to talk to this world and nothing else
  w.env = {
    RPC_URL: `${w.base}/rpc`, RPC_URLS_FALLBACK: `${w.base}/rpc`, CHAIN_ID: String(chainId), HEADER_RELAY_ADDR: RELAY,
    BTC_ESPLORA: `${w.base}/esplora`, BTC_TIP_TTL_SECS: '0', ALERT_WEBHOOK_URL: `${w.base}/alert`,
    RELAY_KEY: '0x0000000000000000000000000000000000000000000000000000000000000001',
  };
  return w;
}

// Runs `fn` with console.log captured; → the lines, without the feeder's timestamp prefix.
export async function logged(fn) {
  const lines = [], orig = console.log;
  console.log = (...a) => lines.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x, (_, v) => (typeof v === 'bigint' ? v.toString() : v)))).join(' ').replace(/^\[header [^\]]+\] /, ''));
  try { return { result: await fn(), lines }; } finally { console.log = orig; }
}
