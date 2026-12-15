#!/usr/bin/env node
// Mutation check for contracts/poolv2: each mutant weakens one check in the source, and the offline forge suite must
// fail on it. A mutant that passes the suite is a gap in the tests (or an equivalent mutant, marked as such with why).
//
//   node tools/pool-v2/mutate.mjs              # every mutant
//   node tools/pool-v2/mutate.mjs Escrow cap   # only mutants whose id contains one of the words
//   node tools/pool-v2/mutate.mjs --check      # only check that every pattern is found exactly once
//
// Works in place: it refuses to start unless contracts/poolv2/src is clean in git, writes one mutant at a time, and puts
// the file back after each run (and on Ctrl-C). Fork tests skip (their RPC variables are cleared). Exit 1 if any
// non-equivalent mutant survives.
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PROJ = join(ROOT, 'contracts/poolv2');
const FORGE = join(homedir(), '.foundry/bin/forge');

// { id, file (under src/), from (must occur exactly once), to, equivalent?: 'why it cannot be told apart' }
const MUTANTS = [
  // ShieldedPoolV2
  { id: 'pool/no-caller-check', file: 'ShieldedPoolV2.sol', from: 'if (t.caller != address(0) && msg.sender != t.caller) revert NotCaller();', to: '' },
  { id: 'pool/no-root-check', file: 'ShieldedPoolV2.sol', from: 'if (!knownRoot[t.root]) revert UnknownRoot();', to: '' },
  { id: 'pool/no-duplicate-nullifier', file: 'ShieldedPoolV2.sol', from: 'if (nf0 == nf1) revert DuplicateNullifier();', to: '' },
  { id: 'pool/no-spent-check', file: 'ShieldedPoolV2.sol', from: 'if (spent[nf0]) revert Spent();', to: '' },
  { id: 'pool/fee-not-in-publicOut', file: 'ShieldedPoolV2.sol', from: 'uint256 publicOut = uint256(t.exit) + t.fee;', to: 'uint256 publicOut = uint256(t.exit);' },
  { id: 'pool/caller-not-bound', file: 'ShieldedPoolV2.sol', from: 't.fee,\n            t.caller,', to: 't.fee,\n            address(0),' },
  { id: 'pool/exitData-not-bound', file: 'ShieldedPoolV2.sol', from: 'keccak256(t.exitData)', to: 'keccak256("")' },
  { id: 'pool/no-short-arrival', file: 'ShieldedPoolV2.sol', from: 'if (token.balanceOf(address(this)) - before != amount) revert ShortArrival();', to: '' },
  { id: 'pool/eth-overpay', file: 'ShieldedPoolV2.sol', from: 'if (msg.value != amount) revert WrongValue();', to: 'if (msg.value < amount) revert WrongValue();' },
  { id: 'pool/no-memo0-check', file: 'ShieldedPoolV2.sol', from: 'if (t.memo0.length != (t.out[0] == 0 ? 0 : MEMO_BYTES)) revert BadMemo();', to: '' },
  { id: 'pool/no-dead-end-self', file: 'ShieldedPoolV2.sol', from: 'return to == address(this) || to == token;', to: 'return to == token;' },
  { id: 'pool/no-dead-end-own-token', file: 'ShieldedPoolV2.sol', from: 'return to == address(this) || to == token;', to: 'return to == address(this);' },
  { id: 'pool/dead-end-bans-listed-contracts', file: 'ShieldedPoolV2.sol', from: 'return to == address(this) || to == token;', to: 'return to == address(this) || to == token || (to != address(0) && assetOfToken[to] != 0);' },
  { id: 'pool/register-relist', file: 'ShieldedPoolV2.sol', from: 'if (assetOfToken[token] != 0) revert AlreadyListed();', to: '' },
  { id: 'pool/register-decimals-cap', file: 'ShieldedPoolV2.sol', from: 'if (d > 27) revert BadToken(); // the unit must stay below 2^64', to: '' },
  { id: 'pool/register-needs-decimals', file: 'ShieldedPoolV2.sol', from: 'if (!ok || ret.length < 32) revert BadToken();', to: '' },
  { id: 'pool/register-no-code', file: 'ShieldedPoolV2.sol', from: 'if (token == address(0) || token.code.length == 0) revert BadToken();', to: 'if (token == address(0)) revert BadToken();', equivalent: 'an address with no code answers decimals() with empty data, which the length check refuses' },
  { id: 'pool/register-id-collision', file: 'ShieldedPoolV2.sol', from: 'if (asset == 0 || _assets[asset].unit != 0) revert AlreadyListed(); // never happens for a real token', to: '', equivalent: 'needs a sha256 collision with a listed id: no test can reach it' },
  { id: 'escrow/no-token-allowlist', file: 'SwapEscrow.sol', from: 'if (token != address(0) && !tokenAllowed[token]) revert TokenNotAllowed();', to: '' },
  { id: 'escrow/eth-needs-an-entry', file: 'SwapEscrow.sol', from: 'if (token != address(0) && !tokenAllowed[token]) revert TokenNotAllowed();', to: 'if (!tokenAllowed[token]) revert TokenNotAllowed();' },
  { id: 'escrow/anyone-sets-tokens', file: 'SwapEscrow.sol', from: 'function setTokenAllowed(address token, bool ok) external onlyAdmin {', to: 'function setTokenAllowed(address token, bool ok) external {' },
  { id: 'escrow/anyone-proposes-admin', file: 'SwapEscrow.sol', from: 'function proposeAdmin(address next) external onlyAdmin {', to: 'function proposeAdmin(address next) external {' },
  { id: 'escrow/anyone-accepts-admin', file: 'SwapEscrow.sol', from: 'if (msg.sender != pendingAdmin) revert NotPendingAdmin();', to: '' },
  { id: 'escrow/accept-keeps-pending', file: 'SwapEscrow.sol', from: '        pendingAdmin = address(0);\n        emit AdminChanged(msg.sender);', to: '        emit AdminChanged(msg.sender);' },
  { id: 'escrow/point-parity-ignored', file: 'SwapEscrow.sol', from: 'ecrecover(h, uint8(27 + odd), bytes32(x), bytes32(x)) == NEG_G_ADDR', to: 'ecrecover(h, 27, bytes32(x), bytes32(x)) == NEG_G_ADDR' },
  { id: 'escrow/off-curve-point-lockable', file: 'SwapEscrow.sol', from: ' || !_isPoint(terms.adaptorX, terms.adaptorOdd)', to: '' },
  { id: 'escrow/point-x-not-range-checked', file: 'SwapEscrow.sol', from: 'terms.adaptorX >= N || terms.adaptorOdd > 1', to: 'terms.adaptorOdd > 1', equivalent: 'ecrecover refuses r >= N, so the on-curve check right after it already refuses such an x; the explicit test is defence in depth' },
  { id: 'escrow/hashlock-with-parity', file: 'SwapEscrow.sol', from: 'if (terms.adaptorOdd != 0) revert BadTerms();', to: '' },
  { id: 'escrow/point-check-wrong-offset', file: 'SwapEscrow.sol', from: 'bytes32 h = bytes32(mulmod(x, t + 1, N));', to: 'bytes32 h = bytes32(mulmod(x, t, N));' },
  { id: 'escrow/hashlock-no-preimage-check', file: 'SwapEscrow.sol', from: 'if (sha256(abi.encodePacked(preimage)) != terms.hashlock) revert WrongSecret();', to: '' },
  { id: 'escrow/both-secret-kinds-allowed', file: 'SwapEscrow.sol', from: '|| (terms.adaptorX == 0) == (terms.hashlock == bytes32(0)) ||', to: '||' },
  { id: 'escrow/point-claim-on-hashlock', file: 'SwapEscrow.sol', from: 'if (terms.adaptorX == 0) revert WrongLockType();', to: '' },
  { id: 'escrow/preimage-claim-on-adaptor', file: 'SwapEscrow.sol', from: 'if (terms.hashlock == bytes32(0)) revert WrongLockType();', to: '' },
  { id: 'adapter/no-shield-gas-floor', file: 'PraxisAdapter.sol', from: 'if (gasleft() < SHIELD_GAS) revert LowGas();', to: '' },
  { id: 'adapter/shield-gas-floor-too-low', file: 'PraxisAdapter.sol', from: 'uint256 internal constant SHIELD_GAS = 800_000;', to: 'uint256 internal constant SHIELD_GAS = 300_000;' },
  { id: 'pool/frontier-wrong-side', file: 'ShieldedPoolV2.sol', from: 'if ((index >> l) & 1 == 0) _frontier[l] = nodes[l - 1];', to: 'if ((index >> l) & 1 == 1) _frontier[l] = nodes[l - 1];' },
  // Poseidon2Hasher
  { id: 'hasher/odd-index', file: 'Poseidon2Parts.sol', from: 'index & 1 != 0', to: 'false' },
  // PraxisAdapter
  { id: 'adapter/no-recipient-check', file: 'PraxisAdapter.sol', from: 'if (to != address(this)) revert NotForThisAdapter();', to: '' },
  { id: 'adapter/no-intent-check', file: 'PraxisAdapter.sol', from: 'if (named != ref) revert BadIntent();', to: '' },
  { id: 'adapter/payment-settles-twice', file: 'PraxisAdapter.sol', from: 'if (done[paymentId]) revert Done();', to: '' },
  { id: 'adapter/anyone-withdraws', file: 'PraxisAdapter.sol', from: 'if (msg.sender != refund) revert NotRefund();', to: '' },
  { id: 'adapter/no-burn-check', file: 'PraxisAdapter.sol', from: 'if (token.balanceOf(address(this)) != before) revert WrongBurn();', to: '' },
  { id: 'adapter/failed-shield-stays-done', file: 'PraxisAdapter.sol', from: '            done[paymentId] = false;\n', to: '' },
  { id: 'adapter/any-exit', file: 'PraxisAdapter.sol', from: 'if (t.exit != size) revert WrongExit();', to: '' },
  { id: 'adapter/approval-left', file: 'PraxisAdapter.sol', from: '            token.safeApprove(address(pool), 0);\n            done[paymentId] = false;', to: '            done[paymentId] = false;' },
  {
    id: 'adapter/no-balance-delta', file: 'PraxisAdapter.sol', from: 'if (token.balanceOf(address(this)) - before != amount) revert ShortArrival();', to: '',
    equivalent: 'the pool pays exactly exit * unit by plain transfer (ShieldedPoolV2._pay), and exit == size is checked first; defence in depth only',
  },
  // ShieldBoxes / ShieldBox
  { id: 'boxes/anyone-refunds-early', file: 'ShieldBox.sol', from: 'if (msg.sender != i.refund && block.timestamp <= i.deadline) revert NotYet();', to: '' },
  { id: 'boxes/no-tip', file: 'ShieldBox.sol', from: 'if (i.tip != 0) box.move(token, msg.sender, i.tip);', to: '' },
  { id: 'boxes/box-moves-for-anyone', file: 'ShieldBox.sol', from: 'if (msg.sender != factory) revert NotFactory();', to: '' },
  { id: 'boxes/no-memo-check', file: 'ShieldBox.sol', from: 'if (keccak256(memo) != i.memoHash) revert BadMemo();', to: '' },
  // SwapShieldRouter
  { id: 'swap/no-min-out', file: 'SwapShieldRouter.sol', from: 'if (got < s.minOut) revert BelowMinOut();', to: '' },
  { id: 'swap/input-may-stay', file: 'SwapShieldRouter.sol', from: 'if (_balance(tokenIn) != inBefore) revert InputLeft();', to: '' },
  { id: 'swap/no-deadline', file: 'SwapShieldRouter.sol', from: 'if (block.timestamp > s.deadline) revert Expired();', to: '' },
  // V2DepositRouter
  { id: 'v2/no-amount-check', file: 'V2DepositRouter.sol', from: 'if (amount != t.exit) revert WrongAmount();', to: '' },
  { id: 'v2/no-asset-check', file: 'V2DepositRouter.sol', from: 'if (pool.unitOf(t.asset) != unit || v2.tokenOf(v2Asset) != token) revert WrongAsset();', to: '' },
  { id: 'v2/no-mapping', file: 'V2DepositRouter.sol', from: 'if (v2Asset != v2AssetOf(t.asset)) revert WrongAsset();', to: '' },
  { id: 'v2/eth-is-id-1', file: 'V2DepositRouter.sol', from: 'if (poolAsset == POOL_ETH) return V2_ETH;', to: 'if (poolAsset == 1) return V2_ETH;' },
  { id: 'v2/unmapped-guesses-eth', file: 'V2DepositRouter.sol', from: '        revert UnmappedAsset();', to: '        return V2_ETH;' },
  { id: 'v2/not-only-caller', file: 'V2DepositRouter.sol', from: 'if (t.recipient != address(this) || t.caller != address(this)) revert NotForThisRouter();', to: 'if (t.recipient != address(this)) revert NotForThisRouter();' },
  // SwapEscrow
  { id: 'escrow/claim-after-deadline', file: 'SwapEscrow.sol', from: 'if (block.timestamp > terms.deadline) revert TooLate();\n        if (terms.adaptorX == 0) revert WrongLockType();', to: 'if (terms.adaptorX == 0) revert WrongLockType();' },
  { id: 'escrow/claimhash-after-deadline', file: 'SwapEscrow.sol', from: 'if (block.timestamp > terms.deadline) revert TooLate();\n        if (terms.hashlock == bytes32(0)) revert WrongLockType();', to: 'if (terms.hashlock == bytes32(0)) revert WrongLockType();' },
  { id: 'escrow/refund-at-deadline', file: 'SwapEscrow.sol', from: 'if (block.timestamp <= terms.deadline) revert TooSoon();', to: 'if (block.timestamp < terms.deadline) revert TooSoon();' },
  { id: 'escrow/no-point-check', file: 'SwapEscrow.sol', from: 't == 0 || t >= N || !_isTG(terms.adaptorX, terms.adaptorOdd, t)', to: 't == 0 || t >= N' },
  { id: 'escrow/scalar-not-reduced', file: 'SwapEscrow.sol', from: 't == 0 || t >= N || !_isTG(', to: 't == 0 || !_isTG(' },
  { id: 'escrow/owed-to-wrong-side', file: 'SwapEscrow.sol', from: 'stateOf[lockId] = State.ClaimOwed;\n        emit Claimed(lockId, t);', to: 'stateOf[lockId] = State.RefundOwed;\n        emit Claimed(lockId, t);' },
  { id: 'escrow/claimhash-owed-to-wrong-side', file: 'SwapEscrow.sol', from: 'stateOf[lockId] = State.ClaimOwed;\n        emit ClaimedHash(lockId, preimage);', to: 'stateOf[lockId] = State.RefundOwed;\n        emit ClaimedHash(lockId, preimage);' },
  { id: 'escrow/anyone-withdraws', file: 'SwapEscrow.sol', from: 'if (msg.sender != to) revert NotFallback();', to: '' },
  { id: 'escrow/terms-not-checked', file: 'SwapEscrow.sol', from: 'terms.asset != t.asset || terms.units != t.exit || terms.units == 0\n                || ', to: '' },
];

const args = process.argv.slice(2);
const listOnly = args.includes('--check');
const only = args.filter((a) => a !== '--check');
const chosen = only.length ? MUTANTS.filter((m) => only.some((w) => m.id.toLowerCase().includes(w.toLowerCase()))) : MUTANTS;

if (listOnly) {
  let bad = 0;
  for (const m of chosen) {
    const n = readFileSync(join(PROJ, 'src', m.file), 'utf8').split(m.from).length - 1;
    if (n !== 1) { bad++; console.log(`${m.id}: found ${n} times`); }
  }
  console.log(`${chosen.length} mutants, ${bad} with a pattern not found exactly once`);
  process.exit(bad ? 1 : 0);
}

const dirty = execFileSync('git', ['status', '--porcelain', '--', 'contracts/poolv2/src'], { cwd: ROOT, encoding: 'utf8' }).trim();
if (dirty) { console.error('contracts/poolv2/src has uncommitted changes; commit or stash them first:\n' + dirty); process.exit(2); }

let current = null; // { path, original }
const restore = () => { if (current) { writeFileSync(current.path, current.original); current = null; } };
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { restore(); process.exit(130); });

const env = { ...process.env };
delete env.SEPOLIA_RPC_URL;
delete env.MAINNET_RPC_URL;

const results = [];
for (const m of chosen) {
  const path = join(PROJ, 'src', m.file);
  const original = readFileSync(path, 'utf8');
  const n = original.split(m.from).length - 1;
  if (n !== 1) { restore(); console.error(`${m.id}: pattern found ${n} times in ${m.file}`); process.exit(2); }
  current = { path, original };
  writeFileSync(path, original.replace(m.from, m.to));
  const t0 = Date.now();
  const r = spawnSync('nice', [FORGE, 'test', '--fail-fast'], { cwd: PROJ, env, encoding: 'utf8', maxBuffer: 64 << 20 });
  restore();
  const out = (r.stdout || '') + (r.stderr || '');
  const compiled = !/Compiler run failed|Error \(\d+\)/.test(out);
  const failing = out.split('\n').find((l) => l.includes('[FAIL')) || '';
  const killed = r.status !== 0;
  const by = !compiled ? 'does not compile' : (failing.match(/\]\s*(\w+\(.*?\))/) || [])[1] || failing.trim().slice(0, 80);
  results.push({ ...m, killed, by, s: ((Date.now() - t0) / 1000).toFixed(0) });
  console.log(`${killed ? 'killed  ' : m.equivalent ? 'equiv.  ' : 'SURVIVED'}  ${m.id.padEnd(30)} ${killed ? by : m.equivalent || ''}  (${results.at(-1).s} s)`);
}

const diff = spawnSync('git', ['diff', '--quiet', '--', 'contracts/poolv2/src'], { cwd: ROOT });
if (diff.status !== 0) { console.error('contracts/poolv2/src differs from git after the run: check it'); process.exit(2); }

const survived = results.filter((r) => !r.killed && !r.equivalent);
const killed = results.filter((r) => r.killed).length;
console.log(`\n${killed} of ${results.length} killed; ${results.filter((r) => !r.killed && r.equivalent).length} equivalent; ${survived.length} survived`);
process.exit(survived.length ? 1 : 0);
