#!/usr/bin/env node
// Upload a large file (the sealed proving key is 5.9 GB) to the S3 mirror from a machine that holds NO storage keys.
// This side signs; the other side only gets one expiring link for each part of one object.
//
//   node upkeep/publish-keys.mjs plan <object name> <size in bytes> <out dir>   # on the keyed machine: <out dir>/upload.sh + upload.json
//   sh upload.sh <file>                                                         # on the machine with the file: PUTs the parts, writes etags.txt
//   node upkeep/publish-keys.mjs finish <out dir> <etags.txt>                   # on the keyed machine: joins the parts, prints the CID
//
// MIRROR_KEY, MIRROR_SECRET, MIRROR_BUCKET (and MIRROR_ENDPOINT, default Filebase) come from the environment and are never written out.
import crypto from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const PART = 256 * 1024 * 1024;
const EXPIRES = 12 * 3600;
const REGION = 'us-east-1';
const { MIRROR_KEY: KEY, MIRROR_SECRET: SECRET, MIRROR_BUCKET: BUCKET, MIRROR_ENDPOINT: ENDPOINT = 'https://s3.filebase.com' } = process.env;
if (!KEY || !SECRET || !BUCKET) { console.error('set MIRROR_KEY, MIRROR_SECRET and MIRROR_BUCKET'); process.exit(2); }
const HOST = new URL(ENDPOINT).host;

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const hmac = (k, s) => crypto.createHmac('sha256', k).update(s).digest();
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

// SigV4 in the query string: the link carries its own permission, for this method, object and part only.
function presign(method, name, query = {}) {
  const now = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const scope = `${now.slice(0, 8)}/${REGION}/s3/aws4_request`;
  const path = `/${BUCKET}/${name.split('/').map(enc).join('/')}`;
  const q = { ...query, 'X-Amz-Algorithm': 'AWS4-HMAC-SHA256', 'X-Amz-Credential': `${KEY}/${scope}`, 'X-Amz-Date': now, 'X-Amz-Expires': String(EXPIRES), 'X-Amz-SignedHeaders': 'host' };
  const qs = Object.keys(q).sort().map((k) => `${enc(k)}=${enc(q[k])}`).join('&');
  const canon = [method, path, qs, `host:${HOST}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const k = hmac(hmac(hmac(hmac('AWS4' + SECRET, now.slice(0, 8)), REGION), 's3'), 'aws4_request');
  const sig = hmac(k, ['AWS4-HMAC-SHA256', now, scope, sha(canon)].join('\n')).toString('hex');
  return `https://${HOST}${path}?${qs}&X-Amz-Signature=${sig}`;
}

async function call(method, name, query, body) {
  const r = await fetch(presign(method, name, query), { method, body });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${name}: ${r.status} ${text.slice(0, 300)}`);
  return { text, headers: r.headers };
}

const [cmd, a, b, c] = process.argv.slice(2);
if (cmd === 'plan') {
  const [name, size, out] = [a, Number(b), c];
  if (!name || !Number.isSafeInteger(size) || size <= 0 || !out) throw new Error('usage: plan <object name> <size> <out dir>');
  const { text } = await call('POST', name, { uploads: '' });
  const uploadId = text.match(/<UploadId>([^<]+)<\/UploadId>/)?.[1];
  if (!uploadId) throw new Error(`no upload id in: ${text.slice(0, 300)}`);
  const parts = Math.ceil(size / PART);
  const lines = ['#!/bin/sh', '# sh upload.sh <file>: PUTs each part with its own link; a part that fails is retried, and a rerun skips the done ones.', 'set -eu', 'F=$1',
    `[ "$(wc -c < "$F" | tr -d ' ')" = ${size} ] || { echo "the file is not ${size} bytes"; exit 1; }`, 'touch etags.txt'];
  for (let i = 1; i <= parts; i++) {
    const url = presign('PUT', name, { partNumber: String(i), uploadId });
    lines.push(
      `if ! grep -q "^${i} " etags.txt; then`,
      `  dd if="$F" bs=1048576 skip=${(i - 1) * (PART / 1048576)} count=${PART / 1048576} 2>/dev/null > part.tmp`,
      `  curl -fsS --retry 5 --retry-all-errors -D headers.tmp -o /dev/null -X PUT --data-binary @part.tmp '${url}'`,
      `  E=$(tr -d '\\r' < headers.tmp | awk 'tolower($1)=="etag:"{print $2}')`,
      `  [ -n "$E" ] || { echo "part ${i}: no ETag"; exit 1; }`,
      `  echo "${i} $E" >> etags.txt; echo "part ${i}/${parts} done"`,
      'fi');
  }
  lines.push('rm -f part.tmp headers.tmp', 'echo all parts uploaded');
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'upload.sh'), lines.join('\n') + '\n', { mode: 0o600 });
  writeFileSync(join(out, 'upload.json'), JSON.stringify({ name, size, uploadId, parts }, null, 2) + '\n', { mode: 0o600 });
  console.log(`${name}: ${parts} part link(s), good for ${EXPIRES / 3600} h, in ${join(out, 'upload.sh')}`);
} else if (cmd === 'finish') {
  const plan = JSON.parse(readFileSync(join(a, 'upload.json'), 'utf8'));
  const tags = new Map(readFileSync(b, 'utf8').trim().split('\n').map((l) => l.split(' ')).map(([n, e]) => [Number(n), e]));
  if (tags.size !== plan.parts) throw new Error(`${tags.size} of ${plan.parts} parts have an ETag`);
  const xml = `<CompleteMultipartUpload>${[...tags].sort((x, y) => x[0] - y[0]).map(([n, e]) => `<Part><PartNumber>${n}</PartNumber><ETag>${e}</ETag></Part>`).join('')}</CompleteMultipartUpload>`;
  const done = await call('POST', plan.name, { uploadId: plan.uploadId }, xml);
  if (/<Error>/.test(done.text)) throw new Error(done.text.slice(0, 300));
  const head = await call('HEAD', plan.name, {});
  const length = Number(head.headers.get('content-length'));
  if (length !== plan.size) throw new Error(`stored ${length} bytes, expected ${plan.size}`);
  console.log(JSON.stringify({ name: plan.name, size: length, cid: head.headers.get('x-amz-meta-cid') }));
} else if (cmd === 'delete') {
  await call('DELETE', a, {});
  console.log(`deleted ${a}`);
} else {
  console.error('usage: plan <object name> <size> <out dir> | finish <out dir> <etags.txt> | delete <object name>');
  process.exit(2);
}
