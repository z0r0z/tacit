// node tests/prove-address.test.mjs -- the prove page's address check: a mixed-capitals address has to match its EIP-55 checksum before TAC is pointed at it
import { keccak_256 } from '@noble/hashes/sha3';
import { checksumBad } from '../dapp/prove/view.js';
let fails = 0; const check = (n, c) => { console.log((c ? 'ok   ' : 'FAIL ') + n); if (!c) fails++; };

// the test vectors of EIP-55 itself
const GOOD = ['0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed', '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359', '0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB', '0xD1220A0cf47c7B9Be7A2E6BA89F429762e7b9aDb',
  '0x52908400098527886E0F7030069857D2E4169EE7', '0x8617E340B3D01FA5F11F306F4090FD50E238070D', '0xde709f2102306220921060314715629080e2fb77', '0x27b1fdb04752bbc536007a920d24acb045561c26'];
check('the checksummed addresses of EIP-55 pass', GOOD.every((a) => !checksumBad(a, keccak_256)));
check('all lowercase and all capitals claim no checksum and pass', !checksumBad(GOOD[0].toLowerCase(), keccak_256) && !checksumBad('0x' + GOOD[0].slice(2).toUpperCase(), keccak_256));
// one letter's case flipped in each, anywhere a letter is: caught every time
check('a single flipped capital is caught, at every letter of an address', (() => {
  const a = GOOD[0]; let n = 0, caught = 0;
  for (let i = 2; i < a.length; i++) {
    if (!/[a-f]/i.test(a[i])) continue;
    n++; const flipped = a.slice(0, i) + (a[i] === a[i].toUpperCase() ? a[i].toLowerCase() : a[i].toUpperCase()) + a.slice(i + 1);
    if (checksumBad(flipped, keccak_256)) caught++;
  }
  return n > 10 && caught === n;
})());
check('a mistyped digit in a checksummed address is caught', checksumBad('0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAee', keccak_256));
check('things that are not addresses are not this check\'s to refuse', !checksumBad('', keccak_256) && !checksumBad(null, keccak_256) && !checksumBad('0xYourAddress', keccak_256) && !checksumBad('0x12', keccak_256));
process.exit(fails ? 1 : 0);
