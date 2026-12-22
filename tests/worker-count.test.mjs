// One worker a pool on a phone or a low-memory machine (dapp/worker-count.js), and every scan pool sized by it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { smallDevice, workerCount } from '../dapp/worker-count.js';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';

test('phones, tablets and low-memory machines get one worker a pool', () => {
  for (const nav of [
    { userAgent: IPHONE, hardwareConcurrency: 6 },
    { userAgent: ANDROID, hardwareConcurrency: 8, deviceMemory: 8 },
    { userAgent: MAC, hardwareConcurrency: 8, maxTouchPoints: 5 },
    { userAgent: 'x', hardwareConcurrency: 16, deviceMemory: 4 },
  ]) {
    assert.equal(smallDevice(nav), true, nav.userAgent);
    assert.equal(workerCount(4, nav), 1);
  }
});

test('a desktop keeps its pool sizes', () => {
  const nav = { userAgent: MAC, hardwareConcurrency: 8, maxTouchPoints: 0 };
  assert.equal(workerCount(4, nav), 4);
  assert.equal(workerCount(2, nav), 2);
  assert.equal(workerCount(4, { userAgent: MAC, hardwareConcurrency: 3 }), 1);
  assert.equal(workerCount(4, { userAgent: MAC }), 1);
  assert.equal(workerCount(4, undefined) >= 1, true);
});

test('every scan pool is sized by it', () => {
  const dir = new URL('../dapp/', import.meta.url);
  const pools = readdirSync(dir).filter((f) => f.endsWith('-workers.js'));
  assert.ok(pools.length >= 6);
  for (const f of pools) {
    const src = readFileSync(new URL(f, dir), 'utf8');
    assert.match(src, /count = \(\) => workerCount\(\d\),/, f);
    assert.doesNotMatch(src, /hardwareConcurrency/, f);
  }
});
