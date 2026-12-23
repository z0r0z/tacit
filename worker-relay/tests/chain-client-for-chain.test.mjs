// clientForChain (the read-only client the points indexer uses for chains other than the relay's own): one endpoint, several endpoints tried in order, and no endpoint at all.
// Several endpoints used to throw "fallback is not defined" (the viem import was missing), which the undeclared-names test now also catches.
process.env.RPC_URL = 'http://127.0.0.1:1';
process.env.RELAY_KEY = '0x' + '11'.repeat(32);
const { clientForChain } = await import('../src/lib/chain.js');

let fails = 0; const ok = (name, cond, detail) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${cond ? '' : ` — ${JSON.stringify(detail)}`}`); if (!cond) fails++; };

const one = clientForChain(8453, 'http://127.0.0.1:1/a');
ok('one endpoint makes a client with a plain transport', one.transport.type === 'http' && one.chain.id === 8453, one.transport.type);
const two = clientForChain(8453, 'http://127.0.0.1:1/a, http://127.0.0.1:1/b');
ok('several comma-separated endpoints make a client with a fallback transport (they are tried in order)', two.transport.type === 'fallback' && two.chain.id === 8453 && two.chain.name === 'chain-8453', two.transport.type);
ok('blanks between and around the endpoints are ignored', clientForChain(1, ' http://127.0.0.1:1/a ,, ').transport.type === 'http');
let msg = ''; try { clientForChain(8453, ' , '); } catch (e) { msg = e.message; }
ok('no endpoint at all is refused, naming the chain', /no RPC URL for chain 8453/.test(msg), msg);

console.log(fails ? `\n${fails} FAILED` : '\nall passed'); process.exit(fails ? 1 : 0);
