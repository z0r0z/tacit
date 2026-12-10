// What the leader has followed from the chain (the forced queue, the deposits, the log it has read to), kept on disk across a restart.
//
// A forced entry's payload is up to 126,976 bytes and is fixed for its queue index, so it is written once to its own file
// (`forced/<index>`) and the index file (`follow.json`) lists only who posted each entry. Rewriting every payload on every pass
// cost seconds at 500 maximum-size entries and failed outright ("Invalid string length") past about 2,000 of them.
import { mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const isIndex = (n) => /^\d+$/.test(n);
const put = (path, text) => { writeFileSync(`${path}.tmp`, text); renameSync(`${path}.tmp`, path); };

export function followStore(dir) {
  const file = join(dir, 'follow.json');
  const bodies = join(dir, 'forced');
  // queue index → the payload its file holds. The same string object the leader holds, so a payload that did not change is told apart by identity.
  const written = new Map();
  let swept = false;

  /// Writes the payloads not on disk yet, then the index, then removes the payloads the index no longer lists (a crash in between leaves a file too many, never one too few).
  function save({ syncedTo, height, forced, deposits, young }) {
    mkdirSync(bodies, { recursive: true });
    for (const [i, e] of forced) {
      if (written.get(i) !== e.payload) put(join(bodies, String(i)), e.payload);
      written.set(i, e.payload);
    }
    put(file, JSON.stringify({ v: 2, syncedTo, height, forced: [...forced].map(([i, e]) => [i, { by: e.by }]), deposits: [...deposits], young: [...young] }));
    for (const i of [...written.keys()]) if (!forced.has(i)) { try { unlinkSync(join(bodies, String(i))); } catch { /* gone already */ } written.delete(i); }
    if (!swept) {
      swept = true;
      for (const n of readdirSync(bodies)) if (!(isIndex(n) && forced.has(Number(n)))) { try { unlinkSync(join(bodies, n)); } catch { /* gone already */ } }
    }
  }

  /// The index with every forced entry's payload put back, or null when there is none or a payload file is missing (the caller then reads the logs instead).
  /// A file written before payloads had their own files holds them inline: still read, and written out the new way on the next save.
  function load() {
    let f;
    try { f = JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
    const forced = [], fromFiles = [];
    for (const [i, e] of f.forced || []) {
      let payload = e?.payload;
      if (typeof payload !== 'string') {
        try { payload = readFileSync(join(bodies, String(i)), 'utf8'); } catch { return null; }
        fromFiles.push([i, payload]);
      }
      forced.push([i, { payload, by: e?.by }]);
    }
    for (const [i, payload] of fromFiles) written.set(i, payload);
    return { ...f, forced };
  }

  return { save, load };
}
