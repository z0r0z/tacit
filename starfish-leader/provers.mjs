// A block's two proofs, and the hash leg's landing step.
//
// Both legs prove the same input (the block program's `BlockIn` bytes, in one file), at once: PROVER_ZIREN for the hash leg (verifier 0) and
// PROVER_SP1 for the SP1 leg (verifier 1). Each is 'stub' (an empty proof, for a verifier that takes any) or a command run by `sh -c` with {input}
// (the file), {out} (where the command writes its answer: the proof, 0x hex, on the first line and the public values it committed on the second)
// and {publicValues} (the block's, 0x hex) filled in. A proof whose public values are not the block's is refused, as is a command that fails or
// outlasts its time. When one leg fails the other's command is stopped, and the attempt ends only once both have: no prover outlives its attempt.
//
// The commands run with the provers' environment (`proverEnv`), never the leader's whole one: its key, its node token and its RPC endpoints stay
// with the leader.
//
// The hash leg's verifier settles a proof over transactions of its own, after which its `verify(proof, digest)` is true, sent before `land`, which
// then passes an empty proof for that leg: ZIREN_LAND is that step, 'builtin' (the leader sends them itself, ziren.mjs: the calls the hash leg's
// prover writes to {out}.calls, or the two-step build's) or a command with {proof} (a file holding the proof, 0x hex), {digest} (SHA-256 of the
// public values), {publicValues} and {verifier} filled in. No landing is sent until `verify` reads true.
import { spawn } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sha256 } from '../dapp/vendor/tacit-deps.min.js';
import { bytesOf, hexOf } from './abi.mjs';

export const fill = (template, vars) => Object.entries(vars).reduce((s, [k, v]) => s.replaceAll(`{${k}}`, String(v)), String(template));

// the process groups of the commands running, so none outlives the leader
const running = new Set();
export function stopAll() {
  for (const pid of running) try { process.kill(-pid, 'SIGKILL'); } catch { /* gone */ }
}

// What a process needs to run, and the legs' own settings (prove-ziren-leg.sh's, prove-ziren-zk-leg.sh's, prove-sp1-leg.sh's and remote-leg.sh's, and the node's relation
// for `tacit-node-v2 native`); PROVER_ENV names more, comma apart. The leader's secrets are never passed, whatever PROVER_ENV names.
const PROVER_KEEP = new Set(['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'TZ', 'TMPDIR', 'TERM', 'LD_LIBRARY_PATH', 'ZSHRINK', 'EXPORT_FIXTURE',
  'OPSUCCINCT', 'PYTHON', 'KEEP', 'SSH_KEY', 'SSH_PORT', 'SSH_KNOWN_HOSTS', 'SSH_AUTH_SOCK', 'REMOTE_ENV', 'KEEP_REMOTE', 'TACIT_NODE_RELATION', 'ZK_SHRINK', 'ZK_PACKET_ENCODER']);
const PROVER_PREFIXES = ['LC_', 'ZIREN_', 'SP1_', 'CUDA_', 'NVIDIA_', 'RUST_', 'CARGO_', 'RUSTUP_'];
const LEADER_SECRETS = new Set(['LEADER_KEY', 'REGISTRAR_KEY', 'TACIT_NODE_ADMIN', 'RPC_URL', 'TRACE_URL']);

/// The environment the provers' commands and a ZIREN_LAND command run with, from the leader's.
export function proverEnv(env) {
  const named = new Set(String(env.PROVER_ENV || '').split(',').map((s) => s.trim()).filter(Boolean));
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || LEADER_SECRETS.has(k)) continue;
    if (PROVER_KEEP.has(k) || PROVER_PREFIXES.some((p) => k.startsWith(p)) || named.has(k)) out[k] = v;
  }
  return out;
}

class CommandTimeout extends Error {}
class CommandCancelled extends Error {}

/// Runs `command` with `sh -c` in a process group of its own, its output to this process's; rejects when it exits other than 0 or runs past
/// `timeoutMs` (the whole group is then killed). `signal` stops it: the group is killed, and it rejects once the command has exited.
export function runCommand(command, { timeoutMs = 3600e3, env = process.env, signal = null } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new CommandCancelled('stopped before it began'));
    const p = spawn('sh', ['-c', command], { stdio: ['ignore', 'inherit', 'inherit'], env, detached: true });
    running.add(p.pid);
    const kill = () => { try { process.kill(-p.pid, 'SIGKILL'); } catch { try { p.kill('SIGKILL'); } catch { /* gone */ } } };
    let stopped = false;
    const stop = () => { stopped = true; kill(); };
    signal?.addEventListener('abort', stop, { once: true });
    const t = setTimeout(() => {
      kill();
      const reason = stopped ? CommandCancelled : CommandTimeout;
      reject(new reason(`took over ${Math.round(timeoutMs / 1000)} s`));
    }, timeoutMs);
    const end = () => { clearTimeout(t); running.delete(p.pid); signal?.removeEventListener('abort', stop); };
    p.on('error', (e) => { end(); reject(e); });
    p.on('exit', (c, sig) => {
      end();
      // A peer can request a stop after this command exited but before its exit event arrived.
      if (c === 0) return resolve();
      const cancelled = stopped && sig === 'SIGKILL';
      const error = cancelled ? new CommandCancelled('stopped, the other leg having failed') : new Error(`exited ${c ?? sig}`);
      reject(Object.assign(error, { code: c }));
    });
  });
}

/// One leg's proof of the block in `inputFile`: '0x' for 'stub'.
export async function proveLeg(template, { leg, inputFile, publicValues, timeoutMs, env, signal = null }) {
  if (template === 'stub') return '0x';
  const out = `${inputFile}.${leg}`;
  await runCommand(fill(template, { input: inputFile, out, publicValues }), { timeoutMs, env, signal });
  const [proof = '', pv = ''] = readFileSync(out, 'utf8').trim().split('\n').map((s) => s.trim());
  if (!/^0x([0-9a-fA-F]{2})*$/.test(proof)) throw new Error(`the ${leg} prover wrote no proof`);
  if (pv.toLowerCase() !== String(publicValues).toLowerCase()) throw new Error(`the ${leg} prover committed other public values than the block`);
  return proof;
}

/// Both legs' proofs, in the verifiers' order (the hash leg first), proven at once from the same input. The first leg to fail stops the other,
/// and its error is thrown once both commands have ended.
/// `active` names the legs still in the verifier set ([hash leg, SP1 leg], from the contract's `disabled` mask): a dropped leg's prover is
/// not started and its proof is '0x' (`land` skips a dropped verifier), so a retired service being offline neither costs the healthy leg
/// its proof nor stops the block. At least one leg must be active.
export async function proveBoth({ ziren, sp1, input, publicValues, dir, height, timeoutMs, env, active = [true, true], log }) {
  if (!active[0] && !active[1]) throw new Error('no verifier is left to prove for');
  const inputFile = join(dir, `${height}.in`);
  // (what an earlier attempt at this height wrote is not this block's)
  for (const f of ['ziren', 'ziren.calls', 'sp1']) rmSync(`${inputFile}.${f}`, { force: true });
  writeFileSync(inputFile, bytesOf(input));
  const stop = new AbortController();
  const o = { inputFile, publicValues, timeoutMs, env, signal: stop.signal };
  let first = null;
  const proverLegs = { ziren: null, sp1: null };
  async function run(leg, template, enabled) {
    if (!enabled || template === 'stub') {
      proverLegs[leg] = { outcome: enabled ? 'stub' : 'disabled', ms: 0 };
      return '0x';
    }
    const start = performance.now();
    let outcome = 'success';
    try {
      return await proveLeg(template, { ...o, leg });
    } catch (e) {
      outcome = e instanceof CommandCancelled ? 'cancelled' : e instanceof CommandTimeout ? 'timeout' : 'failed';
      first ??= e;
      stop.abort();
      throw e;
    } finally {
      proverLegs[leg] = { outcome, ms: Math.round(performance.now() - start) };
    }
  }
  const done = await Promise.allSettled([run('ziren', ziren, active[0]), run('sp1', sp1, active[1])]);
  // Keep retries at the same height distinct. Never include command output, errors or proof data.
  try { log?.({ height, proverLegs }); } catch { /* reporting must not change the proof result */ }
  if (first) throw first;
  return done.map((r) => r.value);
}

/// What the hash leg's verifier checks a proof against: SHA-256 of the public values.
export const zirenDigest = (publicValues) => hexOf(sha256(bytesOf(publicValues)));

/// The hash leg's landing step: `command` ('builtin' runs `builtin()`; none: there is nothing to send first), after which `verified()` must read
/// true. A step that fails is no failure when `verified()` reads true after it: the verifier's calls are anyone's to send, and a copy of one
/// mined first can complete the settlement the step was making.
export async function zirenLand({ command, proof, publicValues, verifier = '', dir, height, timeoutMs, env, builtin, verified }) {
  try {
    if (command === 'builtin') await builtin();
    else if (command) {
      const file = join(dir, `${height}.ziren-proof`);
      writeFileSync(file, `${proof}\n`);
      await runCommand(fill(command, { proof: file, digest: zirenDigest(publicValues), publicValues, verifier }), { timeoutMs, env });
    }
  } catch (e) {
    if (verified && (await verified())) return;
    throw e;
  }
  if (verified && !(await verified())) throw new Error('the hash leg\'s verifier does not hold the proof after its landing step');
}
