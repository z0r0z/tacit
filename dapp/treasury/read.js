// What the treasury page works out, apart from the page: the addresses it reads, the arithmetic on what they answer, and nothing that touches the document or the
// network. tests/treasury-read.test.mjs holds it to figures read from the chain.

export const TAC = '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279';
export const OPS = '0x006CD14F36F65eCbB29b2519cCBe63A0DC8549F2';           // the ops multisig (SECURITY.md)
export const AIRDROP = '0x4b4cb98D0C836c2783Ac46f0078b904dab533AE8';
export const POINTS_1 = '0x000000C918e44A3a443937fA7594eA4f7C95D6b9';
export const POINTS_2 = '0x6B310f010041d0865DC9b1bAbF83F8Cf6bA6eAe0';
export const OPS_NAME = 'ops.tacit.wei', OPS_NODE = '3020e65192c41efa2683eb2695f2ea9bb1a86582c4b72614b0473a6d31f960ac';   // namehash(OPS_NAME)
export const SUPPLY = 21_000_000;

// The fast bridge's house provider. The multisig sent it this TAC on Ethereum in November 2026 and it was swapped for TAC on Bitcoin, where amounts are hidden, so no page can
// read it: the figure is what was sent, by the block of each transfer to 0xc4bf76acf5a3f1a37a00e41d4e12d9adc9ca8d28. TO BE CONFIRMED BY THE TEAM. When the balance
// changes, add an entry (negative for TAC sent back).
export const FAST_BRIDGE = [
  [26375230, 10000], [26398199, 10000], [26399356, 10000], [26401382, 10000], [26404085, 20000], [26407803, 20000],
  [26415554, 20000], [26440493, 20000], [26473435, 2500], [26474877, 5000], [26475631, 5000],
];
export const bridgeAt = (block) => FAST_BRIDGE.reduce((sum, [b, tac]) => (b <= block ? sum + tac : sum), 0);

// The other tokens the multisig holds (every token ever sent to it was checked on 2026-12-29: these, and some names, which are NFTs), and what each is counted at: a Tacit token at its target, since not all of them have a market.
export const TOKENS = [
  { symbol: 'ETH', address: null, dec: 18, unit: 'eth' },
  { symbol: 'tacUSD', address: '0x23cACFFAc2674514A6d4F6cD420B4cc2aC921564', dec: 18, unit: 'usd' },
  { symbol: 'TACD', address: '0xA0f6B02561C8ef08335B69aD25e022C0B342147C', dec: 18, unit: 'usd' },
  { symbol: 'TACE', address: '0x9DE27883C5Dc9Db47BE12E595D59b8f1aBEC8570', dec: 18, unit: 'eth' },
  { symbol: 'tacBTC', address: '0xdf1d99148bEb7a9AFf1d95C49B3d22b7ed90D696', dec: 18, unit: 'btc' },
];

// Names for the addresses that send the treasury TAC or are sent it. An address not here is shown as it is, never guessed at.
const LABELS = new Map(Object.entries({
  [POINTS_1]: 'Points rewards, season 1', [POINTS_2]: 'Points rewards, season 2', [AIRDROP]: 'Airdrop contract',
  '0x7a0F0511E1DcF399C2F7bbe8414b6a0D1ABc4331': 'Tacit’s settle wallet',
  '0x68575B073DE49a94e3E3ACf6F3A0d6E3b66267C7': 'Tacit’s relay wallet',
  '0x841d93ae315E3D9AF5Fd98C09299CA62148Ff65d': 'Tacit chain leader wallet',
  '0xc4BF76aCF5a3f1a37A00E41d4E12d9ADC9CA8D28': 'Fast bridge provider',
  '0x000000000110D317eD602cA7ef10A72bd72bd56f': 'Tacit shop', '0x0000000000013C24454E1172517f8aEa9856711f': 'Tacit shop', '0x0000000049dB6f5269312ebD5f6c0eB7589fd1ef': 'Tacit shop',
}).map(([a, n]) => [a.toLowerCase(), n]));
export const labelOf = (a) => LABELS.get(String(a).toLowerCase()) || '';

export const units = (wei, dec = 18) => Number(BigInt(wei) / 10n ** BigInt(Math.max(0, dec - 8))) / 10 ** Math.min(dec, 8);
export const wordAt = (hex, i) => BigInt('0x' + (String(hex).replace(/^0x/, '').slice(i * 64, (i + 1) * 64) || '0'));

// The trade page's price: the Precision pool's root (TAC per ETH, squared) and Chainlink's dollar, which is not used once it is 6 hours old.
export const tacPerEth = (hex) => { const root = Number(wordAt(hex, 0)) / 1e18; return root > 0 ? root * root : null; };
export const feedUsd = (hex, now) => (hex && wordAt(hex, 3) > BigInt(Math.floor(now) - 6 * 3600) && wordAt(hex, 1) > 0n ? Number(wordAt(hex, 1)) / 1e8 : null);

// held: [{ symbol, amount }] with amount null for one that could not be read. Largest value first; one with no price goes last and says so.
export function tokenRows(held, { ethUsd, btcUsd }, max = 5) {
  const price = { usd: 1, eth: ethUsd, btc: btcUsd };
  return held.filter((t) => t.amount > 0).map((t) => ({ ...t, usd: price[t.unit] ? t.amount * price[t.unit] : null }))
    .sort((a, b) => (b.usd ?? -1) - (a.usd ?? -1)).slice(0, max);
}

export function ownersIn(hex) {
  const n = Number(wordAt(hex, 1));
  return n > 0 && n < 50 ? Array.from({ length: n }, (_, i) => '0x' + wordAt(hex, 2 + i).toString(16).padStart(40, '0')) : [];
}

// ── the balance over time ──
export const HISTORY_FROM = Date.UTC(2026, 9, 1) / 1000, POINTS_MAX = 50;
// midnights from `from`, every day while they fit and every second, third… day after that; the caller adds the balance now
export function historyTimes(from, now, max = POINTS_MAX) {
  const days = Math.floor((now - from) / 86400), step = Math.max(1, Math.ceil((days + 1) / max)), out = [];
  for (let d = 0; d <= days; d += step) out.push(from + d * 86400);
  return out;
}
// Which of the points a node did not have are asked of the slower archive nodes: all of a few, else `max` spread evenly over them, the first always among them.
export const spread = (list, max) => (list.length <= max ? list : Array.from({ length: max }, (_, i) => list[Math.round(i * (list.length - 1) / (max - 1))]));
// A line is drawn when it starts where the chart starts and no gap in it is longer than a tenth of its span (or three steps, while it is short).
export const drawable = (pts, times) => {
  if (pts.length < 2 || pts[0].t !== times[0]) return false;
  const step = times.length > 1 ? times[1] - times[0] : 0, most = Math.max((times[times.length - 1] - times[0]) / 10, step * 3);
  return [...pts.slice(1).map((p, i) => p.t - pts[i].t), times[times.length - 1] - pts[pts.length - 1].t].every((g) => g <= most);
};
// the block nearest a time, on the line between two blocks whose times are known (slots go missed, so 12 seconds a block drifts by hours over months)
export const blockAt = (t, a, b) => Math.round(a.number + (b.number - a.number) * (t - a.time) / (b.time - a.time));
export const timeAt = (block, a, b) => a.time + (b.time - a.time) * (block - a.number) / (b.number - a.number);

// ── TAC in and out ──
export const BIG = 1000, WINDOW_DAYS = 30, CHUNK = 15000;
// the fixed block ranges that cover [from, to]: a range that has ended never changes, so it is read once and kept
export function chunksOf(from, to, size = CHUNK) {
  const out = [];
  for (let i = Math.floor(from / size); i <= Math.floor(to / size); i++) out.push({ i, from: i * size, to: Math.min(to, (i + 1) * size - 1), whole: (i + 1) * size - 1 <= to });
  return out;
}
// a kept range is used only if every entry is one this page wrote: [block, address, amount, transaction], inside the range
export const keptOk = (list, c) => Array.isArray(list) && list.every((r) => Array.isArray(r) && Number.isInteger(r[0]) && r[0] >= c.from && r[0] <= c.to && /^0x[0-9a-f]{40}$/i.test(r[1]) && /^\d+$/.test(r[2]) && /^0x[0-9a-f]{64}$/i.test(r[3]));
// rows: [{ out, other, wei, time, block, tx }]
export function flows(rows, since, big = BIG) {
  const got = rows.filter((r) => r.time >= since), sum = (l) => l.reduce((s, r) => s + BigInt(r.wei), 0n);
  const outs = got.filter((r) => r.out), ins = got.filter((r) => !r.out), isBig = (r) => units(r.wei) >= big;
  const groups = new Map();
  for (const r of got.filter((x) => !isBig(x))) {
    const label = labelOf(r.other), key = `${r.out ? 'o' : 'i'}:${label}`, g = groups.get(key) || { out: r.out, label, others: new Set(), wei: 0n, count: 0 };
    g.wei += BigInt(r.wei); g.count++; g.others.add(r.other.toLowerCase()); groups.set(key, g);
  }
  return {
    in: units(sum(ins)), out: units(sum(outs)), net: units(sum(ins)) - units(sum(outs)), countIn: ins.length, countOut: outs.length,
    big: got.filter(isBig).sort((a, b) => b.block - a.block),
    small: [...groups.values()].map((g) => ({ out: g.out, label: g.label, addresses: g.others.size, tac: units(g.wei), count: g.count })).sort((a, b) => b.tac - a.tac),
  };
}

// ── votes ──
// The API marks a proposal `passed` when its leading choice met the quorum, whichever choice that was, so a vote that No won reads as passed there. Here a proposal has passed
// only when it met its quorum and the choices other than No and Abstain outweigh No together (a proposal may offer several kinds of Yes).
export function voteRows(proposals, max = 5) {
  return (proposals || []).filter((p) => p.category === 'treasury').sort((a, b) => b.voting_ends_at - a.voting_ends_at).slice(0, max).map((p) => {
    const t = { yes: 0, no: 0, abstain: null };
    (p.choices || []).forEach((c, i) => {
      const w = Number(p.tally?.totals?.[i] || 0) / 1e8;
      if (/^abstain\b/i.test(c)) t.abstain = (t.abstain || 0) + w; else if (/^no\b/i.test(c)) t.no += w; else t.yes += w;
    });
    const done = !!p.finalized && !!p.result;
    return { title: p.title, ends: p.voting_ends_at, ...t, quorum: Number(p.quorum || 0) / 1e8, result: !done ? (p.status === 'ended' ? 'Awaiting tally' : 'Open') : !p.result.quorum_met ? 'No quorum' : t.yes > t.no ? 'Passed' : 'Rejected' };
  });
}
