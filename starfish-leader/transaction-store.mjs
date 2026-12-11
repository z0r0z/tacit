// One leader process owns this journal. Unlike held.json it survives held-block invalidation.
import { mkdirSync, openSync, writeFileSync, fsyncSync, closeSync, renameSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { keccak_256 } from '../dapp/vendor/tacit-deps.min.js';
import { bytesOf, hexOf } from './abi.mjs';
const hex = (s, n) => typeof s === 'string' && new RegExp(`^0x[0-9a-fA-F]{${n}}$`).test(s);
export function validateTransaction(j) {
  if (!j || j.v !== 1 || !(typeof j.chainId === 'string' && /^\d+$/.test(j.chainId)) || !(typeof j.nonce === 'string' && /^\d+$/.test(j.nonce))
    || !hex(j.from, 40) || !hex(j.to, 40) || !(typeof j.data === 'string' && /^0x(?:[0-9a-fA-F]{2})*$/.test(j.data))
    || typeof j.intent !== 'string' || !j.intent || !Array.isArray(j.attempts) || !j.attempts.length
    || !j.attempts.every(a => a && typeof a.raw === 'string' && /^0x02(?:[0-9a-fA-F]{2})+$/.test(a.raw)
      && hex(a.hash, 64) && hexOf(keccak_256(bytesOf(a.raw))) === a.hash.toLowerCase())
    || (j.receipt != null && (!['0x0', '0x1'].includes(j.receipt.status)
      || !j.attempts.some(a => a.hash.toLowerCase() === j.receipt.transactionHash?.toLowerCase())))) {
    throw new Error('invalid transaction journal; refusing to select a new nonce');
  }
  return j;
}
export function transactionStore(file) {
  return {
    load() {
      let text;
      try { text = readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
      return validateTransaction(JSON.parse(text));
    },
    save(j) {
      validateTransaction(j);
      mkdirSync(dirname(file), { recursive: true });
      const fd = openSync(file + '.tmp', 'w', 0o600);
      try { writeFileSync(fd, JSON.stringify(j)); fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(file + '.tmp', file);
      const dir = openSync(dirname(file), 'r');
      try { fsyncSync(dir); } finally { closeSync(dir); }
    },
  };
}
