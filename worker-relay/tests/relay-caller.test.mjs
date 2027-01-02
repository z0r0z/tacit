import assert from 'node:assert/strict';
import test from 'node:test';
import { senderKey } from '../src/lib/relay-caller.js';

const KEY = 'k'.repeat(48), env = { POINTS_RELAY_KEY: KEY };
const req = (headers) => ({ headers: { 'cf-connecting-ip': '192.0.2.1', ...headers }, socket: { remoteAddress: '10.0.0.1' } });
const passed = (who, key = KEY) => req({ 'x-tacit-relay-key': key, 'x-tacit-relay-client': who });

test('a send passed on with the shared key is counted under the person the API names', () => {
  assert.equal(senderKey(passed('198.51.100.7'), env), '198.51.100.7');
  assert.equal(senderKey(passed('2001:db8:1:2:3:4:5:6'), env), '2001:db8:1:2::/64');
});

test('without the right key, or with no key here, the named person is ignored', () => {
  for (const r of [passed('198.51.100.7', 'x'.repeat(48)), passed('198.51.100.7', KEY.slice(0, -1)), req({ 'x-tacit-relay-client': '198.51.100.7' })])
    assert.equal(senderKey(r, env), '192.0.2.1');
  assert.equal(senderKey(passed('198.51.100.7'), {}), '192.0.2.1');
  assert.equal(senderKey(passed('198.51.100.7', 'short'), { POINTS_RELAY_KEY: 'short' }), '192.0.2.1');
});

test('a name that is no address falls back to where the request came from', () => {
  for (const who of ['', 'anyone', '198.51.100.7, 1.2.3.4', '1'.repeat(46)]) assert.equal(senderKey(passed(who), env), '192.0.2.1');
});
