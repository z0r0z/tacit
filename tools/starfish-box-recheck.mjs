// Looks again at the Starfish box credits in a COPY of the points-starfish database, under the rule in lib/points-starfish-service.js (a transfer pays for
// a deposit only if it moved the deposit's own asset, no later than the deposit, and nearly all of its amount). Reports by default; --apply writes.
//   ETH_RPC_URL=<node> POINTS_STARFISH_EXCLUDE_FILE=<private list> node tools/starfish-box-recheck.mjs <db copy> [--apply]
// Run it on a copy, and put the copy back only after reading the report: a day that was paid keeps what it was paid from, so a deposit the report moves
// from one address to another in a day already paid needs a decision first. Boxes the explorer credited are dropped and worked out again by the service.
import Database from '../worker-relay/node_modules/better-sqlite3/lib/index.js';
import { createPublicClient, http } from '../worker-relay/node_modules/viem/_esm/index.js';
import { mainnet } from '../worker-relay/node_modules/viem/_esm/chains/index.js';
const { createStarfish, loadExcluded } = await import('../worker-relay/src/lib/points-starfish-service.js');
const { parseParams } = await import('../worker-relay/src/lib/points-starfish.js');

const [path, ...flags] = process.argv.slice(2);
if (!path || !process.env.ETH_RPC_URL) { console.error('usage: ETH_RPC_URL=... POINTS_STARFISH_EXCLUDE_FILE=... node tools/starfish-box-recheck.mjs <db copy> [--apply]'); process.exit(2); }
const sf = createStarfish({
  db: new Database(path), client: createPublicClient({ chain: mainnet, transport: http(process.env.ETH_RPC_URL) }),
  params: parseParams(process.env.POINTS_STARFISH_PARAMS), excluded: loadExcluded({ file: process.env.POINTS_STARFISH_EXCLUDE_FILE, inline: process.env.POINTS_STARFISH_EXCLUDE }),
});
const apply = flags.includes('--apply');
const rep = await sf.recheckBoxes({ apply });
const n = (v) => rep.claims.filter((c) => c.verdict === v).length;
console.log(`${apply ? 'APPLIED' : 'dry run'}: ${rep.claims.length} claims (ok ${n('ok')}, invalid ${n('invalid')}, explorer to redo ${n('rederive')}, could not read ${n('unknown')})`);
console.log(`${rep.deposits.length} deposits change payer:`);
for (const d of rep.deposits) console.log(`  day ${d.day} block ${d.block}:${d.logIndex} box ${d.box}  ${d.from} -> ${d.to ?? '(no one)'}`);
console.log(`${rep.binds.length} binds on boxes that have deposited (check by hand: was the box already funded when the bind was made?):`);
for (const b of rep.binds) console.log(`  box ${b.box} -> ${b.address}  bound ${b.boundAt}  first deposit ${b.depositTime} (block ${b.depositBlock})`);
if (apply) console.log('Now let the service run a cycle (it works the dropped explorer claims out again), then read /starfish.');
