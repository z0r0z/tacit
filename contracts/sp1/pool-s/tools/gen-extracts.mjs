#!/usr/bin/env node
// Reading aids for the shared crate: the definitions the gate code reaches, cut out of the whole files.
//
// The three gate guests link `cxfer-core` in full, and a reviewer cannot read 17,000 lines of shared code for the
// ~60 items the gate reaches. This tool finds those items by NAME, to a fixed point, so nothing a gate item mentions
// is left out:
//   1. the seeds are every identifier in the entry files (non-test code of gate_*.rs, and the guests' main.rs);
//   2. an item of a shared file is reached when its name is a reached identifier (an `impl` block is named by the
//      type it is for, and comes with all of its methods);
//   3. a reached item's own identifiers are reached in turn.
// It follows module-qualified paths (`bitcoin::verify_header_chain`), method calls on reached types, constants and
// struct definitions, because it works on names and not on call syntax. That makes it an over-approximation: it can
// include an item that only shares a name with something the gate mentions, and never omits one that is mentioned by
// name. What it cannot see is an item reached only through a trait method on a type no entry file names, or through
// a macro that builds an identifier; `--report` prints the names it did not find so a reviewer can see what the
// closure did not resolve.
//
//   node gen-extracts.mjs --src <cxfer-core/src> --out <dir> [--commit <sha>]
//        [--entry gate_stream.rs,gate_scan.rs,...] [--entry-extra <more files, relative to --src>]
//        [--shared lib.rs,bitcoin.rs,eth_reflection.rs] [--require name,name,...] [--report]
//
// `--require` exits 1 if a named item is not in the output (for a checklist of items that must be shipped).
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';

const KEYWORDS = new Set(
  ('as break const continue crate else enum extern false fn for if impl in let loop match mod move mut pub ref return ' +
    'self Self static struct super trait true type unsafe use where while async await dyn').split(' '),
);

/// The source with comments, string and char literals blanked (newlines kept), so braces and identifiers in them
/// never count.
export function mask(src) {
  const out = src.split('');
  const n = src.length;
  let i = 0;
  const blank = (a, b) => {
    for (let k = a; k < b; k++) if (out[k] !== '\n') out[k] = ' ';
  };
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      let j = i;
      while (j < n && src[j] !== '\n') j++;
      blank(i, j);
      i = j;
    } else if (c === '/' && d === '*') {
      let depth = 1;
      let j = i + 2;
      while (j < n && depth > 0) {
        if (src[j] === '/' && src[j + 1] === '*') (depth++, (j += 2));
        else if (src[j] === '*' && src[j + 1] === '/') (depth--, (j += 2));
        else j++;
      }
      blank(i, j);
      i = j;
    } else if ((c === 'r' || (c === 'b' && d === 'r')) && /^b?r#*"/.test(src.slice(i, i + 12))) {
      const m = /^b?r(#*)"/.exec(src.slice(i, i + 12));
      const close = '"' + m[1];
      const start = i + m[0].length;
      const end = src.indexOf(close, start);
      const j = end < 0 ? n : end + close.length;
      blank(i, j);
      i = j;
    } else if (c === '"' || (c === 'b' && d === '"')) {
      let j = i + (c === 'b' ? 2 : 1);
      while (j < n && src[j] !== '"') j += src[j] === '\\' ? 2 : 1;
      j++;
      blank(i, j);
      i = j;
    } else if (c === "'") {
      // a char literal ('x', '\n', '\'') or a lifetime ('a): a literal closes within a few characters
      const m = /^'(\\.[^']*|[^\\'])'/.exec(src.slice(i, i + 12));
      if (m) {
        blank(i, i + m[0].length);
        i += m[0].length;
      } else i++;
    } else i++;
  }
  return out.join('');
}

const ITEM_RE =
  /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:(?:unsafe|async|const|extern(?:\s+"[^"]*")?)\s+)*(fn|const|static|struct|enum|type|impl|trait|mod|union|use|macro_rules!)(?:\b|(?<=!))/;

function identsOf(masked) {
  const s = new Set();
  for (const m of masked.matchAll(/[A-Za-z_][A-Za-z0-9_]*/g)) if (!KEYWORDS.has(m[0])) s.add(m[0]);
  return s;
}

/// The top-level items of a file: { kind, name, start, end (line numbers, 1-based inclusive), text, idents, test }.
export function parseItems(src) {
  const masked = mask(src);
  const lines = src.split('\n');
  const mlines = masked.split('\n');
  const items = [];
  let depth = 0;
  let i = 0;
  let pendingStart = null; // first line of the attributes / doc comments in front of the next item
  let pendingTest = false;
  while (i < mlines.length) {
    const ml = mlines[i];
    if (depth === 0) {
      const t = ml.trim();
      const raw = lines[i].trim();
      if (t === '' && raw === '') {
        pendingStart = null;
        pendingTest = false;
        i++;
        continue;
      }
      if (t === '' && raw.startsWith('//')) {
        if (pendingStart === null) pendingStart = i;
        i++;
        continue;
      }
      if (t.startsWith('#')) {
        if (pendingStart === null) pendingStart = i;
        if (/cfg\s*\(\s*test\s*\)/.test(t)) pendingTest = true;
        // an attribute may span lines: consume to its closing bracket
        let b = 0;
        let j = i;
        for (; j < mlines.length; j++) {
          for (const ch of mlines[j]) b += ch === '[' ? 1 : ch === ']' ? -1 : 0;
          if (b <= 0) break;
        }
        i = j + 1;
        continue;
      }
      const m = ITEM_RE.exec(ml);
      if (m) {
        const start = pendingStart ?? i;
        // end: the `;` at depth 0, or the close of the first `{` block
        let paren = 0;
        let brace = 0;
        let sawBrace = false;
        let j = i;
        let end = -1;
        let body = '';
        scan: for (; j < mlines.length; j++) {
          for (const ch of mlines[j]) {
            if (ch === '(' || ch === '[') paren++;
            else if (ch === ')' || ch === ']') paren--;
            else if (ch === '{') (brace++, (sawBrace = true));
            else if (ch === '}') {
              brace--;
              if (brace === 0 && paren === 0 && sawBrace) {
                // `struct S {..}` / `fn f() {..}` / `impl .. {..}` end here, but a const initialised with a block
                // or a type with a where-clause continues to its `;`; those do not end on `}` before the `;`
                if (m[1] === 'const' || m[1] === 'static' || m[1] === 'type') continue;
                end = j;
                break scan;
              }
            } else if (ch === ';' && paren === 0 && brace === 0) {
              end = j;
              break scan;
            }
          }
        }
        if (end < 0) end = mlines.length - 1;
        const head = mlines.slice(i, end + 1).join('\n');
        let name = null;
        const kind = m[1];
        if (kind === 'impl') {
          // `impl<T> Trait for Type<..> {` names the type; `impl Type {` too
          const h = head.slice(0, head.indexOf('{') < 0 ? head.length : head.indexOf('{')).replace(/<[^<>]*(<[^<>]*>[^<>]*)*>/g, ' ');
          const f = /\bfor\s+&?\s*([A-Za-z_][A-Za-z0-9_]*)/.exec(h);
          const t2 = /\bimpl\s+&?\s*([A-Za-z_][A-Za-z0-9_]*)/.exec(h);
          name = f ? f[1] : t2 ? t2[1] : null;
        } else if (kind === 'macro_rules!') {
          name = /macro_rules!\s*([A-Za-z_][A-Za-z0-9_]*)/.exec(head)?.[1] ?? null;
        } else {
          name = new RegExp(`\\b${kind}\\s+([A-Za-z_][A-Za-z0-9_]*)`).exec(head)?.[1] ?? null;
        }
        const isTestMod = kind === 'mod' && name && /(^|_)tests?$|_tests$/.test(name);
        items.push({
          kind,
          name,
          start: start + 1,
          end: end + 1,
          text: lines.slice(start, end + 1).join('\n'),
          idents: identsOf(mlines.slice(start, end + 1).join('\n')),
          test: pendingTest || isTestMod,
          implTarget: kind === 'impl',
        });
        pendingStart = null;
        pendingTest = false;
        i = end + 1;
        continue;
      }
      // anything else at depth 0 (a stray line): reset
      pendingStart = null;
      pendingTest = false;
    }
    for (const ch of ml) depth += ch === '{' ? 1 : ch === '}' ? -1 : 0;
    i++;
  }
  return items;
}

/// The closure: which items of `shared` (a map file -> items) the `entry` identifier set reaches.
export function closure(entryIdents, shared) {
  const reached = new Set(entryIdents);
  const picked = new Map(); // file -> Set of item indices
  for (const f of Object.keys(shared)) picked.set(f, new Set());
  const byName = new Map(); // name -> [{file, idx}]
  for (const [f, items] of Object.entries(shared)) {
    items.forEach((it, idx) => {
      if (it.test || !it.name) return;
      if (!byName.has(it.name)) byName.set(it.name, []);
      byName.get(it.name).push({ f, idx });
    });
  }
  const queue = [...reached];
  while (queue.length) {
    const id = queue.pop();
    for (const { f, idx } of byName.get(id) ?? []) {
      if (picked.get(f).has(idx)) continue;
      picked.get(f).add(idx);
      for (const x of shared[f][idx].idents) {
        if (!reached.has(x)) {
          reached.add(x);
          queue.push(x);
        }
      }
    }
  }
  return { picked, reached };
}

function arg(argv, name) {
  const i = argv.indexOf(name);
  return i < 0 ? null : argv[i + 1];
}

export function run(argv) {
  const src = arg(argv, '--src');
  const out = arg(argv, '--out');
  if (!src || !out) throw new Error('usage: gen-extracts.mjs --src <cxfer-core/src> --out <dir> [--commit <sha>] [--require a,b]');
  const commit = arg(argv, '--commit') ?? '(commit not given)';
  const shared = (arg(argv, '--shared') ?? 'lib.rs,bitcoin.rs,eth_reflection.rs').split(',');
  const entries = (arg(argv, '--entry') ?? 'gate_stream.rs,gate_scan.rs,gate_relay.rs,gate_reflection.rs,gate_mint.rs,gate_mirror.rs').split(',');
  const extra = (arg(argv, '--entry-extra') ?? '../../relay/src/main.rs,../../mint/src/main.rs,../../eth-reflection/src/main.rs').split(',').filter(Boolean);
  const entryIdents = new Set();
  for (const f of [...entries, ...extra]) {
    const p = join(src, f);
    if (!existsSync(p)) continue;
    for (const it of parseItems(readFileSync(p, 'utf8'))) if (!it.test) for (const x of it.idents) entryIdents.add(x);
  }
  const parsed = {};
  for (const f of shared) parsed[f] = parseItems(readFileSync(join(src, f), 'utf8'));
  const { picked, reached } = closure(entryIdents, parsed);

  mkdirSync(out, { recursive: true });
  const names = [];
  for (const f of shared) {
    const idxs = [...picked.get(f)].sort((a, b) => a - b);
    let body =
      `// Pool S audit package: EXTRACTS from ${f} at commit ${commit}.\n` +
      `// Reading aid only. The authority is the pinned commit and the whole-file sha256.\n` +
      `// Every item of ${f} whose NAME is reached from the gate modules and guests, to a fixed point (gen-extracts.mjs):\n` +
      `// it follows module-qualified paths, methods of reached types and constants, so it can include an item that only\n` +
      `// shares a name with something the gate mentions, and does not omit one the gate mentions by name.\n\n`;
    for (const idx of idxs) {
      const it = parsed[f][idx];
      names.push(`${f}:${it.name}`);
      body += `// ===== ${f}:${it.start}-${it.end}  (${it.name}${it.implTarget ? ' impl' : ''}) =====\n${it.text}\n\n`;
    }
    writeFileSync(join(out, `EXTRACTS_${basename(f, '.rs')}.rs`), body);
  }
  const have = new Set(names.map((x) => x.split(':')[1]));
  const req = (arg(argv, '--require') ?? '').split(',').filter(Boolean);
  const missing = req.filter((r) => !have.has(r));
  if (argv.includes('--report')) {
    const all = new Set(Object.values(parsed).flat().filter((it) => !it.test && it.name).map((it) => it.name));
    const unresolved = [...entryIdents].filter((x) => !all.has(x) && /^[a-z_][a-z0-9_]{5,}$/.test(x)).sort();
    console.log(`${names.length} items in ${shared.length} files; ${unresolved.length} lowercase names not found in the shared files (locals, methods and external crates):`);
    console.log(unresolved.join(' '));
  }
  return { names, missing, reached };
}

if (process.argv[1] && process.argv[1].endsWith('gen-extracts.mjs')) {
  const { names, missing } = run(process.argv.slice(2));
  console.log(`${names.length} items extracted`);
  if (missing.length) {
    console.error('missing required items: ' + missing.join(', '));
    process.exit(1);
  }
}
