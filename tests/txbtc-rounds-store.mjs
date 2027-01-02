// A stand-in for the bucket and its IPFS gateway, for the rounds' tests: it takes a signed link only as S3 does (the signature over the
// method, the path, the query and every signed header; the body's own length and hash), and serves each object by its CID.
//   node tests/txbtc-rounds-store.mjs <port>   (key "test-key", secret "test-secret")
import { createServer } from 'node:http';
import { createHash, createHmac } from 'node:crypto';
const sha = (b) => createHash('sha256').update(b).digest('hex'), mac = (k, s) => createHmac('sha256', k).update(s).digest();
export function fakeStore({ secret = 'test-secret', corrupt = () => false } = {}) {
  const objects = new Map(), byCid = new Map(), puts = [];
  const server = createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x'), chunks = []; for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks), end = (code, b = '', h = {}) => { res.writeHead(code, h); res.end(b); };
    if (u.pathname.startsWith('/ipfs/')) {
      const o = byCid.get(u.pathname.slice(6)); if (!o) return end(404);
      const from = Number(/^bytes=(\d+)-$/.exec(req.headers.range || '')?.[1] || 0);
      return end(from ? 206 : 200, o.subarray(from));
    }
    const q = u.searchParams, sig = q.get('X-Amz-Signature'), names = (q.get('X-Amz-SignedHeaders') || '').split(';');
    if (!sig) return end(403, 'no signature');
    const stamp = q.get('X-Amz-Date'), scope = q.get('X-Amz-Credential').split('/').slice(1).join('/'), at = Date.parse(stamp.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, '$1-$2-$3T$4:$5:$6Z'));
    const query = req.url.split('?')[1].split('&').filter((x) => !x.startsWith('X-Amz-Signature=')).sort().join('&');
    const canon = [req.method, u.pathname, query, names.map((n) => `${n}:${req.headers[n]}\n`).join(''), names.join(';'), names.includes('x-amz-content-sha256') ? req.headers['x-amz-content-sha256'] : 'UNSIGNED-PAYLOAD'].join('\n');
    const k = scope.split('/').reduce((key, s) => mac(key, s), `AWS4${secret}`);
    if (mac(k, ['AWS4-HMAC-SHA256', stamp, scope, sha(canon)].join('\n')).toString('hex') !== sig) return end(403, 'SignatureDoesNotMatch');
    if (Date.now() > at + Number(q.get('X-Amz-Expires')) * 1000) return end(403, 'expired');
    if (names.includes('x-amz-content-sha256') && req.method === 'PUT' && sha(body) !== req.headers['x-amz-content-sha256']) return end(400, 'the body is not the signed one');
    if (req.method === 'PUT') { const cid = `Qm${sha(body).slice(0, 44)}`; objects.set(u.pathname, { body, cid }); byCid.set(cid, corrupt(u.pathname) ? Buffer.from(body).fill(7, 0, 9) : body); puts.push(u.pathname); return end(200); }
    const o = objects.get(u.pathname);
    if (req.method === 'DELETE') { objects.delete(u.pathname); return end(204); }
    if (!o) return end(404);
    res.writeHead(200, { 'content-length': o.body.length, 'x-amz-meta-cid': o.cid }); res.end(req.method === 'HEAD' ? undefined : o.body);
  });
  return { server, objects, puts };
}
if (process.argv[1]?.endsWith('txbtc-rounds-store.mjs')) fakeStore().server.listen(Number(process.argv[2]), '127.0.0.1');
