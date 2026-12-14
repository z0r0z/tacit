// replenishOnce, run for real against a stub RPC, asserting on the transactions it actually SIGNS.
//
// relay-self-funding.test.mjs pins the shape of the source; this pins the behaviour, because the property
// that matters — fee income earned on the settle wallet ends up as gas on BOTH wallets and as PROVE
// deposited by the RELAY wallet — is about who signs what and where each swap is delivered. A regex cannot
// see that, and an earlier bug in this same area (a wallet the monitor never looked at) passed every regex.
//
// Run: node tests/replenish-flow.test.mjs
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { startStub } from './helpers/replenish-rpc-stub.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'worker-relay/package.json'));
const { privateKeyToAccount } = await import(require.resolve('viem/accounts'));

let pass = 0, fail = 0;
const ok = (c, m) => { if (!c) throw new Error(m); };
const test = async (label, fn) => {
  try { await fn(); console.log(`  PASS  ${label}`); pass++; }
  catch (e) { console.log(`  FAIL  ${label}: ${e.message}`); fail++; }
};

const RELAY_PK = '0x' + '11'.repeat(32), SETTLE_PK = '0x' + '22'.repeat(32);
const relay = privateKeyToAccount(RELAY_PK).address.toLowerCase();
const settle = privateKeyToAccount(SETTLE_PK).address.toLowerCase();
const A = {
  zQuoter: '0x000000bd2db80567c23e353ca95a251c573cbf9b', zRouter: '0x000000000000fb114709235f1ccbffb925f600e4',
  prove: '0x6bef15d938d4e72056ac92ea4bdd0d76b1c4ad29', vApp: '0x5ad5bc4b18f7c173dce17a57682cb0dc8788951f',
  usdc: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', usdt: '0xdac17f958d2ee523a2206206994597c13d831ec7', wsteth: '0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0', eth: '0x0000000000000000000000000000000000000000',
};
const ETH = (n) => BigInt(Math.round(n * 1e18));
const show = (x) => JSON.stringify(x, (_, v) => (typeof v === 'bigint' ? v.toString() : v));

// Pull the real ABI out of chain.js so the stub encodes exactly what the code decodes.
const chainSrc = (await import('node:fs')).readFileSync(join(ROOT, 'worker-relay/src/lib/chain.js'), 'utf8');
const abiSrc = chainSrc.slice(chainSrc.indexOf('export const ZQUOTER_ABI'), chainSrc.indexOf('];', chainSrc.indexOf('export const ZQUOTER_ABI')) + 2)
  .replace('export const ZQUOTER_ABI =', 'return');
const zQuoterAbi = new Function(abiSrc)();

async function run({ splitKeys = true, opts = { roles: ['settle'] }, feeAssets, balances, tokenBalances, extraEnv = {}, nonceRaceFor = [], badProveQuoteFactor = 0, badEthOutFactor = 0, badGasCostFactor = 0, otherCall = null, fn = 'replenishOnce', fnArgs = null, pre = '' }) {
  const stub = await startStub({ balances, tokenBalances, zQuoterAbi, addr: A, nonceRaceFor, badProveQuoteFactor, badEthOutFactor, badGasCostFactor, otherCall });
  const script = `${pre}\nconst r = await import('${join(ROOT, 'worker-relay/src/replenish.js')}'); await r.${fn}(${JSON.stringify(fnArgs ?? opts)});`;
  const env = {
    PATH: process.env.PATH, WORKER_BASE: 'http://x', BOX_TOKEN: 't', RELAY_KEY: RELAY_PK,
    RPC_URL: stub.url, RPC_URLS_FALLBACK: stub.url, SETTLE_RPC_URL: stub.url, SETTLE_RPC_URLS: stub.url, SETTLE_ALLOW_PUBLIC: '0',
    FEE_ASSETS: feeAssets, ETH_GAS_BUFFER_WEI: String(ETH(0.01)),
    ...(splitKeys ? { SETTLE_KEY: SETTLE_PK } : {}), ...extraEnv,
  };
  // ASYNC spawn, deliberately: the stub server lives in THIS process, so a synchronous spawn would block the
  // event loop that has to answer the child's requests and deadlock the pair.
  const r = await new Promise((resolve) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { cwd: join(ROOT, 'worker-relay'), env });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => (stdout += d)); child.stderr.on('data', (d) => (stderr += d));
    const timer = setTimeout(() => { child.kill('SIGKILL'); resolve({ status: 'timeout', stdout, stderr }); }, 45_000);
    child.on('close', (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
  });
  await stub.close();
  if (r.status !== 0) throw new Error(`replenish exited ${r.status}: ${(r.stderr || r.stdout).split('\n').slice(-6).join(' | ')}`);
  return { sent: stub.sent, log: r.stdout };
}

// A swap the stub built is a zRouter.swapV3 call: its first word is the recipient it was asked to deliver to, its second whether it is exact-out.
const swaps = (sent) => sent.filter((t) => t.to === A.zRouter && t.data.startsWith('0xafeae12b')).map((t) => ({
  signer: t.from, exactOut: BigInt('0x' + t.data.slice(74, 138)) === 1n, recipient: '0x' + t.data.slice(10 + 24, 10 + 64), value: t.value,
}));

console.log('replenish flow (real code, stub RPC):\n');

await test('split keys: fee income becomes gas for BOTH wallets and PROVE for the sink', async () => {
  const { sent } = await run({
    feeAssets: A.usdc,
    balances: { [settle]: ETH(0.001), [relay]: ETH(0.002) },
    tokenBalances: { [A.usdc]: { [settle]: 1_000_000_000n }, [A.prove]: { [relay]: 100n * 10n ** 18n } },
  });
  const s = swaps(sent);
  const gasEarner = s.find((x) => x.exactOut && x.recipient === settle);
  const gasSink = s.find((x) => x.exactOut && x.recipient === relay);
  const prove = s.find((x) => !x.exactOut && x.recipient === relay);
  ok(gasEarner, `no exact-out gas swap delivering to the settle wallet. swaps: ${show(s)}`);
  ok(gasSink, 'no exact-out gas swap delivering to the RELAY wallet (it earns nothing and would drain)');
  ok(prove, 'no PROVE swap delivering to the relay wallet');
  for (const x of s) ok(x.signer === settle, `a swap was signed by ${x.signer}, not the earner — fee assets live on the settle wallet`);
  ok(!s.some((x) => !x.exactOut && x.recipient === settle), 'PROVE was delivered to the settle wallet, where it cannot fund proving');
});

await test('split keys: the RELAY wallet, not the settle wallet, deposits to the vApp', async () => {
  const { sent } = await run({
    feeAssets: A.usdc,
    balances: { [settle]: ETH(0.001), [relay]: ETH(0.002) },
    tokenBalances: { [A.usdc]: { [settle]: 1_000_000_000n }, [A.prove]: { [relay]: 100n * 10n ** 18n } },
  });
  const toVapp = sent.filter((t) => t.to === A.vApp);
  ok(toVapp.length === 1, `expected exactly one vApp deposit, saw ${toVapp.length}`);
  ok(toVapp[0].from === relay, `the vApp deposit was signed by ${toVapp[0].from}, not the relay wallet — it would credit the wrong account`);
  ok(!sent.some((t) => t.to === A.vApp && t.from === settle), 'the settle wallet must never touch the vApp');
  // The approval PROVE -> vApp is the sink's, and must come before the deposit.
  const approve = sent.findIndex((t) => t.to === A.prove && t.from === relay);
  const deposit = sent.findIndex((t) => t.to === A.vApp);
  ok(approve > -1 && approve < deposit, 'the sink must approve PROVE to the vApp before depositing');
});

// The treasury pass (worker-relay/src/lib/treasury-plan.js) at the stub's gas: 0.06 gwei, base 0.05 gwei, tip 0.001 gwei. With no books
// the burns are the model's: the settle wallet 600k x 20 settles = 0.00072 ETH a day, the relay wallet 36M gas = 0.00216 ETH a day; the
// relay wallet's three-day target is 0.00648 ETH.
const RELAY_TARGET = 3n * 36_000_000n * 60_000_000n;

await test('split keys: native ETH feeds the relay wallet to its target by runway, and only genuine excess becomes PROVE', async () => {
  const { sent } = await run({
    feeAssets: A.eth, extraEnv: { ETH_SWEEP_ABOVE_WEI: String(ETH(0.02)) },
    balances: { [settle]: ETH(0.05), [relay]: ETH(0.002) },
    tokenBalances: { [A.prove]: { [relay]: 100n * 10n ** 18n } },
  });
  const xfer = sent.find((t) => t.from === settle && t.to === relay && t.value > 0n);
  ok(xfer, 'the earner never sent ETH to the sink');
  ok(xfer.value === RELAY_TARGET - ETH(0.002), `expected the relay wallet brought to three days of its burn (${Number(RELAY_TARGET - ETH(0.002)) / 1e18}), sent ${Number(xfer.value) / 1e18}`);
  const prove = swaps(sent).find((x) => !x.exactOut && x.recipient === relay);
  ok(prove, 'the excess over the sweep threshold was not converted to PROVE for the sink');
  // what is left after the relay wallet, over the 0.02 float, is converted.
  ok(prove.value === ETH(0.05) - xfer.value - ETH(0.02), `should convert only the excess over the float, converted ${Number(prove.value) / 1e18}`);
});

// The wallets as they stood on 2026-10-16: the relay wallet short of its target, the settle wallet under 0.03 ETH.
const SHORT = { [settle]: ETH(0.0146), [relay]: ETH(0.00066) };

await test('treasury: a settle wallet under its cushion keeps its ETH from a relay wallet that is short but over its minimum', async () => {
  const { sent, log: stdout } = await run({ feeAssets: A.eth, balances: SHORT, tokenBalances: {} });
  ok(!sent.some((t) => t.from === settle && t.to === relay && t.value > 0n), 'the cushion was sent away');
  ok(/no more than its cushion/.test(stdout), 'the pass does not say why nothing moved');
});

await test('treasury: with no cushion, a relay wallet that is short is fed even while the settle wallet is under the old 0.03 ETH float', async () => {
  const { sent } = await run({ feeAssets: A.eth, balances: SHORT, tokenBalances: {}, extraEnv: { SETTLE_CUSHION_WEI: '0' } });
  const xfer = sent.find((t) => t.from === settle && t.to === relay && t.value > 0n);
  ok(xfer, 'the relay wallet was left short');
  ok(xfer.value === RELAY_TARGET - ETH(0.00066), `expected ${Number(RELAY_TARGET - ETH(0.00066)) / 1e18} ETH, sent ${Number(xfer.value) / 1e18}`);
  ok(swaps(sent).length === 0, 'nothing should be swapped: the credit is unread and the ETH is under the sweep line');
});

await test('treasury: nothing moves from a settle wallet at its floor, and a relay wallet at its target gets nothing', async () => {
  const thin = await run({ feeAssets: A.eth, balances: { [settle]: ETH(0.0003), [relay]: 0n }, tokenBalances: {} });
  ok(!thin.sent.some((t) => t.from === settle && t.to === relay && t.value > 0n), 'a settle wallet at its floor gave gas away');
  const fine = await run({ feeAssets: A.eth, balances: { [settle]: ETH(0.05), [relay]: RELAY_TARGET }, tokenBalances: {} });
  ok(!fine.sent.some((t) => t.from === settle && t.to === relay && t.value > 0n), 'a relay wallet at its target was fed');
});

// A fake exec-balance beside EXEC_BIN reports the credit replenish reads (lib/prover.js proverCredit), so the PROVE purchase is exercised.
import { mkdtempSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
const fakeCredit = (prove) => {
  const dir = mkdtempSync(join(tmpdir(), 'tacit-credit-'));
  writeFileSync(join(dir, 'exec-balance'), `#!/bin/sh\necho BALANCE=${BigInt(prove) * 10n ** 18n}\n`);
  chmodSync(join(dir, 'exec-balance'), 0o755);
  return { EXEC_BIN: join(dir, 'exec'), PROVER_OUT: join(dir, 'out') };
};

await test('treasury: PROVE is bought from the settle wallet when the credit is the shortest runway, capped per pass', async () => {
  // 10 PROVE against the default 90 a day is hours of credit; three days is 270, so 260 PROVE are due: at the stub's prices that is
  // 0.035 ETH, capped at the 0.02 ETH a pass may spend. The relay wallet has three weeks and gets nothing.
  const { sent, log: stdout } = await run({ feeAssets: A.eth, extraEnv: fakeCredit(10), balances: { [settle]: ETH(0.1), [relay]: ETH(0.05) }, tokenBalances: {} });
  const buys = swaps(sent).filter((x) => !x.exactOut && x.recipient === relay && x.signer === settle);
  ok(buys.length === 1, `expected one ETH->PROVE swap for the sink, got ${show(buys)}\n${stdout}`);
  ok(buys[0].value === ETH(0.02), `expected the 0.02 ETH cap, swapped ${Number(buys[0].value) / 1e18}`);
  ok(!sent.some((t) => t.from === settle && t.to === relay && t.value > 0n), 'the relay wallet was fed though it has weeks of gas');
  ok(/treasury: .*credit 0\.1 d/.test(stdout), 'the pass does not say where the credit stands');
  const rich = await run({ feeAssets: A.eth, extraEnv: fakeCredit(500), balances: { [settle]: ETH(0.1), [relay]: ETH(0.05) }, tokenBalances: {} });
  ok(swaps(rich.sent).filter((x) => !x.exactOut).length === 0, 'PROVE was bought with five days of credit on hand');
});

await test('treasury: a thin settle wallet buys PROVE first when the credit is under the reflection\'s reserve (the 2026-10-20 outage)', async () => {
  // The wallets as they stood: the settle wallet 0.0016 ETH, the relay wallet 0.001, the credit 14 PROVE, under the ~17 a reflection proof needs
  // free. Levelling alone raised the credit to the settle wallet's own runway and the sliver due was under the minimum swap, so nothing was bought
  // and every attest was refused. With the urgent line (the default) everything above the settle wallet's floor goes to PROVE, for the sink.
  const balances = { [settle]: ETH(0.0016), [relay]: ETH(0.001) };
  const { sent, log: stdout } = await run({ feeAssets: A.eth, extraEnv: fakeCredit(14), balances, tokenBalances: {} });
  const buys = swaps(sent).filter((x) => !x.exactOut && x.recipient === relay && x.signer === settle);
  ok(buys.length === 1, `expected one ETH->PROVE swap for the sink, got ${show(buys)}\n${stdout}`);
  ok(buys[0].value >= ETH(0.0008) && buys[0].value < ETH(0.0016), `expected what the settle wallet holds above its floor (about 0.00076 at the stub's gas), swapped ${Number(buys[0].value) / 1e18}`);
  ok(!sent.some((t) => t.from === settle && t.to === relay && t.value > 0n), 'the relay wallet was fed ahead of the credit');
  ok(/of it urgent/.test(stdout), `the pass does not say the purchase was urgent\n${stdout}`);
  // The old plan: no urgent line, and the fixed 0.002 ETH minimum swap (a floor equal to the ceiling) in place of the gas-based one.
  const old = await run({ feeAssets: A.eth, extraEnv: { ...fakeCredit(14), PROVE_URGENT_BELOW_WEI: '0', TREASURY_MIN_SWAP_FLOOR_WEI: String(ETH(0.002)) }, balances, tokenBalances: {} });
  ok(swaps(old.sent).filter((x) => !x.exactOut).length === 0, 'the old levelling and fixed minimum bought PROVE after all, so this no longer reproduces the outage');
  const calm = await run({ feeAssets: A.eth, extraEnv: fakeCredit(120), balances, tokenBalances: {} });
  ok(swaps(calm.sent).filter((x) => !x.exactOut).length === 0, 'PROVE was bought with 120 on hand');
});

await test('treasury: PROVE already waiting in the sink counts toward the credit, so it is not bought twice', async () => {
  const { sent } = await run({ feeAssets: A.eth, extraEnv: fakeCredit(14), balances: { [settle]: ETH(0.0016), [relay]: ETH(0.001) }, tokenBalances: { [A.prove]: { [relay]: 80n * 10n ** 18n } } });
  ok(swaps(sent).filter((x) => !x.exactOut).length === 0, 'PROVE was bought though 80 were waiting for their deposit');
});

await test('reserve: tacUSD and tacBTC are moved to the reserve like TAC, each past its own minimum, never swapped', async () => {
  const TACUSD = '0x23cacffac2674514a6d4f6cd420b4cc2ac921564', TACBTC = '0xdf1d99148beb7a9aff1d95c49b3d22b7ed90d696', RESERVE = '0x006cd14f36f65ecbb29b2519ccbe63a0dc8549f2';
  const xfers = (sent, token) => sent.filter((t) => t.to === token && t.data.startsWith('0xa9059cbb')).map((t) => ({ signer: t.from, to: '0x' + t.data.slice(34, 74), amount: BigInt('0x' + t.data.slice(74, 138)) }));
  const { sent } = await run({
    feeAssets: A.usdc, extraEnv: { TAC_RESERVE_ADDR: RESERVE },
    balances: { [settle]: ETH(0.02), [relay]: ETH(0.02) },
    tokenBalances: { [TACUSD]: { [settle]: 15_300_000_000_000_000_000n }, [TACBTC]: { [settle]: 206_300_000_000_000n } },
  });
  const u = xfers(sent, TACUSD), b = xfers(sent, TACBTC);
  ok(u.length === 1 && u[0].signer === settle && u[0].to === RESERVE && u[0].amount === 15_300_000_000_000_000_000n, `tacUSD: ${show(u)}`);
  ok(b.length === 1 && b[0].to === RESERVE && b[0].amount === 206_300_000_000_000n, `tacBTC: ${show(b)}`);
  ok(!sent.some((t) => (t.to === TACUSD || t.to === TACBTC) && !t.data.startsWith('0xa9059cbb')), 'a held token was approved or swapped');
  const dust = await run({
    feeAssets: A.usdc, extraEnv: { TAC_RESERVE_ADDR: RESERVE },
    balances: { [settle]: ETH(0.02), [relay]: ETH(0.02) },
    tokenBalances: { [TACUSD]: { [settle]: 4n * 10n ** 18n }, [TACBTC]: { [settle]: 5_000_000_000_000n } },
  });
  ok(xfers(dust.sent, TACUSD).length === 0 && xfers(dust.sent, TACBTC).length === 0, 'dust under the minimums was swept');
});

await test('an operator top-up is NOT swept into PROVE by default', async () => {
  // 0.05 ETH is above the 0.03 buffer, but it is a deliberate gas float, not revenue. The default sweep
  // threshold (0.1 ETH) must leave it alone — converting it would silently eat the operator's gas.
  const { sent } = await run({
    feeAssets: A.eth,
    balances: { [settle]: ETH(0.05), [relay]: ETH(0.05) },
    tokenBalances: { [A.prove]: { [relay]: 0n } },
  });
  ok(swaps(sent).length === 0, `converted an operator's gas float to PROVE: ${show(swaps(sent))}`);
  ok(!sent.some((t) => t.value > 0n), 'moved ETH around even though both wallets were already above the buffer');
});

await test('dust is held, not swapped (the 0.81 USDT case)', async () => {
  const { sent, log } = await run({
    feeAssets: A.usdc,
    balances: { [settle]: ETH(0.05), [relay]: ETH(0.05) },
    tokenBalances: { [A.usdc]: { [settle]: 810_000n }, [A.prove]: { [relay]: 0n } },
  });
  ok(swaps(sent).length === 0, `swapped dust: ${show(swaps(sent))}`);
  ok(/dust floor/.test(log), 'the hold must be logged so it is visible, not silent');
});

await test('a quote that is 100x off is refused, not sent', async () => {
  // An aggregator quote can be wildly off for a small amount (e.g. many multiples of fair value); the code
  // must catch an implausible quote itself, not depend on the transaction reverting at simulation.
  const { sent, log } = await run({
    feeAssets: A.usdc, badProveQuoteFactor: 100,
    balances: { [settle]: ETH(0.05), [relay]: ETH(0.05) },
    tokenBalances: { [A.usdc]: { [settle]: 1_000_000_000n }, [A.prove]: { [relay]: 0n } },
  });
  ok(!swaps(sent).some((x) => !x.exactOut), 'sent a PROVE swap on an implausible quote');
  ok(/REFUSING/.test(log) && /implausible/.test(log), 'the refusal must be logged');
});

await test('a sane quote on the same balance IS converted (the guard is not just refusing everything)', async () => {
  const { sent } = await run({
    feeAssets: A.usdc,
    balances: { [settle]: ETH(0.05), [relay]: ETH(0.05) },
    tokenBalances: { [A.usdc]: { [settle]: 1_000_000_000n }, [A.prove]: { [relay]: 0n } },
  });
  ok(swaps(sent).some((x) => !x.exactOut && x.recipient === relay), 'a plausible $1000 USDC balance was not converted to PROVE');
});

await test('wstETH is valued from its on-chain rate, not from an aggregator quote', async () => {
  // The valuation must not depend on the aggregator it is checking: a bad wstETH->ETH quote for a small
  // amount can appear worth orders of magnitude more than it is, wrongly refusing a good PROVE swap.
  const { sent, log } = await run({
    feeAssets: A.wsteth, badEthOutFactor: 100000, // the aggregator's wstETH->ETH quote is garbage
    balances: { [settle]: ETH(0.05), [relay]: ETH(0.05) },
    tokenBalances: { [A.wsteth]: { [settle]: ETH(0.5) }, [A.prove]: { [relay]: 0n } }, // ~0.6 ETH ~ $1100
  });
  ok(!/REFUSING/.test(log), `a sane wstETH balance was refused: ${log.split('\n').filter((l) => /REFUSING/.test(l))[0]}`);
  ok(swaps(sent).some((x) => !x.exactOut && x.recipient === relay), 'a wstETH balance worth ~$1100 must be converted to PROVE for the sink');
});

await test('an asset with no exact valuation is held, never guessed at', async () => {
  const { sent, log } = await run({
    feeAssets: '0x' + 'cd'.repeat(20),
    balances: { [settle]: ETH(0.05), [relay]: ETH(0.05) },
    tokenBalances: { ['0x' + 'cd'.repeat(20)]: { [settle]: 10n ** 20n } },
  });
  ok(swaps(sent).length === 0, 'swapped an asset it cannot value');
  ok(/cannot value/.test(log), 'the hold must be logged');
});

await test('gas top-up has hysteresis: a wallet only a little under the buffer is left alone', async () => {
  // buffer is 0.01 ETH in these tests; 0.007 is under it but not clearly low, so no swap should be sent.
  const { sent } = await run({
    feeAssets: A.usdc,
    balances: { [settle]: ETH(0.007), [relay]: ETH(0.007) },
    tokenBalances: { [A.usdc]: { [settle]: 1_000_000_000n }, [A.prove]: { [relay]: 0n } },
  });
  ok(!swaps(sent).some((x) => x.exactOut), `topped up gas although the wallets were not clearly low: ${show(swaps(sent))}`);
});

await test('a clearly-low wallet IS refilled to the buffer (hysteresis is not "never")', async () => {
  const { sent } = await run({
    feeAssets: A.usdc,
    balances: { [settle]: ETH(0.001), [relay]: ETH(0.05) },
    tokenBalances: { [A.usdc]: { [settle]: 1_000_000_000n }, [A.prove]: { [relay]: 0n } },
  });
  ok(swaps(sent).some((x) => x.exactOut && x.recipient === settle), 'a wallet at 10% of the buffer must be refilled');
});

// The quoter answers with a call other than the one it was asked for. The relay reads each call against the terms of its quote before it
// signs, so none of these goes out, for a gas top-up (a token in, exact-out) or a PROVE swap (a token in, exact-in).
for (const kind of ['recipient', 'amount', 'executor']) {
  await test(`a quote whose call differs from what was asked (${kind}) is not signed`, async () => {
    const { sent, log } = await run({
      feeAssets: A.usdc, otherCall: kind,
      balances: { [settle]: ETH(0.001), [relay]: ETH(0.002) },
      tokenBalances: { [A.usdc]: { [settle]: 1_000_000_000n }, [A.prove]: { [relay]: 100n * 10n ** 18n } },
    });
    ok(swaps(sent).length === 0 && !sent.some((t) => t.to === A.zRouter), `a swap was signed on a call that differs from the quote (${kind})`);
    ok(/refusing the swap/.test(log), 'the refusal must be logged');
  });
}

await test('a broken wstETH gas quote is refused (the gas leg checks every asset, not just stablecoins)', async () => {
  const { sent, log } = await run({
    feeAssets: A.wsteth, badGasCostFactor: 1000,
    balances: { [settle]: ETH(0.001), [relay]: ETH(0.05) },
    tokenBalances: { [A.wsteth]: { [settle]: ETH(5) }, [A.prove]: { [relay]: 0n } },
  });
  ok(!swaps(sent).some((x) => x.exactOut), 'sent a gas swap on an implausible wstETH quote');
  ok(/REFUSING/.test(log) && /gas top-up/.test(log), 'the refusal must be logged');
});

await test('an asset that cannot be valued is held for gas too, not swapped', async () => {
  const odd = '0x' + 'cd'.repeat(20);
  const { sent, log } = await run({
    feeAssets: odd,
    balances: { [settle]: ETH(0.001), [relay]: ETH(0.05) },
    tokenBalances: { [odd]: { [settle]: 10n ** 20n } },
  });
  ok(swaps(sent).length === 0, 'swapped an asset it cannot value');
  ok(/cannot value/.test(log), 'the hold must be logged');
});

await test('a nonce race on the sink deposit is retried, not lost', async () => {
  const { sent } = await run({
    feeAssets: A.usdc, nonceRaceFor: [relay],
    balances: { [settle]: ETH(0.02), [relay]: ETH(0.02) },
    tokenBalances: { [A.usdc]: { [settle]: 1_000_000_000n }, [A.prove]: { [relay]: 100n * 10n ** 18n } },
  });
  const deposits = sent.filter((t) => t.to === A.vApp && t.from === relay);
  ok(deposits.length === 1, `expected the deposit to land exactly once after the retry, saw ${deposits.length}`);
});

await test('a sink already at its buffer is not topped up', async () => {
  const { sent } = await run({
    feeAssets: A.usdc,
    balances: { [settle]: ETH(0.001), [relay]: ETH(0.02) },
    tokenBalances: { [A.usdc]: { [settle]: 1_000_000_000n }, [A.prove]: { [relay]: 0n } },
  });
  ok(!swaps(sent).some((x) => x.exactOut && x.recipient === relay), 'bought gas for a sink that already had plenty');
  // Not vacuous: the earner is still low, so its OWN gas swap must have happened. Otherwise this passes
  // simply because nothing was bought at all.
  ok(swaps(sent).some((x) => x.exactOut && x.recipient === settle), 'the earner was low too, so its own gas swap must still run');
});

await test('gas-only mode: no PROVE swap and no vApp deposit', async () => {
  const { sent } = await run({
    opts: { roles: ['settle'], convertToProve: false },
    feeAssets: A.usdc,
    balances: { [settle]: ETH(0.001), [relay]: ETH(0.002) },
    tokenBalances: { [A.usdc]: { [settle]: 1_000_000_000n }, [A.prove]: { [relay]: 100n * 10n ** 18n } },
  });
  ok(!swaps(sent).some((x) => !x.exactOut), 'converted to PROVE in gas-only mode');
  ok(!sent.some((t) => t.to === A.vApp), 'deposited in gas-only mode');
  ok(swaps(sent).some((x) => x.exactOut), 'gas-only mode must still buy gas');
});

await test('consolidated keys: one wallet, nothing sent to itself, it deposits its own PROVE', async () => {
  const { sent } = await run({
    splitKeys: false, opts: { roles: ['settle'] },
    feeAssets: A.usdc,
    balances: { [relay]: ETH(0.001) },
    tokenBalances: { [A.usdc]: { [relay]: 1_000_000_000n }, [A.prove]: { [relay]: 100n * 10n ** 18n } },
  });
  ok(!sent.some((t) => t.to === relay), 'a consolidated wallet sent something to itself');
  const s = swaps(sent);
  ok(s.every((x) => x.signer === relay && x.recipient === relay), 'every swap must be signed by, and delivered to, the one wallet');
  ok(sent.some((t) => t.to === A.vApp && t.from === relay), 'the one wallet must deposit its own PROVE');
});

// ── key consolidation: drain the settle wallet into the relay wallet ─────────
const transfers = (sent, token) => sent.filter((t) => t.to === token && t.data.startsWith('0xa9059cbb')).map((t) => ({
  signer: t.from, to: '0x' + t.data.slice(34, 74), amount: BigInt('0x' + t.data.slice(74, 138)),
}));

await test('drain: every fee asset and the ETH move to the relay wallet, and the earner is left empty', async () => {
  const { sent } = await run({
    fn: 'drainToSink', fnArgs: { roles: ['settle'] }, feeAssets: [A.eth, A.usdc, A.usdt].join(','),
    balances: { [settle]: ETH(0.013), [relay]: ETH(0.015) },
    tokenBalances: { [A.usdc]: { [settle]: 5_000_000n }, [A.usdt]: { [settle]: 810_000n } },
  });
  const usdc = transfers(sent, A.usdc), usdt = transfers(sent, A.usdt);
  ok(usdc.length === 1 && usdc[0].amount === 5_000_000n && usdc[0].to === relay && usdc[0].signer === settle, `USDC not moved whole to the relay wallet: ${show(usdc)}`);
  ok(usdt.length === 1 && usdt[0].amount === 810_000n && usdt[0].to === relay, `USDT dust must move too: ${show(usdt)}`);
  const eth = sent.find((t) => t.from === settle && t.to === relay && t.data === '0x' && t.value > 0n);
  ok(eth, 'the ETH never moved');
  const left = ETH(0.013) - eth.value;
  ok(left > 0n && left < ETH(0.0001), `should leave only a small gas reserve, left ${Number(left) / 1e18}`);
  ok(eth.value > ETH(0.0129), 'should move nearly all of the ETH');
});

await test('drain: ERC20s go before ETH, while there is still gas to pay for them', async () => {
  const { sent } = await run({
    fn: 'drainToSink', fnArgs: { roles: ['settle'] }, feeAssets: [A.eth, A.usdc].join(','),
    balances: { [settle]: ETH(0.013), [relay]: ETH(0.015) },
    tokenBalances: { [A.usdc]: { [settle]: 5_000_000n } },
  });
  const erc = sent.findIndex((t) => t.to === A.usdc), eth = sent.findIndex((t) => t.data === '0x' && t.value > 0n);
  ok(erc > -1 && eth > -1 && erc < eth, 'the ETH transfer must come last, or the token transfers have no gas');
});

await test('drain: an ETH balance too small to cover its own transfer is left alone', async () => {
  const { sent } = await run({
    fn: 'drainToSink', fnArgs: { roles: ['settle'] }, feeAssets: A.eth,
    balances: { [settle]: 1_000_000_000n /* 1 gwei of wei — dust */, [relay]: ETH(0.015) },
    tokenBalances: {},
  });
  ok(!sent.some((t) => t.value > 0n), 'tried to send an ETH balance that cannot pay for its own transfer');
});

await test('drain: with consolidated keys there is nothing to move', async () => {
  const { sent, log } = await run({
    splitKeys: false, fn: 'drainToSink', fnArgs: { roles: ['settle'] }, feeAssets: [A.eth, A.usdc].join(','),
    balances: { [relay]: ETH(0.02) }, tokenBalances: { [A.usdc]: { [relay]: 5_000_000n } },
  });
  ok(sent.length === 0, `moved something although earner and sink are the same wallet: ${sent.length} txs`);
  ok(/already the relay wallet/.test(log), 'the no-op must say so');
});

const TAC = '0xa1313eb9f3a445606d9583bcac3ebeb56a858279';
const RESERVE = '0x006cd14f36f65ecbb29b2519ccbe63a0dc8549f2';
const tacTransfers = (sent) => sent.filter((t) => t.to === TAC && t.data.startsWith('0xa9059cbb'))
  .map((t) => ({ signer: t.from, to: '0x' + t.data.slice(34, 74), amount: BigInt('0x' + t.data.slice(74, 138)) }));

await test('TAC reserve: collected TAC moves whole to the reserve and is never swapped', async () => {
  const held = 526_926_800_000_000_000_000n;
  const { sent } = await run({
    feeAssets: A.usdc, extraEnv: { TAC_RESERVE_ADDR: RESERVE },
    balances: { [settle]: ETH(0.02), [relay]: ETH(0.02) },
    tokenBalances: { [TAC]: { [settle]: held } },
  });
  const t = tacTransfers(sent);
  ok(t.length === 1 && t[0].signer === settle && t[0].to === RESERVE && t[0].amount === held, `unexpected TAC transfers: ${show(t)}`);
  ok(!sent.some((x) => x.to === TAC && !x.data.startsWith('0xa9059cbb')), 'TAC must only ever be transferred, never approved for a swap');
});

await test('TAC reserve: below the threshold, or with no reserve set, TAC stays put', async () => {
  const below = await run({
    feeAssets: A.usdc, extraEnv: { TAC_RESERVE_ADDR: RESERVE },
    balances: { [settle]: ETH(0.02), [relay]: ETH(0.02) }, tokenBalances: { [TAC]: { [settle]: 99n * 10n ** 18n } },
  });
  ok(tacTransfers(below.sent).length === 0, 'swept below TAC_RESERVE_MIN_WEI');
  const unset = await run({
    feeAssets: A.usdc,
    balances: { [settle]: ETH(0.02), [relay]: ETH(0.02) }, tokenBalances: { [TAC]: { [settle]: 10n ** 24n } },
  });
  ok(tacTransfers(unset.sent).length === 0, 'swept with no TAC_RESERVE_ADDR');
});

await test('TAC reserve: runs in manual top-up mode too (FEE_ASSETS empty)', async () => {
  const { sent } = await run({
    feeAssets: '', extraEnv: { TAC_RESERVE_ADDR: RESERVE },
    balances: { [settle]: ETH(0.02), [relay]: ETH(0.02) }, tokenBalances: { [TAC]: { [settle]: 200n * 10n ** 18n } },
  });
  ok(tacTransfers(sent).length === 1, 'manual top-up mode skipped the reserve sweep');
});

const BUYBACK = '0x6919cbef0e70affa02ae02c86c532a137154f250';
const ethTo = (sent, to) => sent.filter((t) => t.to === to && t.data === '0x' && t.value > 0n);

await test('buyback share: that fraction of the ETH surplus goes to TacBuyback, before any PROVE', async () => {
  // Consolidated key, 0.6 ETH held, 0.1 ETH kept as the float -> 0.5 ETH surplus; 25% of it is 0.125 ETH.
  const { sent } = await run({
    splitKeys: false, feeAssets: A.eth, extraEnv: { BUYBACK_ADDR: BUYBACK, BUYBACK_SHARE_BPS: '2500' },
    balances: { [relay]: ETH(0.6) }, tokenBalances: {},
  });
  const t = ethTo(sent, BUYBACK);
  ok(t.length === 1 && t[0].from === relay && t[0].value === ETH(0.125), `unexpected buyback transfers: ${show(t)}`);
  const firstSwap = sent.findIndex((x) => x.to === A.zRouter);
  ok(firstSwap === -1 || sent.indexOf(t[0]) < firstSwap, 'the buyback share must leave before the surplus is swapped');
});

await test('buyback share: off by default, and nothing is sent without a real surplus', async () => {
  const off = await run({ splitKeys: false, feeAssets: A.eth, balances: { [relay]: ETH(0.6) }, tokenBalances: {} });
  ok(ethTo(off.sent, BUYBACK).length === 0, 'sent a buyback share with BUYBACK_SHARE_BPS unset');
  const float = await run({
    splitKeys: false, feeAssets: A.eth, extraEnv: { BUYBACK_ADDR: BUYBACK, BUYBACK_SHARE_BPS: '2500' },
    balances: { [relay]: ETH(0.09) }, tokenBalances: {},
  });
  ok(ethTo(float.sent, BUYBACK).length === 0, 'took a buyback share out of the gas float');
});

// ── the standing buyback: a share of what the relay EARNS (the ledger), not of a surplus ──
const LEDGER = join(ROOT, 'worker-relay/src/lib/income-ledger.js');
const ZERO = '0x0000000000000000000000000000000000000000', TAC_TOKEN = '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279';
const earned = (usd, asset = ZERO) => `const L = await import('${LEDGER}'); L.ledger.configure({ converted: ['${ZERO}'], tac: '${TAC_TOKEN}' }); L.ledger.settled({ feeUsd: ${usd}, feeAsset: '${asset}' });`;
const standing = { BUYBACK_ADDR: BUYBACK, BUYBACK_INCOME_BPS: '1000', ETH_PRICE_USD: '2000' };

await test('standing buyback: 10% of the fee income is sent to TacBuyback even with no surplus at all', async () => {
  // $100 of ETH fees at $2,000 is 0.05 ETH earned; 10% is 0.005. The wallet holds 0.009, under its 0.01 float: there is no surplus, and it still pays.
  const { sent } = await run({ feeAssets: A.eth, extraEnv: standing, pre: earned(100), balances: { [settle]: ETH(0.009), [relay]: ETH(0.02) }, tokenBalances: {} });
  const t = ethTo(sent, BUYBACK);
  ok(t.length === 1 && t[0].from === settle && t[0].value === ETH(0.005), `unexpected buyback transfers: ${show(t)}`);
});

await test('standing buyback: the wallet keeps what it needs for the next settles, so a thin wallet pays only what it can spare', async () => {
  const { sent } = await run({ feeAssets: A.eth, extraEnv: standing, pre: earned(100), balances: { [settle]: ETH(0.003), [relay]: ETH(0.02) }, tokenBalances: {} });
  const t = ethTo(sent, BUYBACK);
  ok(t.length === 1 && t[0].value === ETH(0.001), `a wallet at 0.003 with 0.002 kept should send 0.001, sent ${show(t)}`);
  const dry = await run({ feeAssets: A.eth, extraEnv: standing, pre: earned(100), balances: { [settle]: ETH(0.0015), [relay]: ETH(0.02) }, tokenBalances: {} });
  ok(ethTo(dry.sent, BUYBACK).length === 0, 'a wallet under its keep sent a buyback share');
});

await test('standing buyback: only fees count; a top-up that lands in the wallet is not income', async () => {
  const none = await run({ feeAssets: A.eth, extraEnv: standing, balances: { [settle]: ETH(0.5), [relay]: ETH(0.02) }, tokenBalances: {} });
  ok(ethTo(none.sent, BUYBACK).length === 0, 'took a share of a balance that no fee earned');
  const tac = await run({ feeAssets: A.eth, extraEnv: standing, pre: earned(100, TAC_TOKEN), balances: { [settle]: ETH(0.5), [relay]: ETH(0.02) }, tokenBalances: {} });
  ok(ethTo(tac.sent, BUYBACK).length === 0, 'a fee paid in TAC (held, not converted) was counted into the ETH buyback');
});

await test('standing buyback: off unless BUYBACK_INCOME_BPS is set, and it never runs for the cron that earns nothing', async () => {
  const off = await run({ feeAssets: A.eth, extraEnv: { BUYBACK_ADDR: BUYBACK, ETH_PRICE_USD: '2000' }, pre: earned(100), balances: { [settle]: ETH(0.5), [relay]: ETH(0.02) }, tokenBalances: {} });
  ok(ethTo(off.sent, BUYBACK).length === 0, 'sent a share with BUYBACK_INCOME_BPS unset');
  const cron = await run({ feeAssets: A.eth, opts: { roles: null }, extraEnv: standing, pre: earned(100), balances: { [settle]: ETH(0.5), [relay]: ETH(0.02) }, tokenBalances: {} });
  ok(ethTo(cron.sent, BUYBACK).length === 0, 'the all-wallets cron paid a share it has no ledger for');
});

// ── a splitter is sent on ──
const SPLITTER = '0x00000000000000000000000000000000005911e7', DISTRIBUTE = '0xe4fc6b6d';
await test('splitter: sent on once it holds the minimum, by the settle wallet, and left alone below it or when unset', async () => {
  const hit = await run({ feeAssets: A.eth, extraEnv: { SPLITTER_ADDR: SPLITTER }, balances: { [settle]: ETH(0.05), [relay]: ETH(0.02), [SPLITTER]: ETH(0.01) }, tokenBalances: {} });
  const d = hit.sent.filter((t) => t.to === SPLITTER);
  ok(d.length === 1 && d[0].data === DISTRIBUTE && d[0].from === settle && d[0].value === 0n, `expected one distribute() from the settle wallet, saw ${show(d)}`);
  const low = await run({ feeAssets: A.eth, extraEnv: { SPLITTER_ADDR: SPLITTER }, balances: { [settle]: ETH(0.05), [relay]: ETH(0.02), [SPLITTER]: ETH(0.0001) }, tokenBalances: {} });
  ok(!low.sent.some((t) => t.to === SPLITTER), 'sent on a splitter holding less than the minimum');
  const off = await run({ feeAssets: A.eth, balances: { [settle]: ETH(0.05), [relay]: ETH(0.02), [SPLITTER]: ETH(0.01) }, tokenBalances: {} });
  ok(!off.sent.some((t) => t.to === SPLITTER), 'touched a splitter with SPLITTER_ADDR unset');
});

console.log(`\n${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
