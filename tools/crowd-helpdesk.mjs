// The helpdesk has an append-only ledger. Unlike the prover feeds it has no 400
// retention boundary. Never interpret an unavailable day as an empty one.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const url = 'https://tacit-helpdesk.onrender.com/helpdesk/credits';
// Detect accidental cache corruption. Trust still comes from the main-branch workflow.
const digest = (saved, row) => createHash('sha256').update(JSON.stringify([url, saved, row])).digest('hex');
const retryable = new Set([408, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524]);
const valid = (row, day) => row?.day === day && typeof row.over === 'boolean'
  && Array.isArray(row.miners) && row.miners.every(m => typeof m?.miner === 'string'
    && /^0x[0-9a-f]{40}$/i.test(m.miner) && Number.isFinite(m.points) && m.points > 0)
  && new Set(row.miners.map(m => m.miner.toLowerCase())).size === row.miners.length;

async function readDay(day, { request, wait, random }) {
  const endpoint = url + '?day=' + day;
  for (let attempt = 1; ; attempt++) {
    let transient = true;
    try {
      const res = await request(endpoint, { signal: AbortSignal.timeout(30000) });
      if (!res.ok) {
        transient = retryable.has(res.status);
        await res.body?.cancel().catch(() => {});
        throw Error('HTTP ' + res.status);
      }
      const row = await res.json();
      if (!valid(row, day)) throw Error('invalid credits');
      return { day, over: row.over, miners: row.miners.map(({ miner, points }) => ({ miner, points })) };
    } catch (error) {
      if (!transient || attempt === 5) throw Error(`${endpoint} failed after ${attempt} attempt(s): ${error.message}`);
      await wait(2000 * 2 ** (attempt - 1) + Math.floor(random() * 1000));
    }
  }
}

// Each file is an independent checkpoint. Cache failures only cost a live read.
// Stagger expiry so the whole history does not need refreshing on one day.
export async function helpdeskCredits(today, {
  dir = process.env.CROWD_HELPDESK_CACHE, request = fetch, wait = sleep, random = Math.random,
} = {}) {
  const points = new Map();
  let hits = 0, reads = 0;
  for (let day = today, quiet = 0; quiet < 12 && day > today - 1000; day--) {
    const file = dir && day < today && join(dir, day + '.json');
    let row;
    if (file) {
      try {
        const c = JSON.parse(readFileSync(file, 'utf8'));
        if (c.source === url && Number.isInteger(c.saved) && c.saved > day && c.saved <= today
          && today - c.saved < 24 + day % 7 && valid(c.row, day) && c.row.over && c.row.miners.length
          && c.digest === digest(c.saved, c.row)) row = c.row;
      } catch { /* absent or unreadable: fetch again */ }
    }
    if (row) hits++;
    else {
      reads++;
      row = await readDay(day, { request, wait, random });
      if (file && row.over && row.miners.length) {
        try {
          mkdirSync(dir, { recursive: true });
          const tmp = file + '.' + process.pid + '.tmp';
          writeFileSync(tmp, JSON.stringify({ source: url, saved: today, row, digest: digest(today, row) }), { flag: 'wx' });
          renameSync(tmp, file);
        } catch (e) { console.warn('Crowd: cannot cache helpdesk day', day, e.code); }
      }
      if (row.miners.length) await wait(200);
    }
    if (!row.miners.length) { quiet++; continue; }
    quiet = 0;
    for (const { miner, points: n } of row.miners) {
      const a = miner.toLowerCase();
      points.set(a, (points.get(a) || 0) + n);
    }
  }
  console.log('Crowd helpdesk days:', reads, 'live,', hits, 'cached');
  return points;
}
