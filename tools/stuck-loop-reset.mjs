// Clears a halted stuck TAC loop (fastbridge-lp/lib/stuck-loop.mjs), the documented way out of a halt instead of editing data/upkeep/stuck-loop.json by hand.
// Stop the daemon first: the loop and this tool must not write the record at the same time.
//
//   node tools/stuck-loop-reset.mjs <data dir>                         show the record's halt, journal and held records; change nothing
//   node tools/stuck-loop-reset.mjs <data dir> --yes                   clear the halt
//   node tools/stuck-loop-reset.mjs <data dir> --yes --drop-pending    also move an unresolved journal entry to `unbooked` (kept, not deleted)
//   node tools/stuck-loop-reset.mjs <data dir> --yes --release <txid:vout>   also let a held-back note (late sale, quarantined, bought) be offered again
//
// It never removes a record of money not yet booked (open, closing, sales, unbooked), and the reset itself is written to the record's `resets`.
import { resolve } from 'node:path';
import { makeFileStore } from '../fastbridge-lp/lib/store.mjs';
import { resetStuckState } from '../fastbridge-lp/lib/stuck-loop.mjs';

const args = process.argv.slice(2);
const dir = args.find((a) => !a.startsWith('--') && !/^[0-9a-f]{64}:\d+$/i.test(a));
if (!dir) { console.error('usage: node tools/stuck-loop-reset.mjs <data dir> [--yes] [--drop-pending] [--release <txid:vout>]...'); process.exit(2); }
const release = args.flatMap((a, i) => (a === '--release' && args[i + 1] ? [args[i + 1]] : []));
const kv = makeFileStore(resolve(dir, 'upkeep'));
const st = await kv.get('stuck-loop');
if (!st) { console.error(`no stuck-loop record under ${resolve(dir, 'upkeep')}`); process.exit(1); }
const n = (k) => (Array.isArray(st[k]) ? st[k].length : 0);
console.log(JSON.stringify({ halted: st.halted || null, pending: st.pending ? { action: st.pending.action, note: st.pending.note, at: st.pending.at } : null,
  open: n('open'), closing: n('closing'), sales: n('sales'), lateSales: n('lateSales'), unbooked: n('unbooked'), quarantined: n('quarantined'), bought: n('bought') }, null, 2));
if (!args.includes('--yes')) { console.log('nothing changed: add --yes to clear the halt'); process.exit(0); }
const { state, done } = resetStuckState(st, { dropPending: args.includes('--drop-pending'), release });
await kv.put({ ...state, id: 'stuck-loop' });
console.log('reset:', JSON.stringify(done));
