import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeFileStorage } from '../fastbridge-lp/lib/storage.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tacit-file-storage-'));
  const listeners = new Set(process.listeners('exit'));
  t.after(() => {
    for (const listener of process.listeners('exit')) if (!listeners.has(listener)) process.removeListener('exit', listener);
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, file: join(dir, 'storage.json') };
}

test('a missing file starts empty and persists string values through a restart', t => {
  const { file } = fixture(t);
  const store = makeFileStorage(file);
  assert.equal(store.length, 0);
  assert.equal(existsSync(file), false);
  store.setItem('network', 'mainnet'); store.setItem('height', 123); store.flush();
  const restored = makeFileStorage(file);
  assert.equal(restored.getItem('network'), 'mainnet');
  assert.equal(restored.getItem('height'), '123');
  restored.removeItem('height'); restored.flush();
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { network: 'mainnet' });
});

test('valid bridge journal strings and special keys survive a restart', t => {
  const { file } = fixture(t);
  const rows = Object.fromEntries([['tacit-burndep-bridge-v1:mainnet:fixture', '[{"id":"fixture:0","stage":"burn-sent"}]'], ['__proto__', 'kept'], ['empty', '']]);
  writeFileSync(file, JSON.stringify(rows));
  const store = makeFileStorage(file);
  for (const [key, value] of Object.entries(rows)) assert.equal(store.getItem(key), value);
  store.setItem('network', 'mainnet'); store.flush();
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { ...rows, network: 'mainnet' });
});

for (const [name, bytes] of [
  ['truncated journal', '{"private-fixture":"unfinished'], ['empty file', ''], ['invalid syntax', '{broken}'],
  ['null', 'null'], ['array', '[]'], ['number', '7'], ['string', '"text"'],
  ['object value', '{"journal":{}}'], ['numeric value', '{"height":12}'],
]) test(`${name}: refuse startup and preserve original bytes`, t => {
  const { dir, file } = fixture(t);
  writeFileSync(file, bytes);
  const listeners = process.listenerCount('exit');
  let error;
  try {
    const store = makeFileStorage(file);
    // This mirrors the caller's ordinary startup write, if loading incorrectly succeeds.
    store.setItem('tacit-network-v1', 'mainnet'); store.flush();
  } catch (e) { error = e; }
  assert.equal(readFileSync(file, 'utf8'), bytes, 'startup must not replace an unreadable journal');
  assert.ok(error, 'startup must report the load failure');
  assert.match(error.message, /storage.*left untouched/i);
  assert.doesNotMatch(error.message, /private-fixture|unfinished/);
  assert.equal(process.listenerCount('exit'), listeners, 'failed loading must not register a later writer');
  assert.deepEqual(readdirSync(dir), ['storage.json']);
});

test('a directory at the storage path is a read error, not a first run', t => {
  const { file } = fixture(t);
  mkdirSync(file); writeFileSync(join(file, 'keep'), 'original');
  assert.throws(() => makeFileStorage(file), /storage.*left untouched/i);
  assert.equal(readFileSync(join(file, 'keep'), 'utf8'), 'original');
});

test('permission-denied reads preserve the existing file', t => {
  const { file } = fixture(t);
  writeFileSync(file, '{"journal":"keep"}'); chmodSync(file, 0);
  try {
    try { readFileSync(file); t.skip('this account can read mode-000 files'); return; } catch (e) { assert.equal(e.code, 'EACCES'); }
    assert.throws(() => makeFileStorage(file), /storage.*EACCES.*left untouched/i);
  } finally { chmodSync(file, 0o600); }
  assert.equal(readFileSync(file, 'utf8'), '{"journal":"keep"}');
});
