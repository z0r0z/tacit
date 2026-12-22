// Cloudflare-KV-shaped namespace over a pluggable storage driver. Implements
// the slice of the KV API the worker actually uses (see worker/src/index.js):
// get(key) / get(key, 'json'), getWithMetadata(key, { type: 'arrayBuffer' }),
// put(key, value, { expirationTtl }), delete(key), and
// list({ prefix, limit, cursor }) with byte-lexicographic key order — the
// ordering the indexer depends on for zero-padded (height, tx_index) keys.
//
// Driver contract (driver-mem.mjs, driver-pg.mjs):
//   get(ns, key)                    -> { value: Buffer, metadata, expiresAt } | null
//   put(ns, key, buf, { metadata, expiresAt })
//   putMany([{ ns, key, value, metadata, expiresAt }]) -> count after intra-batch
//     dedup (last write wins per (ns, key))
//   delete(ns, key)
//   list(ns, { prefix, limit, after }) -> { entries: [{ name, metadata, expiresAt }], complete }
//   sweepExpired(), close()
// Drivers exclude expired entries from get/list; sweepExpired reclaims rows.

// Intra-batch dedup for driver putMany — the one putMany behavior the
// conformance suite pins, shared so the drivers can't drift. The NUL join
// can't collide: neither namespaces nor worker keys contain NUL.
export const dedupBatch = (rows) =>
  [...new Map(rows.map((r) => [r.ns + String.fromCharCode(0) + r.key, r])).values()];

const LIST_LIMIT_MAX = 1000;

function normalizeType(typeOpt) {
  if (typeof typeOpt === 'string') return typeOpt;
  if (typeOpt && typeof typeOpt === 'object' && typeof typeOpt.type === 'string') return typeOpt.type;
  return 'text';
}

function decodeValue(buf, type) {
  if (type === 'arrayBuffer') {
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  }
  const text = buf.toString('utf8');
  if (type === 'json') return JSON.parse(text);
  return text;
}

function encodeValue(value) {
  if (typeof value === 'string') return Buffer.from(value, 'utf8');
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  throw new TypeError('KV put: unsupported value type (expected string, ArrayBuffer, or TypedArray)');
}

// A TTL's expiry, rounded UP to a step of a tenth of the TTL (at most 5 minutes), so a key lives at most 10% longer than
// asked and never shorter. The step is what keeps a key rewritten often, such as a per-IP token bucket put on every
// request with a one-hour TTL, writing the same expires_at again and again: postgres can then update the row in place
// (a HOT update) instead of adding a new entry to every index on kv, which it must do whenever an indexed column such
// as expires_at changes. Workers KV, the API this shim stands in for, never promised a key expires to the second.
export const TTL_STEP_MAX_MS = 300_000;
export function ttlExpiry(ttlSeconds, now = Date.now()) {
  const ms = Number(ttlSeconds) * 1000;
  const at = now + ms;
  const step = Math.min(TTL_STEP_MAX_MS, Math.floor(ms / 10));
  return step >= 1 ? Math.ceil(at / step) * step : at;
}

function expiresAtFrom(opts = {}) {
  if (opts.expiration != null) return Number(opts.expiration) * 1000; // absolute epoch seconds (import path)
  if (opts.expirationTtl != null) return ttlExpiry(opts.expirationTtl);
  return null;
}

const cursorEncode = (key) => Buffer.from(key, 'utf8').toString('base64url');
const cursorDecode = (cursor) => Buffer.from(cursor, 'base64url').toString('utf8');

export function createKVNamespace(driver, ns) {
  return {
    async get(key, typeOpt) {
      const row = await driver.get(ns, key);
      if (!row) return null;
      return decodeValue(row.value, normalizeType(typeOpt));
    },

    async getWithMetadata(key, typeOpt) {
      const row = await driver.get(ns, key);
      if (!row) return { value: null, metadata: null };
      return {
        value: decodeValue(row.value, normalizeType(typeOpt)),
        metadata: row.metadata ?? null,
      };
    },

    async put(key, value, opts = {}) {
      await driver.put(ns, key, encodeValue(value), {
        metadata: opts.metadata ?? null,
        expiresAt: expiresAtFrom(opts),
      });
    },

    async delete(key) {
      await driver.delete(ns, key);
    },

    async list({ prefix = '', limit = LIST_LIMIT_MAX, cursor = null } = {}) {
      const capped = Math.max(1, Math.min(Number(limit) || LIST_LIMIT_MAX, LIST_LIMIT_MAX));
      // Cursors from Cloudflare KV are opaque blobs, not this shim's
      // base64url(key) form, and can arrive in imported sweep state. Restart
      // such lists from the
      // beginning — every cursor consumer is a resumable sweep that
      // tolerates a fresh pass — and the next persisted cursor is native.
      let after = null;
      if (cursor) {
        const decoded = cursorDecode(cursor);
        if (!decoded.includes(String.fromCharCode(0)) && cursorEncode(decoded) === cursor) after = decoded;
      }
      const { entries, complete } = await driver.list(ns, { prefix, limit: capped, after });
      const keys = entries.map((e) => {
        const k = { name: e.name };
        if (e.expiresAt != null) k.expiration = Math.floor(e.expiresAt / 1000);
        if (e.metadata != null) k.metadata = e.metadata;
        return k;
      });
      return {
        keys,
        list_complete: complete,
        cursor: complete || keys.length === 0 ? null : cursorEncode(keys[keys.length - 1].name),
      };
    },

    // Not part of the Workers KV API — callers must feature-detect it and keep
    // a list()-based path for the Cloudflare runtime. Unlike list() it is not
    // capped, so it returns the true total rather than a page.
    async count({ prefix = '' } = {}) {
      return driver.count(ns, { prefix });
    },

    // Another non-Workers extension: the one safe way to read-modify-write a JSON key more than one
    // caller can post to. fn gets the key's current parsed value, or `init` if there is none, and its
    // return becomes both the stored value and this call's result; the driver guarantees no other
    // withLock call on this exact key runs at the same time, no matter which process or connection it
    // comes from. get() + put() on such a key is a race: see worker/src/qday-board.js's history.
    async withJsonLock(key, init, fn, { expirationTtl } = {}) {
      const expiresAt = expirationTtl == null ? null : ttlExpiry(expirationTtl);
      const out = await driver.withLock(ns, key, async (buf) => {
        const cur = buf ? JSON.parse(decodeValue(buf, 'text')) : init;
        return encodeValue(JSON.stringify(await fn(cur)));
      }, { expiresAt });
      return JSON.parse(decodeValue(out, 'text'));
    },
  };
}
