// A block's two proofs, and the hash leg's landing step.
//
// Both legs prove the same input (the block program's `BlockIn` bytes, in one file), at once: PROVER_ZIREN for the hash leg (verifier 0) and
// PROVER_SP1 for the SP1 leg (verifier 1). Each is 'stub' (an empty proof, for a verifier that takes any) or a command run by `sh -c` with {input}
// (the file), {out} (where the command writes its answer: the proof, 0x hex, on the first line and the public values it committed on the second)
// and {publicValues} (the block's, 0x hex) filled in. A proof whose public values are not the block's is refused, as is a command that fails or
// outlasts its time.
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

/// Runs `command` with `sh -c` in a process group of its own, its output to this process's; rejects when it exits other than 0 or runs past
/// `timeoutMs` (the whole group is then killed).
export function runCommand(command, { timeoutMs = 3600e3, env = process.env } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn('sh', ['-c', command], { stdio: ['ignore', 'inherit', 'inherit'], env, detached: true });
    running.add(p.pid);
    const t = setTimeout(() => { try { process.kill(-p.pid, 'SIGKILL'); } catch { p.kill('SIGKILL'); } reject(new Error(`took over ${Math.round(timeoutMs / 1000)} s`)); }, timeoutMs);
    p.on('error', (e) => { clearTimeout(t); running.delete(p.pid); reject(e); });
    p.on('exit', (c, sig) => { clearTimeout(t); running.delete(p.pid); if (c === 0) resolve(); else reject(new Error(`exited ${c ?? sig}`)); });
  });
}

/// One leg's proof of the block in `inputFile`: '0x' for 'stub'.
export async function proveLeg(template, { leg, inputFile, publicValues, timeoutMs, env }) {
  if (template === 'stub') return '0x';
  const out = `${inputFile}.${leg}`;
  await runCommand(fill(template, { input: inputFile, out, publicValues }), { timeoutMs, env });
  const [proof = '', pv = ''] = readFileSync(out, 'utf8').trim().split('\n').map((s) => s.trim());
  if (!/^0x([0-9a-fA-F]{2})*$/.test(proof)) throw new Error(`the ${leg} prover wrote no proof`);
  if (pv.toLowerCase() !== String(publicValues).toLowerCase()) throw new Error(`the ${leg} prover committed other public values than the block`);
  return proof;
}

/// Both legs' proofs, in the verifiers' order (the hash leg first), proven at once from the same input.
export async function proveBoth({ ziren, sp1, input, publicValues, dir, height, timeoutMs, env }) {
  const inputFile = join(dir, `${height}.in`);
  // (what an earlier attempt at this height wrote is not this block's)
  for (const f of ['ziren', 'ziren.calls', 'sp1']) rmSync(`${inputFile}.${f}`, { force: true });
  writeFileSync(inputFile, bytesOf(input));
  const o = { inputFile, publicValues, timeoutMs, env };
  return Promise.all([proveLeg(ziren, { ...o, leg: 'ziren' }), proveLeg(sp1, { ...o, leg: 'sp1' })]);
}

/// What the hash leg's verifier checks a proof against: SHA-256 of the public values.
export const zirenDigest = (publicValues) => hexOf(sha256(bytesOf(publicValues)));

/// The hash leg's landing step: `command` ('builtin' runs `builtin()`; none: there is nothing to send first), after which `verified()` must read true.
export async function zirenLand({ command, proof, publicValues, verifier = '', dir, height, timeoutMs, env, builtin, verified }) {
  if (command === 'builtin') await builtin();
  else if (command) {
    const file = join(dir, `${height}.ziren-proof`);
    writeFileSync(file, `${proof}\n`);
    await runCommand(fill(command, { proof: file, digest: zirenDigest(publicValues), publicValues, verifier }), { timeoutMs, env });
  }
  if (verified && !(await verified())) throw new Error('the hash leg\'s verifier does not hold the proof after its landing step');
}
