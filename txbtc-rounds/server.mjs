// The makers' rounds of txBTC: one public JSON with everything a maker needs, and upload links for the makers of a drawn lock.
//
//   GET  /round.json         terms, tools and checksums, who is ready, the rounds of the last days: seed, slots, makers, deadlines, files
//   GET  /m/<seed>/<slot>    a slot's manifest (text; taxis/ops/share-parts.mjs says what is in it)
//   POST /links              a maker of a drawn lock asks for upload links for its own slot
//   POST /done               it says the parts are up; the answer is the address it sends to the gate (ipfs://<the manifest's CID>)
//   GET  /health
//
// A request is signed by the maker's own account (EIP-191, taxis/ops/share-parts.mjs `message`): the lock, the slot, the exact list of
// parts with their sizes and hashes, and the minute. It is taken only if the chain says, now, that this account is that slot's maker, the
// lock is drawn, its time for shares runs and the share is not in yet. So a link can only put a real maker's share of one real lock in its
// own place, at a share's exact size. This service holds no funds, no seed and no say over a lock: nothing it answers is trusted by the
// makers' tools, which read the chain and check every file themselves. When it is down, a maker can host its files anywhere.
//
//   S3_ENDPOINT S3_BUCKET S3_KEY S3_SECRET   the bucket (Filebase). Without them the JSON is served and uploads are off
//   ETH_RPC_URLS    nodes, by spaces         PORT 10000        ALLOWED_ORIGINS
//   BIND_LINKS=0    links without the size and hash in them, for a store that refuses such links (Filebase takes them, and holds to the size)
//   CONFIG          another kit file (default ../dapp/prove/txbtc.json), for a test gate
// Nothing is kept on disk: the manifest in the bucket is the record, and the chain is the rest. No dependencies but the site's own bundle.
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { keccak_256, secp } from '../dapp/vendor/tacit-deps.min.js';
import { readSeats, readRounds, payEach, SEL, word } from '../dapp/prove/txbtc-chain.js';
import { makeChain } from './chain.mjs';
import { makeStore } from './store.mjs';

const SHARED = '0xbbc0dc57f83c71aa4345481fc693d1248c0a5b4a35b98d1116f30d54b411fea0';   // TaxisWeGate.Shared(bytes32 seed, address maker, bytes32 x, uint8 prefix, string uri)
const LINK_SECS = 4 * 3600, SKEW = 600, ASKS = 12, BODY_MAX = 32_768;
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const fail = (code, error) => Object.assign(new Error(error), { code });

export const keyOf = (seed, slot, file, part) => `txbtc-locks/${seed.slice(2)}/slot${slot}/${file}${part === '-' || part == null ? '' : `.part${String(part).padStart(3, '0')}`}`;
export function shapeOf(bytes, partBytes) {
  const out = [{ file: 'checked.bin', part: '-', size: 1041 }, { file: 'proof.bin', part: '-', size: 512 }];
  for (let i = 0, at = 0; at < bytes; i++, at += partBytes) out.push({ file: 'share.lock', part: String(i), size: Math.min(partBytes, bytes - at) });
  return out;
}
export const filesHash = (parts) => createHash('sha256').update(parts.map((p) => `${p.file} ${p.part} ${p.size} ${p.sha256}\n`).join('')).digest('hex');
export const message = ({ action, gate, chainId, seed, slot, files, at }) => `tacit txBTC round: ${action}\ngate ${gate.toLowerCase()}\nchain ${chainId}\nseed ${seed}\nslot ${slot}\nfiles ${files}\nat ${at}`;
// who signed `text` with personal_sign, or null. A high s is refused, so one request has one signature
export function signerOf(text, sig) {
  const m = /^0x([0-9a-f]{128})(1b|1c|00|01)$/i.exec(String(sig));
  if (!m) return null;
  const body = new TextEncoder().encode(text), head = new TextEncoder().encode(`\x19Ethereum Signed Message:\n${body.length}`), all = new Uint8Array(head.length + body.length);
  all.set(head); all.set(body, head.length);
  try {
    const s = secp.Signature.fromCompact(m[1].toLowerCase()).addRecoveryBit(parseInt(m[2], 16) % 27);
    if (s.hasHighS()) return null;
    return `0x${hex(keccak_256(s.recoverPublicKey(keccak_256(all)).toRawBytes(false).slice(1)).slice(-20))}`;
  } catch { return null; }
}

export function makeApp({ config, chain, store = null, origins = [], now = () => Date.now(), ttlMs = 15_000, log = () => {} }) {
  const cfg = { chainId: config.chainId, gate: config.gate, draw: config.draw, seats: config.seats }, want = shapeOf(config.share.bytes, config.share.partBytes);
  const uris = new Map(), manifests = new Map(), lastAt = new Map(), asked = new Map();
  let shown = null, reading = null;

  // the addresses the shares named: the one thing only a log says. Kept once found; a node without the history leaves it empty
  async function readUris(rounds, head) {
    for (const r of rounds) {
      const todo = r.members.filter((m) => m.note && !uris.has(`${r.seed}/${m.slot}`));
      for (let a = r.drawnAt; todo.length && a <= Math.min(head, r.shareBy); a += 5000) {
        const logs = await chain.rpc('eth_getLogs', [{ address: cfg.gate, topics: [SHARED, r.seed], fromBlock: `0x${a.toString(16)}`, toBlock: `0x${Math.min(head, a + 4999).toString(16)}` }]).catch(() => []);
        for (const l of logs) {
          const m = r.members.find((y) => y.maker === `0x${l.topics[2].slice(26)}`.toLowerCase()), len = Number(BigInt(`0x${l.data.slice(2 + 192, 2 + 256)}`));
          if (m && len <= 600) uris.set(`${r.seed}/${m.slot}`, Buffer.from(l.data.slice(2 + 256, 2 + 256 + len * 2), 'hex').toString());
        }
      }
    }
  }
  async function manifestOf(seed, slot) {
    const k = `${seed}/${slot}`;
    if (manifests.has(k) || !store) return manifests.get(k) || null;
    const text = await store.get(keyOf(seed, slot, 'manifest.txt')).catch(() => null);
    if (text) manifests.set(k, text);
    return text;
  }
  async function build() {
    const head = await chain.head(), many = chain.manyAt(`0x${head.toString(16)}`), terms = await readSeats({ many, block: head, cfg });
    const rounds = await readRounds({ many, keccak: keccak_256, terms, cfg });
    await readUris(rounds, head);
    for (const r of rounds) for (const m of r.members) { m.uri = uris.get(`${r.seed}/${m.slot}`) ?? null; m.manifest = (await manifestOf(r.seed, m.slot)) ? `/m/${r.seed}/${m.slot}` : null; }
    const pay = Object.fromEntries(Array.from({ length: terms.drawn }, (_, i) => [i + 2, payEach(terms.deposit, terms.fee, i + 2)]));
    return { rounds, body: JSON.stringify({ ...config, uploads: !!store, asOf: { block: head, time: Math.floor(now() / 1000) }, terms, payEachByMakers: pay, rounds: rounds.map((r) => ({ ...r, members: r.members.map(({ by, ...m }) => m) })) }, (_, v) => (typeof v === 'bigint' ? v.toString() : v)) };
  }
  async function view() {
    if (shown && now() - shown.at < ttlMs) return shown;
    reading ||= build().then((v) => (shown = { ...v, at: now() })).finally(() => { reading = null; });
    try { return await reading; } catch (e) { if (shown && now() - shown.at < 600_000) return shown; throw fail(502, 'Ethereum could not be read just now'); }
  }

  // a signed request, held to the chain. Cheap refusals first: nothing is read for a request that is not well formed, fresh and signed
  async function authorize(action, b) {
    if (!store) throw fail(503, 'uploads are off');
    const seed = String(b?.seed || '').toLowerCase(), slot = b?.slot, at = b?.at;
    if (!/^0x[0-9a-f]{64}$/.test(seed) || !Number.isInteger(slot) || slot < 0 || slot > 15 || !Number.isSafeInteger(at) || !Array.isArray(b.parts)) throw fail(400, 'not a request');
    if (b.parts.length !== want.length || !b.parts.every((p, i) => p && p.file === want[i].file && p.part === want[i].part && p.size === want[i].size && /^[0-9a-f]{64}$/.test(p.sha256))) throw fail(400, `a share is ${want.length} parts of set sizes, ${config.share.bytes} bytes in share.lock`);
    if (Math.abs(now() / 1000 - at) > SKEW) throw fail(409, 'the request is too old, or this machine\'s clock is wrong');
    const who = signerOf(message({ action, gate: cfg.gate, chainId: cfg.chainId, seed, slot, files: filesHash(b.parts), at }), b.sig);
    if (!who) throw fail(401, 'not signed');
    let round = (await view()).rounds.find((r) => r.seed === seed);
    // a lock drawn since the last reading; at most one early reading in 3 seconds, or a stranger's made-up seeds would keep the nodes busy
    if (!round && now() - shown.at > 3000) { shown = null; round = (await view()).rounds.find((r) => r.seed === seed); }
    if (!round) throw fail(403, 'no such lock');
    if (round.members[slot]?.maker !== who) throw fail(403, `${who} is not the maker of slot ${slot}`);
    const k = `${seed}/${slot}`;
    if (at <= (lastAt.get(k) || 0)) throw fail(409, 'this request was made before');
    lastAt.set(k, at);
    // as it stands now, not as it was shown
    const tag = `0x${(await chain.head()).toString(16)}`, [lock, note] = await chain.manyAt(tag)([{ to: cfg.draw, data: SEL.lockOf + seed.slice(2) }, { to: cfg.draw, data: SEL.noteOf + seed.slice(2) + word(slot) }]);
    if (!lock || !note) throw fail(502, 'Ethereum could not be read just now');
    if (BigInt(lock.slice(0, 66)) !== 1n || Number(BigInt(tag)) > round.shareBy) throw fail(410, 'the time for this lock\'s shares is over');
    if (BigInt(note) !== 0n) throw fail(410, 'this slot\'s share is on chain already: its files stand');
    return { seed, slot, k };
  }
  async function links(b) {
    const { seed, slot, k } = await authorize('links', b), n = (asked.get(k) || 0) + 1;
    if (n > ASKS) throw fail(429, 'too many requests for this slot');
    asked.set(k, n);
    return { expires: LINK_SECS, links: b.parts.map((p) => ({ file: p.file, part: p.part, ...store.link(keyOf(seed, slot, p.file, p.part), p.size, p.sha256, LINK_SECS) })) };
  }
  async function done(b) {
    const { seed, slot, k } = await authorize('done', b), missing = [], lines = [], todo = b.parts.map((p, i) => [i, p]);
    await Promise.all(Array.from({ length: 8 }, async () => {
      while (todo.length) {
        const [i, p] = todo.shift(), key = keyOf(seed, slot, p.file, p.part), o = await store.head(key);
        // another size is not this share: it is taken off the account at once
        if (o && o.size !== p.size) await store.del(key);
        if (!o || o.size !== p.size || !o.cid) missing.push({ file: p.file, part: p.part }); else lines[i] = `${slot} ${p.file} ${p.part} ${p.size} ${p.sha256} ${o.cid}\n`;
      }
    }));
    if (missing.length) return { missing };
    const text = lines.join(''), key = keyOf(seed, slot, 'manifest.txt');
    await store.put(key, text);
    const o = await store.head(key);
    if (!o?.cid) throw fail(502, 'the store gave no address yet; ask again');
    manifests.set(k, text);
    log(`manifest ${seed} slot ${slot}: ${o.cid}`);
    return { uri: `ipfs://${o.cid}`, manifest: text };
  }

  return createServer(async (req, res) => {
    const origin = req.headers.origin, path = (req.url || '').split('?')[0], cors = origin && origins.includes(origin) ? { 'access-control-allow-origin': origin, vary: 'origin' } : {};
    const send = (code, body, type = 'application/json', cache = 'no-store') => { res.writeHead(code, { 'content-type': type, 'cache-control': cache, 'x-content-type-options': 'nosniff', ...cors }); res.end(body); };
    try {
      if (req.method === 'GET' && path === '/health') return send(200, '{"ok":true}');
      if (req.method === 'GET' && path === '/round.json') return send(200, (await view()).body, 'application/json', 'public, max-age=10');
      const m = /^\/m\/(0x[0-9a-f]{64})\/(\d{1,2})$/.exec(path);
      if (req.method === 'GET' && m) {
        // only of a round that is shown: no other address reaches the bucket
        const known = (await view()).rounds.some((r) => r.seed === m[1] && r.members[Number(m[2])]), text = known ? await manifestOf(m[1], Number(m[2])) : null;
        return text ? send(200, text, 'text/plain; charset=utf-8', 'public, max-age=60') : send(404, '{"error":"no manifest"}');
      }
      if (req.method === 'POST' && (path === '/links' || path === '/done')) {
        const chunks = []; let n = 0;
        for await (const c of req) { n += c.length; if (n > BODY_MAX) { send(413, '{"error":"too long"}'); return req.destroy(); } chunks.push(c); }
        let b; try { b = JSON.parse(Buffer.concat(chunks).toString()); } catch { throw fail(400, 'not JSON'); }
        return send(200, JSON.stringify(await (path === '/links' ? links : done)(b)));
      }
      send(404, '{"error":"not found"}');
    } catch (e) {
      if (!e.code || typeof e.code !== 'number') log(`error ${path}: ${e.message}`);
      send(typeof e.code === 'number' ? e.code : 500, JSON.stringify({ error: typeof e.code === 'number' ? e.message : 'something failed here; try again' }));
    }
  });
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const E = process.env, config = JSON.parse(readFileSync(E.CONFIG || new URL('../dapp/prove/txbtc.json', import.meta.url), 'utf8'));
  const store = E.S3_KEY && E.S3_SECRET ? makeStore({ endpoint: E.S3_ENDPOINT || 'https://s3.filebase.com', bucket: E.S3_BUCKET || 'tacit', key: E.S3_KEY, secret: E.S3_SECRET, bind: E.BIND_LINKS !== '0' }) : null;
  const app = makeApp({ config, store, chain: makeChain((E.ETH_RPC_URLS || 'https://node.tacit.finance/eth https://ethereum-rpc.publicnode.com').split(/\s+/)), origins: (E.ALLOWED_ORIGINS || 'https://tacit.finance,https://tacit-ioq0.onrender.com').split(','), log: (t) => console.log(new Date().toISOString(), t) });
  app.listen(Number(E.PORT || 10000), () => console.log(`txbtc rounds on ${E.PORT || 10000}, uploads ${store ? 'on' : 'off'}`));
}
