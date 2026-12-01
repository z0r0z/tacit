// Spawn the prebuilt Rust prover binaries in NETWORK mode (Succinct), read back
// the hex artifacts. The binaries were built with the SP1 SDK's .network() path, so
// they need no local GPU — only SP1_PROVER=network + a funded NETWORK_PRIVATE_KEY.
//
// To prove locally instead, point BITCOIN_PROVE_BIN / EXEC_BIN at locally built GPU
// binaries and unset SP1_PROVER.

import { makeSerial } from './serial.js';
import { spawn, execFile } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import { STALE_PROOF_SELECTORS } from './open-board.js';
import { readSettleCheck } from './settle-check.js';
import { readFile, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { keccak256, encodeFunctionData, parseAbi } from 'viem';
import { CFG } from './config.js';
import { POOL, POOL_ABI, publicClient, settleWallet } from './chain.js';
import { reflectionEthProofPatient } from './worker-client.js';
import { privateProvePlan, retryPublic, privateRefused, rememberRefusal, privateOff, unexecutable, privateOnly, privateOnlyRefusal } from './private-prove.js';
import { CREDIT_SHORT } from './prove-pause.js';
import { makeStdinProver, batchInput } from './stdin-prover.js';
import { makeBoardProver } from './board-prover.js';
import { makeBoardBreaker, typeOf } from './board-breaker.js';
import { makeEthBoard, boardProves, finishVerdict } from './eth-board.js';
import { makeBtcBoard } from './btc-board.js';
import { depositsOf, depositIdOf } from './spent-precheck.js';
import { consumesJobDeposits, judgeNodeposit, wrapExpectation } from './board-check.js';
import { boardPost, boardStatus, boardCancel, boardSummary, boardRace } from './worker-client.js';
import { stdinFor, SELF_PROVE_TYPES, LIMITS } from './spn/sp1-stdin.js';
import { assertMemosMatchProof } from './memo-root.js';
import { makeReflectPriceCap } from './reflect-price-cap.js';
import { proverEnvFrom } from './prover-env.js';
import { isUnexecutable } from './block-cap.js';
import { pickRpc, hostOf } from './rpc-pick.js';
import { exitReason } from './exit-reason.js';

function proverEnv(extra = {}) {
  // Env the spawned SP1 binary reads to route to the Succinct network prover: the service's own, without its keys and tokens (lib/prover-env.js).
  return proverEnvFrom(process.env, { sp1Prover: CFG.sp1Prover /* 'network' */, networkRpcUrl: CFG.networkRpcUrl, proverOut: CFG.proverOut, networkPrivateKey: CFG.networkPrivateKey }, extra);
}

// Run a binary with a hard timeout; resolve with {code} or reject on timeout/spawn error. `memLimitKB`
// wraps the spawn in `sh -c 'ulimit -v ...; exec "$0"'` (sh, not bash — the runtime image is node:20-bookworm
// -slim, which may not carry bash; ulimit is a POSIX sh builtin too) so a runaway child hits its OWN
// allocator failure (a normal, catchable non-zero exit) well before the container's shared cgroup memory
// ceiling — otherwise the OOM killer can take out the whole container (parent Node process included), which
// no try/catch around this call can ever observe.
//
// `rssLimitKB` watches the child's resident memory instead of capping its address space: a network-proving binary
// reserves far more virtual memory than it touches, so a `ulimit -v` low enough to matter would fail it at start.
// Past the limit the child is killed and the call rejects, a failure the caller can act on, before the container's
// memory ceiling takes the service down with it. The peak is logged either way, so the limits can follow real use.
function run(bin, { env, cwd, timeoutMs, tag, memLimitKB, rssLimitKB }) {
  return new Promise((resolve, reject) => {
    const child = memLimitKB
      ? spawn('sh', ['-c', 'ulimit -v "$1"; exec "$0"', bin, String(memLimitKB)], { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] })
      : spawn(bin, [], { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '', peak = 0, reading = false;
    const timer = timeoutMs
      ? setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`${tag} timed out after ${timeoutMs}ms`)); }, timeoutMs)
      : null;
    const watch = rssLimitKB ? setInterval(async () => {
      if (reading) return;
      reading = true;
      const kb = await rssKB(child.pid);
      reading = false;
      if (kb == null) return;
      if (kb > peak) peak = kb;
      if (kb > rssLimitKB) {
        clearInterval(watch);
        child.kill('SIGKILL');
        if (timer) clearTimeout(timer);
        reject(new Error(`${tag} used ${Math.round(kb / 1024)}MB, over its ${Math.round(rssLimitKB / 1024)}MB memory cap, and was stopped`));
      }
    }, 250) : null;
    const done = () => {
      if (timer) clearTimeout(timer);
      if (watch) clearInterval(watch);
      if (peak) console.log(`[${tag}] peak memory ${Math.round(peak / 1024)}MB`);
    };
    child.stdout.on('data', (d) => { out += d; process.stdout.write(`[${tag}] ${d}`); });
    child.stderr.on('data', (d) => { err += d; process.stderr.write(`[${tag}] ${d}`); });
    child.on('error', (e) => { done(); reject(e); });
    child.on('close', (code) => { done(); resolve({ code, out, err }); });
  });
}

// A process's resident memory in KB: /proc where there is one (the Linux image), else `ps`; null if unreadable.
async function rssKB(pid) {
  if (!pid) return null;
  try {
    const m = /VmRSS:\s+(\d+)\s+kB/.exec(await readFile(`/proc/${pid}/status`, 'utf8'));
    if (m) return Number(m[1]);
  } catch { /* no procfs: fall through to ps */ }
  return new Promise((resolve) => {
    execFile('ps', ['-o', 'rss=', '-p', String(pid)], (e, stdout) => {
      const kb = Number(String(stdout || '').trim());
      resolve(e || !Number.isFinite(kb) || kb <= 0 ? null : kb);
    });
  });
}

async function readHex(p) {
  const raw = (await readFile(p, 'utf8')).trim();
  return raw.startsWith('0x') ? raw : `0x${raw}`;
}

// Fetch the raw compressed eth-proof bytes bitcoin_prove's Mode-B branch needs and write them to
// $PROVER_OUT/eth_compressed.bin (the path bitcoin_prove.rs derives from PROVER_OUT). contentHash is derived from the job's own ethPv so a pending candidate getting
// replaced mid-flight is detected as a miss (the worker refuses to serve the wrong one) rather than
// silently recursing a different eth-side witness set than the fixture actually committed to.
async function writeEthProofFor(ethPv) {
  const contentHash = keccak256(ethPv.startsWith('0x') ? ethPv : `0x${ethPv}`);
  const res = await reflectionEthProofPatient(contentHash);
  if (!res || !res.ethCompressedProofB64) {
    throw new Error(`no eth-state proof blob for contentHash=${contentHash} — the eth-state candidate this `
      + `Mode-B job was built from is gone (republish /reflection/eth-state, or wait for a fresh job)`);
  }
  await writeFile(path.join(CFG.proverOut, 'eth_compressed.bin'), Buffer.from(res.ethCompressedProofB64, 'base64'));
}

// ── Reflection: bitcoin_prove (eth-reflection prover-host) ──
// Writes the assembled reflection input to REFLECT_FIXTURE, spawns the binary. A forward (modeB=0) fixture
// proves without eth recursion (the always-on incremental attest); a Mode-B (modeB=1) fixture additionally
// needs the compressed eth-proof bytes on disk first (writeEthProofFor above). Returns { publicValues,
// proofBytes } either way — the recursion branch lives inside bitcoin_prove itself, keyed on the fixture's
// own modeB field.
const priceCap = makeReflectPriceCap({ capWei: CFG.reflectMaxPricePerPgu, waitSecs: CFG.reflectCapWaitSecs });

// `expect`: the batch's prior and new digests, which a board proof's public values must carry, and `split`: whether an input
// too big for the board may be answered with a smaller batch (an error carrying `overBoard: { bytes, maxBytes }`, before anything
// is paid) rather than go to the network.
export async function proveReflection(input, expect = {}) {
  await mkdir(CFG.fixtureDir, { recursive: true });
  await mkdir(CFG.proverOut, { recursive: true });
  const fixture = path.join(CFG.fixtureDir, 'reflection_input.json');
  await writeFile(fixture, JSON.stringify(input));
  await rm(path.join(CFG.proverOut, 'bitcoin_proof_bytes.hex'), { force: true });
  if (input.modeB) await writeEthProofFor(input.ethPv);

  // Tacit's prover board first (btcBoardLane below), when a worker there proves the Bitcoin guest; the network otherwise, as before.
  let timeoutMs = CFG.reflectionProveTimeoutSecs * 1000;
  const lane = btcBoardLane();
  if (lane) {
    const b = await lane.prove({ priorDigest: expect.priorDigest ?? null, newDigest: expect.newDigest ?? null });
    if (b.ok) {
      boardLog(`btc-state: proved on the board by ${b.worker} in ${Math.round(b.ms / 1000)} s`);
      return { publicValues: b.publicValues, proofBytes: b.proofBytes, lane: 'board', worker: b.worker };
    }
    if (b.tooBig && expect.split) {
      boardLog(`btc-state: ${b.reason}; asking for a smaller batch`);
      throw Object.assign(new Error(`btc-state: ${b.reason}`), { overBoard: b.tooBig });
    }
    boardLog(`btc-state: ${b.reason}; proving it on the network`);
    timeoutMs = Math.max(20 * 60_000, timeoutMs - b.ms);
  }

  const cap = priceCap.cap();
  const { code, out, err } = await run(CFG.bitcoinProveBin, {
    env: proverEnv({ PROOF_MODE: 'groth16', REFLECT_FIXTURE: fixture, REFLECT_MAX_PRICE_PER_PGU: cap }),
    cwd: CFG.proverOut,
    timeoutMs,
    rssLimitKB: CFG.reflectionProverRssKB,
    tag: 'bitcoin_prove',
  });
  // The GPU client can panic in a cleanup destructor AFTER writing artifacts; treat a
  // fresh proof file as success regardless of exit code.
  const pvPath = path.join(CFG.proverOut, 'bitcoin_pv.hex');
  const pbPath = path.join(CFG.proverOut, 'bitcoin_proof_bytes.hex');
  try {
    const publicValues = await readHex(pvPath);
    const proofBytes = await readHex(pbPath);
    priceCap.settled({ capped: cap !== '0', filled: true });
    return { publicValues, proofBytes, lane: 'network' };
  } catch (e) {
    priceCap.settled({ capped: cap !== '0', filled: false });
    const fail = new Error(`bitcoin_prove produced no proof (code=${code}): ${e.message}\n${out.slice(-2000)}`);
    // The network's refusal is reported on stderr, which the message above leaves out; it is marked here so the caller
    // can tell a batch the network would not run from a crash.
    fail.unexecutable = isUnexecutable(err);
    // A request the account cannot pay for (the credit under what the request reserves) is refused the same way; the figures
    // stay on the error for the stage to log and to wait on (lib/prove-pause.js).
    if (CREDIT_SHORT.test(err) || CREDIT_SHORT.test(out)) {
      fail.creditShort = true;
      fail.refusal = String(err || '').slice(-4000);
    }
    throw fail;
  }
}

// ── Mode-B: eth_prove (eth-reflection prover-host, the crossOut/consumed producer) ──
// Unlike bitcoin_prove/exec, eth_prove keeps its OWN cumulative resume state on disk (a committed
// eth_set_state.json + a not-yet-committed .pending.json — see the binary's header comment). This spawn
// wrapper never writes state_path() itself; committing pending -> state is the caller's job, done only
// once the caller has independently confirmed (via GET /reflection/eth-state) that a Bitcoin batch built
// from this exact candidate actually landed on-chain (see commitEthProveState below). Committing early
// would desync the NEXT eth_prove run's prior_set_root/prior_count from what's really on-chain — the
// "single-use proof" trap eth-state-sidecar.js's header comment covers in more depth.
// The endpoints this run hands eth_prove: for execution, the first candidate that answers the run's first
// eth_getLogs window (from the committed state's resume block, where an archive-shy provider would refuse), plus an
// eth_getProof at the finalized block unless SOURCE_PROOF_RPC carries those (Tenderly refuses them that far back); for
// SOURCE_PROOF_RPC, the first that answers the getProof. Picked before the spawn and never by re-running it, since a
// network-mode run may already have paid for its proof.
async function ethProveRpcs() {
  const hex = (n) => '0x' + n.toString(16);
  const statePath = process.env.ETH_PROVE_STATE_PATH || path.join(CFG.ethProveOutDir, 'eth_set_state.json');
  const resume = await readFile(statePath, 'utf8').then((s) => Number(JSON.parse(s).last_block) + 1).catch(() => Number(CFG.ethProveDeployBlock) || 0);
  const chunk = Number(CFG.ethProveScanChunk) || 300;
  const finalized = async (rpc) => Number((await rpc('eth_getBlockByNumber', ['finalized', false])).number);
  const proofAt = (rpc, fin) => rpc('eth_getProof', [POOL, [], hex(fin)]);
  const execList = [CFG.sourceExecutionRpc, ...CFG.sourceExecutionRpcsFallback];
  const exec = await pickRpc(execList, async (rpc) => {
    const fin = await finalized(rpc);
    const from = Math.min(resume || fin, fin);
    await rpc('eth_getLogs', [{ address: POOL, fromBlock: hex(from), toBlock: hex(Math.min(from + chunk - 1, fin)) }]);
    if (!CFG.sourceProofRpc) await proofAt(rpc, fin);
  });
  const proof = CFG.sourceProofRpc ? await pickRpc([CFG.sourceProofRpc, ...execList], async (rpc) => proofAt(rpc, await finalized(rpc))) : null;
  if (exec.failures.length || proof?.failures.length) {
    console.log(`[eth_prove] rpc: execution ${hostOf(exec.url)}${proof ? `, proof ${hostOf(proof.url)}` : ''}; passed over ${[...exec.failures, ...(proof?.failures || [])].join('; ')}`);
  }
  return { exec: exec.url, proof: proof?.url || null };
}

function ethProveEnv(mode, rpcs) {
  return proverEnv({
    SOURCE_CONSENSUS_RPC: CFG.sourceConsensusRpc,
    SOURCE_CHAIN_ID: CFG.sourceChainId,
    SOURCE_EXECUTION_RPC: rpcs.exec,
    ...(rpcs.proof ? { SOURCE_PROOF_RPC: rpcs.proof } : {}),
    POOL,
    ...(CFG.ethCallOutbox ? { ETH_CALL_OUTBOX: CFG.ethCallOutbox } : {}),
    ...(CFG.ethProveDeployBlock ? { DEPLOY_BLOCK: CFG.ethProveDeployBlock } : {}),
    ...(CFG.ethProveGenesisSlot ? { GENESIS_SLOT: CFG.ethProveGenesisSlot } : {}),
    SCAN_CHUNK: CFG.ethProveScanChunk,
    SCAN_DELAY_MS: CFG.ethProveScanDelayMs,
    ETHPROVE_CYCLE_LIMIT: CFG.ethProveCycleLimit,
    ETHPROVE_GAS_LIMIT: CFG.ethProveGasLimit,
    ETH_PROVE_OUT_DIR: CFG.ethProveOutDir,
    ETH_PROVE_DEBUG_DIR: CFG.ethProveDebugDir,
    // eth_prove.rs reads its OWN SP1_PROVER var (backend selector: cpu|cuda|network|execute|stdin|finish) — separate
    // from the bitcoin_prove/exec convention of always being 'network', because 'execute' (free local
    // dry-run, no STARK) is a real, distinct mode this binary supports and the sidecar uses deliberately; 'stdin' and
    // 'finish' are the two halves of a proof made on the prover board (ethBoardLane below).
    SP1_PROVER: ['execute', 'stdin', 'finish'].includes(mode) ? mode : CFG.sp1Prover,
  });
}

// The Ethereum-state proof on the prover board (lib/eth-board.js): eth_prove builds the input (SP1_PROVER=stdin), a worker
// that proves the 'eth-state' program proves it compressed, and eth_prove finishes with that proof (SP1_PROVER=finish). The
// board's status for a proved job carries the proof (about 1.7 MB), so each read is bounded: a stalled read must not hold
// the stage past its wait.
const within = (p, ms, what) => {
  let timer;
  const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error(`${what} took over ${ms / 1000} s`)), ms); });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
};
// Whether this image's eth_prove has the stdin and finish modes, asked once (ETH_PROVE_MODES=1, answered at once and nothing else
// done). An older build does not answer it, and spawned with no SOURCE_CONSENSUS_RPC it stops on that before any RPC or proof,
// where SP1_PROVER=stdin would have sent it into a CPU proof inside this container.
let ethModes = null;
async function ethProveModes() {
  ethModes ||= run(CFG.ethProveBin, { env: { ETH_PROVE_MODES: '1', PATH: process.env.PATH || '' }, cwd: CFG.ethProveOutDir, timeoutMs: 20_000, tag: 'eth_prove:modes' })
    .then(({ out }) => (/^ETH_PROVE_MODES (.+)$/m.exec(out)?.[1] || '').split(/\s+/).filter(Boolean))
    .catch(() => []);
  return ethModes;
}
let ethBoard = null;
function ethBoardLane() {
  if (!CFG.ethStateBoard) return null;
  const dir = CFG.ethProveOutDir;
  ethBoard ||= makeEthBoard({
    // Seen within two minutes: a worker does not poll while it proves (a settle takes 35-45 s), and one that has really gone costs
    // at most the board wait.
    capable: async () => (await ethProveModes()).includes('stdin') && boardProves(await within(boardSummary(), 15_000, 'the board summary'), 'eth-state', 120),
    buildInput: async () => {
      await Promise.all(['eth_stdin.bin', 'eth_candidate.json'].map((f) => rm(path.join(dir, f), { force: true })));
      const { code, out, err } = await run(CFG.ethProveBin, { env: ethProveEnv('stdin', await ethProveRpcs()), cwd: dir, timeoutMs: CFG.ethStateStdinTimeoutSecs * 1000, tag: 'eth_prove:stdin' });
      const m = /^STDIN_OK bytes=(\d+) exec_block=(\d+) expect_pv=([0-9a-f]+)$/m.exec(out);
      // An exit on eth_prove's own error (code 1: an RPC or beacon read it could not make) is worth one more build; a clean exit with no
      // STDIN_OK line is not.
      if (code !== 0 || !m) throw Object.assign(new Error(`eth_prove stdin run gave no input (code=${code}): ${exitReason({ out, err })}`), { retry: code !== 0 });
      return { stdin: new Uint8Array(await readFile(path.join(dir, 'eth_stdin.bin'))), expectPv: m[3], execBlock: Number(m[2]) };
    },
    lane: makeBoardProver({
      post: boardPost, cancel: boardCancel, status: (id) => within(boardStatus(id), 30_000, 'a board status read'),
      verify: () => false, waitMs: CFG.ethStateBoardWaitSecs * 1000, pollMs: 2000, log: boardLog,
    }),
    finish: async (proofB64) => {
      const file = path.join(dir, 'eth_board_proof.bin');
      try {
        await writeFile(file, Buffer.from(String(proofB64 || ''), 'base64'));
        const r = await run(CFG.ethProveBin, { env: { ...ethProveEnv('finish', { exec: CFG.sourceExecutionRpc, proof: null }), ETH_PROOF_IN: file }, cwd: dir,
          timeoutMs: CFG.ethFinishTimeoutSecs * 1000, rssLimitKB: CFG.ethFinishRssKB, tag: 'eth_prove:finish' });
        return finishVerdict(r);
      } catch (e) {
        boardLog(`eth-state: the finish run did not complete (${String(e.message).split('\n')[0]})`);
        return 'unchecked';
      } finally { await rm(file, { force: true }); }
    },
    cycleLimit: CFG.ethProveCycleLimit, gasLimit: CFG.ethProveGasLimit, waitMs: CFG.ethStateBoardWaitSecs * 1000, log: boardLog,
  });
  return ethBoard;
}

// The Bitcoin-state proof on the prover board (lib/btc-board.js): bitcoin_prove builds the input from the fixture proveReflection has
// just written (SP1_PROVER=stdin, with the Ethereum proof already on disk for a Mode-B batch), a worker that proves the 'btc-state'
// program proves it groth16, and the proof is used once it carries the batch's digests and the verifier takes it under the pool's
// Bitcoin key. Whether this image's bitcoin_prove has the stdin mode is asked once (BITCOIN_PROVE_MODES=1); an older build does
// not answer, and the board is passed over.
const BITCOIN_RELAY_VKEY = '0x00bb158ba04f18a100f998af0e3b074b5368771f22b8b6e4fd1d66823a074bc5';
let btcModes = null;
async function bitcoinProveModes() {
  btcModes ||= run(CFG.bitcoinProveBin, { env: { BITCOIN_PROVE_MODES: '1', PATH: process.env.PATH || '' }, cwd: CFG.proverOut, timeoutMs: 20_000, tag: 'bitcoin_prove:modes' })
    .then(({ out }) => (/^BITCOIN_PROVE_MODES (.+)$/m.exec(out)?.[1] || '').split(/\s+/).filter(Boolean))
    .catch(() => []);
  return btcModes;
}
let btcBoard = null;
function btcBoardLane() {
  if (!CFG.btcStateBoard) return null;
  const dir = CFG.proverOut, stdinFile = path.join(dir, 'bitcoin_stdin.bin');
  btcBoard ||= makeBtcBoard({
    capable: async () => (await bitcoinProveModes()).includes('stdin') && boardProves(await within(boardSummary(), 15_000, 'the board summary'), 'btc-state', 120),
    buildInput: async () => {
      await rm(stdinFile, { force: true });
      const fixture = path.join(CFG.fixtureDir, 'reflection_input.json');
      const { code, out, err } = await run(CFG.bitcoinProveBin, { env: proverEnv({ SP1_PROVER: 'stdin', PROOF_MODE: 'groth16', REFLECT_FIXTURE: fixture }), cwd: dir,
        timeoutMs: CFG.btcStateStdinTimeoutSecs * 1000, rssLimitKB: CFG.btcStateStdinRssKB, tag: 'bitcoin_prove:stdin' });
      if (code !== 0 || !/^STDIN_OK bytes=\d+/m.test(out)) throw new Error(`bitcoin_prove stdin run gave no input (code=${code}): ${exitReason({ out, err })}`);
      try { return new Uint8Array(await readFile(stdinFile)); } finally { await rm(stdinFile, { force: true }); }
    },
    lane: makeBoardProver({
      post: boardPost, cancel: boardCancel, status: (id) => within(boardStatus(id), 30_000, 'a board status read'),
      verify: () => false, race: boardRace, waitMs: Math.max(CFG.btcStateBoardWaitSecs, CFG.btcStateBoardMaxWaitSecs) * 1000, pollMs: 5000, log: boardLog,
    }),
    verify: async ({ publicValues, proof }) => {
      try { await publicClient.call({ to: SP1_VERIFIER, data: encodeFunctionData({ abi: VERIFY_ABI, functionName: 'verifyProof', args: [BITCOIN_RELAY_VKEY, publicValues, proof] }) }); return true; }
      catch (e) { return /revert|execution|invalid/i.test(String(e && (e.shortMessage || e.message))) ? false : 'unchecked'; }
    },
    cycleLimit: CFG.reflectCycleLimit, gasLimit: CFG.reflectGasLimit, waitMs: CFG.btcStateBoardWaitSecs * 1000, maxWaitMs: CFG.btcStateBoardMaxWaitSecs * 1000,
    perMBSecs: CFG.btcStateBoardSecsPerMB, maxBytes: CFG.btcStateBoardMaxBytes, unclaimedMs: CFG.btcStateBoardUnclaimedSecs * 1000, log: boardLog,
  });
  return btcBoard;
}

const ETH_OUTPUTS = ['eth_compressed.bin', 'eth_set.json', 'eth_set_state.pending.json'];
async function readEthArtifacts() {
  const [ethCompressed, bundleRaw, pendingRaw] = await Promise.all(ETH_OUTPUTS.map((f, i) => readFile(path.join(CFG.ethProveOutDir, f), i ? 'utf8' : undefined)));
  const bundle = JSON.parse(bundleRaw); // { ethPv, crossouts:[{claimId,destCommitment,asset}], consumeds:[{nu,consumedVal,spendRoot}] }
  const pending = JSON.parse(pendingRaw); // { last_block, crossouts, consumeds } — the CANDIDATE cumulative state
  return {
    ethPv: bundle.ethPv,
    crossouts: bundle.crossouts.map((c) => ({ claimId: c.claimId, destCommitment: c.destCommitment, asset: c.asset })),
    consumeds: bundle.consumeds.map((c) => ({ nu: c.nu, consumedVal: c.consumedVal, spendRoot: c.spendRoot })),
    ethCompressedProofB64: ethCompressed.toString('base64'),
    lastBlock: pending.last_block,
    execBlock: pending.last_block,
  };
}

// mode 'execute': free local dry-run (no proof, no artifacts) — parses EXECUTE_OK/RAWPV off stdout so the
// caller can sanity-check cycle count and decode crossOutCount/etc. from RAWPV before spending a real
// network prove. mode 'network' (default): the real compressed proof + bundle, read back from ETH_PROVE_OUT_DIR, made on the
// prover board first when a worker there proves it (ethBoardLane above), else by the network. → { …, lane: 'board'|'network' }
export async function proveEthState({ mode = 'network', timeoutMs } = {}) {
  await mkdir(CFG.ethProveOutDir, { recursive: true });
  // Clear this run's output artifacts BEFORE spawning (mirrors proveReflection's own rm-before-run
  // guard above) — otherwise a run that panics without writing anything new leaves readFile below to
  // silently pick up a PREVIOUS successful run's leftover files and return them as if they were fresh.
  // That happened for real: a network proof rejected as "unexecutable" still left the prior candidate's
  // eth_set_state.pending.json on disk, and this function returned it as a "successful" result.
  const clearOutputs = () => Promise.all(ETH_OUTPUTS.map((f) => rm(path.join(CFG.ethProveOutDir, f), { force: true })));
  if (mode !== 'execute') await clearOutputs();
  if (mode === 'network') {
    const lane = ethBoardLane();
    if (lane) {
      const b = await lane.prove();
      if (b.ok) {
        try {
          const r = await readEthArtifacts();
          boardLog(`eth-state: proved on the board by ${b.worker} in ${Math.round(b.ms / 1000)} s`);
          return { ...r, lane: 'board', worker: b.worker };
        } catch (e) { boardLog(`eth-state: the board proof was accepted but its outputs are not readable (${e.message}); proving it on the network`); }
      } else boardLog(`eth-state: ${b.reason}; proving it on the network`);
      await clearOutputs();
      if (timeoutMs) timeoutMs = Math.max(10 * 60_000, timeoutMs - b.ms);
    }
  }
  // execute mode runs the (heavy) eth-reflection guest through SP1's local CPU interpreter — observed to
  // spike to >1.2GB in well under a second on this host and take the whole container down with it (the
  // sidecar's own catch-and-skip-to-network fallback never gets a chance to run). Cap it well under the
  // container's ceiling so the child's own allocator fails cleanly instead. network mode never does local
  // execution (explicit cycle/gas limits route straight to the network prover), so it needs no cap.
  const memLimitKB = mode === 'execute' ? 900_000 : undefined; // ~900MB, comfortably under a 2GB container
  const { code, out, err } = await run(CFG.ethProveBin, { env: ethProveEnv(mode, await ethProveRpcs()), cwd: CFG.ethProveOutDir, timeoutMs, tag: `eth_prove:${mode}`, memLimitKB });
  const tail = (out + err).slice(-4000);
  if (mode === 'execute') {
    const m = out.match(/EXECUTE_OK cycles=(\d+) pv_bytes=(\d+)/);
    if (!m) throw new Error(`eth_prove execute produced no EXECUTE_OK line (code=${code}): ${tail}`);
    const rawpv = out.match(/RAWPV ([0-9a-f]+)/i);
    return { cycles: Number(m[1]), pvBytes: Number(m[2]), rawPvHex: rawpv ? rawpv[1] : null };
  }
  try {
    return { ...(await readEthArtifacts()), lane: 'network' };
  } catch (e) {
    throw new Error(`eth_prove network run produced no usable artifacts (code=${code}): ${e.message}\n${tail}`);
  }
}

// Advance the committed resume state to the just-published candidate — call ONLY after independently
// confirming (GET /reflection/eth-state) that a Bitcoin batch built from it actually landed. Copies rather
// than renames: a crash mid-copy should never leave neither file intact (rename is atomic per-filesystem
// but this stays defensive and cheap either way — these files are at most a few MB).
export async function commitEthProveState() {
  const pending = path.join(CFG.ethProveOutDir, 'eth_set_state.pending.json');
  const committed = path.join(CFG.ethProveOutDir, 'eth_set_state.json');
  await writeFile(committed, await readFile(pending));
}

// ── Settle: exec harness ──
// Writes the op JSON to OP_FILE, spawns the exec bin (MODE=groth16, network prove),
// returns { publicValues, proof }. A per-job timeout guards the FIFO.
// Each confidential op is a SINGLE-op SP1 binary (exec-<type>) that reads OP_FILE and proves that one op —
// there is no unified OP_TYPE-dispatching `exec` deployed. Map the relay type to its binary; if a type has
// no built binary yet, fail clearly rather than invoking the wrong prover.
// Relay op type → its single-op network prover binary (names per the canonical harness_for map).
const PEROP = {
  wrap: 'exec-wrap', transfer: 'exec-prove', batchtransfer: 'exec-batchtransfer', wraplp: 'exec-wraplp', wrapswap: 'exec-wrapswap', swap: 'exec-swap', unwrap: 'exec-unwrap', lp: 'exec-lp', lpremove: 'exec-lpremove',
  wraptransfer: 'exec-wraptransfer', sendunwrap: 'exec-sendunwrap', otc: 'exec-otc', route: 'exec-route', bid: 'exec-bid',
  bridgeburn: 'exec-bridgeburn', bridgemint: 'exec-bridgemint', cbtcmint: 'exec-cbtcmint',
  cdpmint: 'exec-cdpmint', cdpclose: 'exec-cdpclose',
  // Stealth lock/claim. This is the ONLY sound way to pay a third party: a native note's owner is
  // keccak(nk ‖ dom), so a sender who builds the recipient's note either picks nk (and keeps spend
  // authority over their money) or derives the owner from a pubkey (and mints a note nobody can spend).
  // The lock escrows to a one-time key instead, and the recipient claims it into a note under an nk only
  // they can derive.
  stealthlock: 'exec-stealthlock', stealthclaim: 'exec-stealthclaim', stealthrefund: 'exec-stealthrefund',
  stealthlockbatch: 'exec-stealthlockbatch', bridgestealthmint: 'exec-bridgestealthmint',
  farmbond: 'exec-farmbond', farmharvest: 'exec-farmharvest', farmunbond: 'exec-farmunbond',
  adaptorlock: 'exec-adaptorlock', adaptorclaim: 'exec-adaptorclaim', adaptorrefund: 'exec-adaptorrefund',
  cdpliquidate: 'exec-cdpliquidate', cdptopup: 'exec-cdptopup', lpbond: 'exec-lpbond', wrapcdpmint: 'exec-wrapcdpmint',
  // Bitcoin-homed (authenticated) OP_TRANSFER batches: `fastlane` is the dapp's fast-lane exit shape
  // ({ chainBinding, spendRoot, bitcoinSpentRoot, transfer }); `crosslane` is the flat fixture shape.
  fastlane: 'exec-fastlane', crosslane: 'exec-crosslane',
};

// This network account's prover credit, in PROVE wei (the exec-balance binary); null when it cannot be read.
export async function proverCredit({ timeoutMs = 30_000 } = {}) {
  try {
    await mkdir(CFG.proverOut, { recursive: true });
    const bin = path.join(path.dirname(CFG.execBin), 'exec-balance');
    const { code, out } = await run(bin, { env: proverEnv(), cwd: CFG.proverOut, timeoutMs, tag: 'exec:balance' });
    const m = /BALANCE=(\d+)/.exec(out);
    return code === 0 && m ? BigInt(m[1]) : null;
  } catch { return null; }
}

// Tacit's prover board, tried before the network when PROVER_BOARD=1 (lib/board-prover.js). A proof from it is taken only
// when the pool would settle it now with these memos: the same simulation the settle itself runs, from the settle wallet.
// The word a job's proof reports to the holder's page while the board has it ('queued', 'starting', 'claimed'): set around a job's prove call (withStageReport) and read
// where the board lane is asked, so no prove signature carries a job id.
const stageStore = new AsyncLocalStorage();
export const withStageReport = (report, fn) => stageStore.run({ report }, fn);
let board = null;
const boardLog = (m) => console.log(`[prover ${new Date().toISOString()}] ${m}`);
function boardLane() {
  if (!CFG.proverBoard) return null;
  board ||= makeBoardProver({ post: boardPost, status: boardStatus, cancel: boardCancel, race: boardRace, verify: verifySettle, alive: boardAlive, quiet: boardQuiet, waitMs: CFG.proverBoardWaitSecs * 1000, claimStallMs: CFG.proverBoardClaimStallSecs * 1000, log: boardLog });
  return board;
}
// Whether a worker has polled the board in the last half minute (the worker polls every few seconds), read at most every
// ten seconds; an unreadable summary counts as alive, since the post itself then answers.
let aliveAt = 0, aliveWas = true;
let aliveCommunityWas = true;
export async function boardAlive(cls = 'private', program = 'confidential') {
  if (Date.now() - aliveAt >= 10_000) {
    const s = await boardSummary();
    aliveAt = Date.now();
    // community machines (who race public jobs only) are not what keeps the board alive for the jobs Tacit's own workers take ...
    aliveWas = !s || s.workers.some((w) => !w.community && Number(w.lastSeenSeconds) <= 30);
    // ... but a public job is theirs to race: with Tacit's own workers down (2026-11-21: both GPU boxes stopped for credit), a wrap that skipped the board
    // was proved on the relay's own CPU while 150 community machines were polling
    aliveCommunityWas = !s || aliveWas || s.workers.some((w) => w.community && Number(w.lastSeenSeconds) <= 30 && (!Array.isArray(w.programs) || w.programs.includes(program)));
  }
  return cls === 'public' ? aliveCommunityWas : aliveWas;
}
// Whether Tacit's own worker (the one that proves a user's job) has stopped polling: it asks every second, so a few seconds of nothing is its GPU server restarting
// (about a minute: the box recycles it when its Groth16 step slows, and every start proves a warm-up first) or the box finishing a proof it cannot stop (a proof-pool wrap, up
// to about 40 s). Either way it is getting ready, which is what the page says. Read at most every three seconds; an unreadable summary, or no
// worker ever seen, is not quiet (alive() above is what a board with no worker is judged by).
let quietAt = 0, quietWas = false;
export async function boardQuiet() {
  if (Date.now() - quietAt < 3_000) return quietWas;
  const s = await boardSummary();
  quietAt = Date.now();
  const own = (s?.workers || []).filter((w) => !w.community && w.lastSeenSeconds != null);
  quietWas = own.length > 0 && own.every((w) => Number(w.lastSeenSeconds) > 8);
  return quietWas;
}
// → true (the pool takes it), 'stale' (the proof is sound but its roots have moved on: the op's fault, not the worker's), 'op:<name> <selector>'
// (the pool refuses the op itself, a spent note or a pool that moved under the reserves it binds: settle-check.js EFFECT_REVERTS; no prover
// could pass it, so the board lane fails the job at once instead of paying the network to prove it again), 'unchecked' (the call could not be
// run for want of gas money in the settle wallet, which says nothing of the proof: no mark against the worker) or false.
// An eth_call, not a gas estimate: the question is only whether the pool would take the proof, and an estimate is refused outright for a wallet
// that cannot pay for the gas it finds ('gas required exceeds allowance (47755)', which marked two good farm-harvest proofs bad on 2026-10-29/30
// and sent their jobs to the network); the send that follows estimates for itself.
// A proof made before its deposit ('nodeposit': a wrap, wrap-swap or wrap-and-send proved first, sent with its deposit through the router) cannot
// pass a settle simulation, however sound: it is judged by the SP1 verifier instead (judgeNodeposit), from Tacit's own worker and from a community
// machine (`community`) alike, the community proof having first to be the job's own (its deposits `want` and, for a plain wrap, `expect`); the page
// also checks the proof is its op's before it uses it. So the race for such a job is a real one: the first sound proof is taken.
async function verifySettle({ publicValues, proof, memos, community = false, want = null, expect = null }) {
  try {
    assertMemosMatchProof(publicValues, memos);
    await publicClient.simulateContract({ address: POOL, abi: POOL_ABI, functionName: 'settle', args: [publicValues, proof, memos], account: settleWallet.account });
    return true;
  } catch (e) {
    const { verdict, said, effect } = readSettleCheck(e, STALE_PROOF_SELECTORS);
    if (verdict === 'nodeposit') {
      const v = await judgeNodeposit({ community, publicValues, proof, want, expect, verify: proofOnly(null) });
      boardLog(`a ${community ? 'community ' : ''}board proof whose deposit is not in the pool yet (proved first): ${v === true ? 'the verifier takes it' : v === 'unchecked' ? 'the verifier could not be asked' : 'it is not this job\'s or the verifier refuses it'}`);
      return v;
    }
    const note = verdict === 'stale' ? ' (stale roots: the op is behind the pool, the proof itself is fine)'
      : verdict === 'op' ? ` (the pool refuses the op as it stands, ${effect.name}: the proof itself is fine, and nothing will prove this op again)` : verdict === 'unchecked' ? ' (the settle wallet cannot pay for the call: the proof is not judged)' : '';
    boardLog(`a board proof did not pass the settle check${note}: ${said.slice(0, 200)}`);
    return verdict === 'bad' ? false : verdict === 'op' ? `op:${effect.name} ${effect.selector}` : verdict;
  }
}
// The board lane for `stdin`, or null when it missed; the time it took comes off `timeoutMs` for the lane after it.
// Ops a community machine may race, as 'public' board work (worker/src/prover-board.js). Every other op stays 'private', for a worker whose
// token names that class.
//
// A public input holds no secret of anyone's: never a key, a blinding or a nullifier key, so no prover can spend or value a note
// (checked byte for byte in tests/staged-press-fork.mjs). But "no secret" is not "nothing": an input carries the preimage of what the pool
// publishes only as a hash. A note's leaf is keccak(asset ‖ cx ‖ cy ‖ owner) and its nullifier follows from the leaf, while ConfidentialPool's
// Wrap event deliberately publishes neither the commitment nor the owner. So whoever proves an op can attribute the leaves that op inserts.
//
// For a plain wrap that costs nothing: its settle consumes one deposit and inserts that depositor's own self-note in the same transaction, for
// an amount the underlying transfer already shows, so the chain links deposit to leaf by itself and the input tells a prover nothing it could
// not read. A wrap-and-send and a wrap-swap are different: they spend the deposit into notes for SOMEONE ELSE, and the chain shows only leaf
// hashes, so the prover alone learns which leaf is the recipient's and which the change, and can follow that recipient's note to the moment it
// is spent — the one thing those ops exist to hide (contracts/sp1/confidential/src/main.rs, OP_WRAPTRANSFER: "WHO receives it and the split
// stay hidden"). They stay private: proved on a machine whose operator is trusted with a witness, or on the payer's own (the device prover),
// which is where an op carrying someone's payment belongs. It costs the community set nothing measurable — over the 26 hours before this was
// written, every community board proof was a plain wrap, and the proof pool, which the distributed set actually lives on, is wraps only.
export const PUBLIC_BOARD_TYPES = Object.freeze(['wrap']);
// A worker that claims a proof and sends nothing holds each job of that type for the whole claim-stall wait before the network gets it; after
// PROVER_BOARD_BREAKER_STALLS of those in a row the board is skipped for that type for PROVER_BOARD_BREAKER_SECS (lib/board-breaker.js).
const boardBreaker = makeBoardBreaker({ stalls: CFG.proverBoardBreakerStalls, restMs: CFG.proverBoardBreakerSecs * 1000 });
// → { proof, spentMs }. A proof the pool refuses as the op stands (lib/board-prover.js: code 'op_refused') is not a miss: it throws, so the job fails
// here and the network is never asked to prove the same op into the same revert.
async function viaBoard({ stdin, cycleLimit, gasLimit, label, memos, timeoutMs, check = null, cls = 'private' }) {
  const lane = boardLane();
  if (!lane) return { proof: null, spentMs: 0 };
  const resting = boardBreaker.resting(label);
  if (resting) {
    boardLog(`${label}: the board's last ${CFG.proverBoardBreakerStalls} claimed ${typeOf(label)} proofs sent nothing, so the board is skipped for ${resting} s more; going to the network`);
    return { proof: null, spentMs: 0 };
  }
  const t0 = Date.now();
  try {
    const r = await lane.prove({ stdin, cycleLimit, gasLimit, cls, label, memos, timeoutMs, onStage: stageStore.getStore()?.report, ...(check ? { check } : {}) });
    boardBreaker.proved(label);
    boardLog(`${label}: proved on the board by ${r.worker} in ${Math.round((Date.now() - t0) / 1000)} s`);
    return { proof: { publicValues: r.publicValues, proof: r.proof, lane: 'board', worker: r.worker }, spentMs: Date.now() - t0 };
  } catch (e) {
    if (e.code === 'op_refused') boardLog(`${label}: ${e.message}`);
    if (e.code !== 'board_miss') throw e;
    boardLog(`${label}: ${e.message}; going to the network`);
    if (e.stalled && boardBreaker.stalled(label)) boardLog(`${label}: ${CFG.proverBoardBreakerStalls} claimed ${typeOf(label)} proofs in a row sent nothing; the board is skipped for this op type for ${Math.round(CFG.proverBoardBreakerSecs / 60)} minutes`);
    return { proof: null, spentMs: Date.now() - t0 };
  }
}

// A job whose input the page sealed to one board worker (worker/src/confidential-settle.js `mode: 'sealed'`): the relay
// holds only the ciphertext, so this lane is the only one; a board that misses fails the job with a reason the page can
// show, and nothing is spent. → { publicValues, proof, lane: 'board', worker }
export async function proveSealed({ type, sealed, memos = [], timeoutMs }) {
  const lane = boardLane();
  const unavailable = (why) => Object.assign(new Error(`the sealed prover is not available right now (${why}); nothing was spent — send it again in a few minutes, or send it unsealed`), { code: 'sealed_unavailable' });
  if (!lane) throw unavailable('the board is off');
  const limits = LIMITS[type];
  if (!limits) throw Object.assign(new Error(`a ${type} cannot be proved sealed`), { code: 'sealed_unsupported' });
  try {
    const r = await lane.prove({ sealed, ...limits, cls: 'private', label: `sealed ${type}`, memos, timeoutMs, onStage: stageStore.getStore()?.report });
    boardLog(`sealed ${type}: proved on the board by ${r.worker}`);
    return { publicValues: r.publicValues, proof: r.proof, lane: 'board', worker: r.worker };
  } catch (e) {
    if (e.code !== 'board_miss') throw e;
    throw unavailable(e.reason || e.message);
  }
}

// Several ops of different types in ONE proof, from one program input built here and requested from the network directly
// (lib/stdin-prover.js): the per-op binaries above prove one op each, and exec-batchtransfer transfers only. `items` are
// [{ type, op, memos }] in settle order. → { publicValues, proof, requestId, private, numOps }
let stdinProver = null;
export async function proveMixed({ items, timeoutMs }) {
  if (!CFG.networkPrivateKey) throw new Error('proveMixed: NETWORK_PRIVATE_KEY is not set');
  // (an op proved with a private input or not at all is proved on its own, by proveSettle: a mixed request may go public)
  if (items.some((i) => privateOnly(i.type))) throw new Error('proveMixed: an adaptor op is proved on its own');
  const built = batchInput(items);
  const first = await viaBoard({ ...built, label: `mixed(${items.length})`, memos: items.flatMap((i) => i.memos || []), timeoutMs });
  if (first.proof) return { ...first.proof, numOps: built.numOps };
  stdinProver ||= makeStdinProver({ key: CFG.networkPrivateKey, rpc: CFG.networkRpcUrl, env: process.env });
  const tag = `[prover ${new Date().toISOString()}] mixed(${items.length})`;
  const r = await stdinProver.proveBatch({ items, timeoutMs: Math.max(60_000, timeoutMs - first.spentMs), onUpdate: (u) => console.log(`${tag} ${u.requestId ? u.requestId.slice(0, 10) + ' ' : ''}${u.status}/${u.stage}${u.public ? ' (public input)' : ''}`) });
  return { ...r, lane: r.private === false ? 'network-public' : 'network-private' };
}
// A proof of one program input built elsewhere (a proof market order's wrap): Tacit's board first, then the prover network.
// → { publicValues, proof, lane }
// A proof checked on its own (the SP1 verifier, over eth_call) rather than as the pool's settle: a market order is proved before its holder's deposit lands, and the
// pool's settle check refuses a proof whose deposit is not there yet, which sent every one of these to the slower network lane.
const SP1_VERIFIER = '0xb69f2584CBcFf99a58C4e7002E8b89Af54a6f4e2', POOL_PROGRAM_VKEY = '0x006cd47fd23937a6d247696cace28c22d2c6a8280447e6ac45a3571de232d6e3';
const VERIFY_ABI = parseAbi(['function verifyProof(bytes32 programVKey, bytes publicValues, bytes proofBytes)']);
const proofOnly = (expectPv) => async ({ publicValues, proof }) => {
  if (expectPv && String(publicValues).toLowerCase() !== String(expectPv).toLowerCase()) return false;   // not this order's proof
  try { await publicClient.call({ to: SP1_VERIFIER, data: encodeFunctionData({ abi: VERIFY_ABI, functionName: 'verifyProof', args: [POOL_PROGRAM_VKEY, publicValues, proof] }) }); return true; }
  catch (e) { return /revert|execution|invalid/i.test(String(e && (e.shortMessage || e.message))) ? false : 'unchecked'; }
};
export async function proveStdin({ stdin, type = 'wrap', memos = [], timeoutMs = 120_000, expectPublicValues = null }) {
  const limits = LIMITS[type];
  if (!limits) throw new Error(`proveStdin: no limits for ${type}`);
  const first = await viaBoard({ stdin, ...limits, label: `market ${type}`, memos, timeoutMs, check: proofOnly(expectPublicValues) });
  if (first.proof) return first.proof;
  if (!CFG.networkPrivateKey) throw new Error('the board missed and NETWORK_PRIVATE_KEY is not set');
  stdinProver ||= makeStdinProver({ key: CFG.networkPrivateKey, rpc: CFG.networkRpcUrl, env: process.env });
  const r = await stdinProver.proveRaw({ stdin, ...limits, timeoutMs: Math.max(60_000, timeoutMs - first.spentMs) });
  return { ...r, lane: r.private === false ? 'network-public' : 'network-private' };
}
// Where a proof was made, carried on the settle's ack so a page can say so: 'board' (Tacit's own machine; the input never
// left Tacit), 'network-private' (the prover network, input readable only by the whitelisted prover) or 'network-public'
// (the prover network, input readable by anyone).
const laned = (p, lane) => ({ ...p, lane });

const fallbackFiles = makeSerial();
export async function proveSettle({ type, op, memos = [], timeoutMs }) {
  // Resolve `type` to its binary before anything touches the filesystem. `type` originates in the worker's
  // job queue and is used to build the fixture path (`${type}_op.json`), so the allowlist above is the only
  // thing that supplies a path component, independent of any upstream validation.
  const binName = PEROP[type];
  if (!binName) throw new Error(`exec:${type} — no prover binary deployed for this op (have: ${Object.keys(PEROP).join(', ')})`);
  const bin = path.join(path.dirname(CFG.execBin), binName);

  await mkdir(CFG.fixtureDir, { recursive: true });
  const opFile = path.join(CFG.fixtureDir, `${type}_op.json`);
  // The guest commits to keccak256(memo) per emitted leaf; settle() then passes the real memos and the
  // contract re-checks them (else MemoLeafMismatch). Compute the real memo hashes so the harness feeds THOSE
  // (not the placeholder empty hashes) — the on-chain memos then match what the proof committed to.
  // The guest reads (leaves + lock_leaves) memo hashes AFTER the last op, so for a batch they must be the
  // concatenation of every op's memos in the SAME order the ops are written — otherwise memoRoot is computed
  // over a different ordering than settle() supplies and the contract rejects it.
  const memoHashes = (memos || []).map((m) => keccak256(m.startsWith('0x') ? m : `0x${m}`));
  // The board first, for every op whose input is built here (the page modules build it byte for byte as the binary would).
  if (CFG.proverBoard && SELF_PROVE_TYPES.includes(type)) {
    let stdin = null;
    try { stdin = stdinFor(type, { ...op, memoHashes }); } catch (e) {
      // An op the builder cannot read (a field missing or malformed) is one the binary's harness cannot read either, and the binary takes minutes to start its
      // executor and say so (a burst of such farmunbond jobs held the whole relay for 35 minutes on 2026-11-16). The builder names the field; the job fails now.
      // Anything else the builder throws (not a complaint about the op) still leaves the binary to try.
      if (CFG.proverFailFastBadOp && String(e?.message || '').startsWith(`sp1-stdin ${type}:`)) {
        // Code 'op_refused': a verdict on the op (the settle relay keeps its reason for the holder and does not count it as a prover failure).
        throw Object.assign(new Error(`exec:${type} — not an op the prover can read (${String(e.message).slice(`sp1-stdin ${type}:`.length).trim()})`), { code: 'op_refused' });
      }
      console.log(`[prover] ${type}: no board input (${e.message}); the binary proves it`);
    }
    if (stdin) {
      const pub = PUBLIC_BOARD_TYPES.includes(type);
      const want = pub ? (() => { try { return depositsOf(type, op).map((d) => String(depositIdOf(d)).toLowerCase()); } catch { return []; } })() : [];
      const expect = pub ? wrapExpectation(type, stdin) : null;
      const check = pub ? (c) => (c.community && !consumesJobDeposits(c.publicValues, want) ? false : verifySettle({ ...c, want, expect })) : null;
      const first = await viaBoard({ stdin, ...LIMITS[type], label: type, memos: memos || [], timeoutMs, cls: pub ? 'public' : 'private', check });
      if (first.proof) return first.proof;
      timeoutMs = Math.max(60_000, timeoutMs - first.spentMs);
    }
  }
  // The fallback prover works through fixed files (this op's input, public_values.hex, proof_bytes.hex): one proof at a time, though the relay may run
  // several loops (SETTLE_CONCURRENCY). The board lane above has no files and runs side by side.
  const releaseFiles = await fallbackFiles.acquire();
  const cwd = CFG.proverOut;
  try {
    await writeFile(opFile, JSON.stringify({ ...op, memoHashes }));
    await mkdir(cwd, { recursive: true });
  } catch (e) { releaseFiles(); throw e; }

  const attempt = async (extra, ms) => {
    await rm(path.join(cwd, 'public_values.hex'), { force: true });
    await rm(path.join(cwd, 'proof_bytes.hex'), { force: true });
    const { code, out, err } = await run(bin, {
      // The per-op binary proves its own op from OP_FILE; OP_TYPE is passed for forward-compat with a future
      // unified dispatcher but ignored by the single-op binaries.
      env: proverEnv({ MODE: 'groth16', OP_TYPE: type, OP_FILE: opFile, ...extra }),
      cwd,
      timeoutMs: ms,
      tag: `exec:${type}`,
      // A batch that cannot prove in this container fails on its own, so its members settle one by one; every other
      // op keeps a last-resort cap under the container's ceiling.
      rssLimitKB: type === 'batchtransfer' ? CFG.batchProverRssKB : CFG.settleProverRssKB,
    });
    try {
      const publicValues = await readHex(path.join(cwd, 'public_values.hex'));
      const proof = await readHex(path.join(cwd, 'proof_bytes.hex'));
      return { publicValues, proof };
    } catch (e) {
      // The network will not run the request (the guest panics on this input, or it is over the request's limits): no prover can make a proof of it, here or
      // in public. Said so, in words the job's holder can read, where the generic message carried the harness's file error and the key (2026-11-16: 45 junk
      // unbond jobs each failed as "ENOENT … public_values.hex"). The network gives the request's reserve back, so nothing is spent.
      if (/\bis unexecutable\b/i.test(String(err || ''))) {
        const gone = new Error(`exec:${type} — the network could not run this op as given (unexecutable), so no proof of it can be made; nothing was spent`);
        gone.stderr = String(err || '').slice(-4000);
        gone.unexecutable = true;
        throw gone;
      }
      const fail = new Error(`exec:${type} produced no proof (code=${code}): ${e.message}\n${out.slice(-2000)}`);
      // The binary's own last words (a panic names the network's answer), for the retry rules: never copied into the message.
      fail.stderr = String(err || '').slice(-4000);
      // A request the prover account cannot pay for is refused by the network, and the binary panics with that refusal on
      // stderr. It is marked rather than copied into the message, which reaches the job's public status; the settle loop
      // pauses proving on it (lib/prove-pause.js).
      if (CREDIT_SHORT.test(err) || CREDIT_SHORT.test(out)) fail.creditShort = true;
      throw fail;
    }
  };
  // The witness file stays for every attempt below (a public retry reads it again) and goes once the last one is over.
  try { return await attempts(); } finally { await rm(opFile, { force: true }); releaseFiles(); }
  async function attempts() {
  // An op that carries an adaptor kernel goes as a private input with the whole time, or fails (lib/private-prove.js PRIVATE_ONLY_TYPES): never a public retry.
  if (privateOnly(type)) {
    const why = privateOnlyRefusal(process.env, privateOff());
    if (why) throw Object.assign(new Error(`exec:${type} — ${why}; nothing was spent: send it again`), { code: 'private_only' });
    try { return laned(await attempt({ PRIVATE_STDIN: '1', PRIVATE_FALLBACK_PUBLIC: '0' }, timeoutMs), 'network-private'); }
    catch (e) {
      if (privateRefused(e)) rememberRefusal();
      throw Object.assign(new Error(`exec:${type} — not proved with a private input (${String(e.message).split('\n')[0].slice(0, 160)}); it is not proved with a public one: send it again`), { code: 'private_only', creditShort: e.creditShort, unexecutable: e.unexecutable });
    }
  }
  const plan = privateProvePlan(process.env, timeoutMs);
  if (!plan.fallback) return laned(await attempt({}, timeoutMs), process.env.PRIVATE_STDIN === '1' ? 'network-private' : 'network-public');
  // The witness goes as a private input, which only provers that fetch it with the signed GetStdinUri call can read
  // (PROVER_WHITELIST names them). If none of them proves it in time, it is proved once more with a public input,
  // so a holder never waits on a prover that is not there; a witness the network could not execute is not sent again.
  const asPublic = { PRIVATE_STDIN: '0', PROVER_WHITELIST: '' };
  // While the network refuses private inputs, the attempt is not made: the refusal was answered minutes ago and costs a
  // binary start and a round trip each time.
  if (privateOff()) return laned(await attempt(asPublic, timeoutMs), 'network-public');
  const t0 = Date.now();
  try { return laned(await attempt({}, plan.privateMs), 'network-private'); }
  catch (e) {
    if (!retryPublic(e)) throw e;
    if (privateRefused(e)) {
      rememberRefusal();
      console.log(`[exec:${type}] the network refuses private inputs; the next ten minutes of requests go with public inputs at once`);
    } else {
      console.log(`[exec:${type}] the private request was not proved (${String(e.message).split('\n')[0].slice(0, 160)}); proving it with a public input`);
    }
    return laned(await attempt(asPublic, Math.max(60_000, timeoutMs - (Date.now() - t0))), 'network-public');
  }
  }
}
