// Central env + address config for the Render relay backbone.
//
// Every knob is an env var so the same image runs as the reflection worker, the
// settle worker, and the replenish/monitor crons — each Render service sets only
// the vars it needs. Secrets (keys, tokens) are declared sync:false in render.yaml
// and injected by the operator; nothing sensitive is committed here.

function req(name) {
  const v = process.env[name];
  if (!v) throw new Error(`missing required env ${name}`);
  return v;
}
// Required only for the services that actually use it. `req()` runs while this module is being evaluated,
// so a value declared with it is demanded by EVERY service that imports CFG — which is how a settle key and
// a control-plane token came to be required by the points web service, a process that uses neither. A lazy
// property keeps the same "fail loudly rather than run misconfigured" contract, but moves the failure to
// first use, so a service that never reads it never needs it set.
function lazyReq(target, name, envName) {
  Object.defineProperty(target, name, {
    enumerable: true,
    get() { return req(envName); },
  });
}
function opt(name, dflt) {
  const v = process.env[name];
  return v === undefined || v === '' ? dflt : v;
}
function num(name, dflt) {
  const v = process.env[name];
  return v === undefined || v === '' ? dflt : Number(v);
}

// ── Mainnet addresses ──
// These default to the live mainnet deployment; override via env for Sepolia rehearsal.
// Re-exported for the services that import it from here; it lives on its own so that importing it reads no environment.
export { privateSettleUrl } from './private-settle-url.js';
import { privateSettleUrl } from './private-settle-url.js';

export const ADDR = {
  // ConfidentialPool — settle() + attestBitcoinStateProven() + knownReflectionDigest(). Per-deployment:
  // this default is a fallback only; set POOL_ADDR explicitly per service so every service points at the
  // same deployment.
  pool: opt('POOL_ADDR', '0x000000000Ed1eabD231Be41d93b719056F7febFC'),
  // ConfidentialRouter — escrowAddressFor() + activateExit() for relayed L2 exits. Per-deployment, same
  // caveat as pool above.
  router: opt('ROUTER_ADDR', '0x000000005dA3E3B73726af3c774Deeb9472D4992'),
  // cBTC bonds: the escrow helper users post them through, and the engine that holds them (lib/reflection-demand.js).
  cbtcEscrowHelper: opt('CBTC_ESCROW_HELPER_ADDR', '0x000000008eCD09f922C9FbbDD9ACA5aE8F0beBfA'),
  collateralEngine: opt('COLLATERAL_ENGINE_ADDR', '0x000000003f608BDdF0ca45934003ffb9DbDF70DB'),
  // Succinct vApp deposit contract — deposit(uint256) tops up the network prover balance
  vApp: opt('VAPP_DEPOSIT_ADDR', '0x5Ad5Bc4B18f7c173DcE17A57682Cb0Dc8788951F'),
  // PROVE token — the prover-fee currency (approve + deposit to vApp)
  prove: opt('PROVE_TOKEN_ADDR', '0x6BEF15D938d4E72056AC92Ea4bDD0D76B1C4ad29'),
  // zQuoter — best-route quote (fee-asset <-> PROVE / <-> ETH), used both for the swaps replenish.js fires
  // and for provePriceUsd's pricing check. The old address (0x000000a7DfdD39f4D74c7b201501eaD119F8b86C,
  // buildSwapAuto) is deprecated as of 2026-09-23: its buildSwapAuto has no PROVE->ETH route (reverts
  // NoRoute()) despite ETH->PROVE working on it, so provePriceUsd was silently pricing PROVE off a static
  // constant on every call. This address's two-function split (see chain.js's ZQUOTER_ABI) replaces it:
  // buildBestSwap for direct pairs, buildBestSwapViaETHMulticall for assets whose PROVE liquidity sits
  // behind the WETH hub (wstETH, USDT) — replenish.js's quote() tries both and keeps the better one.
  zQuoter: opt('ZQUOTER_ADDR', '0x000000bd2DB80567c23E353ca95a251c573cBf9B'),
  // zRouter — executes the quoted swaps
  zRouter: opt('ZROUTER_ADDR', '0x000000000000FB114709235f1ccBFfb925F600e4'),
  // BitcoinLightRelay — advanceTip(bytes) submits BTC headers; tipHeight() is the confirmed height.
  headerRelay: opt('HEADER_RELAY_ADDR', '0x20A6ddc2C6E620c6248B5A34E85996516FDd19D0'),
  // Chainlink ETH/USD — the relay prices its own gas cost in USD, so this drives the fee gate.
  ethUsdFeed: opt('ETH_USD_FEED', '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419'),
  // Public TAC ERC20 (contracts/deployments/1.json's tacToken) — read-only here, just to check the points
  // distributor's funded balance before attempting updateRoot.
  tacToken: opt('TAC_TOKEN_ADDR', '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279'),
  // zfi's own Z Shares ERC20 — read-only here, for the Z-share holder boost (src/lib/tac-holder-boost.js).
  zShareToken: opt('ZSHARE_TOKEN_ADDR', '0x00a6bA94BBb5474725515De88fE04F854f2dCb12'),
  // PointsDistributor (contracts/src/PointsDistributor.sol) — empty until deployed, in which case
  // points-indexer.js's settleCycle logs and skips publishing rather than failing.
  pointsDistributor: opt('POINTS_DISTRIBUTOR_ADDR', ''),
  // Wallets whose TAC is not circulating, beyond the ops multisig, the airdrop and the distributor (src/lib/tac-circulating.js, served at
  // GET /supply for CoinGecko): the team's and the treasury's, as comma-separated addresses. Keep it the same as the supply update form's list.
  pointsSupplyExcluded: opt('POINTS_SUPPLY_EXCLUDED', ''),
  // WrapTipForwarder (contracts/src/WrapTipForwarder.sol) — deployed 2026-09-23. Optional for
  // points-indexer.js: when set, a Wrap's matching WrappedWithTip (same tx) is recorded alongside it purely
  // as metadata (tip amount + who it went to) — it never changes which address gets points. Points always
  // go to the tx's own sender, forwarder or not, since that's who actually funded the deposit.
  wrapTipForwarder: opt('WRAP_TIP_FORWARDER_ADDR', '0x000000D218B03db5837943b0b05DeA2965AE956e'),
  // WrapTokenTipForwarder (contracts/src/WrapTokenTipForwarder.sol) — deployed 2026-09-23. The ERC20
  // sibling: one generic deployment covers any registered token asset (cUSDC/cUSDT/cwstETH escrow-backed,
  // cTAC/cBTC/cUSD poolMinted), assetId chosen per call rather than baked into the contract. No current
  // consumer here — the points program (see points-indexer.js's own header) is deliberately ETH-only, so
  // this asset's wraps aren't in scope for it. Recorded for discoverability if that ever changes.
  wrapTokenTipForwarder: opt('WRAP_TOKEN_TIP_FORWARDER_ADDR', '0x0000007b1d93d72f698A861aA86Ac675D6AF7216'),
  // Privacy Pools (privacypools.com) Entrypoint — third-party protocol, not ours. Its own WithdrawalRelayed
  // event names the real recipient of a relayed ETH withdrawal; see points-indexer.js's ppBoostMultiplier.
  ppEntrypoint: opt('PP_ENTRYPOINT_ADDR', '0x6818809EefCe719E480a7526D76bD3e561526b46'),
  // The cUSD CDP controller — EscrowPosted (wstETH collateral, cBTC-mint side) and CdpMinted (cUSD debt
  // minted) both live here. See points-indexer.js's scanCollateralEngineCycle.
  collateralEngine: opt('COLLATERAL_ENGINE_ADDR', '0x000000003f608BDdF0ca45934003ffb9DbDF70DB'),
  // PM — zfi's parimutuel prediction-market singleton (Created/Bet/Transfer — see points-indexer.js's
  // scanPmCycle). Mainnet only.
  pm: opt('PM_ADDR', '0x0000003b32cDD39bc950e56093df98aF220aB5C5'),
  // NameNFT — .wei name registrations via zRouter's revealName or WeiTerms (NameRegistered/Transfer — see
  // points-indexer.js's scanWeinameCycle). Mainnet only.
  nameNft: opt('NAME_NFT_ADDR', '0x0000000000696760E15f265e828DB644A0c242EB'),
  // WeiTerms — wei.domains' helper for registering a name for several years in one transaction (verified source): it reveals as
  // itself, hands the name on, renews the extra years and refunds the rest.
  weiTerms: opt('WEI_TERMS_ADDR', '0x0000002ba1dd65dBe75388F6672826FaC6Ec69fe'),
  // Routes an EscrowPosted whose `from` is any of these helpers back to the real depositor via the
  // helper's own HelperEscrowPosted event — see points-indexer.js. Comma-separated: every CbtcEscrowHelper
  // ever deployed stays here, since old ones keep taking reclaimEscrow calls (and, in principle, further
  // escrow) for as long as anyone still holds a position there.
  cbtcEscrowHelpers: opt(
    'CBTC_ESCROW_HELPER_ADDR',
    '0x00000000689C71E690E5842dF088AF97F9d4f71b,0x000000008eCD09f922C9FbbDD9ACA5aE8F0beBfA',
  ).split(',').map((a) => a.trim()).filter(Boolean),
};

export const CFG = {
  // workerBase / boxToken / relayKey are attached lazily below — see lazyReq.
  // /prover-heartbeat authenticates on a body token, separate from the bearer above, and 401s without it.
  // Optional so a missing value degrades to "health reporting is off" rather than refusing to start a
  // prover — but leave it unset and /prover-health reports this service down forever.
  heartbeatToken: opt('PROVER_HEARTBEAT_TOKEN', ''),

  network: opt('NETWORK', 'mainnet'), // 'mainnet' | 'signet' (Bitcoin side of reflection)
  chainId: num('CHAIN_ID', 1),

  // ── BitcoinLightRelay header feeder (header-relay.js) ──
  // Bitcoin esplora(s) for raw block headers (comma list; the last one that answered first, a rate-limited one left alone for what it asks: lib/esplora-reader.js).
  // Mainnet. Five keyless explorers that all gave the same tip on 2026-11-05; the three busiest rate-limit the relay's shared address for hours.
  btcEsplora: opt('BTC_ESPLORA', 'https://mempool.space/api,https://blockstream.info/api,https://mempool.emzy.de/api,https://btcscan.org/api,https://mempool.bitaroo.net/api'),
  // Reflection maturity depth — matches the pool's immutable REFLECTION_CONFIRMATIONS (attest tip = relayTip - this).
  // 24 on the mainnet pool; override for a pool deployed with a different depth.
  reflectionConfirmations: num('REFLECTION_CONFIRMATIONS', 24),
  // Keep the on-chain relay at most this many blocks ahead of reflection's attested height. This is not a
  // correctness bound — the pool accepts a batch tip up to REFLECTION_MAX_LAG below its matured anchor, so
  // reflection closes any backlog in ordinary batches whatever the relay has done meanwhile. It is a COST
  // bound: the pool's anchor walks one blockParent read per block of lag, so the lead is what caps the gas an
  // attest pays while reflection is behind. A day of Bitcoin blocks keeps that walk cheap and still lets the
  // relay run far enough ahead that a reflection stall never stalls the relay's other readers.
  headerLead: num('HEADER_RELAY_LEAD', 144),
  // Headers per advanceTip tx. 16 keeps a batch well under the 16,777,216 gas one transaction may use, also once a new storage
  // slot costs 97,920 gas (Glamsterdam); header-relay.js halves a batch whose estimate comes too close to that anyway.
  headerMaxBatch: num('HEADER_RELAY_MAX_BATCH', 16),
  // Plain mode only (lib/header-plain.js): headers to gather before sending, and the fed minutes left at which they go regardless.
  headerPlainBatch: num('HEADER_PLAIN_BATCH', 1),
  headerPlainFloorMin: num('HEADER_PLAIN_FLOOR_MIN', 90),
  // Submit only once this many headers are pending, so a quiet lane pays one transaction for a batch instead of one per
  // block. 1 (default) is the original behaviour: submit as soon as any block exists.
  headerMinBatch: num('HEADER_RELAY_MIN_BATCH', 1),
  // While gas is under HEADER_CHEAP_GWEI the batch minimum drops to HEADER_CHEAP_MIN_BATCH (header-relay.js): a header costs the same
  // gas alone or batched, so waiting for twenty only pays when gas is dear.
  headerCheapGwei: num('HEADER_CHEAP_GWEI', 0.15),
  headerCheapMinBatch: num('HEADER_CHEAP_MIN_BATCH', 3),
  // While a user waits on Bitcoin state (lib/reflection-demand.js), headers go out at any gas up to this, in whatever
  // number is pending, rather than waiting for MAX_GAS_GWEI and HEADER_RELAY_MIN_BATCH.
  demandMaxGasGwei: num('DEMAND_MAX_GAS_GWEI', 5),
  // How far back a bond counts as a user waiting (about a day of blocks).
  demandLookbackBlocks: BigInt(opt('DEMAND_LOOKBACK_BLOCKS', '7200')),
  // A bond younger than this (Ethereum blocks, about 3.5 hours) cannot have a foldable lock behind it yet: the lock
  // needs its Bitcoin confirmations first, so there is no reason to pay for headers early.
  demandGraceBlocks: num('DEMAND_GRACE_BLOCKS', 1050),
  // The bound on how far behind the relay is left. When > 0, a pending count at or above it is submitted even while
  // MAX_GAS_GWEI would hold it and even if it is below the minimum batch. 0 (default) disables the override.
  headerMaxStaleBlocks: num('HEADER_RELAY_MAX_STALE_BLOCKS', 0),
  // Opt-in spend guard for long catch-ups: when > 0, the header feeder and the reflection folder wait instead of
  // submitting while the live gas price is above this many gwei. 0 (default) disables it.
  maxGasGwei: num('MAX_GAS_GWEI', 0),
  // The header feeder's own ceiling (headers can wait for cheap gas; an attest should not), HEADER_MAX_GAS_GWEI, else MAX_GAS_GWEI. In the
  // one-process lane (bitcoin-lane.js) the two run side by side, so each has its own.
  headerMaxGasGwei: num('HEADER_MAX_GAS_GWEI', num('MAX_GAS_GWEI', 0)),
  // The header feeder also points snapshot.tacit.wei at tacit-api's newest pool snapshot (lib/snapshot-pointer.js) when SNAPSHOT_POINTER=1,
  // from the relay wallet that holds the subname, at gas no dearer than SNAPSHOT_POINTER_MAX_GWEI.
  snapshotPointer: process.env.SNAPSHOT_POINTER === '1',
  snapshotPointerMaxGwei: num('SNAPSHOT_POINTER_MAX_GWEI', 3),
  // The node box's checkpoint that the same record dates (lib/checkpoint-stamp.js); SNAPSHOT_CHECKPOINT_URL=off leaves it out.
  snapshotCheckpointUrl: opt('SNAPSHOT_CHECKPOINT_URL', 'https://node.tacit.finance/checkpoints/latest.json'),
  // The same step appends the tacit chain's next header (TacitHeaders.append) every TACIT_HEADERS_EVERY_SECS when TACIT_HEADERS names the
  // deployed contract, at the same gas ceiling; off until then.
  tacitHeaders: opt('TACIT_HEADERS', ''),
  tacitHeadersEverySecs: num('TACIT_HEADERS_EVERY_SECS', 6 * 3600),
  // How the feeder and the attest wait for gas (lib/gas-pace.js). The ceiling above is the bar in a usual market; once the last day's
  // HEADER_FOLLOW_PCT percentile is above it, that percentile is the bar, so gas settling higher for good does not freeze the relay
  // until its staleness bound. Under max(HEADER_CHEAP_GWEI, the HEADER_CHEAP_PCT percentile) gas is cheap and batches are small.
  // The oldest waiting header goes after HEADER_MAX_WAIT_MIN whatever the bar says (0 = no such bound) unless the price is a spike:
  // over PACE_SPIKE_GWEI and PACE_SPIKE_MULT x the last day's median.
  headerFollowPct: num('HEADER_FOLLOW_PCT', 30),
  headerCheapPct: num('HEADER_CHEAP_PCT', 12),
  headerMaxWaitMin: num('HEADER_MAX_WAIT_MIN', 480),
  paceSpikeGwei: num('PACE_SPIKE_GWEI', 1),
  paceSpikeMult: num('PACE_SPIKE_MULT', 8),
  // A few matured blocks wait for company before an attest, at most REFLECT_MAX_WAIT_MIN from when the first matured, unless someone
  // waits on them (lib/attest-demand.js); an attest pays the same PROVE base fee and about the same gas whatever its block count, at
  // any gas price. 0 or 1 = attest as soon as a block has matured.
  attestMinBlocks: num('REFLECT_MIN_BLOCKS', 6),
  attestMaxWaitMin: num('REFLECT_MAX_WAIT_MIN', 60),
  // Alert depth for the header feeder's fork recovery. The feeder always walks the relay's tip back to the
  // explorer's chain and resubmits the canonical headers, at any depth; a branch deeper than this is not a
  // normal Bitcoin reorg, so it is also raised as a critical alert (log + ALERT_WEBHOOK_URL).
  headerReorgDepth: num('HEADER_RELAY_REORG_DEPTH', 12),

  // Ethereum execution RPC for the relay's own on-chain calls (settle/attest/replenish).
  rpcUrl: req('RPC_URL'),
  // Ordered read endpoints, RPC_URL first. Reads go down the list (lib/rpc-failover.js), and an endpoint that is over its quota, rate limited or down is put aside
  // for a while instead of being asked first on every call, so a provider that fails mid-cycle costs a retry instead of the cycle (and, for reflection, a paid proof).
  // Keyless endpoints that answered when last measured (2026-11-28): ethereum-rpc.publicnode.com (calls, logs to 10k blocks, no proofs), rpc.mevblocker.io (calls, logs, proofs
  // at any depth; rate-limits the address every Render service shares), mainnet.rpc.buidlguidl.com (calls, logs to 10k, proofs within 128 blocks), eth.drpc.org (calls and
  // recent proofs, no logs on the free tier), 1rpc.io/eth (calls only, logs to 50 blocks). Not defaults: a keyed gateway over its plan's quota (Tenderly answers 403), 0xrpc.io
  // (no longer resolves), eth-mainnet.public.blastapi.io (429 within a burst).
  rpcUrls: [req('RPC_URL'), ...opt('RPC_URLS_FALLBACK', 'https://rpc.mevblocker.io,https://mainnet.rpc.buidlguidl.com,https://eth.drpc.org,https://1rpc.io/eth')
    .split(',').map((u) => u.trim()).filter(Boolean)]
    .filter((u, i, a) => a.indexOf(u) === i),
  // Independent confirmation endpoint for the reflection attest ack — deliberately NOT part of rpcUrls
  // above, so it can never be the same provider whose receipt is being cross-checked (see chain.js
  // verifyClient). Default assumes RPC_URL is not this one (the default read primary is ethereum-rpc.publicnode.com); override if it is.
  reflectionVerifyRpcUrl: opt('REFLECTION_VERIFY_RPC_URL', 'https://mainnet.rpc.buidlguidl.com'),
  // Private submission endpoint for settle txs so the proof isn't exposed in the public mempool (a searcher can
  // otherwise copy it, land it first as msg.sender to steal the bound fee, and revert our tx). Flashbots Protect
  // routes straight to builders AND drops reverting txs (no wasted gas on a lost race). Reads stay on rpcUrl.
  settleRpcUrl: opt('SETTLE_RPC_URL', 'https://rpc.flashbots.net'),
  // Ordered private endpoints to try for a settle. A single endpoint is a single point of failure and a
  // failed submission throws away an already-paid proof, so fall through to the next on error. A settle pays
  // its fee to whoever sends it, so an endpoint that shows the calldata to searchers invites a copy landed
  // first for the fee, and ours then reverts: each known endpoint is used in its mode that shares only the
  // hash and never lands a reverting transaction (privateSettleUrl).
  // Five independent private routes, each offered every settle at once: Flashbots Protect in fast mode (every builder it knows), MEV Blocker, and three builders directly
  // (Beaverbuild, Titan, Lightspeed). One rate-limiting us (MEV Blocker does, from a shared egress address) or accepting a transaction it then does not include (Flashbots
  // Protect, in its default mode, did) leaves the others. Each was checked to take a signed transaction (2026-11-19, from an account holding nothing).
  settleRpcUrls: opt('SETTLE_RPC_URLS', 'https://rpc.flashbots.net/fast?hint=hash,https://rpc.mevblocker.io/fullprivacy,https://rpc.beaverbuild.org,https://rpc.titanbuilder.xyz,https://rpc.lightspeedbuilder.info')
    .split(',').map((u) => u.trim()).filter(Boolean).map(privateSettleUrl),
  // Public submission, tried only after every private endpoint refused. Off unless SETTLE_ALLOW_PUBLIC=1: in
  // the public mempool the settle is copied for its fee, and our own transaction lands as a revert.
  settleAllowPublic: opt('SETTLE_ALLOW_PUBLIC', '0') === '1',
  // Most ops to put in one settle. Gas is per settle, so members split it, and so is the proof: the prover's fixed work
  // (recursion, wrap, Groth16, or the network's base fee) is paid once per proof, and a proof's shard holds about 16.7M
  // cycles, some 35 ordinary ops, so up to there the batch costs what one op costs. The ceiling is only how many ops are
  // lost together when a proof fails (they then settle one by one). 1 disables batching.
  settleBatchMax: num('SETTLE_BATCH_MAX', 16),
  // Ops of different types in one settle too (every type the open board takes), proved from one program input built here
  // and requested from the network directly (lib/stdin-prover.js) rather than through a per-op binary. Off until it has
  // settled a real batch; the transfer-only batch above does not depend on it.
  settleBatchMixed: opt('SETTLE_BATCH_MIXED', '0') === '1',
  // The longest a lone op is held for company (lib/batch-window.js): held only while jobs have been arriving faster than
  // this, so a quiet hour holds nobody. 0 disables the wait.
  settleBatchWaitMaxSecs: num('SETTLE_BATCH_WAIT_MAX_SECS', 90),
  // Tacit's prover board first (lib/board-prover.js): a settle proof is offered to the workers that pull from the API's
  // /prover/* routes for PROVER_BOARD_WAIT_SECS before it goes to the prover network as before. Off until a worker runs.
  proverBoard: opt('PROVER_BOARD', '0') === '1',
  proverBoardWaitSecs: num('PROVER_BOARD_WAIT_SECS', 240),
  // A claimed settle proof that has said nothing for this long is handed on (lib/board-prover.js claimStallMs); 0 = wait the whole wait.
  proverBoardClaimStallSecs: num('PROVER_BOARD_CLAIM_STALL_SECS', 100),
  // After this many claimed proofs of one op type in a row that sent nothing, the board is skipped for that type for PROVER_BOARD_BREAKER_SECS, so a
  // silent worker costs the next jobs no 100 s wait (lib/board-breaker.js); 0 in either turns it off.
  proverBoardBreakerStalls: num('PROVER_BOARD_BREAKER_STALLS', 3),
  proverBoardBreakerSecs: num('PROVER_BOARD_BREAKER_SECS', 600),
  // The monitor warns when no board worker has polled for this long (Tacit runs one; a pod that stopped, out of credit or
  // otherwise, sends every settle proof to the prover network with a public input until it is back).
  proverBoardExpectWorkers: opt('PROVER_BOARD_EXPECT_WORKERS', '0') === '1',
  // The monitor warns when a user's proof waits longer than this (seconds) at the 90th percentile for a free GPU on the board (needs ten jobs in the hour).
  proverBoardWaitWarnSecs: num('PROVER_BOARD_WAIT_WARN_SECS', 60),
  // The monitor's alarm on the settle relay's own count of failed proofs in the last hour (settle-relay.js withFailures).
  proveFailuresWarn: num('PROVE_FAILURES_WARN', 2),
  // A RunPod account: with a key, the monitor reads its balance and says when a running pod's rent runs low (the board's GPU box now runs elsewhere).
  runpodApiKey: opt('RUNPOD_API_KEY', ''),
  runpodHoursWarn: num('RUNPOD_HOURS_WARN', 48),
  runpodHoursCritical: num('RUNPOD_HOURS_CRITICAL', 12),
  // The vast.ai account the board's GPU box and the help desk node rent from: with a key (a read-only one is enough), the monitor reads its prepaid
  // credit and says how many hours of rent are left, since vast stops every instance at zero.
  vastApiKey: opt('VAST_API_KEY', ''),
  vastHoursWarn: num('VAST_HOURS_WARN', 48),
  vastHoursCritical: num('VAST_HOURS_CRITICAL', 12),
  praxisUrl: opt('PRAXIS_URL', 'https://tacit-praxis-ceremony.onrender.com').replace(/\/$/, ''),
  praxisStallWarnSecs: num('PRAXIS_STALL_WARN_SECS', 2 * 60 * 60),
  praxisStallCriticalSecs: num('PRAXIS_STALL_CRITICAL_SECS', 3 * 60 * 60),
  // our own node box and the browser gateway (src/lib/node-box-health.js); NODE_BOX_URL='' turns the check off, NODE_BOX_BTC=1 once Bitcoin is wanted on it
  nodeBoxUrl: opt('NODE_BOX_URL', 'https://node.tacit.finance').replace(/\/$/, ''),
  nodeGatewayUrl: opt('NODE_GATEWAY_URL', 'https://tacit-node-gw.onrender.com').replace(/\/$/, ''),
  nodeBoxBtc: opt('NODE_BOX_BTC', '0') === '1',
  proveFailuresCritical: num('PROVE_FAILURES_CRITICAL', 4),
  proverBoardQuietSecs: num('PROVER_BOARD_QUIET_SECS', 600),
  // The monitor warns on a proof the pool refused from a board worker within this many seconds (two 5-minute runs), not on the lifetime count.
  proverBoardBadWindowSecs: num('PROVER_BOARD_BAD_WINDOW_SECS', 600),
  // Resident-memory caps for a settle's prover child, in KB (lib/prover.js run). The container's ceiling is 2 GiB
  // and the service itself needs some of it; a batch is held tighter, since a batch that cannot prove here just
  // settles its members one at a time.
  batchProverRssKB: num('BATCH_PROVER_RSS_KB', 1_300_000),
  settleProverRssKB: num('SETTLE_PROVER_RSS_KB', 1_700_000),
  // The reflection prove had no ceiling of either kind, unlike every other prove in the service. A network
  // call that hangs blocks the cycle for good: the run budget is only consulted BETWEEN cycles, so nothing
  // inside the process interrupts it. Timeout sits under reflectionRunBudgetSecs so a hung prove ends its
  // own cycle and the budget check then stops the run, rather than the container being killed mid-write.
  reflectionProveTimeoutSecs: num('REFLECTION_PROVE_TIMEOUT_SECS', 40 * 60),
  reflectionProverRssKB: num('REFLECTION_PROVER_RSS_KB', 1_700_000),
  // The most a reflection fill may charge, in PROVE wei per prover gas unit (unset or 0: no cap), and how long capped requests may go
  // unfilled before the next one is asked without it (src/lib/reflect-price-cap.js).
  reflectMaxPricePerPgu: num('REFLECT_MAX_PRICE_PER_PGU', 0),
  reflectCapWaitSecs: num('REFLECT_CAP_WAIT_SECS', 20 * 60),
  // Replenish from INSIDE the settle service, during idle time. The settle wallet earns the fees and holds
  // the only copy of SETTLE_KEY, so running the sweep here means the key never has to be copied to a cron.
  // It runs between cycles — never concurrently — because a swap and a settle from the same wallet would
  // race for one nonce. Fee income flows earner -> sink (see replenishOnce): the settle wallet earns, the
  // RELAY wallet pays maintenance gas and is the account whose vApp deposit funds proving.
  replenishInSettle: opt('REPLENISH_IN_SETTLE', '0') === '1',
  // One-shot key consolidation: move everything the settle wallet holds (fee assets, then ETH) to the relay
  // wallet, on the first idle pass. Set it, let it run, then remove SETTLE_KEY so the settle service signs with
  // RELAY_KEY and the two roles are one wallet. A no-op when they already are.
  replenishDrainToSink: opt('REPLENISH_DRAIN_TO_SINK', '0') === '1',
  replenishIntervalMin: num('REPLENISH_INTERVAL_MIN', 30),
  // PROVE that reaches the relay wallet between passes (a top-up, or a visitor paying for proofs from /relay/#prove) is
  // deposited into the vApp within PROVE_WATCH_SECS once it reaches PROVE_WATCH_MIN_WEI, rather than at the next pass.
  // Smaller amounts wait for the pass, which deposits whatever is there. 0 = off.
  proveWatchSecs: num('PROVE_WATCH_SECS', 60),
  proveWatchMinWei: BigInt(opt('PROVE_WATCH_MIN_WEI', '2000000000000000000')), // 2 PROVE
  // The open board (lib/open-board.js). While the settle wallet cannot pay for a settle, relayed jobs any account could
  // send are still proved and put on the board (SETTLE_PROVE_WHILE_SHORT); once it can pay, the relay sends open jobs
  // before proving new work, reading the board at most every OPEN_BOARD_POLL_SECS (OPEN_BOARD=0 turns sending off).
  proveWhileShort: opt('SETTLE_PROVE_WHILE_SHORT', '1') === '1',
  // A bought board proof is paid for before anyone sends it, so with no prover board (PROVER_BOARD=0) it is made only while the last credit reading has this much to spare
  // (the reflection holds about 16 PROVE for each of its proofs, and the holders' own prove-mode jobs come first).
  proveWhileShortMinCreditWei: BigInt(opt('SETTLE_PROVE_WHILE_SHORT_MIN_CREDIT_WEI', '40000000000000000000')), // 40 PROVE
  // A proof request the prover account cannot pay for pauses proving (lib/prove-pause.js): no job is claimed, and the credit
  // is read again at most every SETTLE_PROVE_PAUSE_RECHECK_SECS until it covers a request. A request at the exec binaries'
  // 1B gas limit needs about 1.01 PROVE on hand.
  settleProveMinCreditWei: BigInt(opt('SETTLE_PROVE_MIN_CREDIT_WEI', '1100000000000000000')), // 1.1 PROVE
  settleProvePauseRecheckSecs: num('SETTLE_PROVE_PAUSE_RECHECK_SECS', 120),
  // TacitGasRelay (contracts/src/TacitGasRelay.sol): the relay sends open orders from holders with no ETH and keeps the fee, when the fee is
  // worth more than the gas by the margin. GAS_RELAY_SOLVE=0 turns it off; GAS_RELAY_ADDR names another relay.
  gasRelaySolve: opt('GAS_RELAY_SOLVE', '1') === '1',
  gasRelayAddr: opt('GAS_RELAY_ADDR', '0x000000197E8f0B64463B2010e568fF42090Af88d'),
  gasRelayMarginBps: num('GAS_RELAY_MARGIN_BPS', 12000),
  gasRelayPollSecs: num('GAS_RELAY_POLL_SECS', 5),
  // The fee tokens an order may pay in for the relay to send it: FEE_ASSETS (ETH as WETH, USDC, USDT, wstETH), which the settle wallet converts,
  // and TAC, which it holds. A fee in any other token is not valued. GAS_RELAY_FEE_TOKENS replaces the list (comma-separated addresses).
  gasRelayFeeTokens: opt('GAS_RELAY_FEE_TOKENS', '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2,0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48,0xdAC17F958D2ee523a2206206994597C13D831ec7,0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0,0xA1313eb9f3A445606D9583bcAc3ebeB56a858279')
    .split(',').map((a) => a.trim().toLowerCase()).filter((a) => /^0x[0-9a-f]{40}$/.test(a)),
  // The most gas (limit x price, wei) the gas relay commits to in a UTC day; past it the relay sends no order until the next day.
  gasRelayDailyWei: BigInt(opt('GAS_RELAY_DAILY_WEI', '50000000000000000')), // 0.05 ETH
  // TacitShop's private-buy board (worker/src/shop-board.js): fill a paid order, refund a dead one. Off until SHOP_ADDR names the deployed shop.
  shopAddr: /^0x[0-9a-fA-F]{40}$/.test(opt('SHOP_ADDR', '')) ? opt('SHOP_ADDR', '') : null,
  // The royalty shop, where new listings are posted (dapp/shop/cards.js CARDS_SHOP_V2). Its orders are filled with the first shop's; SHOP_ADDR_V2=off leaves them.
  shopAddrV2: /^0x[0-9a-fA-F]{40}$/.test(opt('SHOP_ADDR_V2', '0x0000000049db6f5269312ebd5f6c0eb7589fd1ef')) ? opt('SHOP_ADDR_V2', '0x0000000049db6f5269312ebd5f6c0eb7589fd1ef') : null,
  shopPollSecs: num('SHOP_POLL_SECS', 15),
  shopMaxGasWei: BigInt(opt('SHOP_MAX_GAS_WEI', '3000000000000000')),
  shopDailyWei: BigInt(opt('SHOP_DAILY_WEI', '50000000000000000')), // 0.05 ETH of gas a UTC day for fills and refunds
  openBoard: opt('OPEN_BOARD', '1') === '1',
  openBoardPollSecs: num('OPEN_BOARD_POLL_SECS', 5),
  // A loop that only sends proofs from the open board and never proves, so a posted proof does not wait behind the proving loops (OPEN_SENDER_LOOP=0 turns it off).
  openSenderLoop: num('OPEN_SENDER_LOOP', 1) !== 0,
  // Relay fees paid in cTAC are never sold (TAC is never in FEE_ASSETS), so they pile up on the earning wallet.
  // When set, each replenish pass moves that TAC to this reserve once it reaches tacReserveMinWei. Empty = hold.
  tacReserveAddr: opt('TAC_RESERVE_ADDR', ''),
  tacReserveMinWei: BigInt(opt('TAC_RESERVE_MIN_WEI', '100000000000000000000')), // 100 TAC
  // Other fee tokens the relay holds rather than sells, moved to the same reserve once they reach their minimum: "<erc20>:<min wei>,…".
  // No public venue quotes tacUSD or tacBTC for ETH (zQuoter finds no route, 2026-10-16), so they are kept where the TAC is kept; a
  // token that gains a route is converted instead by naming it in FEE_ASSETS, which wins over this list.
  reserveAssets: opt('RESERVE_ASSETS', '0x23cACFFAc2674514A6d4F6cD420B4cc2aC921564:5000000000000000000,0xdf1d99148bEb7a9AFf1d95C49B3d22b7ed90D696:10000000000000')
    .split(',').map((e) => e.trim()).filter(Boolean).map((e) => { const [a, m] = e.split(':'); return { token: a.trim(), minWei: BigInt((m || '0').trim() || '0') }; }),

  // ── Treasury (lib/treasury-plan.js): where fee ETH goes each pass ──
  // Each wallet and the prover's credit is kept to `treasuryTargetDays` of its measured burn where the settle wallet's income allows, the
  // shortest runway first. The settle wallet keeps enough for `settleFloorSettles` settles at today's gas, the relay wallet enough for
  // `relayFloorCycles` of an attest and a header batch, before either gives anything.
  treasuryTargetDays: num('TREASURY_TARGET_DAYS', 3),
  settleFloorSettles: num('SETTLE_FLOOR_SETTLES', 6),
  settleFloorWei: BigInt(opt('SETTLE_FLOOR_WEI', '0')),                    // 0 = from settleFloorSettles at live gas
  // What the ordinary moves leave in the settle wallet whatever its floor says (lib/treasury-plan.js): room for a gas spike. 0.03 ETH
  // pays for a settle up to about 20 gwei.
  settleCushionWei: BigInt(opt('SETTLE_CUSHION_WEI', '30000000000000000')),
  relayFloorCycles: num('RELAY_FLOOR_CYCLES', 2),
  relayFloorWei: BigInt(opt('RELAY_FLOOR_WEI', '0')),                      // 0 = from relayFloorCycles at live gas
  // The relay wallet's gas a day when the books cannot say (headers and attests): 36M gas, the 2026-10-09..16 measurement.
  relayBurnGasPerDay: BigInt(opt('RELAY_BURN_GAS_PER_DAY', '36000000')),
  // PROVE a day when the books cannot say yet (the 2026-10-09..16 measurement: 86).
  proveBurnPerDayDefault: num('PROVE_BURN_PER_DAY', 90),
  treasuryMinMoveWei: BigInt(opt('TREASURY_MIN_MOVE_WEI', '500000000000000')),   // 0.0005 ETH: a transfer's gas is a sliver of it
  treasuryMinSwapWei: BigInt(opt('TREASURY_MIN_SWAP_WEI', '2000000000000000')),  // 0.002 ETH: a swap's gas is a sliver of it (the most the minimum ever is)
  // The minimum follows the gas price instead: a swap of `treasurySwapGas` at today's price times these multiples (its gas about 4% of
  // the swap, 10% of an urgent one), never under the floor nor over TREASURY_MIN_SWAP_WEI. At 0.09 gwei that is 0.0007 ETH, not 0.002.
  treasurySwapGas: BigInt(opt('TREASURY_SWAP_GAS', '300000')),
  treasurySwapGasMultiple: num('TREASURY_SWAP_GAS_MULTIPLE', 25),
  treasuryUrgentSwapGasMultiple: num('TREASURY_URGENT_SWAP_GAS_MULTIPLE', 10),
  treasuryMinSwapFloorWei: BigInt(opt('TREASURY_MIN_SWAP_FLOOR_WEI', '200000000000000')), // 0.0002 ETH
  // A free prove-only job (the holder sends the settle; the relay pays only the proof) is proved only while the credit holds this
  // much: under it the credit is kept for the bridge's attests and for paid work. The API turns such jobs away at submit on the same
  // figure (PROVE_MODE_MIN_CREDIT); this is the backstop for jobs already queued.
  freeProveMinCreditWei: BigInt(opt('FREE_PROVE_MIN_CREDIT_WEI', '40000000000000000000')), // 40 PROVE
  // The same, for the exits (unwrap, sendunwrap): a holder getting their own funds out is the last thing the reserve stops
  // (PROVE_MODE_EXIT_MIN_CREDIT on the API).
  freeProveExitMinCreditWei: BigInt(opt('FREE_PROVE_EXIT_MIN_CREDIT_WEI', '20000000000000000000')), // 20 PROVE
  // Share of the relay's genuine ETH surplus (what would otherwise be converted to PROVE) sent to TacBuyback,
  // in bps. 0 = off. Set it only once fee income covers proving with room to spare.
  buybackAddr: opt('BUYBACK_ADDR', ''),
  buybackShareBps: num('BUYBACK_SHARE_BPS', 0),
  // The standing commitment: this share, in bps, of every ETH or convertible fee the relay EARNS goes to TacBuyback each replenish
  // pass, surplus or not (BUYBACK_SHARE_BPS above is a share of a surplus, which a relay running near its float never has). 0 = off.
  // The wallet keeps BUYBACK_KEEP_WEI for its next settles, so a share it cannot spare yet is owed and paid when it can (the owed amount
  // is capped); a payment under BUYBACK_MIN_SEND_WEI waits so the gas of sending is not a real share of it.
  buybackIncomeBps: num('BUYBACK_INCOME_BPS', 0),
  buybackKeepWei: BigInt(opt('BUYBACK_KEEP_WEI', '2000000000000000')),          // 0.002 ETH
  buybackMinSendWei: BigInt(opt('BUYBACK_MIN_SEND_WEI', '200000000000000')),    // 0.0002 ETH
  buybackOwedCapWei: BigInt(opt('BUYBACK_OWED_CAP_WEI', '50000000000000000')),  // 0.05 ETH
  // An EthSplitter (contracts/src/EthSplitter.sol) that wrap tips are sent to: each pass sends it on once it holds SPLITTER_MIN_WEI.
  // Anyone may call distribute(); this is only so nobody has to. Empty = off.
  splitterAddr: opt('SPLITTER_ADDR', ''),
  splitterMinWei: BigInt(opt('SPLITTER_MIN_WEI', '500000000000000')),           // 0.0005 ETH
  // Convert fee income to PROVE and deposit it. On by default; REPLENISH_DEPOSIT_PROVE=0 keeps a pass to gas.
  replenishDepositProve: opt('REPLENISH_DEPOSIT_PROVE', '1') !== '0',
  // Native ETH is only converted to PROVE above this. ETH that arrives as fee income is gas as much as it is
  // revenue, and a manual top-up is gas by intent — converting everything over the small gas buffer would
  // quietly turn an operator's deliberate float into PROVE. Below this it stays ETH; only genuine excess goes.
  ethSweepAboveWei: BigInt(opt('ETH_SWEEP_ABOVE_WEI', '100000000000000000')), // 0.1 ETH
  // Don't convert less than this many dollars of a fee asset in one go. Dust swaps cost gas out of
  // proportion, and the aggregator's quotes for tiny amounts are unreliable. Below the floor the asset is
  // held and accumulates.
  sweepMinUsd: num('SWEEP_MIN_USD', 5),
  // A PROVE quote is refused if it is more than this factor away from what an independent price implies.
  // Wide on purpose: it exists to catch a quote that is off by 100x, not to second-guess normal slippage.
  quoteSanityBand: num('QUOTE_SANITY_BAND', 2),
  // Relayed L2 exits: once the settle lands, call ConfidentialRouter.activateExit(recipe) from the settle key so
  // the user never sends it from a wallet that would link to the exit. Sent only when the op's bound fee covers
  // the settle plus the activation (ACTIVATE_MARGIN_BPS over that cost). ACTIVATE_EXITS=0 turns it off.
  activateExits: opt('ACTIVATE_EXITS', '1') !== '0',
  activateGasCap: BigInt(opt('ACTIVATE_GAS_CAP', '1500000')),
  activateMarginBps: BigInt(opt('ACTIVATE_MARGIN_BPS', '0')),
  ethAssetId: opt('ETH_ASSET_ID', '0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34'),
  ethUnitScale: BigInt(opt('ETH_UNIT_SCALE', '10000000000')),

  // Relay signer — pays gas for attest + settle + replenish swaps and collects fees.
  // A single key can serve all roles; split RELAY_KEY / SETTLE_KEY if you want
  // separate nonspaces. SETTLE_KEY falls back to RELAY_KEY.
  //
  // OPTIONAL, deliberately: chain.js reads this at module scope to build its wallets, so requiring it here
  // would make importing anything from chain.js — including the read-only publicClient — demand a signing
  // key. A service with no key gets null wallets instead (see walletFor), which is what lets the points and
  // monitor services run without one.
  relayKey: opt('RELAY_KEY', ''),
  settleKey: opt('SETTLE_KEY', process.env.RELAY_KEY),
  // PUBLIC address of the settle wallet, for services that must WATCH it but have no business holding its
  // key (the monitor). SETTLE_KEY is set on the settle service alone, so anywhere else it silently falls
  // back to RELAY_KEY and the two wallets would collapse into one.
  settleAddress: opt('SETTLE_ADDRESS', ''),
  // PUBLIC address of the relay wallet, for a service that watches it without holding RELAY_KEY (the monitor).
  relayAddress: opt('RELAY_ADDRESS', ''),

  // Idle poll intervals (seconds).
  reflectionPollSecs: num('REFLECTION_POLL_SECS', 30),
  btcTipTtlSecs: num('BTC_TIP_TTL_SECS', 90),
  reflectionCreditRecheckSecs: num('REFLECTION_CREDIT_RECHECK_SECS', 120), // how often the stage re-reads the prover credit after a refusal for want of it
  // How long a submitted attest may take to land before the cron gives up waiting for it. A timed-out receipt wait is
  // not a failure — the tx can still confirm minutes later — so the folder polls the pool's digest instead, and only
  // a genuine revert or a dropped tx ends the wait early.
  reflectionAttestWaitSecs: num('REFLECTION_ATTEST_WAIT_SECS', 1800),
  // How long the prover keeps retrying the eth-state proof fetch when the API is answering 5xx or dropping the
  // connection (it restarts while building a large job); a real 404 is never retried.
  ethProofWaitSecs: num('REFLECTION_ETH_PROOF_WAIT_SECS', 240),
  reflectionAttestPollSecs: num('REFLECTION_ATTEST_POLL_SECS', 15),
  // How many times a proof already paid for is sent again after its attest tx was dropped (another sender on the
  // shared key took its nonce) before the batch is left to the next run.
  reflectionResubmits: num('REFLECTION_RESUBMITS', 3),
  // A cron run that has landed a batch is catching up: it waits up to reflectionNextJobWaitSecs for the next eth-state
  // candidate instead of exiting, and runs for up to reflectionRunBudgetSecs in all.
  reflectionNextJobWaitSecs: num('REFLECTION_NEXT_JOB_WAIT_SECS', 300),
  reflectionRunBudgetSecs: num('REFLECTION_RUN_BUDGET_SECS', 2700),
  settlePollSecs: num('SETTLE_POLL_SECS', 15),
  // How many settle loops run side by side (src/settle-relay.js main, lib/worker-loops.js): each proves its own job, settles take turns on the wallet. 1 = the old single loop; capped at 4.
  settleConcurrency: num('SETTLE_CONCURRENCY', 1),
  // Relayed settles are claimed before prove-only jobs; after this many settles in a row one prove-only job gets a turn (0: never, settles always first).
  proveTurnEvery: num('PROVE_TURN_EVERY', 4),
  // ...and once this many seconds have passed since the last prove-only turn while settles (batched ones too) keep coming (0: off).
  proveTurnSecs: num('PROVE_TURN_SECS', 120),
  // While a swap waits, a prove-only job's turn comes this often instead (0: never while one waits).
  proveHoldSecs: num('PROVE_HOLD_SECS', 300),
  // An op the board's input builder cannot read fails at once instead of after the binary has spent minutes starting up on it (PROVER_FAIL_FAST_BAD_OP=0: the old way).
  proverFailFastBadOp: opt('PROVER_FAIL_FAST_BAD_OP', '1') !== '0',
  // the longest an idle relay waits on the API's wake before looking again (0: the plain SETTLE_POLL_SECS pause)
  settleWakeSecs: num('SETTLE_WAKE_SECS', 15),

  // RUN_MODE=cron ⇒ drain pending work once and exit (Render Cron Job — billed per-run, cheap).
  //   Anything else ⇒ always-on loop (Render Background Worker). Cron mode caps how many
  //   cycles it drains and how long it runs so a run stays bounded within the cron window.
  runMode: (process.env.RUN_MODE || 'worker').toLowerCase(),
  cronMaxCycles: num('CRON_MAX_CYCLES', 25),
  cronBudgetSecs: num('CRON_BUDGET_SECS', 240),

  // Per-job wall-clock ceiling for a settle prove+submit. A witness that blows past
  // this is acked failed so it can't wedge the FIFO. Network proves are slower than
  // GPU, so default generously.
  settleJobTimeoutSecs: num('SETTLE_JOB_TIMEOUT_SECS', 900),

  // ── Prebuilt Rust prover binaries (shipped in the Render image; see README) ──
  // bitcoin_prove: eth-reflection prover-host, patched to .network(). Reads
  // REFLECT_FIXTURE, writes $PROVER_OUT/bitcoin_pv.hex + bitcoin_proof_bytes.hex.
  bitcoinProveBin: opt('BITCOIN_PROVE_BIN', '/app/prover/bin/bitcoin_prove'),
  // exec: confidential settle harness, bin `exec`, patched to .network(). MODE=groth16,
  // OP_FILE=<op json>, writes public_values.hex + proof_bytes.hex in its cwd.
  execBin: opt('EXEC_BIN', '/app/prover/bin/exec'),
  // Per-op-type harness main.rs is baked into the exec bin's build; the relay selects
  // the op via OP_TYPE/OP_FILE env the multi-harness `exec` dispatches on.
  harnessDir: opt('HARNESS_DIR', '/app/prover/harnesses'),
  proverOut: opt('PROVER_OUT', '/tmp/prover-out'),
  fixtureDir: opt('FIXTURE_DIR', '/tmp/prover-fixtures'),

  // ── Mode-B eth-state sidecar (eth-state-sidecar.js / proveEthState) ──
  // Poll interval for the CHEAP check (GET /reflection/eth-state + two view calls) — this is not the
  // proving cadence, just how often the sidecar looks for "no pending candidate live" (see that file's
  // header for why that, not crossOutCount, is the real trigger). Cheap enough to poll often.
  ethStatePollSecs: num('ETH_STATE_POLL_SECS', 60),
  // ETH_STATE_PREFLIGHT=0 skips the local execute before each network prove. On a host whose local executor cannot
  // run this guest the preflight only ever fails and is skipped anyway, after spending half a minute; the resume
  // check before it already catches the digest-chain mismatch it exists for.
  ethStatePreflight: opt('ETH_STATE_PREFLIGHT', '1') !== '0',
  // Hard ceiling on a single eth_prove run. Without one, a network prove that never returns blocks the only
  // producer of Mode-B fuel — and once the pool's crossOutCount has passed 0 that is the ONLY way any
  // Bitcoin-side attest can land, so a single hung child process silently halts the whole Bitcoin->Ethereum
  // lane with every service still reporting healthy. Generous (a real network prove is minutes), but finite.
  ethProveTimeoutSecs: num('ETH_PROVE_TIMEOUT_SECS', 45 * 60),
  // The Ethereum-state proof on Tacit's prover board (lib/eth-board.js), before the network. When a worker that proves the
  // eth-state program has polled the board in the last half minute, eth_prove builds the input (SP1_PROVER=stdin), the worker
  // proves it compressed and eth_prove finishes with that proof (SP1_PROVER=finish), which it refuses unless the proof's
  // public values are the candidate's, the guest key is the one the Bitcoin guest pins and it verifies. No such worker, a
  // refused proof or none back within ETH_STATE_BOARD_WAIT_SECS: the network proves it, as before. ETH_STATE_BOARD=0: the
  // network only.
  ethStateBoard: opt('ETH_STATE_BOARD', '1') !== '0',
  ethStateBoardWaitSecs: num('ETH_STATE_BOARD_WAIT_SECS', 300),
  // Building the input is eth_prove's whole RPC phase (light-client updates, logs, storage proofs) without the proof.
  ethStateStdinTimeoutSecs: num('ETH_STATE_STDIN_TIMEOUT_SECS', 15 * 60),
  // The Bitcoin-state proof on the prover board (lib/btc-board.js), before the network. When a worker that proves the btc-state
  // program has polled the board in the last two minutes, bitcoin_prove builds the input (SP1_PROVER=stdin) and the board offers
  // it as public work; a groth16 proof that carries the batch's digests and passes the SP1 verifier under BITCOIN_RELAY_VKEY is
  // used as the network's would be. None back within BTC_STATE_BOARD_WAIT_SECS (a batch is billions of cycles): the network
  // proves it, as before. Off until BTC_STATE_BOARD=1, once a worker with the btc-state program is running.
  btcStateBoard: opt('BTC_STATE_BOARD', '0') === '1',
  btcStateBoardWaitSecs: num('BTC_STATE_BOARD_WAIT_SECS', 60 * 60),
  // The wait grows with the batch: BTC_STATE_BOARD_SECS_PER_MB seconds a megabyte of input, never under BTC_STATE_BOARD_WAIT_SECS and never over
  // BTC_STATE_BOARD_MAX_WAIT_SECS (the board's own lease for a batch is two hours). A batch's proving time follows its input, and a flat hour cut off
  // a large one a good machine was still proving. 0 seconds a megabyte is the flat wait.
  btcStateBoardSecsPerMB: num('BTC_STATE_BOARD_SECS_PER_MB', 300),
  btcStateBoardMaxWaitSecs: num('BTC_STATE_BOARD_MAX_WAIT_SECS', 2 * 60 * 60),
  // A batch no worker has claimed after this long goes to the network (a claimed one keeps the whole wait above). Community machines that prove btc-state claim
  // within seconds when one is polling and prove a batch in 3 to 5 minutes; the one that sat unclaimed for 81 minutes (2026-11-29) cost the lane that long.
  // 0 = no cutoff (the whole wait, claimed or not).
  btcStateBoardUnclaimedSecs: num('BTC_STATE_BOARD_UNCLAIMED_SECS', 10 * 60),
  // The board's limit on a btc-state input (worker/src/prover-board.js maxStdinBytesByProgram). A batch over it is asked for again
  // with fewer blocks (lib/block-cap.js), unless someone waits on the attest; 0 sends it to the network as before.
  btcStateBoardMaxBytes: num('BTC_STATE_BOARD_MAX_BYTES', 16 * 1024 * 1024),
  // What the board's worker may spend on one batch, as bitcoin_prove's network request declares it (REFLECT_CYCLE_LIMIT/REFLECT_GAS_LIMIT).
  reflectCycleLimit: num('REFLECT_CYCLE_LIMIT', 100_000_000_000),
  reflectGasLimit: num('REFLECT_GAS_LIMIT', 100_000_000_000),
  // Building the input sets up the Ethereum guest's key on the CPU (Mode-B) and serializes the batch; it proves nothing.
  btcStateStdinTimeoutSecs: num('BTC_STATE_STDIN_TIMEOUT_SECS', 10 * 60),
  btcStateStdinRssKB: num('BTC_STATE_STDIN_RSS_KB', 1_700_000),
  // The finish run sets up the guest's key and verifies a compressed proof on the CPU; it proves nothing.
  ethFinishTimeoutSecs: num('ETH_FINISH_TIMEOUT_SECS', 10 * 60),
  ethFinishRssKB: num('ETH_FINISH_RSS_KB', 1_700_000),
  // MUST mirror ETH_STATE_PENDING_STALE_SECS_DEFAULT in worker/src/index.js. This value decides whether the
  // sidecar thinks it is worth publishing; that one decides whether the server 409s the publish. When they
  // disagree, the sidecar spends a network proof on a candidate the server then refuses — and the two sides
  // are deployed independently (Render vs the worker), so a retune on one side silently desyncs the other.
  // That has already happened once in the live direction: the server-side ceiling stayed at 4h after the
  // Render-side config was retuned, and a crossOut's Bitcoin-side broadcast sat blocked for 3+ hours.
  // Change both together, in the same commit, and keep this default equal to that constant.
  ethStatePendingStaleSecs: num('ETH_STATE_PENDING_STALE_SECS', 90 * 60),
  // The longest the eth-state stage waits for finality to cover the pool's latest cross-outs and consumes before it proves anyway.
  ethStateFinalityCoverSecs: num('ETH_STATE_FINALITY_COVER_SECS', 30 * 60),
  // DRY_RUN=1: run every check + log the decision, never invoke eth_prove or POST — the safe first-run
  // mode to validate the trigger logic and API wiring against production before spending any real PROVE.
  ethStateDryRun: opt('DRY_RUN', '0') === '1',
  ethProveBin: opt('ETH_PROVE_BIN', '/app/prover/bin/eth_prove'),
  // eth_prove's own env (contracts/sp1/eth-reflection/prover-host/src/bin/eth_prove.rs) — required, no
  // guessed defaults: a wrong GENESIS_SLOT/DEPLOY_BLOCK/ETH_CALL_OUTBOX fails closed (guest panic or a
  // ChainMismatch-style revert) rather than silently mis-proving, but "fails closed" still means a human
  // must supply the correct per-deployment values.
  sourceConsensusRpc: opt('SOURCE_CONSENSUS_RPC', ''),
  sourceChainId: opt('SOURCE_CHAIN_ID', '1'),
  sourceExecutionRpc: opt('SOURCE_EXECUTION_RPC', ''),
  sourceProofRpc: opt('SOURCE_PROOF_RPC', ''), // falls back to sourceExecutionRpc inside eth_prove if unset
  // eth_prove takes one execution RPC; before each run the first of SOURCE_EXECUTION_RPC and these that serves the
  // run's getLogs window and getProof is the one it gets (lib/rpc-pick.js), so one provider throttling doesn't fail it.
  sourceExecutionRpcsFallback: opt('SOURCE_EXECUTION_RPCS_FALLBACK', 'https://rpc.mevblocker.io,https://mainnet.rpc.buidlguidl.com,https://ethereum-rpc.publicnode.com,https://eth.drpc.org')
    .split(',').map((u) => u.trim()).filter(Boolean),
  ethCallOutbox: opt('ETH_CALL_OUTBOX', ''),
  ethProveDeployBlock: opt('DEPLOY_BLOCK', ''), // first-run-only lower bound; ignored once state_path() exists
  ethProveGenesisSlot: opt('GENESIS_SLOT', ''),
  ethProveScanChunk: opt('SCAN_CHUNK', '300'),
  ethProveScanDelayMs: opt('SCAN_DELAY_MS', '600'),
  ethProveCycleLimit: opt('ETHPROVE_CYCLE_LIMIT', '3000000000'),
  ethProveGasLimit: opt('ETHPROVE_GAS_LIMIT', '3000000000'),
  // Persistent (disk-backed on Render) directories — see render.yaml's mounted disk for this service.
  // Losing this file is not a soundness risk (eth_prove.rs just re-derives it from a full eth_getLogs
  // rescan from DEPLOY_BLOCK on the next run — see its `from_block` fallback), only an availability/cost
  // one: a cold rescan grows with total historical cross-out/consume volume, so treat disk loss as an
  // incident to fix, not an accepted steady-state.
  ethProveOutDir: opt('ETH_PROVE_OUT_DIR', '/var/lib/tacit-eth-prove/out'),
  ethProveDebugDir: opt('ETH_PROVE_DEBUG_DIR', '/var/lib/tacit-eth-prove/debug'),

  // ── Succinct network prover ── (consumed by the spawned binaries)
  // SP1_PROVER=network + NETWORK_PRIVATE_KEY + NETWORK_RPC_URL are read by the SP1 SDK
  // inside the binaries. We surface them here only to validate they are present before
  // spawning, and to fail loudly rather than fall back to a (nonexistent) local GPU.
  sp1Prover: opt('SP1_PROVER', 'network'),
  networkPrivateKey: opt('NETWORK_PRIVATE_KEY', ''),
  // Mainnet/auction endpoint (binaries build in Mainnet mode; Reserved endpoint → auction calls Unimplemented).
  networkRpcUrl: opt('NETWORK_RPC_URL', 'https://rpc.mainnet.succinct.xyz'),

  // ── Fee economics ──
  minFloorUsd: num('MIN_FLOOR_USD', 0.5), // absolute floor so tiny trades cover their gas
  opsMargin: num('OPS_MARGIN', 0.12), // ~12% over cost
  bpsCap: num('BPS_CAP', 30), // displayed bps ceiling for mid/large trades
  // Ops/day the maintenance overhead is amortised across. Set it to what the relay actually serves; too
  // high quietly under-prices every op and the relay bleeds, too low prices us out of competitiveness.
  // Measured twice independently 2026-09-23 against real mainnet activity since gen5 launched (deploy
  // block 25998736): 19.61/day from the pool's leaf count (114 leaves / 5.81 days) and 19.35/day from
  // distinct settle transactions on the relay key (112 / 5.79 days) — agreeing within 1.3%. The previous
  // default of 50 overstated real volume by ~2.6x, understating this term's true per-op cost by the same
  // factor wherever RELAY_GATE_INCLUDE_MAINTENANCE is on. Re-measure before trusting this far into the
  // future — it moves with real adoption, not with intent.
  expectedOpsPerDay: num('EXPECTED_OPS_PER_DAY', 20),
  // Refuse ops that carry no priced fee. Default OFF: nothing populates op.feeUsd yet, so switching this
  // on before the producer is wired would refuse every job. Turn it on once fees actually arrive.
  requirePricedFee: opt('RELAY_REQUIRE_PRICED_FEE', '0') === '1',
  // What the relay's fee gate holds a priced fee to. Default: the op's MARGINAL cost (gas + PROVE) — an op that
  // loses money on its own is refused, one that merely under-contributes to fixed overhead is not. Counting
  // maintenance per op is stricter than the published floor and rejected the dapp's standard fee from about
  // 0.06 gwei up, AFTER the job had queued. Set RELAY_GATE_INCLUDE_MAINTENANCE=1 to hold ops to the full cost.
  gateIncludesMaintenance: opt('RELAY_GATE_INCLUDE_MAINTENANCE', '0') === '1',
  // How much of that cost the relay will carry itself, in basis points of it. A fee is bound into the proof when the
  // page quotes it and the gate runs later, at the live gas and PROVE prices, so a fee that was right when quoted can
  // sit a little under by the time the job is taken. Within this share the job is relayed anyway; past it the job is
  // refused and the page asks again at a higher fee. 0 holds every fee to the full cost.
  gateSubsidyBps: Math.min(9000, Math.max(0, num('RELAY_GATE_SUBSIDY_BPS', 4000))),

  // ── Replenish / monitor thresholds ──
  ethGasBufferWei: BigInt(opt('ETH_GAS_BUFFER_WEI', '30000000000000000')), // 0.03 ETH
  // Prover credit the replenish loop keeps on the network. Under the floor, ETH above the gas buffer (not only above
  // ETH_SWEEP_ABOVE_WEI) turns into PROVE, at most PROVE_TOPUP_MAX_WEI of it a pass, so proving never stops for want of
  // credit while the wallet can still pay gas.
  proveCreditFloorWei: BigInt(opt('PROVE_CREDIT_FLOOR_WEI', '60000000000000000000')), // 60 PROVE: the reflection holds ~16-30 for each of its proofs
  proveTopUpMaxWei: BigInt(opt('PROVE_TOPUP_MAX_WEI', '20000000000000000')), // 0.02 ETH
  // The credit's urgent line: a reflection proof needs ~17-30 PROVE free before the network takes it, so under this the bridge's attests
  // stop. Below it the settle wallet's ETH above its floor buys PROVE first, up to PROVE_URGENT_TO_WEI (0 = the floor above), past the
  // levelling and past the ordinary minimum swap, and a pass is due again after PROVE_EAGER_EVERY_MIN rather than the full interval. The
  // settle loop reads the credit every PROVE_EAGER_PROBE_SECS (0 = never: only the scheduled pass reads it).
  proveUrgentBelowWei: BigInt(opt('PROVE_URGENT_BELOW_WEI', '45000000000000000000')), // 45 PROVE: above the free-prove pause (40) and the reserve (~30)
  proveUrgentToWei: BigInt(opt('PROVE_URGENT_TO_WEI', '0')),
  proveEagerEveryMin: num('PROVE_EAGER_EVERY_MIN', 10),
  relayHardMinAttests: num('RELAY_HARD_MIN_ATTESTS', 6),   // the relay wallet's own minimum, in attests of gas (at twice the base fee), filled before an urgent PROVE purchase
  proveEagerProbeSecs: num('PROVE_EAGER_PROBE_SECS', 180),
  // The monitor's prover-credit alerts, in whole PROVE (lib/prove-credit.js): a warning to top up, and a critical about
  // two proofs from zero.
  proveCreditWarn: num('PROVE_CREDIT_WARN', 20),
  proveCreditCritical: num('PROVE_CREDIT_CRITICAL', 5),
  // Blocks the API's Bitcoin block scan may trail the chain tip before the monitor warns, and pages (lib/scan-lag.js).
  btcScanLagWarnBlocks: num('BTC_SCAN_LAG_WARN_BLOCKS', 6),
  btcScanLagCriticalBlocks: num('BTC_SCAN_LAG_CRITICAL_BLOCKS', 36),
  // What each wallet's next transaction can cost, as the services that send them reckon it before sending. A settle:
  // SETTLE_FUNDS_GAS at 3x the base fee plus the settle tip floor (the settle relay leaves jobs queued below it). An
  // attest: REFLECTION_ATTEST_GAS_BUDGET at 2x the base fee plus the tip (the reflection waits below it). The header
  // relay keeps both back from its batches; the monitor pages when a settle cannot be paid.
  settleFundsGas: BigInt(opt('SETTLE_FUNDS_GAS', '720000')),
  settleTipFloorWei: BigInt(opt('SETTLE_TIP_FLOOR_WEI', '100000000')), // 0.1 gwei: lower tips often waited out a round
  attestGasBudget: BigInt(opt('REFLECTION_ATTEST_GAS_BUDGET', '700000')),
  // Days a wallet with the settle role lasts at EXPECTED_OPS_PER_DAY and the live gas price: a warning below this. It
  // says when to top up, not that anything has stopped (the monitor pages only on a settle it cannot pay).
  // Under this many days of a wallet's burn the monitor warns: the treasury pass keeps TREASURY_TARGET_DAYS, so a wallet this short means
  // the pass could not keep up.
  runwayDaysWarn: num('RUNWAY_DAYS_WARN', 1.5),
  runwayDaysCritical: num('RUNWAY_DAYS_CRITICAL', 0.5), // under this many days of its burn, a wallet pages (a critical), where under runwayDaysWarn it only warns
  // Settle-queue health (see lib/queue-health.js). A relayed job is normally picked up in seconds, so a pending job
  // this old means the settle service is down or stuck and a user is waiting.
  queuePendingWarnSec: num('QUEUE_PENDING_WARN_SEC', 300),
  queuePendingCriticalSec: num('QUEUE_PENDING_CRITICAL_SEC', 900),
  reflectionLagAlertBlocks: num('REFLECTION_LAG_ALERT_BLOCKS', 200), // above the ~144-block relay lead that is normal
  // The reflection snapshot is the protocol's one cumulative resource (see handleReflectionState). The
  // assembler has been measured peaking +58-216MB above the snapshot against a 1280MB heap, so the
  // snapshot itself wants to stay well under a fifth of that ceiling; crossing this is the signal to
  // schedule frontier compaction, not an emergency.
  snapshotBytesWarn: num('SNAPSHOT_BYTES_WARN', 64 * 1024 * 1024),
  // No successful attest for this long while Bitcoin has un-attested blocks in range is a stalled reflection lane.
  reflectionStallHours: num('REFLECTION_STALL_HOURS', 3),
  burnBundleWarnBlocks: num('BURN_BUNDLE_WARN_BLOCKS', 12), // a burn recorded without a proof bundle this many blocks (about 2 h) ago
  // A pending eth-state candidate bridges an ETH-side crossOut to its Bitcoin-side fold. The sidecar discards
  // and republishes its own candidate once it passes ETH_STATE_PENDING_STALE_SECS, so these thresholds exist
  // only for the case where that hasn't happened on its own timeline.
  //
  // They are DERIVED from that window rather than pinned, because pinning them is how you get an alert that
  // fires before the thing it is alerting about has had its chance: hard-coded 105/150min sat BELOW a 4h
  // default stale window, so the critical claimed the candidate was "past the self-heal window" 90 minutes
  // before self-heal was due, and told the operator to clear it — which destroys the exact candidate the next
  // Bitcoin attest chains from. Deriving keeps the alert true at whatever the window is actually set to.
  ethStatePendingWarnSec: num('ETH_STATE_PENDING_WARN_SEC', 0)
    || Math.round(num('ETH_STATE_PENDING_STALE_SECS', 4 * 60 * 60) * 1.1),
  ethStatePendingCriticalSec: num('ETH_STATE_PENDING_CRITICAL_SEC', 0)
    || Math.round(num('ETH_STATE_PENDING_STALE_SECS', 4 * 60 * 60) * 1.5),
  // How long the pool's recorded crossOutCount may run ahead of reflection's foldedCrossoutCount before the
  // gap is worth a human look. A gap is NORMAL and open-ended by design — it just means someone has settled an
  // ETH->BTC crossOut and not yet broadcast its Bitcoin-side mint, which is entirely at their discretion. What
  // is not normal is a gap that never closes, because one failure mode makes it permanent (see the check).
  crossOutFoldGapWarnHours: num('CROSSOUT_FOLD_GAP_WARN_HOURS', 48),
  // Cross-outs already known to be unfoldable, excluded from the gap the check above measures.
  //
  // A cross-out whose Bitcoin block was scanned before an eth-state bundle covering it existed can never
  // fold — the fold is one-shot and the guest never rescans a block. That leaves a permanent, irreducible
  // gap, and without a baseline the watchdog would page about it every run forever, which trains everyone to
  // ignore the one alert that matters. Raising this is an explicit operator acknowledgement that a specific
  // cross-out is written off; it must never be raised to silence a gap that has not been diagnosed.
  crossOutFoldGapBaseline: num('CROSSOUT_FOLD_GAP_BASELINE', 0),
  alertWebhookUrl: opt('ALERT_WEBHOOK_URL', ''), // optional Slack/Discord/webhook

  // Price oracles for the USD fee math. Kept as overridable env so the crons don't
  // hard-depend on a third-party price API; the dapp passes live prices at quote time.
  provePriceUsd: num('PROVE_PRICE_USD', 0.19),
  ethPriceUsd: num('ETH_PRICE_USD', 1840), // static FALLBACK only — chain.ethUsdPrice() reads the live feed

  // ── Points program (src/points-indexer.js) ──
  // Read-only over existing Wrap events; no contract change. Counts ETH wraps only, forward from
  // pointsStartBlock — no backfill, so a wrap before that block never appears.
  pointsStartBlock: opt('POINTS_START_BLOCK', ''), // required: chain head at first deploy of this service
  pointsPollSecs: num('POINTS_POLL_SECS', 60),
  pointsReadCacheMs: num('POINTS_READ_CACHE_MS', 10_000), // how long a read route's answer is shared; 0 turns it off
  pointsScanChunk: num('POINTS_SCAN_CHUNK', 2000), // getLogs block span per call
  // scanZRouterCycle's Signal 1 fetches a FULL block body (every transaction, not just hashes) per block in
  // range — much heavier than a getLogs call, so it gets its own, much smaller chunk. Signal 1 only runs on
  // mainnet now (L2s switched to the cheaper getLogs-only Signal 2 the same day this was added), so this is
  // effectively a mainnet-only knob, and mainnet blocks are heavy: measured ~390ms/block fetching real
  // recent blocks with full transaction bodies (100-300+ tx each), so the original default of 300 took ~2
  // minutes for ONE cycle -- slower than blocks accumulate, so the scan could never catch up and blocked
  // everything main()'s loop runs after it (a real incident: zRouter and the ETH-wrap scanner froze for over
  // an hour). 40 blocks (~15s at that rate) comfortably outpaces mainnet's own ~5 blocks/min production.
  zrouterBlockScanChunk: num('ZROUTER_BLOCK_SCAN_CHUNK', 40),
  zrouterLogScanChunk: num('ZROUTER_LOG_SCAN_CHUNK', 0),   // blocks a log-only chain's zRouter scan reads in a cycle; 0 = POINTS_SCAN_CHUNK
  // First block each chain's zRouter scan reads on its very first run (0 = start at the chain head, as before). A service that starts after its program's first day sets it to a block
  // at or before that day's start, so the swaps in between are read and not lost: the cursor is stored the first time only, a later start of the same database ignores it.
  zrouterStartBlocks: { 1: num('ZROUTER_START_BLOCK_1', 0), 8453: num('ZROUTER_START_BLOCK_8453', 0), 4663: num('ZROUTER_START_BLOCK_4663', 0) },
  zrouterLogMaxChunks: num('ZROUTER_LOG_MAX_CHUNKS', 20),   // chunks a log-only chain's zRouter scan reads in one cycle while its cursor moves
  zrouterLogBudgetSecs: num('ZROUTER_LOG_BUDGET_SECS', 90),  // and the most time it takes over them
  // Wait this many blocks behind head before scanning, so a reorg can't hand out points for a wrap that
  // then disappears. 12 covers ordinary reorgs; the wrap is still irreversible well before finality.
  pointsConfirmations: num('POINTS_CONFIRMATIONS', 12),
  pointsDbPath: opt('POINTS_DB_PATH', '/var/lib/tacit-points/points.db'),
  pointsHttpPort: num('PORT', 8080), // Render's web services assign this; falls back to 8080 for local runs
  // points = amountEth * pointsBasePerEth * (1 + pointsBonusScale / (1 + priorEthDepositCount / pointsBonusHalfLife))
  // priorEthDepositCount is this service's own running count of ETH wraps scanned before the current one —
  // a smaller count (earlier in the program) means a bigger bonus, which is the "grow the anonymity set while
  // it's still small" incentive. Tune via env; not a protocol parameter, so it carries no on-chain meaning.
  pointsBasePerEth: num('POINTS_BASE_PER_ETH', 1000),
  pointsBonusScale: num('POINTS_BONUS_SCALE', 4),
  pointsBonusHalfLife: num('POINTS_BONUS_HALF_LIFE', 200),

  // ── Privacy Pools cross-protocol boost (src/points-indexer.js) ──
  // A wrap's points get multiplied by ppBoostMultiplier when the depositor address has EVER shown up as the
  // recipient of a Privacy Pools (privacypools.com) ETH withdrawal — full history, no recency cutoff. The
  // Entrypoint's own WithdrawalRelayed event names the real recipient directly (the pool-level Withdrawn
  // event's _processooor is just the Entrypoint contract when relayed, never the person), so this is a
  // cheap, indexed-topic scan, not funding-graph tracing. Deliberately direct-recipient only — boosting a
  // wallet merely FUNDED BY a recipient would let anyone forward 1 wei from a Privacy Pools payout to any
  // address and claim the multiplier on unrelated ETH wrapped there.
  ppEntrypointDeployBlock: num('PP_ENTRYPOINT_DEPLOY_BLOCK', 22153713),
  ppBoostMultiplier: num('PP_BOOST_MULTIPLIER', 1.2),
  // A slight, deliberate nudge toward the V1 pool's wrap (ETH -> tETH) over the standalone EVM pool: tETH is
  // the asset actually usable across the rest of the DeFi stack (AMM, cUSD CDP collateral, farms), so
  // steering volume there compounds into more of that downstream activity, unlike an EVM pool deposit, which
  // is deliberately not (yet) composable with anything else. Applies to every wrap, on top of whatever else
  // it already qualifies for (Privacy Pools, TAC/Z-share) — kept modest so it nudges rather than dominates.
  tethWrapBoostMultiplier: num('TETH_WRAP_BOOST_MULTIPLIER', 1.25),

  // ── cBTC/cUSD mint activity (src/points-indexer.js's scanCollateralEngineCycle) ──
  // Two more ways to earn points, alongside the ETH wrap above: posting wstETH collateral toward a cBTC
  // mint, and opening a cUSD loan against it. Same "not a protocol parameter" status as pointsBasePerEth —
  // tune freely, no on-chain meaning.
  //
  // cBTC: points per whole wstETH posted as escrow (EscrowPosted's own amount, 18 decimals) — same rate as
  // wrapping ETH, since wstETH tracks ETH's value roughly 1:1 and both are "committing value to the system".
  pointsBasePerCbtc: num('POINTS_BASE_PER_CBTC', 1000),
  // cUSD: points per whole dollar of cUSD minted (CdpMinted's debtValue, tacitDecimals=8 scaled — divide by
  // 1e8 for the real dollar amount), BEFORE the bonus below.
  pointsBasePerCusd: num('POINTS_BASE_PER_CUSD', 1),
  // z's explicit ask: favor cUSD minters over cBTC posters. Applied on top of pointsBasePerCusd, not
  // pointsBasePerCbtc — a dollar of cUSD minted ends up worth several times a dollar-equivalent of wstETH
  // posted, by design.
  cusdMintBonusMultiplier: num('CUSD_MINT_BONUS_MULTIPLIER', 2),
  collateralEngineDeployBlock: num('COLLATERAL_ENGINE_DEPLOY_BLOCK', 25998747),

  // ── zRouter ETH-swap activity (src/points-indexer.js's scanZRouterCycle) ──
  // A fourth way to earn points: swapping ETH through zSwap/zRouter. Forward-only by design — no backfill,
  // starts counting from whichever block this service first sees it live. Same base rate as an ETH wrap
  // (kept as its own knob so it can be tuned independently later) and the same early-adopter decay curve.
  pointsBasePerZswapEth: num('POINTS_BASE_PER_ZSWAP_ETH', 1000),
  // zRouter is the same address on all three chains it's deployed to (confirmed with zfi) — only the RPC and
  // canonical WETH differ. Public defaults so this works with no extra setup; override with a tacit-owned
  // endpoint if these ever rate-limit.
  baseRpcUrl: opt('BASE_RPC_URL', 'https://mainnet.base.org'),
  baseWethAddr: opt('BASE_WETH_ADDR', '0x4200000000000000000000000000000000000006'),
  robinhoodRpcUrl: opt('ROBINHOOD_RPC_URL', 'https://rpc.mainnet.chain.robinhood.com'),
  robinhoodWethAddr: opt('ROBINHOOD_WETH_ADDR', '0x0Bd7D308F8E1639FaB988DF18A8011f41EAcaD73'),

  // ── EVM pool deposit activity (src/lib/evm-pool-points.js) ──
  // Public ETH deposited into the native-ETH EVM pool, per chain. Off on a chain until its start block is set,
  // and a no-op there while the pool has no code. The pool and router share one address on every chain.
  evmPoolAddr: opt('EVM_POOL_ADDR', '0x000000c2A20657CE25f2Ba99737933D031AFBEE9'),
  evmPoolRouterAddr: opt('EVM_POOL_ROUTER_ADDR', '0x0000006C96Afa6f1cD4DF8FE19bc0d8B6A6Cd7B5'),
  evmPoolPointsStartBlocks: {
    1: opt('EVM_POOL_POINTS_START_BLOCK_1', ''),
    8453: opt('EVM_POOL_POINTS_START_BLOCK_8453', ''),
    4663: opt('EVM_POOL_POINTS_START_BLOCK_4663', ''),
  },
  pointsBasePerEvmPoolEth: num('POINTS_BASE_PER_EVM_POOL_ETH', 1000),
  // Explorer API per chain, used to find who funded a deposit box. Robinhood's refuses requests without a
  // browser-like user agent (see evm-pool-points.js's explorerGet).
  evmPoolExplorerApis: {
    1: opt('EVM_POOL_EXPLORER_API_1', 'https://eth.blockscout.com/api/v2'),
    8453: opt('EVM_POOL_EXPLORER_API_8453', 'https://base.blockscout.com/api/v2'),
    4663: opt('EVM_POOL_EXPLORER_API_4663', 'https://robinhoodchain.blockscout.com/api/v2'),
  },
  // Senders never credited for any activity, EVM pool deposits and box fundings included: the shared relay EOA that
  // settles relayed operations (a relayed cUSD mint's tx.from), plus any keeper.
  evmPoolPointsExclude: opt('EVM_POOL_POINTS_EXCLUDE', '0x68575B073DE49a94e3E3ACf6F3A0d6E3b66267C7')
    .split(',').map((a) => a.trim().toLowerCase()).filter(Boolean),
  evmPoolScanMaxChunks: num('EVM_POOL_SCAN_MAX_CHUNKS', 20),
  evmPoolResolvePerCycle: num('EVM_POOL_RESOLVE_PER_CYCLE', 10),

  // ── PM prediction-market activity (src/points-indexer.js's scanPmCycle) ──
  // A fifth way to earn points: creating or betting in an ETH-denominated PM market (asset == address(0) at
  // creation — a market using any other collateral earns nothing here). Scored at Bet/Created time with no
  // wait for market resolution, so a bet-then-Exit round trip can currently farm points cheaply — accepted
  // deliberately for launch-phase activity; points are an epoch allocation, not a fixed mint, so this can be
  // tuned or clawed back in a later epoch without needing to touch anything already claimed.
  pointsBasePerPmBet: num('POINTS_BASE_PER_PM_BET', 1000),
  // Market creation itself is free (no bet required), so this is a flat reward rather than volume-based —
  // otherwise creating markets would be a zero-cost way to mint points before any real activity exists.
  pointsPerPmCreate: num('POINTS_PER_PM_CREATE', 50),
  // The creator reward triggers on the market's first bet from a non-creator address (see scanPmCycle) — but
  // a dust bet from the creator's own second wallet would satisfy that at near-zero cost. Requiring a real
  // minimum stake raises farming back to two wallets' gas PLUS this much genuinely-at-risk ETH, rather than
  // two wallets' gas alone.
  pmMinQualifyingBetWei: BigInt(opt('PM_MIN_QUALIFYING_BET_WEI', '1000000000000000')), // 0.001 ETH
  pmDeployBlock: num('PM_DEPLOY_BLOCK', 26033835),

  // ── .wei name registration activity (src/points-indexer.js's scanWeinameCycle) ──
  // A sixth way to earn points: registering a .wei name through zRouter or, for several years at once, WeiTerms. Mainnet only. Unlike
  // wrap/sweep, this ETH is spent for good — NameNFT keeps it, there's no round trip — so it's scored
  // immediately with no gaming mitigation needed. A free .id.wei name costs 0 and so earns 0 automatically.
  pointsBasePerWeiname: num('POINTS_BASE_PER_WEINAME', 1000),
  weinameDeployBlock: num('WEINAME_DEPLOY_BLOCK', 24360416),
  // On by default; WEINAME_ENABLED=0 turns the scan off.
  weinameEnabled: opt('WEINAME_ENABLED', '1') === '1',

  // ── Bitcoin shielded pool shields (src/points-indexer.js's scanBtcPoolCycle) ──
  // A seventh way to earn: moving TAC into the Bitcoin-native shielded pool (SPEC §3.10, tacit.finance/tac).
  // Every other category is an EVM event credited to the sender's own address; this one cannot be, because
  // the pool is Bitcoin-only and its participants are secp256k1 keys and bp1… addresses. Two consequences
  // shape the design:
  //
  //   Scored on the SHIELD, not on holdings. Who owns which leaf is exactly what the pool hides, so
  //   "how much has this person kept in the pool, and for how long" is not derivable from public data at
  //   all — only the owner can identify their own notes. Rewarding it would mean asking users to hand over
  //   their viewing key, i.e. paying them to surrender the privacy they came for. A shield is already
  //   public and already attributable to the key whose notes it spends, so scoring it leaks nothing new.
  //
  //   Amount comes from a disclosed opening. Leaf and boundary values are Pedersen commitments, so the
  //   size of a shield is not readable from the chain. The claimant supplies (amount, blinding) and the
  //   service checks it against the on-chain boundary commitment — knowing that opening is itself the
  //   evidence of having made the shield. Without it there is no honest way to weight by size, and an
  //   unweighted count would just pay for dust.
  //
  // Opt-in and self-directed: nothing is scored until a claim arrives, and the claim names the EVM address
  // to credit, which need not be the shielding key's own EVM twin. A user who wants the points without
  // publishing a link between their Bitcoin identity and their main address can point them elsewhere.
  btcPoolPointsApi: opt('BTC_POOL_POINTS_API', 'https://tacit-btc-pool-mainnet.onrender.com'),
  // Dormant until set, matching evmPoolPointsStartBlocks: a height, so shields before the campaign opened
  // are out of scope and enabling it later cannot silently backdate the program.
  btcPoolPointsStartHeight: opt('BTC_POOL_POINTS_START_HEIGHT', ''),
  // Points per whole TAC shielded. TAC's pool-side amounts are 8-decimal fixed point.
  pointsBasePerBtcPoolTac: num('POINTS_BASE_PER_BTC_POOL_TAC', 1),
  btcPoolPointsAsset: opt('BTC_POOL_POINTS_ASSET', 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b'),

  // ── TAC-holder boost (src/lib/tac-holder-boost.js) ──
  // Every activity's points are multiplied by the depositor's TAC tier: "whole TAC:multiplier" pairs, judged
  // on the lowest public TAC balance held over the trailing tacBoostWindowBlocks (7200 ≈ 24h). Empty tiers
  // switch the boost off. tacBoostStartBlock is required with tiers: activities before it are never boosted,
  // so scoring already done stays exactly as it was if the ledger is ever rebuilt.
  tacBoostTiers: opt('TAC_BOOST_TIERS', ''),
  tacBoostWindowBlocks: num('TAC_BOOST_WINDOW_BLOCKS', 7200),
  tacBoostStartBlock: num('TAC_BOOST_START_BLOCK', 0),
  tacTokenDeployBlock: num('TAC_TOKEN_DEPLOY_BLOCK', 25998751),

  // ── Z-share holder boost (src/lib/tac-holder-boost.js, opened a second time under the 'zshare' namespace) ──
  // Same mechanic as the TAC-holder boost above, applied to zfi's own Z Shares token instead — the two stack
  // multiplicatively. Empty tiers switch it off.
  zShareBoostTiers: opt('ZSHARE_BOOST_TIERS', ''),
  zShareBoostWindowBlocks: num('ZSHARE_BOOST_WINDOW_BLOCKS', 7200),
  zShareBoostStartBlock: num('ZSHARE_BOOST_START_BLOCK', 0),
  zShareTokenDeployBlock: num('ZSHARE_TOKEN_DEPLOY_BLOCK', 23827015),

  // ── Points reward settlement (src/points-indexer.js's settleCycle -> PointsDistributor) ──
  // Separate from the points/bonus knobs above: this converts POINTS into a pro-rata slice of a fixed TAC
  // budget, once per UTC day-epoch, and publishes the result as a new cumulative merkle root. Empty
  // pointsProgramStartSec means "not configured yet" — settleCycle no-ops entirely rather than guessing a
  // start date, so deploying points-indexer.js ahead of the reward program going live is safe.
  pointsProgramStartSec: num('POINTS_PROGRAM_START_SEC', 0),
  pointsProgramDays: num('POINTS_PROGRAM_DAYS', 90),
  // 100,000 whole TAC, in wei, as a BigInt-safe string (avoid a float literal anywhere near 1e23).
  pointsProgramTotalWei: BigInt(opt('POINTS_PROGRAM_TOTAL_WEI', '100000000000000000000000')),
  // Ceiling on TAC per point, as "<from UTC day>:<TAC per point>" entries (see lib/points-rate-cap.js). Empty
  // means no ceiling. Only days at or after an entry's day are affected, so settled days are never re-priced.
  pointsRateCapSchedule: opt('POINTS_RATE_CAP_SCHEDULE', ''),
  // What a day's points count for beyond what each activity scored (lib/points-engagement.js), each from a UTC day
  // forward: a weight per kind of activity, a multiplier for activity across kinds and days in the week, and the
  // day from which a cBTC bond counts only while its escrow is still posted when its day settles. Empty means none.
  pointsCategoryWeights: opt('POINTS_CATEGORY_WEIGHTS', ''),
  pointsEngagement: opt('POINTS_ENGAGEMENT', ''),
  // The ETH of one activity an address can count in a UTC day, from a day forward (lib/points-engagement.js): "20741:evmpooldeposit=5".
  pointsAddressDayCaps: opt('POINTS_ADDRESS_DAY_CAPS', ''),
  // The largest share of a day an activity's points can take together, from a day forward (lib/points-engagement.js): "20741:evmpooldeposit=0.5".
  pointsCategoryShareCaps: opt('POINTS_CATEGORY_SHARE_CAPS', ''),
  // The activities whose ETH an address counts only net of what the EVM pool paid it that day, from a day forward (lib/points-engagement.js): "20782:evmpooldeposit".
  pointsNetOfPayouts: opt('POINTS_NET_OF_PAYOUTS', ''),
  pointsExcludeAddresses: opt('POINTS_EXCLUDE_ADDRESSES', ''),
  pointsSwapFeeWeight: opt('POINTS_SWAP_FEE_WEIGHT', ''),
  // Reserved budgets (src/lib/points-budgets.js): from a day forward, named groups of activities are each set aside a share of the day's
  // pot and paid at a TAC-per-point ceiling of their own, and whatever a group does not use goes back to the rest:
  // "20747:retention=holding+cbtchold@0.25/0.02,use=zswapeth+cusdmint@0.15/0.01;20790:off". Empty means one pro-rata split of the day.
  pointsBudgets: opt('POINTS_BUDGETS', ''),
  pointsBondHoldFromDay: num('POINTS_BOND_HOLD_FROM_DAY', 0),
  // Points per wstETH for each further UTC day a cBTC bond on a real Bitcoin lock stays posted (lib/points-bond-hold.js),
  // from the given day. 0 means none.
  pointsCbtcHoldRate: num('POINTS_CBTC_HOLD_RATE', 0),
  pointsCbtcHoldFromDay: num('POINTS_CBTC_HOLD_FROM_DAY', 0),
  // A reward for ETH that stays in the EVM pools (lib/holding-service.js): each ended day a snapshot is drawn on each chain, and a
  // zero-knowledge proof that a note of a given size is held in it earns points to the address the claim names. Off unless
  // HOLDING_ENABLED=1; a rate of 0 pays nothing. The key is the circuit's verification key (a file), pinned by its SHA-256.
  holdingEnabled: opt('HOLDING_ENABLED', '0') === '1',
  holdingRate: num('POINTS_HOLDING_RATE', 0),               // points per ETH of the claimed size, for each day held
  holdingBucketsEth: opt('HOLDING_BUCKETS_ETH', ''),        // e.g. "0.01,0.03,0.1,0.3,1,3"; empty means those
  holdingVkeyFile: opt('HOLDING_VKEY_FILE', ''),
  holdingVkeySha256: opt('HOLDING_VKEY_SHA256', ''),
  holdingChains: opt('HOLDING_CHAINS', '1,8453,4663').split(',').map((s) => Number(s.trim())).filter(Boolean),
  // Optional reading node per chain (HOLDING_RPC_1, HOLDING_RPC_8453, HOLDING_RPC_4663), for the first read of a pool's history.
  holdingRpcUrls: Object.fromEntries([1, 8453, 4663].map((id) => [id, opt(`HOLDING_RPC_${id}`, '')]).filter(([, u]) => u)),
  // Blocks per log read for a chain's first read of its pool's history (HOLDING_SPAN_8453=50000), for a reading node that serves wide ranges.
  holdingSpans: Object.fromEntries([1, 8453, 4663].map((id) => [id, Number(opt(`HOLDING_SPAN_${id}`, '0'))]).filter(([, n]) => Number.isInteger(n) && n >= 50 && n <= 1_000_000)),
  // A UTC day settles once, so it waits until it is over, this margin has passed and every scanner has read past
  // its end (lib/points-settle-gate.js). A scanner that stays behind no longer holds rewards back after the
  // maximum wait.
  pointsSettleGraceSecs: num('POINTS_SETTLE_GRACE_SECS', 1800),
  // The points service's one loop (scanners, settlement, campaigns' payouts) is restarted when a single stage runs this long (lib/loop-watchdog.js); 0 turns it off.
  pointsStallSecs: num('POINTS_STALL_SECS', 1800),
  // A stage of that loop still running after this long is left to finish and the loop goes on without it (lib/stage-runner.js); 0 waits for every stage as before.
  pointsStageBudgetSecs: num('POINTS_STAGE_BUDGET_SECS', 480),
  // One-off add-only ledger credits as a JSON array of { id, address, wei } (lib/points-adjustments.js). Each id is
  // applied once; empty means none.
  pointsLedgerAdjustments: opt('POINTS_LEDGER_ADJUSTMENTS', ''),
  // Transactions whose scored rows were credited in error and are taken back, as 0x transaction hashes separated by commas
  // or spaces (the store's voidDeposits). Rows of a day that has settled are left as they are; empty means none.
  pointsVoidTxs: opt('POINTS_VOID_TXS', ''),
  // Task rewards (lib/points-tasks.js): TAC for doing a listed job's step, credited as ledger adjustments outside the daily pot.
  // Off unless the budget (the most that can ever be credited, in wei; raise it with each top-up of the distributor) and the end
  // time (UTC seconds; no later than the distributor's root deadline) are both set. A step pays its gas at a slow-mode price in
  // TAC at the deepest venue, times (1 + tip), and a job pays at least its floor and at most its cap (wei). Credits wait while
  // the distributor's funding would cover fewer than the reserve days of the regular pot.
  pointsTasksBudgetWei: BigInt(opt('POINTS_TASKS_BUDGET_WEI', '0')),
  pointsTasksEndSec: num('POINTS_TASKS_END_SEC', 0),
  pointsTasksTipBps: BigInt(opt('POINTS_TASKS_TIP_BPS', '10000')),
  pointsTasksFloorWei: BigInt(opt('POINTS_TASKS_FLOOR_WEI', '150000000000000000000')),
  pointsTasksCapWei: BigInt(opt('POINTS_TASKS_CAP_WEI', '2500000000000000000000')),
  pointsTasksReserveDays: num('POINTS_TASKS_RESERVE_DAYS', 2),
  // The key that approves a reviewed task step at run time (POST /tasks/approve, `Authorization: Bearer <key>`): at least 32 characters, or the
  // route does not exist. It approves a transaction for a step and nothing more: the account credited is the one that sent it, the sum is the
  // step's, and the tasks budget and the funding reserve still hold.
  pointsTasksAdminSecret: opt('POINTS_TASKS_ADMIN_SECRET', ''),
  // The nodes the tasks service reads a job's steps from on other chains than Ethereum (a comma list is tried in order), and how long a
  // block there must have aged before a step in it is final: a chain with quick blocks is not final in twelve of them.
  pointsTasksRpc: {
    8453: opt('POINTS_TASKS_RPC_8453', opt('BASE_RPC_URL', 'https://mainnet.base.org')),
    4663: opt('POINTS_TASKS_RPC_4663', opt('ROBINHOOD_RPC_URL', 'https://rpc.mainnet.chain.robinhood.com')),
  },
  pointsTasksMinAgeSecs: num('POINTS_TASKS_MIN_AGE_SECS', 120),
  // The liquidity campaign (lib/points-lp.js): TAC for opening the named Precision pools and for holding liquidity in them, credited
  // as ledger adjustments from a pocket of its own, outside the daily pot. Off unless the schedule, the pools, the pocket (the most it
  // may ever credit, in wei; raise it with each top-up of the distributor) and the end time (UTC seconds, a few days after the last day
  // paid and no later than the distributor's root deadline) are all set. POINTS_LP_SCHEDULE is
  // "<day>:daily=<TAC>,create=<TAC>,cap=<TAC per $ a day>;<day>:off"; POINTS_LP_POOLS is "<pool>[=<weight>],…". POINTS_LP_FROM_BLOCK is where
  // the scan of the pools' share transfers starts and it must be BEFORE any of them was opened: a pool whose transfers do not add up to its
  // supply is not counted. Credits wait while the pocket would be overdrawn or the distributor's funding would cover fewer than the reserve
  // days of the regular pot (or all that are left of it).
  pointsLpSchedule: opt('POINTS_LP_SCHEDULE', ''),
  pointsLpPools: opt('POINTS_LP_POOLS', ''),
  // The virtual farms beside the campaign: a JSON list (see lib/points-lp.js parseLpFarms), each with its own pools, schedule, pocket and end.
  pointsLpFarms: opt('POINTS_LP_FARMS', ''),
  // Kept as text and checked by lib/points-lp.js (parseLpSettings): a typo falls back to the safe default, or switches the campaign off, and
  // never crashes the service or turns a guard off.
  pointsLpPocket: opt('POINTS_LP_POCKET_WEI', ''),
  pointsLpEndSec: opt('POINTS_LP_END_SEC', ''),
  pointsLpFromBlock: opt('POINTS_LP_FROM_BLOCK', ''),
  pointsLpReserveDays: opt('POINTS_LP_RESERVE_DAYS', ''),
  pointsLpMinUsd: opt('POINTS_LP_MIN_USD', ''),
  pointsLpMinSamples: opt('POINTS_LP_MIN_SAMPLES', ''),
  pointsLpExclude: opt('POINTS_LP_EXCLUDE', ''),
  // A farm that holds a listed pool's shares for the people who staked them, `<pool>=<farm>,…`: stakers are paid as if the shares were in their wallets.
  pointsLpStakedIn: opt('POINTS_LP_STAKED_IN', ''),
  // The Tide Pools that hold a listed pool's shares for the people who put them in, a JSON list (see lib/points-tide.js parseLpTides): they are paid the same way.
  pointsLpTide: opt('POINTS_LP_TIDE', ''),
  pointsLpUsdc: opt('POINTS_LP_USDC', '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'),
  pointsLpEthUsdFeed: opt('POINTS_LP_ETH_USD_FEED', '0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419'),
  // The token pools' campaign (lib/points-tokpool.js): TAC for depositing into the private USDC, USDT and TAC pools, credited as ledger
  // adjustments from a pocket of its own, outside the daily pot. Off unless the schedule, the pools, the pocket and the end time are set.
  // POINTS_TOKPOOL_SCHEDULE is "<day>:daily=<TAC>,cap=<TAC per $ deposited>;<day>:off" (the day's amount is split evenly between the pools);
  // POINTS_TOKPOOL_POOLS is "<pool>/<router>=usd|tac,…". POINTS_TOKPOOL_ADDRESS_USD is the most an address's deposits count for in one pool
  // in a day, POINTS_TOKPOOL_MIN_USD the least a deposit must be worth to count. TAC is priced from POINTS_TOKPOOL_TAC_ORACLE's spot()
  // (ETH per TAC) and the ETH price feed, the median of the day's hourly readings. Kept as text and checked where it is read.
  pointsTokpoolSchedule: opt('POINTS_TOKPOOL_SCHEDULE', ''),
  pointsTokpoolPools: opt('POINTS_TOKPOOL_POOLS', ''),
  pointsTokpoolPocket: opt('POINTS_TOKPOOL_POCKET_WEI', ''),
  pointsTokpoolEndSec: opt('POINTS_TOKPOOL_END_SEC', ''),
  pointsTokpoolFromBlock: opt('POINTS_TOKPOOL_FROM_BLOCK', ''),
  pointsTokpoolAddressUsd: opt('POINTS_TOKPOOL_ADDRESS_USD', ''),
  pointsTokpoolMinUsd: opt('POINTS_TOKPOOL_MIN_USD', ''),
  pointsTokpoolExclude: opt('POINTS_TOKPOOL_EXCLUDE', '0x7c9f8aE4e48Cbb2727F95b6477a1cf92bCFc43D0'),
  pointsTokpoolTacOracle: opt('POINTS_TOKPOOL_TAC_ORACLE', '0x000000cE58D7d49319252DaFB0ABdB3F02101271'),
  // Proof mining (lib/points-mine-service.js): TAC for the wraps a miner proves in tacit-api's proof pool (worker/src/proof-pool.js),
  // credited as ledger adjustments from a pocket of its own, outside the daily pot. Off unless the feed, the schedule, the pocket and the
  // end time are set. POINTS_MINE_FEED is the API's day tally (https://api.tacit.finance/prover/pool/credits), or several separated by
  // commas whose points are summed (add https://api.tacit.finance/prover/board/credits for the board's community proofs); POINTS_MINE_SCHEDULE is
  // "<day>:daily=<TAC>,cap=<TAC per point>;<day>:off", the day's amount shared by the points the API credited (POINTS_MINE_PER_PROOF a
  // proof, for at most POINTS_MINE_DAILY_CAP proofs an address a day, both set on tacit-api). Kept as text and checked where it is read.
  pointsMineFeed: opt('POINTS_MINE_FEED', ''),
  pointsMineSchedule: opt('POINTS_MINE_SCHEDULE', ''),
  pointsMinePocket: opt('POINTS_MINE_POCKET_WEI', ''),
  pointsMineEndSec: opt('POINTS_MINE_END_SEC', ''),
  // The Tacit Praxis ceremony's points: the same shape as proof mining with its own pocket and credit ids (pc:), off unless all four
  // are set. POINTS_CEREMONY_FEED is the ceremony proxy's GET /api/credits (one credit per address, CEREMONY_POINTS points each);
  // with "<day>:daily=<TAC>,cap=<TAC per point>" a cap of 0.05 at 100 points pays 5 TAC a contribution while the day's amount is enough.
  pointsCeremonyFeed: opt('POINTS_CEREMONY_FEED', ''),
  pointsCeremonySchedule: opt('POINTS_CEREMONY_SCHEDULE', ''),
  pointsCeremonyPocket: opt('POINTS_CEREMONY_POCKET_WEI', ''),
  pointsCeremonyEndSec: opt('POINTS_CEREMONY_END_SEC', ''),
  // NFT shop rewards: a feed pocket of the same shape (credit ids ps:), off unless all four are set. The feed is tacit-api's GET /shop/points/credits.
  pointsShopFeed: opt('POINTS_SHOP_FEED', ''),
  pointsShopSchedule: opt('POINTS_SHOP_SCHEDULE', ''),
  pointsShopPocket: opt('POINTS_SHOP_POCKET_WEI', ''),
  pointsShopEndSec: opt('POINTS_SHOP_END_SEC', ''),
  // tETH held on Bitcoin (lib/points-btchold-service.js): the same shape as proof mining with its own pocket and credit ids (tb:), off unless the schedule, the
  // pocket and the end time are set. POINTS_TETHBTC_SCHEDULE is "<day>:daily=<TAC>,cap=<TAC per point>;<day>:off", a point being 0.001 tETH held for a day.
  // POINTS_TETHBTC_API is tacit-api: the reflection's live set and the Bitcoin reads that check registered notes.
  pointsTethbtcSchedule: opt('POINTS_TETHBTC_SCHEDULE', ''),
  pointsTethbtcPocket: opt('POINTS_TETHBTC_POCKET_WEI', ''),
  pointsTethbtcEndSec: opt('POINTS_TETHBTC_END_SEC', ''),
  pointsTethbtcApi: opt('POINTS_TETHBTC_API', 'https://api.tacit.finance'),
  // Back pay, once, for tETH already held there before the campaign: "<day>:daily=<TAC budget>,cap=<TAC per point>". Holders join by the end of that UTC day and still
  // hold through it; each whole day a note was held before the campaign's first earning day is a point per 0.001 tETH. Paid after the day, from a budget of its own.
  pointsTethbtcBack: opt('POINTS_TETHBTC_BACK', ''),
  // tETH put in the Bitcoin tETH pool (lib/points-btcpool.js): the same shape again with its own schedule, pocket and credit ids (tbl:), ending when the held-tETH
  // campaign does (POINTS_TETHBTC_END_SEC) and reading through POINTS_TETHBTC_API. A point is 0.001 tETH a deposit's share can take out, held for a day.
  pointsTethbtcLpSchedule: opt('POINTS_TETHBTC_LP_SCHEDULE', ''),
  pointsTethbtcLpPocket: opt('POINTS_TETHBTC_LP_POCKET_WEI', ''),
  pointsTethbtcLpPool: opt('POINTS_TETHBTC_LP_POOL', 'aa3eab26215844c32ba27ed51413c48f881b4c605a233a5ccd169517bf33eb79'),
  // The Starfish bucket (lib/points-sfbucket.js): TAC for Starfish depositors from a pocket of its own, outside the daily pot, paid each UTC day in proportion to the points
  // the Starfish ledger unlocks that day (POINTS_STARFISH=1 and its exclusion list must be on). Off unless the schedule, the pocket and the end time are all set, with no
  // default size. POINTS_SFBUCKET_SCHEDULE is "<day>:daily=<TAC>,cap=<TAC per point>;<day>:off", the day's amount shared by points and no point paid more than the cap.
  pointsSfBucketSchedule: opt('POINTS_SFBUCKET_SCHEDULE', ''),
  pointsSfBucketPocket: opt('POINTS_SFBUCKET_POCKET_WEI', ''),
  pointsSfBucketEndSec: opt('POINTS_SFBUCKET_END_SEC', ''),
  // Where the balance monitor reads the points service's /rewards funding report.
  pointsApiBase: opt('POINTS_API_BASE', 'https://tacit-points.onrender.com'),
  pointsSettleMaxWaitSecs: num('POINTS_SETTLE_MAX_WAIT_SECS', 21600),
  // A newly settled day is published at once; a later change to the same history (task credits, late credits, adjustments)
  // waits until this long after the last publish, so a run of them is one root (lib/points-publish-gate.js).
  pointsRootMinIntervalSecs: num('POINTS_ROOT_MIN_INTERVAL_SECS', 1800),
  // Hot wallet that calls updateRoot daily. Deliberately its own key, not RELAY_KEY/SETTLE_KEY — see
  // PointsDistributor.sol's header: a leak only exposes whatever is currently funded into the distributor,
  // and keeping it separate from the higher-value relay/settle keys keeps that bound meaningful.
  pointsRootSetterKey: opt('POINTS_ROOT_SETTER_KEY', ''),
  // Roots (comma apart) the service treats as its own when it reads the distributor's, for one it did not send itself.
  pointsRootAccept: opt('POINTS_ROOT_ACCEPT', ''),
};

// Measured settle gas per op-type. Used by the fee math.
export const OP_GAS = {
  wrap: 593_000n,
  swap: 569_000n,
  route: 569_000n,
  lp: 749_000n,
  unwrap: 323_000n,
  bridgeburn: 400_000n, // a cross-out to Bitcoin: 11 mainnet settles used 365,248 to 390,461 (the table had no entry, so it was priced at DEFAULT_OP_GAS, 600,000, half as much again)
  transfer: 600_000n, // from a live 1-in/2-out settle estimate (600,356); 2 output leaves + membership
  swapblind: 900_000n, // heavier than swap: in-guest amm_swap_batch Groth16 verify + 2 cross-curve sigmas + opening-PoK. Consulted only for the (dormant) relayed path; tips=0 self-settle pays its own gas. Refine from a live estimate at arming.
  // Bitcoin header attestation — the maintenance lane, measured from live receipts. NOT a user op: nobody pays a fee for it, but the bridge and
  // the fast lane stop working in both directions without it, so it is a standing cost the margin on user
  // ops has to carry. See MAINTENANCE_RUNS_PER_DAY.
  maintenance: 264_000n,
};

// How often the maintenance lane runs, for the overhead term in the fee model. Measured on mainnet at
// ≈ 4.6 header-relay transactions per hour. Reflection attestation rides the same
// wallet and cadence. Deliberately an env knob — the cadence follows HEADER_RELAY_LEAD and batch size,
// so a deployment that paces differently should say so rather than inherit this number silently.
export const MAINTENANCE_RUNS_PER_DAY = Number(process.env.MAINTENANCE_RUNS_PER_DAY || 111);
export const DEFAULT_OP_GAS = 600_000n;

// PROVE per op, measured from a live Succinct fulfillment for a confidential transfer (0.3892 PROVE, the
// heaviest confidential op at ~8.4M cycles). Lighter ops cost less and are conservatively over-covered.
export const OP_PROVE = 0.39;

export { req, opt, num };

// Control plane (the tacit-api worker): serves /reflection/job, /confidential/job and the ack routes.
lazyReq(CFG, 'workerBase', 'WORKER_BASE');
// Bearer token = worker CONFIDENTIAL_BOX_TOKEN / DEBUG_TOKEN. The /reflection/* and /confidential/* prover
// routes are token-gated (ack advances the un-rewindable Bitcoin cursor).
lazyReq(CFG, 'boxToken', 'BOX_TOKEN');
