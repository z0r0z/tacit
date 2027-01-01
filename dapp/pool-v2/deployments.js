// Pool v2's deployments, by chain id. contracts/poolv2/script/DeployPoolV2.s.sol deploys; an entry is added here once a deploy is on chain
// and read back (tools/pool-v2/deployment-entry.mjs checks a broadcast record against the chain and prints the facts). Who reads it:
//   - the card (card.js poolV2Config): the entry for POOL_V2_CHAIN when the page passes no config of its own;
//   - the relayer's sender (fulfiller/pool-v2-relay.mjs): POOL_V2_RELAY_CONTRACTS is `contracts` of the chain it sends on;
//   - the keeper's chain reads (worker-relay, EVM_POOL_POOLV2_ADDRS_<chainId>): `contracts.pool`, so a scan may read in wide steps.
//
// An entry:
//   chainId, deployBlock          the pool's first block (the scan starts there)
//   saltTag, deployer             the CREATE3 salt tag and deployer the addresses come from
//   taxisGate                     the txBTC gate (the seat gate, TaxisSeatGate), whose class token is the pool's txBTC and whose vault
//                                 the adapter (TaxisV2Adapter) redeems through. The token's asset id in the pool is `txbtcAsset` below:
//                                 5 only where the pool was deployed with the gate, else the id the pool's `register` gave the token
//                                 when script/AttachTxbtc.s.sol attached it (the planned order). The Sepolia preview below is a suite
//                                 over a TaxisPool (txBTC generation zero): its `praxis` is that TaxisPool, and its adapter is a
//                                 TaxisAdapter
//   contracts                     { pool, hasher, verifier, escrow, swapRouter, boxes, adapter, v2Router } (null where none)
//   verifier                      'dev' (TransactVerifierDEV: its toxic waste is known, so its proofs prove nothing; test networks only) or
//                                 'ceremony' (the phase-2 key, section 10 of the design)
//   layout                        the proof bytes the pool's verifier takes (dualmode.js): 'dual' (DualMode: fast and slow; the default) or
//                                 'bls' (a pool whose verifier is the BLS verifier itself, as the Sepolia preview's TransactVerifierDEV)
//   rpc, keeper                   where the page reads the chain: the keeper's sealed /rpc when there is one for the chain, else that node
//   api                           the relay API (/pool-v2/relay/*, on the private route)
//   relayers                      the relayer addresses a quote may name (the card refuses a quote that names another, so a relay API that
//                                 was changed cannot have the person pay someone else); a new relayer key is added here before it is used
//   wasm, wasmSha256, zkey, zkeySha256   the circuit and its proving key; the card checks the bytes against the sha256 before proving
//   logStep                       blocks per log read when the keeper carries pool v2's wider scan (evm-pool-keeper-rpc.js), else omitted
//   txbtcAsset                    the pool's asset id of txBTC (decimal), required where the entry names a txBTC adapter
//   txbtcStopAt                   unix seconds after which the wallet brings no txBTC into the pool and redeems none, set ahead of a
//                                 Bitcoin fork the gate program cannot read (a lock redeemed after one could not be opened); else omitted
//   memoRho                       'unbound' for the first Sepolia preview alone: its notes' rho was made from the memo with no pool in it
//                                 (memo.js). Omitted everywhere else, and never set for a new pool: a note's rho names its chain and pool
export const POOL_V2_DEPLOYMENTS = Object.freeze({
  // Ethereum mainnet (alpha): the ceremony verifier behind DualMode. Read back from the chain by tools/pool-v2/deployment-entry.mjs.
  // txBTC is not attached yet (no adapter, no asset id).
  1: Object.freeze({
    chainId: 1, deployBlock: 26745274, verifier: 'ceremony', layout: 'dual', saltTag: 'v1', deployer: '0x68575B073DE49a94e3E3ACf6F3A0d6E3b66267C7', taxisGate: null,
    contracts: Object.freeze({
      pool: '0x0000000000001A8F284750553C1c010E80aa98f8', hasher: '0x34290Cf5101B013033dc6F3CA77B2241dF618C56', verifier: '0xE87b7838848Eb3bFd470e89cCA7cc761f7C33F53',
      escrow: '0x0000000000021c969E574cDA4fa00f87fc397774', swapRouter: '0x0000000000021d938503f04F03736214D9065abD', boxes: '0x00000000000240d3F7d301C84010aeEDe2b9eaB5',
      adapter: null, v2Router: '0x000000000002409b44B5C28F738c6A7A81732D0D',
    }),
    rpc: 'https://ethereum-rpc.publicnode.com', keeper: 'https://tacit-evm-pool-keepers.onrender.com/1/evm-pool/keeper', api: 'https://api.tacit.finance',
    relayers: Object.freeze(['0xa1b410038BEF70dBFCabf27Da221d030A301A34B']),
    // pinned on Filebase (read back through the gateway and checked against these sha256s)
    wasm: 'https://ipfs.filebase.io/ipfs/QmZDS9ErcTbjM8DF59mXm7fFVtLtduKEqQN1GiGf5XhiST', wasmSha256: '8d473e20a0df75d4afc32db3a6ec0def283f11ab3d7aaeb98587bed38ed6c01e',
    zkey: 'https://ipfs.filebase.io/ipfs/QmTQVRRaNL6NhHe41jdKuZ7n9CXAMEy9A6BHnN4ok8Xmw5', zkeySha256: '4a126477b0c8d3d49dd6959738146ea05de0488c8bed21820117cf8815bde9e7',
  }),
  // Sepolia preview (DEV verifier, salt tag dev1; the ceremony deploy keeps tag v1). Read back from the broadcast record by
  // tools/pool-v2/deployment-entry.mjs: caps 1000000000 ETH units and 50000000 txBTC units (txBTC = 0x595a87f1d67b0399dc5e11d8e1e6f16e53a620db).
  11155111: Object.freeze({
    chainId: 11155111, deployBlock: 12322903, verifier: 'dev', layout: 'bls', memoRho: 'unbound', saltTag: 'dev1', deployer: '0x6967e9196cFEdA6502d0910b66c528922411304F', praxis: '0xcdcc309831cEFBF3C0Cb91D18012f35432d503F2',
    contracts: Object.freeze({
      pool: '0x623BE6126A8AaCDF0A2910dF149dA45350219C08', hasher: '0x3416A6a747a7Fb4C33bf27b05D10820D22A3fa44', verifier: '0xd82C2Dc18827a6D10d59CAD83beC88fa6b7807cd', escrow: '0x46F90568a267B5588026C1A0Add31D36af1BdcB3',
      swapRouter: '0x5A3085D3e74a198447bABaa507A8196511d75126', boxes: '0x63429882Ca2ba28F7BdA9D8535Da4117a7829e42', adapter: '0x90968aeBd4cda4EA2e2dCE7f1a78489129ED70eB', v2Router: null,
    }),
    rpc: 'https://ethereum-sepolia-rpc.publicnode.com', keeper: null, api: 'https://api.tacit.finance',
    relayers: Object.freeze(['0xD086fAf73a018E567a139264d2eaDa2207BE5E85']),
    // pinned on Filebase (read back through the gateway and checked against these sha256s)
    wasm: 'https://ipfs.filebase.io/ipfs/QmRQCCBRgHDrHg4r1PvEuZEALCcbRF1Pvjq7w4R9uKVxxn', wasmSha256: '3f8a88f6e79a45b8742e2eaa447f3ad26e0aa541b29fd3db95645fb567c1fb21',
    zkey: 'https://ipfs.filebase.io/ipfs/QmePRaRzs1VygvDThbowZmYHx4MBBckYC2TM9n7f9fMCZU', zkeySha256: '9375fb3a349b47ef02874e7bd8272b8422c02d1a072a541245737cf3b30c14ba',
  }),
});

// The chain the card shows when nothing else is configured.
export const POOL_V2_CHAIN = 1;

/**
 * What an entry that is not a dev preview lacks before the card may use it: the sha256 of the circuit and of the proving key (without
 * them snarkjs reads whatever the URL serves), and the relayer list (without it a quote may name any address as the relayer). A mainnet
 * entry needs a keeper too (without one every chain read goes to a public node in the open), and an entry with a txBTC adapter needs
 * txBTC's asset id. A dev entry (test key, nothing of value) may leave them out.
 */
export function pinProblems(d) {
  if (!d || d.verifier === 'dev') return [];
  const bad = [];
  const sha = (x) => /^[0-9a-f]{64}$/i.test(String(x ?? ''));
  if (!sha(d.wasmSha256)) bad.push('wasmSha256');
  if (!sha(d.zkeySha256)) bad.push('zkeySha256');
  if (!Array.isArray(d.relayers) || !d.relayers.length) bad.push('relayers');
  if (d.memoRho != null && d.memoRho !== 'bound') bad.push('memoRho'); // the first preview's rule: no pool of value reads notes by it
  if (Number(d.chainId) === 1 && !d.keeper) bad.push('keeper');
  if (d.contracts?.adapter && !/^[1-9]\d*$/.test(String(d.txbtcAsset ?? ''))) bad.push('txbtcAsset');
  return bad;
}

/**
 * The rule for the rho of a memo's note in the pool at `pool` on `chainId` (memo.js): the pinned entry's when that entry is this pool, and
 * for every other pool the rule that names it. It is a fact of the pool whose notes are read, so a config handed to the card (one for a
 * test network, or a host's own) neither chooses it nor has to repeat it.
 */
export function memoRhoOf({ chainId, pool } = {}, deployments = POOL_V2_DEPLOYMENTS) {
  let d = null;
  try { d = deployments[String(BigInt(chainId))]; } catch { }
  const same = !!d?.contracts?.pool && String(d.contracts.pool).toLowerCase() === String(pool ?? '').toLowerCase();
  return same && d.memoRho === 'unbound' ? 'unbound' : 'bound';
}

/** The card's config for `chainId`, or null when pool v2 is not deployed there or its entry is not fully pinned (see `pinProblems`). */
export function deploymentConfig(chainId = POOL_V2_CHAIN, deployments = POOL_V2_DEPLOYMENTS) {
  const d = deployments[String(chainId)];
  if (!d?.contracts?.pool) return null;
  if (pinProblems(d).length) return null;
  return {
    chainId: String(d.chainId), pool: d.contracts.pool, deployBlock: String(d.deployBlock), rpc: d.rpc, keeper: d.keeper ?? null, api: d.api,
    verifier: d.verifier ?? null, layout: d.layout ?? 'dual', memoRho: d.memoRho ?? 'bound', relayers: d.relayers ? [...d.relayers] : null,
    txbtcAsset: d.txbtcAsset ?? null, txbtcStopAt: d.txbtcStopAt ?? null, wasm: d.wasm, wasmSha256: d.wasmSha256, zkey: d.zkey, zkeySha256: d.zkeySha256, ...(d.logStep ? { logStep: String(d.logStep) } : {}),
  };
}
