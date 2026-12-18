// A trace cache is not a holdings snapshot. Only notes opened in this run may be reported.
import { readFileSync, mkdtempSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';

const reusable = new Set(['bridgeable', 'too long', 'shielded-pool exit', 'arrived from Ethereum', 'pool/farm trade']);
const keyOf = (n) => `${n.txid}:${n.vout}`;
const valid = (r) => r && /^[0-9a-f]{64}$/.test(r.txid) && Number.isInteger(r.vout) && r.vout >= 0
  && typeof r.amount === 'string' && /^[1-9][0-9]*$/.test(r.amount) && reusable.has(r.cls);

export function readInventoryCache(path, warn = () => {}) {
  try {
    const rows = JSON.parse(readFileSync(path, 'utf8'));
    if (!Array.isArray(rows)) throw new Error('expected an array');
    return rows;
  } catch (e) {
    if (e.code !== 'ENOENT') warn(`could not read inventory cache: ${e.message}; tracing current holdings again`);
    return [];
  }
}

export function reconcileInventoryCache(notes, cached, { refresh = false, canReuse = () => true } = {}) {
  const byKey = new Map(), duplicates = new Set();
  for (const row of cached) {
    if (!valid(row)) continue;
    const key = keyOf(row);
    if (byKey.has(key)) duplicates.add(key);
    byKey.set(key, row);
  }
  const done = new Set();
  const results = notes.map((n) => {
    const key = keyOf(n), amount = n.amount.toString(), old = byKey.get(key);
    if (!refresh && !duplicates.has(key) && old?.amount === amount && canReuse(old, n)) {
      done.add(key);
      return { ...old, txid: n.txid, vout: n.vout, amount };
    }
    return { txid: n.txid, vout: n.vout, amount, cls: 'unknown', why: 'not traced in this run yet' };
  });
  return { results, done };
}

// Same-directory rename leaves either the previous complete JSON or the new one, never a truncated cache.
// Keep the array format consumed by fastbridge-lp-bridge-home.mjs, including when no notes remain.
export function writeInventoryCache(path, rows) {
  const dir = mkdtempSync(join(dirname(path), '.lp-inventory-'));
  try {
    const next = join(dir, 'next.json');
    writeFileSync(next, JSON.stringify(rows), { mode: 0o600 });
    renameSync(next, path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
