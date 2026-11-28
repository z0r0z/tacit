// What a desk holds in TAC the proof follows after N swaps, with today's script-path refund and with the pre-signed key-path
// refund, at a stated rate of holders who go silent after the desk has locked. A model, not a measurement: every swap is
// `size` TAC, the desk's fee is the example config's (30 bps + 1 TAC), and a silent holder's swap ends in the desk's refund.
// Printed, not hand-edited.   node tests/btcswap-keypath-refund-numbers.mjs
const size = 1000, fee = size * 0.003 + 1, out = size - fee, start = 100_000;
const row = (n, p, fallback = 0) => {
  const settled = n * (1 - p), silent = n * p;
  const script = start - settled * out - silent * out;                 // each silent swap's refund comes back untracked
  const keypath = start - settled * out - silent * fallback * out;     // only refunds that fall back to the script path do
  return { n, silent: `${(p * 100).toFixed(0)}%`, fallback: `${(fallback * 100).toFixed(0)}%`, script: Math.round(script), keypath: Math.round(keypath), kept: Math.round(keypath - script) };
};
const rows = [];
for (const n of [20, 100]) for (const p of [0.01, 0.05, 0.10]) rows.push(row(n, p));
rows.push(row(100, 0.05, 0.10));
console.log(`desk starts with ${start} tracked TAC; swaps of ${size} TAC; the desk pays out ${out} TAC per settled swap and takes in a stuck note`);
console.log('N swaps | silent holders | key-path fallback | tracked left: script-path refund | tracked left: key-path refund | tracked TAC kept');
for (const r of rows) console.log(`${String(r.n).padStart(7)} | ${r.silent.padStart(14)} | ${r.fallback.padStart(17)} | ${String(r.script).padStart(32)} | ${String(r.keypath).padStart(29)} | ${String(r.kept).padStart(16)}`);
