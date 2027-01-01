// A Bitcoin Core regtest node with an esplora-shaped HTTP face over it, for the pool v2 swap tests: the paths
// dapp/fastbridge-btc.js reads, answered from the node's own blocks and mempool. BITCOIND names the bitcoind binary.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bech32 } from '../dapp/vendor/tacit-deps.min.js';

export async function startRegtest({ rpcPort = 18443, port = 18999 } = {}) {
  const bin = process.env.BITCOIND;
  if (!bin) throw new Error('set BITCOIND to a bitcoind binary');
  const dir = mkdtempSync(join(tmpdir(), 'swap-regtest-'));
  const node = spawn(bin, ['-regtest', `-datadir=${dir}`, '-server', '-txindex=1', '-listen=0', '-fallbackfee=0.0001', `-rpcport=${rpcPort}`, '-printtoconsole=0'], { stdio: 'ignore' });
  const stop = () => { try { node.kill('SIGTERM'); } catch {} };
  process.on('exit', stop);
  let auth = null, id = 0;
  async function call(method, params = [], wallet = null) {
    auth ??= 'Basic ' + Buffer.from(readFileSync(join(dir, 'regtest/.cookie'), 'utf8')).toString('base64');
    const r = await fetch(`http://127.0.0.1:${rpcPort}/${wallet ? `wallet/${wallet}` : ''}`, { method: 'POST', headers: { authorization: auth }, body: JSON.stringify({ id: ++id, method, params }) });
    const j = await r.json();
    if (j.error) throw new Error(j.error.message);
    return j.result;
  }
  for (let i = 0; ; i++) {
    try { await call('getblockcount'); break; } catch (e) { if (i > 100) throw new Error(`bitcoind did not start: ${e.message}`); auth = null; await new Promise((r) => setTimeout(r, 200)); }
  }
  await call('createwallet', ['miner']);
  const miner = await call('getnewaddress', [], 'miner');
  const mine = (n = 1) => call('generatetoaddress', [n, miner]);
  await mine(101);
  const known = new Map();
  async function regtestOf(address) {
    if (!address.startsWith('bc1')) return address;
    if (!known.has(address)) known.set(address, bech32.encode('bcrt', bech32.decode(address).words)); // p2wpkh: the page's own address
    return known.get(address);
  }
  const pay = async (address, sats) => { await call('sendtoaddress', [await regtestOf(address), (sats / 1e8).toFixed(8)], 'miner'); await mine(1); };

  // the index: every transaction in a block or the mempool, in esplora's shape
  const txs = new Map();
  let scanned = -1;
  const sats = (v) => Math.round(v * 1e8);
  const shape = (t, status) => ({
    txid: t.txid, status,
    vin: t.vin.map((i) => (i.coinbase ? { coinbase: true } : { txid: i.txid, vout: i.vout, witness: i.txinwitness ?? [] })),
    vout: t.vout.map((o) => ({ value: sats(o.value), scriptpubkey: o.scriptPubKey.hex, scriptpubkey_address: o.scriptPubKey.address })),
  });
  async function sync() {
    const tip = await call('getblockcount');
    for (let h = scanned + 1; h <= tip; h++) {
      const b = await call('getblock', [await call('getblockhash', [h]), 2]);
      for (const t of b.tx) txs.set(t.txid, shape(t, { confirmed: true, block_height: h, block_hash: b.hash, block_time: b.time }));
      scanned = h;
    }
    const pool = new Set(await call('getrawmempool'));
    for (const [k, t] of txs) if (!t.status.confirmed && !pool.has(k)) txs.delete(k); // replaced or dropped
    for (const k of pool) if (!txs.get(k)?.status.confirmed && !txs.has(k)) txs.set(k, shape(await call('getrawtransaction', [k, true]), { confirmed: false }));
  }
  const spenderOf = (txid, vout) => [...txs.values()].find((t) => t.vin.some((i) => i.txid === txid && i.vout === vout)) ?? null;
  const touching = (addr) => [...txs.values()].filter((t) => t.vout.some((o) => o.scriptpubkey_address === addr) || t.vin.some((i) => txs.get(i.txid)?.vout[i.vout]?.scriptpubkey_address === addr));

  let chain = Promise.resolve();
  const server = createServer((req, res) => {
    const out = (status, body) => { res.writeHead(status, { 'access-control-allow-origin': '*', 'content-type': typeof body === 'string' ? 'text/plain' : 'application/json' }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', () => {
      chain = chain.then(async () => {
        let p = req.url.split('?')[0];
        const asked = /^\/address\/(bc1[0-9a-z]+)/.exec(p);
        if (asked) p = p.replace(asked[1], await regtestOf(asked[1]));
        let m;
        if (req.method === 'POST' && p === '/tx') {
          try { return out(200, await call('sendrawtransaction', [data.trim()])); } catch (e) { return out(400, `sendrawtransaction RPC error: ${e.message}`); }
        }
        await sync();
        if (p === '/blocks/tip/height') return out(200, String(await call('getblockcount')));
        if ((m = /^\/block-height\/(\d+)$/.exec(p))) return out(200, await call('getblockhash', [Number(m[1])]));
        if ((m = /^\/block\/([0-9a-f]{64})$/.exec(p))) { const b = await call('getblock', [m[1], 1]); return out(200, { id: b.hash, height: b.height, timestamp: b.time }); }
        if (p === '/fee-estimates') return out(200, { 1: 3, 3: 2, 6: 1 });
        if ((m = /^\/tx\/([0-9a-f]{64})$/.exec(p))) return txs.has(m[1]) ? out(200, txs.get(m[1])) : out(404, 'Transaction not found');
        if ((m = /^\/tx\/([0-9a-f]{64})\/status$/.exec(p))) return txs.has(m[1]) ? out(200, txs.get(m[1]).status) : out(404, 'Transaction not found');
        if ((m = /^\/tx\/([0-9a-f]{64})\/outspend\/(\d+)$/.exec(p))) { const s = spenderOf(m[1], Number(m[2])); return out(200, s ? { spent: true, txid: s.txid, status: s.status } : { spent: false }); }
        if ((m = /^\/address\/([0-9a-z]+)\/utxo$/.exec(p))) {
          const u = [];
          for (const t of touching(m[1])) t.vout.forEach((o, vout) => { if (o.scriptpubkey_address === m[1] && !spenderOf(t.txid, vout)) u.push({ txid: t.txid, vout, value: o.value, status: t.status }); });
          return out(200, u);
        }
        if ((m = /^\/address\/([0-9a-z]+)\/txs$/.exec(p))) return out(200, touching(m[1]).sort((a, b) => (b.status.block_height ?? 1e9) - (a.status.block_height ?? 1e9)));
        if (/^\/address\/[0-9a-z]+\/txs\/chain\//.test(p)) return out(200, []);
        return out(404, 'not found');
      }).catch((e) => out(500, String(e.message)));
    });
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return {
    call, mine, pay, bases: [`http://127.0.0.1:${port}`, `http://localhost:${port}`],
    height: () => call('getblockcount'),
    mempool: () => call('getrawmempool'),
    async stop() { server.close(); try { await call('stop'); } catch {} await new Promise((r) => setTimeout(r, 1500)); stop(); rmSync(dir, { recursive: true, force: true }); },
  };
}
