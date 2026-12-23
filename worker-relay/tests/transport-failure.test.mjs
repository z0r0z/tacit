// lib/landed-elsewhere.js isTransportFailure: a settle that never got a verdict (the node unreachable, an outage's generic "RPC Request failed.", a rate limit) is tried again;
// anything the chain or an endpoint judged about the transaction stays a failure.
//   node worker-relay/tests/transport-failure.test.mjs
import { isTransportFailure } from '../src/lib/landed-elsewhere.js';

let fails = 0;
const ok = (c, m) => { if (c) console.log('  ok -', m); else { fails++; console.log('  FAIL -', m); } };
const err = (name, message, extra = {}) => Object.assign(new Error(message), { name, ...extra });

// what the relay logged on 2026-11-28 while its node was failing
ok(isTransportFailure(err('RpcRequestError', 'RPC Request failed.')), '"RPC Request failed." with no verdict is a transport failure');
ok(isTransportFailure(err('HttpRequestError', 'HTTP request failed.', { details: '<!doctype html> <title>Cloudflare Error</title>' })), 'an HTTP failure whose body is an error page is one');
ok(isTransportFailure(err('Error', 'x', { cause: err('TimeoutError', 'The request took too long to respond.') })), 'a timeout deep in the cause chain is one');
ok(isTransportFailure(err('RpcRequestError', 'RPC Request failed.', { details: 'internal error' })), 'a node answering "internal error" is one');
ok(isTransportFailure(err('Error', 'x', { cause: err('RpcRequestError', 'RPC Request failed.', { details: 'Request rate limited' }) })), 'a rate limit is one');
ok(isTransportFailure(err('Error', 'all endpoints failed', { status: 429 })), 'a 429 status is one');

// verdicts are not
ok(!isTransportFailure(err('Error', 'x', { revertSelector: '0x29b3c833' })), 'a named revert is a verdict');
ok(!isTransportFailure(err('ContractFunctionRevertedError', 'The contract function "settle" reverted.')), 'a contract revert is a verdict');
ok(!isTransportFailure(err('RpcRequestError', 'RPC Request failed.', { details: 'nonce too low' })), 'a nonce error behind the generic words is a verdict');
ok(!isTransportFailure(err('RpcRequestError', 'RPC Request failed.', { details: 'replacement transaction underpriced' })), 'an underpriced replacement is a verdict');
ok(!isTransportFailure(err('RpcRequestError', 'RPC Request failed.', { details: 'insufficient funds for gas * price + value' })), 'insufficient funds is a verdict');
ok(!isTransportFailure(err('RpcRequestError', 'RPC Request failed.', { details: 'already known' })), 'an already-known copy is a verdict');
ok(!isTransportFailure(err('HttpRequestError', 'HTTP request failed.', { details: 'Failed in pending block with: Reverted' })), 'a pending-block revert is a verdict');
ok(!isTransportFailure(err('RpcRequestError', 'RPC Request failed.', { broadcastHashes: ['0x' + 'ab'.repeat(32)] })), 'something already broadcast is never held back as if unsent');
ok(!isTransportFailure(err('Error', 'boom')), 'an unrelated error is not one');
ok(!isTransportFailure(null) && !isTransportFailure(undefined), 'no error is not one');

console.log(fails ? `${fails} FAILED` : 'all ok');
process.exit(fails ? 1 : 0);
