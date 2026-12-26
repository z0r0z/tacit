import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, existsSync, rmSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { readInventoryCache, reconcileInventoryCache, writeInventoryCache } from '../tools/lib/fastbridge-lp-inventory-cache.mjs';

const ROOT = new URL('../', import.meta.url);
const note = (id, amount = '10000000000', extra = {}) => ({ txid: id.repeat(64), vout: 0, amount, ...extra });
const cached = (id, amount, extra = {}) => note(id, amount, { cls: 'bridgeable', hops: 3, ...extra });

// Run the actual CLI unchanged in an isolated repository-shaped directory. Only wallet/DOM/network dependencies are fakes.
// No real private key, network, transaction or installed package is needed. The real cache module and filesystem are exercised.
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'lp-inventory-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const p of ['tools/lib', 'tests', 'dapp/vendor', 'state']) mkdirSync(join(dir, p), { recursive: true });
  copyFileSync(new URL('tools/fastbridge-lp-inventory.mjs', ROOT), join(dir, 'tools/fastbridge-lp-inventory.mjs'));
  copyFileSync(new URL('tools/lib/fastbridge-lp-inventory-cache.mjs', ROOT), join(dir, 'tools/lib/fastbridge-lp-inventory-cache.mjs'));
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  writeFileSync(join(dir, 'tests/_jsdom.mjs'), `export class JSDOM {
    constructor() { const m = new Map(); this.window = { document: {}, location: {}, navigator: {},
      localStorage: { getItem: k => m.get(k) ?? null, setItem: (k,v) => m.set(k,v) } }; }
  }`);
  writeFileSync(join(dir, 'dapp/vendor/tacit-deps.min.js'), 'export const secp = { getPublicKey: p => new Uint8Array([2, ...p]) };');
  writeFileSync(join(dir, 'dapp/tacit.js'), `
    export const wallet = { address: () => 'fixture-' + wallet.priv[0] };
    export const txOutputEnvelope = tx => ({ opcode: 0x22, payload: tx.outputs });
    export const decodeCXferBppPayload = outputs => ({ outputs });
    export const decodeCXferPayload = decodeCXferBppPayload;
    export const firstInputSenderKey = () => 'fixture-sender';
    export const openTransferOutput = ({ ct }) => ct == null ? null : ({ amount: ct });
    export const bridgeUx = () => ({ noteTracking: async notes => {
      const { readFileSync } = await import('node:fs');
      const f = JSON.parse(readFileSync(process.env.INVENTORY_SCENARIO, 'utf8'));
      if (f.tracking === 'offline') throw new Error('reflection unavailable');
      return new Map(notes.map(n => [n.txid + ':' + n.vout, f.tracking[n.txid] || 'untracked']));
    } });
  `);
  writeFileSync(join(dir, 'network.mjs'), `
    import { readFileSync, appendFileSync } from 'node:fs';
    const fixture = JSON.parse(readFileSync(process.env.INVENTORY_SCENARIO, 'utf8'));
    const reply = (body, status = 200) => ({ ok: status >= 200 && status < 300, status,
      headers: { get: () => null }, json: async () => body });
    globalThis.fetch = async (url, opts) => {
      const p = new URL(url).pathname;
      if (p.includes('/address/')) return reply(fixture.notes.map(n => ({ ...n, value: 546, status: { confirmed: true } })));
      if (p.includes('/tx/')) {
        const n = fixture.notes.find(n => p.endsWith(n.txid));
        if (!n) throw new Error('unexpected transaction');
        return reply({ vin: [{}, { txid: 'ff'.repeat(32), vout: 0 }],
          outputs: Array.from({length: n.vout + 1}, (_, i) => ({ encryptedAmount: i === n.vout ? n.amount : null })) });
      }
      if (p === '/reflection/burndep/trace') {
        const n = JSON.parse(opts.body).note;
        appendFileSync(process.env.INVENTORY_CALLS, n.txid + ':' + n.vout + '\\n');
        const answer = fixture.answers?.[n.txid];
        if (answer === 'offline') throw new Error('fixture offline');
        if (answer === 'crash') process.exit(75);
        if (answer === 'other') return reply({ error: 'fixture service unavailable' }, 503);
        return reply(typeof answer === 'object' ? answer : { ok: true, hops: 3 });
      }
      throw new Error('unexpected network request: ' + url);
    };
    // Skip pacing delays; keep the CLI's hard-stop timer inert.
    globalThis.setTimeout = (fn, ms) => { if (ms !== 150 * 60e3) queueMicrotask(fn); return { unref() {} }; };
  `);
  const output = join(dir, 'state/fastbridge-lp-inventory.json'), callsFile = join(dir, 'calls');
  return {
    output,
    read: () => JSON.parse(readFileSync(output, 'utf8')),
    calls: () => existsSync(callsFile) ? readFileSync(callsFile, 'utf8').trim().split('\n').filter(Boolean) : [],
    run: (notes, { answers = {}, tracking = {}, key = '01', refresh = false, exit = 0 } = {}) => {
      writeFileSync(join(dir, 'scenario.json'), JSON.stringify({ notes, answers, tracking }));
      const r = spawnSync(process.execPath, ['--import', join(dir, 'network.mjs'), join(dir, 'tools/fastbridge-lp-inventory.mjs'), ...(refresh ? ['--refresh'] : [])], {
        encoding: 'utf8', timeout: 10000,
        env: { ...process.env, TMPDIR: join(dir, 'state'), TMP: join(dir, 'state'), TEMP: join(dir, 'state'),
          FB_LP_KEY: key.repeat(32), INVENTORY_SCENARIO: join(dir, 'scenario.json'), INVENTORY_CALLS: callsFile },
      });
      assert.equal(r.status, exit, r.stderr || r.stdout);
      return r.stdout;
    },
  };
}

test('CLI rerun removes spent notes, preserves current traces and traces new holdings', t => {
  const f = fixture(t);
  f.run([note('a'), note('b', '20000000000')]);
  f.run([note('b', '20000000000'), note('c', '5000000000')]);
  assert.deepEqual(f.read().map(n => n.txid), [note('b').txid, note('c').txid]);
  assert.equal(f.read().reduce((n, r) => n + BigInt(r.amount), 0n), 25000000000n);
  assert.equal(f.calls().length, 3, 'the still-current successful trace is reused');
});

for (const answer of ['offline', 'other']) test(`CLI retries a cached ${answer} answer on the next run`, t => {
  const f = fixture(t), n = note('a');
  f.run([n], { answers: { [n.txid]: answer } });
  assert.notEqual(f.read()[0].cls, 'bridgeable');
  f.run([n]);
  assert.equal(f.read()[0].cls, 'bridgeable');
  assert.equal(f.calls().length, 2);
  assert.equal(f.read().length, 1, 'replace the incomplete row rather than append a duplicate');
});

test('CLI shared output does not retain another wallet\'s notes', t => {
  const f = fixture(t);
  f.run([note('a')], { key: '01' });
  f.run([note('b')], { key: '02' });
  assert.deepEqual(f.read().map(n => n.txid), [note('b').txid]);
});

test('CLI saves an empty array after holdings become empty', t => {
  const f = fixture(t);
  f.run([note('a')]);
  f.run([]);
  assert.deepEqual(f.read(), []);
});

test('CLI checkpoints current unknown rows and resumes completed work after interruption', t => {
  const f = fixture(t), a = note('a'), b = note('b'), spent = note('c');
  f.run([spent]);
  f.run([a, b], { answers: { [b.txid]: 'crash' }, exit: 75 });
  assert.deepEqual(f.read().map(n => [n.txid, n.cls]), [[a.txid, 'bridgeable'], [b.txid, 'unknown']]);
  f.run([a, b]);
  assert.ok(f.read().every(n => n.cls === 'bridgeable'));
  assert.equal(f.calls().filter(k => k === a.txid + ':0').length, 1);
  assert.equal(f.calls().filter(k => k === b.txid + ':0').length, 2);
});

test('CLI rebuilds a truncated legacy cache with a warning', t => {
  const f = fixture(t);
  writeFileSync(f.output, '[{"txid":');
  assert.match(f.run([note('a')]), /could not read inventory cache/);
  assert.equal(f.read()[0].cls, 'bridgeable');
});

test('CLI refresh overrides successful cached traces', t => {
  const f = fixture(t);
  f.run([note('a')]);
  f.run([note('a')], { refresh: true });
  assert.equal(f.calls().length, 2);
});

test('legacy cache: ignore malformed, mismatched and duplicate rows without trusting cached amounts', () => {
  const notes = ['a', 'b', 'c', 'd'].map(id => note(id));
  const { results, done } = reconcileInventoryCache(notes, [null, {}, cached('a'),
    cached('b', '999'), cached('c'), cached('c'), cached('d', undefined, { cls: 'unknown' })]);
  assert.deepEqual([...done], [note('a').txid + ':0']);
  assert.deepEqual(results.map(r => r.cls), ['bridgeable', 'unknown', 'unknown', 'unknown']);
  assert.ok(results.every(r => r.amount === '10000000000'));
});

test('file replacement is private, complete and leaves the prior file intact on serialization failure', t => {
  const dir = mkdtempSync(join(tmpdir(), 'lp-cache-write-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'inventory.json');
  writeInventoryCache(path, [cached('a')]);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.throws(() => writeInventoryCache(path, [{ amount: 1n }]));
  assert.deepEqual(readInventoryCache(path), [cached('a')]);
  assert.deepEqual(readdirSync(dir), ['inventory.json']);
  writeInventoryCache(path, []);
  assert.deepEqual(readInventoryCache(path), []);
});

test('non-array cache is discarded with a warning', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lp-cache-read-'));
  try {
    const path = join(dir, 'inventory.json'), warnings = [];
    writeFileSync(path, '{}');
    assert.deepEqual(readInventoryCache(path, m => warnings.push(m)), []);
    assert.equal(warnings.length, 1);
    assert.deepEqual(readInventoryCache(join(dir, 'missing'), m => warnings.push(m)), []);
    assert.equal(warnings.length, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('CLI rechecks a legacy cached 256-hop bridgeable result once, then reuses the corrected result', t => {
  const f = fixture(t), n = note('a');
  writeFileSync(f.output, JSON.stringify([{ ...n, cls: 'bridgeable', hops: 256 }]));
  const opts = { answers: { [n.txid]: { ok: true, hops: 256 } } };
  f.run([n], opts);
  assert.equal(f.read()[0].cls, 'too long');
  assert.equal(f.calls().length, 1);
  f.run([n], opts);
  assert.equal(f.calls().length, 1, 'unchanged classification context still reuses the trace');
});

for (const next of ['untracked', 'offline']) test(`CLI rechecks a tracked exception when tracking becomes ${next}`, t => {
  const f = fixture(t), n = note('a'), answers = { [n.txid]: { ok: true, hops: 256 } };
  f.run([n], { answers, tracking: { [n.txid]: 'tracked' } });
  assert.equal(f.read()[0].cls, 'bridgeable');
  f.run([n], { answers, tracking: next === 'offline' ? next : { [n.txid]: next } });
  assert.equal(f.read()[0].cls, 'too long');
  assert.equal(f.calls().length, 2);
});

test('CLI rechecks a cached too-long result when the reflection starts tracking the note', t => {
  const f = fixture(t), n = note('a'), answers = { [n.txid]: { ok: true, hops: 256 } };
  f.run([n], { answers });
  assert.equal(f.read()[0].cls, 'too long');
  f.run([n], { answers, tracking: { [n.txid]: 'tracked' } });
  assert.equal(f.read()[0].cls, 'bridgeable');
  assert.equal(f.calls().length, 2);
});

test('CLI saves an unknown result before a changed-context retrace is interrupted', t => {
  const f = fixture(t), n = note('a');
  f.run([n], { answers: { [n.txid]: { ok: true, hops: 256 } }, tracking: { [n.txid]: 'tracked' } });
  f.run([n], { answers: { [n.txid]: 'crash' }, exit: 75 });
  assert.equal(f.read()[0].cls, 'unknown');
});
