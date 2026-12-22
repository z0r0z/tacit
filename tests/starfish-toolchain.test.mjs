// The build inputs a reproducible v2 release names agree: contracts/starfish/programs/toolchain.json (forge, solc, the forge libraries' tags and commits)
// is what foundry.toml compiles with and what CI installs (contracts-ci.yml and starfish-solidity.yml). Reads files only.
//   node tests/starfish-toolchain.test.mjs
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const tc = JSON.parse(readFileSync(join(ROOT, 'contracts/starfish/programs/toolchain.json'), 'utf8'));
const foundry = readFileSync(join(ROOT, 'contracts/starfish/foundry.toml'), 'utf8');
const ci = readFileSync(join(ROOT, '.github/workflows/contracts-ci.yml'), 'utf8');
assert.equal(/^solc = "([^"]+)"/m.exec(foundry)?.[1], tc.solc, 'foundry.toml solc is the toolchain\'s');
assert.match(readFileSync(join(ROOT, 'contracts/starfish/src/TacitBlocksV2.sol'), 'utf8'), new RegExp(`pragma solidity ${tc.solc.replace(/\./g, '\\.')};`), 'the chain contract pins the toolchain\'s solc');
for (const [name, l] of Object.entries(tc.libs)) {
  assert.match(l.commit, /^[0-9a-f]{40}$/, `${name}: a full commit`);
  assert.ok(ci.includes(`--branch ${l.tag} ${l.repo} lib/${name}`), `CI installs ${name} ${l.tag} from ${l.repo}`);
}
assert.ok(new RegExp(`version: ${tc.forge.replace(/\./g, '\\.')}\\b`).test(ci), `CI runs forge ${tc.forge}`);
// Check the active installer lines, including exact commits rather than only release tags.
const workflow = readFileSync(join(ROOT, '.github/workflows/starfish-solidity.yml'), 'utf8');
const lines = workflow.split('\n').map(line => line.trim());
assert.deepStrictEqual(lines.filter(line => line.startsWith('version:')), [`version: ${tc.forge}`], 'Starfish CI Forge version');
assert.deepStrictEqual(lines.filter(line => line.startsWith('bash contracts/ci-install-solc.sh')), [`bash contracts/ci-install-solc.sh ${tc.solc}`], 'Starfish CI solc version');
const installs = Object.entries(tc.libs).map(([name, lib]) => {
  assert.ok(lib.repo.startsWith('https://github.com/'), `${name}: GitHub repository`);
  return `fetch_lib ${name} ${lib.repo.slice('https://github.com/'.length)} ${lib.commit}`;
});
assert.deepStrictEqual(lines.filter(line => line.startsWith('fetch_lib ')).sort(), installs.sort(), 'Starfish CI library repositories and commits');

const remap = /remappings = \[([^\]]*)\]/.exec(foundry)[1];
for (const name of Object.keys(tc.libs)) assert.ok(remap.includes(`${name}/=../lib/${name}/`), `foundry.toml remaps ${name} into ../lib`);
console.log('starfish toolchain: all passed');
