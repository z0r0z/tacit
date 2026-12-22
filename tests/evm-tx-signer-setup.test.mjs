// Every dapp script that builds the EVM signer on the vendored curve library hands it HMAC-SHA256 itself, or imports a script that does:
// without it secp.sign throws "etc.hmacSha256Sync not set" at the moment of sending.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const src = readFileSync(new URL('../dapp/prove/ops.js', import.meta.url), 'utf8');
const setup = src.match(/^if \(!secp\.etc\.hmacSha256Sync\).*$/m)?.[0];
assert.ok(setup, 'dapp/prove/ops.js sets secp.etc.hmacSha256Sync');

const { secp, keccak_256, sha256, hmac, concatBytes } = await import('../dapp/vendor/tacit-deps.min.js');
const { makeEvmTx } = await import('../dapp/evm-tx.js');
new Function('secp', 'hmac', 'sha256', 'concatBytes', setup)(secp, hmac, sha256, concatBytes);
const { raw } = makeEvmTx({ secp, keccak256: keccak_256 }).signEip1559(
  { chainId: 1n, nonce: 0n, maxPriorityFeePerGas: 1n, maxFeePerGas: 2n, gasLimit: 60000n, to: '0x' + '11'.repeat(20), value: 1n, data: '0x' },
  '0x' + '22'.repeat(32));
assert.match(raw, /^0x02[0-9a-f]+$/);
console.log('ok: the prove page signer signs');
