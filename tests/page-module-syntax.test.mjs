// Every inline <script type="module"> of the pages listed parses (node --check), so a broken edit of a page's own script fails here, before the page
// stops working in a browser with nothing in the console.
//   node tests/page-module-syntax.test.mjs
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const PAGES = ['pay/eth/index.html', 'pay/index.html', 'index.html', 'tac/index.html', 'spx/index.html', 'pepe/index.html', 'tac/tide/index.html'];
const dir = mkdtempSync(join(tmpdir(), 'page-syntax-'));
let bad = 0;
try {
  for (const p of PAGES) {
    const html = readFileSync(new URL(`../dapp/${p}`, import.meta.url), 'utf8');
    const mods = [...html.matchAll(/<script type="module"[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).filter((t) => t.trim());
    mods.forEach((src, i) => {
      const f = join(dir, `${p.replace(/\W/g, '_')}-${i}.mjs`);
      writeFileSync(f, src);
      try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); console.log(`ok   ${p} module ${i + 1}`); }
      catch (e) { bad++; console.log(`FAIL ${p} module ${i + 1}: ${String(e.stderr || e.message).split('\n').slice(0, 5).join(' | ')}`); }
    });
  }
} finally { rmSync(dir, { recursive: true, force: true }); }
process.exit(bad ? 1 : 0);
