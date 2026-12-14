// The wallets our keepers pay gas from, outside the relay's own (those are lib/chain.js watchedWallets): each is judged by what its next
// action costs and how long it lasts at its usual pace, so a wallet running dry is seen hours before its keeper stops.
//
//   gas      the gas of the keeper's usual action (a node takes a send only if the wallet holds gas x fee cap)
//   perDay   how many of those it sends in a day
//
// KEEPER_WALLETS adds or replaces entries, comma apart: name:address:gas:perDay (an address already listed takes the new figures).
// KEEPER_WALLETS=off skips the check. Pure, so tested: tests/keeper-wallets.test.mjs.

export const KEEPERS_MAINNET = Object.freeze([
  // records a proved price interval every 50 blocks (tools/tac-vault-keeper.mjs, PROVEN mode): borrowing stops once it misses a few
  { name: 'vault oracle recorder', address: '0x243270d1Df0a8Eb8696b4182d7321f450E374f87', gas: 330_000, perDay: 144 },
  // lands the Tacit chain's blocks, keeps each epoch's seed and pays exits out (tacit-leader): a landing is the costly one
  { name: 'chain leader', address: '0x841d93ae315e3d9af5fd98c09299ca62148ff65d', gas: 400_000, perDay: 30 },
]);

/// The list, with KEEPER_WALLETS applied.
export function keeperList(spec = '', base = KEEPERS_MAINNET) {
  if (String(spec).trim() === 'off') return [];
  const out = base.map((k) => ({ ...k }));
  for (const part of String(spec || '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const [name, address, gas, perDay] = part.split(':');
    if (!/^0x[0-9a-fA-F]{40}$/.test(address || '') || !(Number(gas) > 0) || !(Number(perDay) >= 0)) continue;
    const k = { name: name || 'keeper', address, gas: Number(gas), perDay: Number(perDay) };
    const i = out.findIndex((x) => x.address.toLowerCase() === address.toLowerCase());
    if (i >= 0) out[i] = k; else out.push(k);
  }
  return out;
}

/// One wallet's standing. `balance`, `baseFee` and `tip` in wei (bigints). → { level: 'ok'|'warning'|'critical', hours, msg }
///   critical: it cannot pay for its next action (gas x (2 x base fee + tip), what a node asks it to hold), or has under `criticalHours` of runway
///   warning:  under `warnHours` of runway, at the base fee plus tip
export function keeperVerdict(k, { balance, baseFee, tip }, { warnHours = 24, criticalHours = 3 } = {}) {
  const bal = BigInt(balance), base = BigInt(baseFee), t = BigInt(tip);
  const next = BigInt(k.gas) * (2n * base + t), perDayWei = BigInt(k.gas) * BigInt(k.perDay) * (base + t);
  const hours = perDayWei > 0n ? (Number(bal) / Number(perDayWei)) * 24 : Infinity;
  const eth = (w) => (Number(w) / 1e18).toFixed(6);
  const who = `${k.name} ${k.address}`;
  if (bal < next) return { level: 'critical', hours, msg: `${who} holds ${eth(bal)} ETH, under the ${eth(next)} ETH its next send needs at today's gas: it has stopped until it is sent ETH` };
  const left = `about ${hours < 48 ? `${Math.max(1, Math.round(hours))} hours` : `${(hours / 24).toFixed(1)} days`} at its pace (${eth(perDayWei)} ETH a day at today's gas)`;
  if (hours < criticalHours) return { level: 'critical', hours, msg: `${who} holds ${eth(bal)} ETH, ${left}: send it ETH` };
  if (hours < warnHours) return { level: 'warning', hours, msg: `${who} holds ${eth(bal)} ETH, ${left}` };
  return { level: 'ok', hours, msg: `${who} = ${eth(bal)} ETH, ${left}` };
}
