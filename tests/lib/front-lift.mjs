// Named top-level declarations of the real dapp/front/main.js, cut out of it unchanged, for the tests that run them with stand-ins around them.
//   vm.runInContext(lift('busy', 'hxSendGo'), ctx)
import { readFileSync } from 'node:fs';
const SRC = readFileSync(new URL('../../dapp/front/main.js', import.meta.url), 'utf8').split('\n');
const starts = (l, n) => l.startsWith(`function ${n}(`) || l.startsWith(`async function ${n}(`) || l.startsWith(`const ${n} = `);
export function lift(...names) {
  return names.map((n) => {
    const i = SRC.findIndex((l) => starts(l, n));
    if (i < 0) throw new Error('not found in dapp/front/main.js: ' + n);
    if (!/^(async )?function /.test(SRC[i]) && !/\{\s*$/.test(SRC[i])) { let j = i; while (!/;\s*(\/\/.*)?$/.test(SRC[j])) j++; return SRC.slice(i, j + 1).join('\n'); }
    let j = i; while (!/^\}[;)]*(\)\(\);)?;?$/.test(SRC[j])) j++;
    return SRC.slice(i, j + 1).join('\n');
  }).join('\n');
}
