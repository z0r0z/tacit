// Files the browser may keep for good: the site's JS and CSS that are only ever loaded by a ?cb=<hash of their bytes> URL, which changes whenever the file does. The page (HTML)
// stays revalidated, so a change reaches visitors at once; a file whose bytes did not change is not asked for again (a repeat visit makes no request for it at all).
//
// A header rule is by PATH, not by URL, so a file is only safe when every place that loads it names it with ?cb=. A file referenced bare anywhere (an import, a script tag, a
// worker, a service worker's list) is left out, and so is anything under a directory other sites or forks load by plain path.
//   node tools/immutable-headers.mjs            what would be added (changes nothing)
//   node tools/immutable-headers.mjs --apply    adds the rules the static site does not have yet, through Render's API (like tools/site-isolation-headers.mjs)
// Run `node build/build.mjs` first: a reference whose ?cb= is not the file's current hash stops the run.
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const IMMUTABLE = 'public, max-age=31536000, immutable';
// loaded by plain path by other sites, forks and the isolation rules, or kept out of the cache-bust scheme
const LEFT_OUT = /^\/(weld|classic|evm-pool|kit|vendor|circuits|btc-pool|admin)(\/|$)/;
const REF = /(["'`(])((?:\/|\.\/|\.\.\/)[\w./-]+\.(?:js|css))(\?cb=([A-Za-z0-9_-]+))?(?=["'`)])/g;
const walk = (d) => readdirSync(d).flatMap((n) => { const p = join(d, n); return n === 'node_modules' || n === '.git' ? [] : statSync(p).isDirectory() ? walk(p) : [p]; });

// -> { paths: [...], stale: [...] } for a site folder: the files safe to keep, and any reference with a hash that is not the file's current one (the file it names is left out:
// a URL whose hash never changes cannot be kept for good)
export function immutablePaths(root, { extraBare = [] } = {}) {
  const hash = (p) => createHash('sha256').update(readFileSync(join(root, p))).digest('hex').slice(0, 8);
  const refs = new Map(), stale = [], badTarget = new Set();
  for (const f of walk(root).filter((x) => /\.(js|mjs|html|css)$/.test(x))) {
    const rel = '/' + relative(root, f), dir = dirname(rel) === '/' ? '/' : dirname(rel) + '/';
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(REF)) {
      if (/\[(?:href|src)[*^$|~]?=$/.test(src.slice(Math.max(0, m.index - 8), m.index))) continue;      // a CSS selector that names the path loads nothing
      let p = m[2];
      if (!p.startsWith('/')) { const out = []; for (const x of (dir + p).split('/')) { if (x === '..') out.pop(); else if (x !== '.' && x !== '') out.push(x); } p = '/' + out.join('/'); }
      if (!existsSync(join(root, p))) continue;
      const r = refs.get(p) || { cb: 0, bare: 0 };
      if (m[4]) { r.cb++; if (m[4] !== hash(p)) { stale.push(`${rel} names ${p}?cb=${m[4]} but its hash is ${hash(p)}`); badTarget.add(p); } } else r.bare++;
      refs.set(p, r);
    }
  }
  const bare = new Set([...extraBare, ...badTarget]);
  const paths = [...refs].filter(([p, r]) => r.cb > 0 && r.bare === 0 && !bare.has(p) && !LEFT_OUT.test(p)).map(([p]) => p).sort();
  return { paths, stale };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', 'dapp');
  // names that the build, the tools or the worker mention by plain path are not loaded by pages, but a rule is by path: keep them out as well
  const outer = new Set();
  const skip = /(^|\/)(node_modules|\.git|contracts\/lib|contracts\/out|contracts\/cache|build\/out|tests|dapp)(\/|$)/;
  const here = join(ROOT, '..');
  const files = walk(here).filter((f) => !skip.test(relative(here, f)) && /\.(js|mjs|sh|md|yaml|yml|rs)$/.test(f) && statSync(f).size < 2e6);
  const { paths, stale } = immutablePaths(ROOT);
  // a few odd references are left out with a note; many means the build has not been run
  if (stale.length > 25) { console.error(`${stale.length} references carry a hash that is not their file's: run node build/build.mjs first.\n  ${stale.slice(0, 8).join('\n  ')}`); process.exit(1); }
  if (stale.length) console.log(`Left out, because a reference names a hash that is not the file's current one:\n  ${stale.join('\n  ')}`);
  for (const f of files) { const src = readFileSync(f, 'utf8'); for (const p of paths) { let i = src.indexOf(p); while (i >= 0) { if (src.slice(i + p.length, i + p.length + 4) !== '?cb=' && /["'`\s(=:]/.test(src[i - 1] || ' ')) { outer.add(p); break; } i = src.indexOf(p, i + 1); } } }
  const rules = paths.filter((p) => !outer.has(p)).map((p) => [p, 'Cache-Control', IMMUTABLE]);
  console.log(`${rules.length} files can be kept for good (${paths.length - rules.length} more are named by plain path in a tool or the worker and are left out).`);
  if (!process.argv.includes('--apply')) { console.log(rules.slice(0, 12).map((r) => '  ' + r[0]).join('\n') + (rules.length > 12 ? `\n  ... and ${rules.length - 12} more\nNothing changed. Add --apply to add the rules the site does not have yet.` : '')); process.exit(0); }
  const { execFileSync } = await import('node:child_process');
  const SITE = 'srv-d7tt961j2pic7399utag';
  const key = execFileSync('security', ['find-generic-password', '-s', 'tacit-render-api-key', '-w'], { encoding: 'utf8' }).trim();
  const api = (method, body, query = '') => fetch(`https://api.render.com/v1/services/${SITE}/headers${query}`, { method, headers: { authorization: `Bearer ${key}`, accept: 'application/json', 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  const existing = [];
  for (let cursor = ''; ;) {
    const page = await (await api('GET', null, `?limit=100${cursor && `&cursor=${encodeURIComponent(cursor)}`}`)).json().catch(() => []);
    if (!Array.isArray(page) || !page.length) break;
    existing.push(...page.map((x) => x.header ?? x.headerRule ?? x));
    cursor = page[page.length - 1].cursor;
    if (page.length < 100 || !cursor) break;
  }
  // Render's API answers 429 after a burst: go slowly, wait and try again when it does, and count what could not be added apart from what was already there
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let added = 0, there = 0, failed = 0;
  for (const [path, name, value] of rules) {
    if (existing.some((h) => h.path === path && String(h.name).toLowerCase() === name.toLowerCase() && h.value === value)) { there++; continue; }
    let r = null;
    for (let tries = 0; tries < 6; tries++) {
      r = await api('POST', { path, name, value });
      if (r.status !== 429) break;
      await sleep(Number(r.headers.get('retry-after')) * 1000 || 3000 * (tries + 1));
    }
    if (!r.ok) { failed++; console.log(r.status, path, (await r.text()).slice(0, 120)); continue; }
    added++;
    await sleep(400);
  }
  console.log(`added ${added}, already there ${there}, not added ${failed}${failed ? ' (run it again: it adds only what is missing)' : ''}`);
}
