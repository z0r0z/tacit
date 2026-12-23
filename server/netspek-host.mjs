// Optional: the team's private pidgin ("netspek"). Its translator and glossary are NOT in this repository (they are private): the host puts them on this service as secret files (Render:
// Secret Files), in NETSPEK_DIR (default /etc/secrets): `netspek.mjs` and `glossary.json`. When both are there and the translator checks out, env.netspek = { encode(text) } and the review
// channel's reports and the code agent's pull requests are written through it; when they are not, env.netspek is null and every text stays plain. Nothing here prints a word of the glossary
// or of any text, and nothing here is reachable from outside: the only way to it is the secret-protected POST /pr-agent/netspek (worker/src/pr-agent.js netspekText).
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// -> { encode(text) -> string | null } or null. encode gives null for anything it cannot write as plain ASCII, so a caller keeps its own text.
export async function loadNetspek(dir = '/etc/secrets', log = console.log) {
  try {
    const file = path.join(dir, 'netspek.mjs');
    if (!fs.existsSync(file) || !fs.existsSync(path.join(dir, 'glossary.json'))) { log('[tacit-api] netspek: off (no files)'); return null; }
    const m = await import(pathToFileURL(file).href);
    if (typeof m.toNetspek !== 'function') { log('[tacit-api] netspek: off (no translator in the module)'); return null; }
    const plainAscii = typeof m.nonAscii === 'function' ? (s) => m.nonAscii(s).length === 0 : (s) => /^[\t\n\x20-\x7e]*$/.test(s);
    // (a zero-width space is what the pull request text puts after an @ or a # so that nothing is mentioned or linked: it is taken out here, and the caller puts it back on what comes out)
    const encode = (text) => { const out = m.toNetspek(String(text ?? '').replace(/\u200b/g, '')); return typeof out === 'string' && out.trim() && plainAscii(out) ? out : null; };
    if (encode('the change was checked and it passed') === null) { log('[tacit-api] netspek: off (the self-check failed)'); return null; }
    log('[tacit-api] netspek: on');
    return { encode };
  } catch (e) { log(`[tacit-api] netspek: off (${String(e?.code || e?.name || 'error').slice(0, 40)})`); return null; }
}
