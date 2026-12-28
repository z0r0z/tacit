import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

function required(name) {
  if (!process.env[name])
    throw new Error(`Missing ${name}`);

  return path.resolve(process.env[name]);
}

const repo = required('TACIT_M14_REPO');
const evidence = required('TACIT_M14_EVIDENCE_DIR');
const output = required('TACIT_M14_FRAMED_DIR');

const rawDir = path.resolve(
  process.env.TACIT_M14_RAW_DIR ||
  path.join(evidence, 'raw-blocks')
);

const {
  parseBlock,
  parseHeader,
  parseTx,
  makeEsplora
} = await import(pathToFileURL(path.join(
  repo, 'worker-relay/src/lib/btc-pool-chain.js'
)).href);

const sha = b => createHash('sha256')
  .update(b).digest('hex');

function check(ok, message) {
  if (!ok) throw new Error(message);
}

function readPinned(file, expected) {
  const data = fs.readFileSync(file);
  check(sha(data) === expected, `Digest mismatch: ${file}`);
  return data;
}

const report = JSON.parse(readPinned(
  path.join(evidence, 'replay-acquisition.json'),
  '8c2b0c75e32870f6c63a8a0b5eb631e4e51b0238e1fb185e62dbc7af675688af'
));

const manifest = readPinned(
  path.join(evidence, 'framed-blocks.sha256'),
  'ab1c85ba86699ce4260bd12944e73a3de0235f5cc22e27cb2629b1a206b7159b'
);

const headers = readPinned(
  path.join(evidence, 'compact/headers.bin'),
  '6f05fa53ad0b942713463bb7092843b2a8a6945dec1eb2deda9f40cab5148262'
);

const expected = new Map(
  manifest.toString('utf8').trim().split('\n').map(line => {
    const [digest, name] = line.trim().split(/\s+/);
    return [name, digest];
  })
);

check(expected.size === 157, 'Invalid frame manifest');
check(report.blocks.length === 157, 'Invalid block manifest');

fs.mkdirSync(rawDir, { recursive: true });
fs.mkdirSync(output, { recursive: true });

const api = makeEsplora([
  'https://blockstream.info/api',
  'https://mempool.space/api'
], {
  timeoutMs: 90000,
  gapMs: 500,
  maxInflight: 1,
  log: console.log
});

async function download(hash) {
  for (let i = 0; i < 8; i++) {
    try {
      return Buffer.from(await api.rawBlock(hash));
    } catch (err) {
      if (i === 7) throw err;

      await new Promise(r => setTimeout(r, Math.max(
        err.restMs || 0,
        Math.min(300000, 20000 * 2 ** i)
      )));
    }
  }
}

function u32(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
}

function atomicWrite(file, data) {
  fs.writeFileSync(`${file}.part`, data);
  fs.renameSync(`${file}.part`, file);
}

let total = 0;
let downloaded = 0;
let reused = 0;

for (const [i, record] of report.blocks.entries()) {
  const height = 969026 + i;

  check(record.height === height, 'Noncontiguous height');

  const offset = (height - 948242) * 80;
  const header = headers.subarray(offset, offset + 80);

  check(header.length === 80, 'Missing header');
  check(parseHeader(header).hash === record.hash, 'Header hash mismatch');

  const file = path.join(rawDir, `${height}.raw`);
  const cached = fs.existsSync(file);

  const raw = cached
    ? fs.readFileSync(file)
    : await download(record.hash);

  check(sha(raw) === record.sha256, `Raw digest mismatch ${height}`);
  check(raw.subarray(0, 80).equals(header), 'Header mismatch');

  const block = parseBlock(raw, record.hash);

  check(
    block.txs.length === record.transactions,
    'Transaction count mismatch'
  );

  const marker = raw[80];

  let pos = 80 + (
    marker < 253 ? 1 :
    marker === 253 ? 3 :
    marker === 254 ? 5 : 9
  );

  const parts = [u32(block.txs.length)];

  for (const known of block.txs) {
    const { tx, end } = parseTx(raw, pos);

    check(tx.txid === known.txid, 'TXID mismatch');
    check(end > pos && end <= raw.length, 'Invalid framing');

    parts.push(u32(end - pos), raw.subarray(pos, end));

    pos = end;
    total++;
  }

  check(pos === raw.length, 'Trailing block data');

  const framed = Buffer.concat(parts);
  const name = `${height}.bin`;

  check(
    sha(framed) === expected.get(name),
    `Frame digest mismatch ${height}`
  );

  if (!cached) {
    atomicWrite(file, raw);
    downloaded++;
  } else {
    reused++;
  }

  atomicWrite(path.join(output, name), framed);

  if ((i + 1) % 20 === 0 || i === 156)
    console.log(`BLOCKS=${i + 1}/157 TXS=${total}`);
}

check(total === 708209, 'Incomplete reconstruction');

atomicWrite(path.join(output, 'SHA256SUMS'), manifest);

console.log(`BLOCKS_REUSED=${reused}`);
console.log(`BLOCKS_DOWNLOADED=${downloaded}`);
console.log(`TRANSACTIONS=${total}`);
console.log('REPRODUCTION_COMPLETE');
