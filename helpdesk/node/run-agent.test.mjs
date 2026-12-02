// node node/run-agent.test.mjs -- the big-model node's launcher decides what to run from the hardware, in a dry run (nothing is downloaded or started)
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const HERE = path.dirname(new URL(import.meta.url).pathname), SH = path.join(HERE, 'run-agent.sh');
let fails = 0; const check = (n, c, x = '') => { console.log((c ? 'ok   ' : 'FAIL ') + n + (x ? '  ' + x : '')); if (!c) fails++; };
const MINER = '0x' + 'ab'.repeat(20);
const run = (hw, env = {}) => spawnSync('bash', [SH], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DRY_RUN: '1', MINER, HW_JSON: JSON.stringify(hw), ...env } });
const plan = (r) => r.stdout.split('\n').filter((l) => l.startsWith('plan: llama-server'))[0] || '';

const syn = spawnSync('bash', ['-n', SH], { encoding: 'utf8' });
check('the script parses', syn.status === 0, syn.stderr);

const win = run({ ram: 96, vram: 6, cores: 16, os: 'windows', arch: 'x64', unified: false });
check('a 6 GB GPU with 96 GB of RAM: attention on the GPU, the experts in RAM, and the measured flags', win.status === 0 && /--n-cpu-moe 99/.test(plan(win)) && /-ngl 99/.test(plan(win)) && /--jinja/.test(plan(win)) && /-b 2048 -ub 2048/.test(plan(win)) && /-c 32768/.test(plan(win)) && /-fa on/.test(plan(win)) && /-t 8 /.test(plan(win)), plan(win));
check('the plan names the model the help desk expects, and takes agent turns only', /qwen3\.6-35b-a3b-ud-q4_k_xl/.test(win.stdout) && /KINDS=agent /.test(win.stdout) && /--host 127\.0\.0\.1/.test(plan(win)), win.stdout);
const big = run({ ram: 64, vram: 24, cores: 16, os: 'linux', arch: 'x64', unified: false });
check('a 24 GB GPU holds the whole model: no experts moved to RAM', big.status === 0 && /-ngl 99/.test(plan(big)) && !/--n-cpu-moe/.test(plan(big)), plan(big));
const mac = run({ ram: 64, vram: 0, cores: 12, os: 'darwin', arch: 'arm64', unified: true });
check('Apple silicon uses its unified memory', mac.status === 0 && /-ngl 99/.test(plan(mac)) && !/--n-cpu-moe/.test(plan(mac)) && /Apple silicon/.test(mac.stdout), plan(mac));
const cpu = run({ ram: 32, vram: 0, cores: 8, os: 'linux', arch: 'x64', unified: false });
check('no GPU: it runs on the CPU and says that is slow', cpu.status === 0 && /-ngl 0/.test(plan(cpu)) && /slow/.test(cpu.stdout), plan(cpu));
check('threads are half the cores, at least 4 and at most 16', /-t 4 /.test(plan(run({ ram: 32, vram: 0, cores: 4, os: 'linux', arch: 'x64', unified: false }))) && /-t 16 /.test(plan(run({ ram: 256, vram: 0, cores: 128, os: 'linux', arch: 'x64', unified: false }))) && /-t 12 /.test(plan(run({ ram: 64, vram: 0, cores: 24, os: 'linux', arch: 'x64', unified: false }))));
check('THREADS overrides', /-t 6 /.test(plan(run({ ram: 64, vram: 0, cores: 24, os: 'linux', arch: 'x64', unified: false }, { THREADS: '6' }))));
const small = run({ ram: 16, vram: 0, cores: 8, os: 'darwin', arch: 'arm64', unified: true });
check('a machine with too little memory is refused, with the reason and where to go instead', small.status === 1 && /needs about 30 GB/.test(small.stderr) && /run\.sh/.test(small.stderr), small.stderr);
const edge = run({ ram: 29, vram: 6, cores: 8, os: 'windows', arch: 'x64', unified: false });
check('29 GB is refused and 30 GB is not', edge.status === 1 && run({ ram: 30, vram: 6, cores: 8, os: 'windows', arch: 'x64', unified: false }).status === 0);
const noMiner = spawnSync('bash', [SH], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, DRY_RUN: '1', MINER: 'nope', HW_JSON: '{"ram":96,"vram":6,"cores":16}' } });
check('without a valid address it says so and stops', noMiner.status === 1 && /MINER/.test(noMiner.stderr));
check('KINDS can be changed by the operator', /KINDS=agent,scan /.test(run({ ram: 96, vram: 6, cores: 16, os: 'linux', arch: 'x64', unified: false }, { KINDS: 'agent,scan' }).stdout));
// ---- reading screenshots is opt-in: VISION=1 adds the model's vision file to the plan, the --mmproj flag to the server and 'vision' to what the worker takes
{ const HW = { ram: 96, vram: 6, cores: 16, os: 'linux', arch: 'x64', unified: false }, off = run(HW), on = run(HW, { VISION: '1' }), vis = run(HW, { VISION: '1', KINDS: 'vision' });
  check('without VISION=1 nothing about pictures is in the plan: no vision file, no --mmproj, and the worker takes agent turns only', !/mmproj/.test(off.stdout) && !/vision/.test(off.stdout) && /KINDS=agent /.test(off.stdout), off.stdout);
  check('with VISION=1 the plan names the vision file, where it is fetched from and its pinned SHA-256, starts the server with --mmproj pointing at it, and the worker takes agent turns and pictures', on.status === 0 && /plan: vision file \S+\/mmproj\.gguf \(0\.9 GB\), fetched from https:\/\/huggingface\.co\/unsloth\/Qwen3\.6-35B-A3B-GGUF\/resolve\/main\/mmproj-F16\.gguf, sha256 8971ee4f331ff0a4c609374f32984b3d4e6dc086c0aa35f1d637fad1829e887f\n/.test(on.stdout) && / --mmproj \S+\/mmproj\.gguf --image-min-tokens 1024$/.test(plan(on)) && /KINDS=agent,vision /.test(on.stdout), on.stdout);
  check('the rest of the plan is the same with VISION=1 (the measured flags are untouched) and an operator\'s KINDS still wins', plan(on).replace(/ --mmproj \S+ --image-min-tokens 1024$/, '') === plan(off) && /KINDS=vision /.test(vis.stdout));
  check('the plan says how much free disk the node needs: 26000 MB, and 27000 with the vision file', /free disk needed 26000 MB/.test(off.stdout) && /free disk needed 27000 MB/.test(on.stdout), off.stdout.split('\n')[0]);
  check('VISION=0 or anything but 1 is off', !/mmproj/.test(run(HW, { VISION: '0' }).stdout) && !/mmproj/.test(run(HW, { VISION: 'yes' }).stdout)); }
console.log(fails ? `${fails} FAILED` : 'run-agent: all tests passed'); process.exit(fails ? 1 : 0);
