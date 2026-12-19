// Postgres KV driver. One table holds both namespaces; keys compare and sort
// under COLLATE "C" (byte order) to match Cloudflare KV's lexicographic list
// contract regardless of the database's default collation. `pg` is imported
// lazily so test/local runs on the mem driver don't need it installed.

import { dedupBatch } from './kv-store.mjs';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS kv (
  ns text NOT NULL,
  k text NOT NULL,
  v bytea NOT NULL,
  metadata jsonb,
  expires_at timestamptz,
  PRIMARY KEY (ns, k)
);
CREATE INDEX IF NOT EXISTS kv_list_idx ON kv (ns, k COLLATE "C");
`;

// Errors that mean the connection died mid-query and an idempotent retry is
// safe — the socket-level codes plus the pg SQLSTATEs for admin shutdown /
// connection failure. Callers own the retry policy (attempts, backoff); the
// driver owns knowing which errors are worth retrying.
const TRANSIENT_CODES = new Set([
  'EHOSTUNREACH', 'ENETUNREACH', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE',
  '57P01', '08006', '08003', '08000',
]);
export const isTransientError = (e) => TRANSIENT_CODES.has(e?.code);

// Smallest string strictly greater than every key with this prefix, under
// byte order. Worker key prefixes are ASCII (hex, colons, dashes), so
// incrementing the last unit is exact.
function prefixUpperBound(prefix) {
  for (let i = prefix.length - 1; i >= 0; i--) {
    const c = prefix.charCodeAt(i);
    if (c < 0xff) return prefix.slice(0, i) + String.fromCharCode(c + 1);
  }
  return null;
}

// The sweep finds expired rows through this partial index; without it every sweep (each cron tick) reads the whole table. It is built
// CONCURRENTLY, so a live table keeps taking writes while it builds, and by one process at a time (a rolling deploy runs two): a build that
// died part way leaves an invalid index, which is dropped and built again. Only rows that carry an expiry are in it.
const EXPIRES_INDEX = 'kv_expires_idx';
const INDEX_LOCK = 0x6b76_6578;   // pg_try_advisory_lock key held while building ('kvex')
export async function ensureExpiresIndex(pool) {
  const client = await pool.connect();
  try {
    const { rows: [lock] } = await client.query('SELECT pg_try_advisory_lock($1) AS got', [INDEX_LOCK]);
    if (!lock.got) return 'busy';
    try {
      const { rows } = await client.query('SELECT i.indisvalid AS ok FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid WHERE c.relname = $1', [EXPIRES_INDEX]);
      if (rows.length && rows[0].ok) return 'ok';
      if (rows.length) await client.query(`DROP INDEX CONCURRENTLY IF EXISTS ${EXPIRES_INDEX}`);
      await client.query(`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${EXPIRES_INDEX} ON kv (expires_at) WHERE expires_at IS NOT NULL`);
      return 'built';
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [INDEX_LOCK]).catch(() => {});
    }
  } finally {
    client.release();
  }
}

// `maintain`: the one process that also keeps the table's indexes (the API's main process, not its worker threads, whose pools are small).
export async function createPgDriver(databaseUrl, { max = 10, maintain = false } = {}) {
  const { default: pg } = await import('pg');
  // Long idle timeout + TCP keepalive: with the default 10s reap, a traffic
  // lull empties the pool and the next request pays a fresh TLS+auth
  // handshake (~50-150ms) before its first query.
  const pool = new pg.Pool({ connectionString: databaseUrl, max, idleTimeoutMillis: 60_000, keepAlive: true });
  // Without this listener, an idle client dropping (Render recycling a
  // connection, a network blip) re-emits as an unhandled error and crashes the
  // process; log and swallow so the pool just reconnects on the next query.
  pool.on('error', (err) => console.error('[pg-pool] idle client error (recovering):', err.code || err.message));
  // The schema's statements only when something is missing. CREATE INDEX IF NOT EXISTS takes a SHARE lock on the table before it sees the index is
  // there, and every worker thread opens a driver: on the live table each start held writes up for a moment, and one that came during the index build
  // below deadlocked it (40P01, 12-13). to_regclass looks the names up without locking anything.
  const { rows: [have] } = await pool.query("SELECT to_regclass('kv') IS NOT NULL AS t, to_regclass('kv_list_idx') IS NOT NULL AS i");
  if (!have.t || !have.i) await pool.query(SCHEMA);
  // in the background: a first build on a large table takes minutes, and the API serves meanwhile (the sweep reads the table as before until it is there).
  // A build another session's lock broke (a deadlock, a lock wait cut short) is tried again a minute later, a few times.
  if (maintain) {
    const build = (left) => ensureExpiresIndex(pool).then(
      (r) => { if (r !== 'ok') console.log(`[pg] ${EXPIRES_INDEX}: ${r}`); },
      (e) => {
        const again = left > 0 && ['40P01', '55P03', '57014', '40001'].includes(e.code);
        console.error(`[pg] ${EXPIRES_INDEX} not built${again ? ', trying again in a minute' : ''} (the sweep reads the whole table until it is):`, e.code || e.message);
        if (again) setTimeout(() => build(left - 1), 60_000).unref?.();
      },
    );
    build(5);
  }

  const msOf = (ts) => (ts ? new Date(ts).getTime() : null);
  const rowOut = (r) => ({
    value: r.v,
    metadata: r.metadata ?? null,
    expiresAt: msOf(r.expires_at),
  });

  // Batched upsert: one multi-row INSERT per call. `put` delegates here so
  // the upsert SQL and row marshalling live in exactly one place.
  async function putMany(rows) {
    if (!rows.length) return 0;
    // Dedup first — a multi-row ON CONFLICT errors if the same key appears
    // twice in one statement.
    const uniq = dedupBatch(rows);
    const tuples = [];
    const params = [];
    let i = 1;
    for (const r of uniq) {
      tuples.push(`($${i++},$${i++},$${i++},$${i++},$${i++})`);
      params.push(r.ns, r.key, r.value,
        r.metadata == null ? null : JSON.stringify(r.metadata),
        r.expiresAt == null ? null : new Date(r.expiresAt));
    }
    await pool.query(
      `INSERT INTO kv (ns, k, v, metadata, expires_at) VALUES ${tuples.join(',')}
       ON CONFLICT (ns, k) DO UPDATE SET v = EXCLUDED.v, metadata = EXCLUDED.metadata, expires_at = EXCLUDED.expires_at`,
      params,
    );
    return uniq.length;
  }

  return {
    // Locks (ns,key) across every connection and every process talking to this database — a rolling
    // deploy briefly runs two — then reads the current row, hands it to fn, and stores what fn returns, all
    // before anything else touching this exact key can run. pg_advisory_xact_lock is held by the
    // transaction, not the Node process, and auto-releases on COMMIT/ROLLBACK, so there is nothing to leak
    // if the connection dies mid-way. This is what a key several writers share (qday's all-time board; any
    // future one like it) needs and worker/src/kv-counter.js's withKeyLock cannot give it: that lock is
    // only ever a promise chain in one process's memory, gone the moment that process is replaced.
    async withLock(ns, key, fn, { expiresAt = null } = {}) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        // The two-int4 form, hashing ns and key separately, not a NUL-joined string: postgres's text
        // parameters reject an embedded NUL byte outright, so `ns + '\0' + key` as one parameter fails
        // before the query even runs.
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [ns, key]);
        const { rows } = await client.query(
          `SELECT v FROM kv WHERE ns = $1 AND k = $2 AND (expires_at IS NULL OR expires_at > now())`,
          [ns, key],
        );
        const value = await fn(rows.length ? rows[0].v : null);
        await client.query(
          `INSERT INTO kv (ns, k, v, metadata, expires_at) VALUES ($1, $2, $3, NULL, $4)
           ON CONFLICT (ns, k) DO UPDATE SET v = EXCLUDED.v, metadata = NULL, expires_at = EXCLUDED.expires_at`,
          [ns, key, value, expiresAt == null ? null : new Date(expiresAt)],
        );
        await client.query('COMMIT');
        return value;
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },

    async get(ns, key) {
      // Named statement: get() runs several times per uncached request and
      // its text never varies, so let each connection parse/plan it once.
      const { rows } = await pool.query({
        name: 'kv-get',
        text: `SELECT v, metadata, expires_at FROM kv
         WHERE ns = $1 AND k = $2 AND (expires_at IS NULL OR expires_at > now())`,
        values: [ns, key],
      });
      return rows.length ? rowOut(rows[0]) : null;
    },

    async put(ns, key, value, { metadata = null, expiresAt = null } = {}) {
      await putMany([{ ns, key, value, metadata, expiresAt }]);
    },

    putMany,

    async delete(ns, key) {
      const { rowCount } = await pool.query('DELETE FROM kv WHERE ns = $1 AND k = $2', [ns, key]);
      return rowCount > 0;
    },

    // Row count for a prefix. The list path exists to enumerate keys; callers
    // that only want a total were paying to materialise every row to read
    // .length, which on a large prefix is the dominant cost of the whole query.
    async count(ns, { prefix = '' } = {}) {
      const params = [ns];
      const where = ['ns = $1', '(expires_at IS NULL OR expires_at > now())'];
      if (prefix) {
        params.push(prefix);
        where.push(`k COLLATE "C" >= $${params.length}`);
        const upper = prefixUpperBound(prefix);
        if (upper != null) {
          params.push(upper);
          where.push(`k COLLATE "C" < $${params.length}`);
        }
      }
      const { rows } = await pool.query(
        `SELECT count(*)::bigint AS n FROM kv WHERE ${where.join(' AND ')}`,
        params,
      );
      return Number(rows[0]?.n ?? 0);
    },

    async list(ns, { prefix = '', limit = 1000, after = null } = {}) {
      const params = [ns];
      const where = ['ns = $1', '(expires_at IS NULL OR expires_at > now())'];
      if (prefix) {
        params.push(prefix);
        where.push(`k COLLATE "C" >= $${params.length}`);
        const upper = prefixUpperBound(prefix);
        if (upper != null) {
          params.push(upper);
          where.push(`k COLLATE "C" < $${params.length}`);
        }
      }
      if (after != null) {
        params.push(after);
        where.push(`k COLLATE "C" > $${params.length}`);
      }
      params.push(limit + 1); // one extra row decides `complete` without a second query
      const { rows } = await pool.query(
        `SELECT k, metadata, expires_at FROM kv
         WHERE ${where.join(' AND ')}
         ORDER BY k COLLATE "C"
         LIMIT $${params.length}`,
        params,
      );
      const complete = rows.length <= limit;
      const slice = complete ? rows : rows.slice(0, limit);
      return {
        entries: slice.map((r) => ({
          name: r.k,
          metadata: r.metadata ?? null,
          expiresAt: msOf(r.expires_at),
        })),
        complete,
      };
    },

    // the size of the database on disk as Postgres counts it, in bytes (what server/disk-guard.mjs watches)
    async databaseSize() {
      const { rows } = await pool.query('SELECT pg_database_size(current_database())::bigint AS n');
      return Number(rows[0].n);
    },

    async sweepExpired() {
      const { rowCount } = await pool.query(
        'DELETE FROM kv WHERE expires_at IS NOT NULL AND expires_at <= now()',
      );
      return rowCount;
    },

    async close() {
      await pool.end();
    },
  };
}
