import assert from 'node:assert/strict';
import { sandboxKind, runConfined, holdsSecrets } from './sandbox.mjs';

// with no sandbox to be had (a laptop, a locked-down runner) and nothing secret in this process, the command simply runs; with secrets and no sandbox it must not run
const kind = sandboxKind();
const r = runConfined(process.execPath, ['-e', 'console.log("hi")'], { encoding: 'utf8' });
if (kind || !holdsSecrets()) assert.equal(r.stdout.trim(), 'hi');
else assert.equal(r.status, null);

if (kind) {
  // the child cannot see this process, and has no way out
  const me = String(process.pid);
  const p = runConfined(process.execPath, ['-e', `const fs=require('fs');console.log(fs.existsSync('/proc/${me}/environ')?'visible':'hidden')`], { encoding: 'utf8' });
  assert.equal(p.stdout.trim(), 'hidden');
  const n = runConfined(process.execPath, ['-e', `require('net').connect({host:'1.1.1.1',port:80,timeout:1500}).on('error',()=>console.log('cut')).on('timeout',()=>{console.log('cut');process.exit(0)}).on('connect',()=>console.log('open'))`], { encoding: 'utf8', timeout: 8000 });
  assert.equal(n.stdout.trim(), 'cut');
}
console.log('sandbox ok' + (kind ? '' : ' (no namespaces here: checked the fallback)'));
