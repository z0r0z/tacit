// A second, independent copy of the ceremony chain in an S3-compatible bucket (Backblaze B2), kept where bandwidth is free (the standby host), not on
// the Render proxy that feeds the first mirror (Filebase): every file of the pinned, signed chain, and the transcript.
//
//   node upkeep/b2-sync.mjs selftest     writes and reads back a small object: proves the keys, the bucket and the endpoint work
//   node upkeep/b2-sync.mjs once         copies what is missing and verifies it; exits non-zero if anything could not be copied
//   node upkeep/b2-sync.mjs status       counts the verified copies in the bucket against the chain
//
// Settings, from the environment (put them in a file only root can read and load it from the service): B2_ENDPOINT (https://s3.<region>.backblazeb2.com),
// B2_REGION (<region>, which signs the requests), B2_BUCKET, B2_KEY_ID, B2_APP_KEY. Optional: COORDINATOR (http://host:port, the live coordinator),
// WINDOW (the ceremony's HTTPS window; its /api/transcript and /api/mirror are used when the coordinator is down), GATEWAY (an IPFS gateway that serves the
// first mirror's CIDs; the source for files the coordinator has pruned).
//
// A file is read from the coordinator when it still has it, otherwise from the gateway by the CID the first mirror lists for it; it is streamed through (never
// held), hashed on the way, and counts as copied only when its SHA-256 is the one in the transcript, whose receipts are checked against the pinned coordinator
// key and chained from the pinned base (trustedFiles, shared with the first mirror). A mismatch deletes the object. Give the application key list, read and
// write rights on this bucket and no delete right, and turn on Object Lock on the bucket: a stolen key then cannot erase the copy.
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { Transform } from 'node:stream';
import { s3 } from '../proxy/s3.mjs';
import { trustedFiles } from '../proxy/mirror.mjs';

const SIZE = 1040779531; // every file of the chain has the size of the head

const getStream = (url, headers = {}) => new Promise((resolve, reject) => {
  const u = new URL(url);
  const lib = u.protocol === 'https:' ? https : http;
  const r = lib.get(u, { headers, timeout: 120_000 }, resolve);
  r.on('timeout', () => r.destroy(new Error(`${u.host}: timeout`)));
  r.on('error', reject);
});

async function getJSON(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`${new URL(url).host}${new URL(url).pathname}: ${r.status}`);
  return { text: await r.text() };
}

// deps: store (the s3() client), bucket, sources { coordinator, window, gateway }, log, open(name, index, cid, size) -> { res, from } (tests replace it)
export async function syncOnce({ store, bucket, sources, log = console.log, open, trusted = trustedFiles, size = SIZE }) {
  let tr = null;
  for (const base of [sources.coordinator, sources.window].filter(Boolean)) {
    try { tr = (await getJSON(base + '/api/transcript')).text; JSON.parse(tr); break; } catch (e) { log(`transcript: ${e.message}`); tr = null; }
  }
  if (!tr) throw new Error('no transcript could be read from the coordinator or the window');
  const t = JSON.parse(tr);
  const { files, why } = await trusted(t);
  if (why) log(`${why}; copying the ${files.length} file(s) before it`);
  let cids = {};
  if (sources.window) { try { cids = JSON.parse((await getJSON(sources.window + '/api/mirror')).text).files || {}; } catch (e) { log(`mirror list: ${e.message}`); } }
  const opener = open || (async (name, index, cid) => {
    const tries = [];
    if (sources.coordinator) tries.push([`${sources.coordinator}/f/${name}`, 'coordinator']);
    if (sources.gateway && cid) tries.push([`${sources.gateway.replace(/\/$/, '')}/ipfs/${cid}`, 'gateway']);
    for (const [url, from] of tries) {
      try {
        const res = await getStream(url);
        if (res.statusCode === 200 && Number(res.headers['content-length']) === size) return { res, from };
        res.resume();
      } catch { /* the next source */ }
    }
    throw new Error(`${name}: no source has it`);
  });
  let copied = 0, had = 0, failed = 0;
  for (const r of files) {
    if (!Number.isInteger(r.index) || !/^[0-9a-f]{64}$/.test(r.file_sha256 || '')) continue;
    const name = `phase2-${r.index}`, want = r.file_sha256;
    const mark = await store.get(bucket, `verified/${name}.sha256`);
    if (mark.status === 200 && mark.body.trim() === want && (await store.head(bucket, name)).status === 200) { had++; continue; }
    try {
      const { res, from } = await opener(name, r.index, cids[r.index]?.cid, size);
      const hash = crypto.createHash('sha256');
      const tap = new Transform({ transform(chunk, _e, cb) { hash.update(chunk); cb(null, chunk); } });
      res.on('error', (e) => tap.destroy(e));
      const put = await store.put(bucket, name, res.pipe(tap), size, { 'content-type': 'application/octet-stream' });
      const got = hash.digest('hex');
      if (put.status !== 200) throw new Error(`${name}: put ${put.status} ${String(put.body).slice(0, 200)}`);
      if (got !== want) { await store.del(bucket, name); throw new Error(`${name}: streamed sha256 ${got} is not the transcript's ${want} (from ${from}); deleted`); }
      const m = await store.put(bucket, `verified/${name}.sha256`, want + '\n', want.length + 1, { 'content-type': 'text/plain' });
      if (m.status !== 200) throw new Error(`${name}: marker put ${m.status}`);
      copied++;
      log(`${name} copied from the ${from} and verified`);
    } catch (e) { failed++; log(`ERROR ${e.message}`); }
  }
  const before = await store.get(bucket, 'transcript.json');
  const changed = !(before.status === 200 && before.body === tr);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  for (const k of changed ? ['transcript.json', `transcripts/${stamp}.json`] : []) {
    const p = await store.put(bucket, k, tr, Buffer.byteLength(tr), { 'content-type': 'application/json' });
    if (p.status !== 200) { failed++; log(`ERROR ${k}: put ${p.status}`); }
  }
  log(`done: ${copied} copied, ${had} already verified, ${failed} failed, chain has ${files.length} files`);
  return { copied, had, failed, total: files.length };
}

export async function selftest({ store, bucket, log = console.log }) {
  const k = `selftest/${Date.now()}`, v = `hello ${crypto.randomUUID()}\n`;
  const p = await store.put(bucket, k, v, Buffer.byteLength(v), { 'content-type': 'text/plain' });
  if (p.status !== 200) throw new Error(`put ${p.status} ${String(p.body).slice(0, 300)}`);
  const g = await store.get(bucket, k);
  if (g.status !== 200 || g.body !== v) throw new Error(`read back ${g.status}`);
  log('selftest ok: the keys, the bucket and the endpoint work (an object was written and read back)');
}

async function main() {
  const [cmd = 'once'] = process.argv.slice(2);
  const need = ['B2_ENDPOINT', 'B2_REGION', 'B2_BUCKET', 'B2_KEY_ID', 'B2_APP_KEY'];
  const miss = need.filter((n) => !process.env[n]);
  if (miss.length) { console.error('missing: ' + miss.join(', ')); process.exit(2); }
  const store = s3({ endpoint: process.env.B2_ENDPOINT, region: process.env.B2_REGION, key: process.env.B2_KEY_ID, secret: process.env.B2_APP_KEY });
  const bucket = process.env.B2_BUCKET;
  const sources = { coordinator: process.env.COORDINATOR, window: process.env.WINDOW || 'https://tacit-praxis-ceremony.onrender.com', gateway: process.env.GATEWAY || 'https://ipfs.filebase.io' };
  if (cmd === 'selftest') return selftest({ store, bucket });
  if (cmd === 'once') { const r = await syncOnce({ store, bucket, sources }); process.exit(r.failed ? 1 : 0); }
  if (cmd === 'status') {
    const l = await store.list(bucket, 'verified/');
    console.log(`verified copies in the bucket: ${(l.body.match(/<Key>verified\//g) || []).length}`);
    return;
  }
  console.error('usage: b2-sync.mjs selftest | once | status');
  process.exit(2);
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e.message); process.exit(1); });
