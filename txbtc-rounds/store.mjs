// The bucket the makers' files go to (Filebase: S3 in front, each object pinned on IPFS). The account's keys stay in this process: a maker
// is given links, each good for one object of its own slot, one size and a few hours.
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const hmac = (k, s) => crypto.createHmac('sha256', k).update(s).digest();
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

// `bind`: sign the object's size and sha256 into the link. Filebase holds an upload to the size and not to the hash (tried on 2 Jan 2027: a
// longer body was refused, one with a byte changed was taken), so the hash is the fetchers' to check, part by part, as they do. Off, the link
// is the plain kind (one object, any body), and the size is checked after the upload.
export function makeStore({ endpoint, bucket, key, secret, region = 'us-east-1', bind = true, now = () => new Date() }) {
  const base = new URL(endpoint), host = base.host;
  function presign(method, k, { expires, size, sha256 } = {}) {
    const stamp = now().toISOString().replace(/[:-]|\.\d{3}/g, ''), day = stamp.slice(0, 8), scope = `${day}/${region}/s3/aws4_request`;
    const headers = { host, ...(bind && size != null ? { 'content-length': String(size), 'x-amz-content-sha256': sha256 } : {}) }, names = Object.keys(headers).sort();
    const query = Object.entries({ 'X-Amz-Algorithm': 'AWS4-HMAC-SHA256', 'X-Amz-Credential': `${key}/${scope}`, 'X-Amz-Date': stamp, 'X-Amz-Expires': String(expires), 'X-Amz-SignedHeaders': names.join(';') })
      .map(([a, b]) => `${enc(a)}=${enc(b)}`).sort().join('&');
    const path = `/${bucket}/${k.split('/').map(enc).join('/')}`;
    const canon = [method, path, query, names.map((n) => `${n}:${headers[n]}\n`).join(''), names.join(';'), headers['x-amz-content-sha256'] || 'UNSIGNED-PAYLOAD'].join('\n');
    const sig = hmac(hmac(hmac(hmac(hmac(`AWS4${secret}`, day), region), 's3'), 'aws4_request'), ['AWS4-HMAC-SHA256', stamp, scope, sha(canon)].join('\n')).toString('hex');
    const { host: _, ...send } = headers;
    return { url: `${base.origin}${path}?${query}&X-Amz-Signature=${sig}`, headers: send };
  }
  function call(method, k, body) {
    const link = presign(method, k, { expires: 600, ...(body != null ? { size: Buffer.byteLength(body), sha256: sha(body) } : {}) });
    return new Promise((resolve, reject) => {
      const r = (base.protocol === 'https:' ? https : http).request(link.url, { method, headers: { ...link.headers, ...(body != null ? { 'content-length': Buffer.byteLength(body) } : {}) }, timeout: 40_000 }, (res) => {
        const out = []; res.on('data', (c) => out.push(c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(out) }));
      });
      r.on('timeout', () => r.destroy(new Error('the store did not answer'))); r.on('error', reject); r.end(body);
    });
  }
  return {
    link: (k, size, sha256, expires) => presign('PUT', k, { expires, size, sha256 }),
    // { size, cid } of an object, or null when it is not there
    head: async (k) => {
      const r = await call('HEAD', k);
      if (r.status === 404) return null;
      if (r.status !== 200) throw new Error(`the store answered ${r.status}`);
      return { size: Number(r.headers['content-length']), cid: /^[A-Za-z0-9]{40,120}$/.test(r.headers['x-amz-meta-cid'] || '') ? r.headers['x-amz-meta-cid'] : null };
    },
    put: async (k, body) => { const r = await call('PUT', k, body); if (r.status !== 200) throw new Error(`the store answered ${r.status}`); },
    get: async (k) => { const r = await call('GET', k); return r.status === 200 ? r.body.toString() : null; },
    del: async (k) => { const r = await call('DELETE', k); if (![200, 204, 404].includes(r.status)) throw new Error(`the store answered ${r.status}`); },
  };
}
