// Run from the repository: node tools/stuck-tac-economics.mjs
import { priceStuck } from '../dapp/stuck-tac-pricing.js';
const UNIT = 100000000n, initial = 10000n * UNIT, amount = 10n * UNIT;
const kinds = ['clean', 'long', 'poolExit'];
const expected = [0n, 1000n, 2500n], stress = [0n, 2000n, 4000n], risk = [0n, 200n, 500n];
const fmt = x => `${x < 0n ? '-' : ''}${(x < 0n ? -x : x)/UNIT}.${((x < 0n ? -x : x)%UNIT).toString().padStart(8,'0')}`;
for (const mode of ['base', 'uniform', 'class-aware']) {
  const classes = Object.fromEntries(kinds.map((k,i)=>[k,{haircutBps: mode === 'base' ? 0n : mode === 'uniform' && i ? 3000n : expected[i], riskBps: mode === 'class-aware' ? risk[i] : 0n, cost:0n}]));
  let liquid=initial, val=0n, stressed=0n, stuck=0n, accepted=0;
  for(let j=0;j<1000;j++) {
    const i=j%10<7?0:j%10<9?1:2;
    const {payout}=priceStuck({amount, feeBps:100n, flatFee:0n, num:1n, den:1n, classification:kinds[i], config:{classes}});
    if(payout<=liquid){liquid-=payout; val+=amount*(10000n-expected[i])/10000n; stressed+=amount*(10000n-stress[i])/10000n; if(i)stuck+=amount; accepted++;}
    if([100,500,1000].includes(j+1)) console.log(JSON.stringify({mode,requests:j+1,accepted,liquid:fmt(liquid),inventoryValue:fmt(val),stuckFace:fmt(stuck),expectedPnL:fmt(liquid+val-initial),stressPnL:fmt(liquid+stressed-initial)}));
  }
}
