// The makers' rounds of txBTC, read from Ethereum: what a lock pays, who is seated and ready, and each round's makers and their steps.
// Used by the /prove/ section (txbtc.js) and by the rounds' coordinator (txbtc-rounds/server.mjs). Every value comes from contract state,
// never from a log: a round's seed is made by the draw from the epoch, the place and the epoch's randomness, so it is worked out here and
// then asked for. `many(calls)` answers [{ to, data }] with the results in order (null for one that failed), all at one block; `keccak`
// takes bytes and gives bytes. Nothing here touches a network or the page.

export const CFG = { chainId: 1, gate: '0x7FD879902e2948A64a63D27d80f1102765ccE1c0', draw: '0x4FBAB10A5101c055b67FaB90d8098E875450869a', seats: '0x000000000001c30175A9c8d3f72CD1b756FcD312' };
// function selectors (`cast sig`)
export const SEL = {
  PER_EPOCH: '0x4a7bb8b9', SPAN: '0xeee5a9cf', DRAWN: '0x19688f73', SHARE_BLOCKS: '0xd1ccd930', LIST_BLOCKS: '0xe275d60f', askDeposit: '0xd3239ff1', CHECK_VKEY: '0x0034a60a', OPEN: '0xd1b9c430',
  randOf: '0xb0ffc1a7', cursor: '0x92cd9479', queueOf: '0xec255776', lockOf: '0x08f046f7', membersOf: '0x4c14218a', noteOf: '0xe7ef8df7', vouchesOf: '0x18de815e', eachOf: '0x3253d7eb', tainted: '0xe369a434',
  makerOf: '0xcc966f45', armed: '0xd7e0cb23', workingOn: '0x9cd43c00', benchFrom: '0x7c1fba98', benchTo: '0x9ebb6edd', outFrom: '0x33dfc931', fee: '0xddca3f43',
  outputKeyOf: '0x256ce221', reservationOf: '0x1c15d11f', seats: '0x9c5655d6', seatAt: '0x2900353e', house: '0xff9b3acf', SEAT: '0xd1b17078',
  stakeToken: '0x51ed6a30', seatsOf: '0x75d8c31f', join: '0xb688a363', holderOf: '0xaf0e1f1b', actsFor: '0xcf132d35', enlist: '0x0fef9b51',
  balanceOf: '0x70a08231', allowance: '0xdd62ed3e', approve: '0x095ea7b3', getEthBalance: '0x4d2301cc',   // the stake's token, and Multicall3
};
export const STATES = ['none', 'drawn', 'listed', 'dropped'];
const ZERO = /^0x0*$/, EPOCHS = 24, BLOCK_SECS = 12;

export const word = (x) => BigInt(x).toString(16).padStart(64, '0');
const words = (hex) => (String(hex ?? '').slice(2).match(/.{64}/g) || []);
const num = (w) => Number(BigInt(`0x${w}`));
const big = (hex, i = 0) => BigInt(`0x${words(hex)[i]}`);
const address = (w) => `0x${w.slice(24)}`;
const hexBytes = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16));
const toHex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
// an array at place `i` of an ABI answer's head
const arrayAt = (w, i) => { const at = num(w[i]) / 32, n = num(w[at]); if (!Number.isSafeInteger(at) || n > 1000 || at + n >= w.length) throw new Error('not an array'); return w.slice(at + 1, at + 1 + n); };

// keccak256(abi.encode("tacit-taxis/seat/seed/v1", chainid, draw, epoch asked in, place, randomness)), as TaxisSeatDraw.draw makes it
export function seedFor(keccak, { chainId, draw }, askedIn, place, rand) {
  const tag = toHex(new TextEncoder().encode('tacit-taxis/seat/seed/v1'));
  const data = word(0xc0) + word(chainId) + word(draw) + word(askedIn) + word(place) + rand.slice(2) + word(tag.length / 2) + tag.padEnd(64, '0');
  return `0x${toHex(keccak(hexBytes(data)))}`;
}

// What one lock pays each of its makers: the deposit its asker left, and half the reservation fee, in equal parts (TaxisSeatGate._splitFee, TaxisSeatDraw._split).
export const payEach = (deposit, fee, n) => deposit / BigInt(n) + fee / 2n / BigInt(n);

const need = (hex) => { if (hex == null || words(hex).length === 0) throw new Error('a read failed'); return hex; };

// The terms, the seats and who is ready: one picture at one block.
export async function readSeats({ many, block, cfg = CFG }) {
  const d = (s, a = '') => ({ to: cfg.draw, data: SEL[s] + a }), g = (s, a = '') => ({ to: cfg.gate, data: SEL[s] + a }), q = (s, a = '') => ({ to: cfg.seats, data: SEL[s] + a });
  const r = await many([d('SPAN'), d('DRAWN'), d('SHARE_BLOCKS'), d('LIST_BLOCKS'), d('askDeposit'), d('CHECK_VKEY'), d('PER_EPOCH'), d('OPEN'), g('fee'), q('seats'), q('house'), q('SEAT')]);
  r.forEach(need);
  const t = { block, span: num(words(r[0])[0]), drawn: num(words(r[1])[0]), shareBlocks: num(words(r[2])[0]), listBlocks: num(words(r[3])[0]), deposit: big(r[4]), checkVkey: `0x${words(r[5])[0]}`, perEpoch: num(words(r[6])[0]),
    open: num(words(r[7])[0]), fee: big(r[8]), seatCount: num(words(r[9])[0]), house: address(words(r[10])[0]), stake: big(r[11]) };
  t.epoch = Math.floor(block / t.span);
  const at = await many(Array.from({ length: Math.min(t.seatCount, 300) }, (_, i) => q('seatAt', word(i) + word(0))));
  const seats = new Map();
  for (const x of at) { const a = address(words(need(x))[0]); seats.set(a, (seats.get(a) || 0) + 1); }
  if (!seats.has(t.house)) seats.set(t.house, 0);
  const holders = [...seats.keys()], makers = (await many(holders.map((h) => d('makerOf', word(h))))).map((x) => address(words(need(x))[0]));
  const more = await many(holders.flatMap((h, i) => [d('armed', word(makers[i])), d('workingOn', word(h)), d('benchFrom', word(h)), d('benchTo', word(h)), d('outFrom', word(h))]));
  t.holders = holders.map((holder, i) => {
    const [armed, work, from, to, out] = more.slice(i * 5, i * 5 + 5).map(need), isHouse = holder === t.house, maker = ZERO.test(makers[i]) ? null : makers[i];
    const benched = big(from) !== 0n && big(from) <= BigInt(t.epoch) && BigInt(t.epoch) < big(to), gone = big(out) !== 0n && big(out) <= BigInt(t.epoch);
    // the same order of tests as TaxisSeatDraw's own pick
    const state = !maker ? 'no maker' : gone ? 'out' : benched && !isHouse ? 'benched' : !isHouse && big(work) >= BigInt(t.open) ? 'busy' : big(armed, 2) === 1n ? 'ready' : big(armed, 0) > big(armed, 1) ? 'next epoch' : 'not armed';
    return { holder, maker, seats: seats.get(holder), house: isHouse, state };
  }).sort((a, b) => b.house - a.house);
  const qs = await many([d('queueOf', word(t.epoch)), d('queueOf', word(t.epoch - 1)), d('cursor', word(t.epoch - 1))]);
  const live = (x, from = 0) => arrayAt(words(need(x)), 0).slice(from).filter((w) => BigInt(`0x${w}`) !== 0n).length;
  // asked for now and drawn in the next epoch; asked for in the last one and drawn in this one
  t.asked = { next: live(qs[0]), now: live(qs[1], Number(big(need(qs[2])))) };
  t.nextDraw = t.asked.now ? t.epoch * t.span + 65 : (t.epoch + 1) * t.span + 65;
  return t;
}

// The rounds drawn in the last `epochs` epochs, newest first. Each is a lock: its makers by slot, and for each its share and who vouched for it.
export async function readRounds({ many, keccak, terms, cfg = CFG, epochs = EPOCHS, seeds: more = [] }) {
  const d = (s, a = '') => ({ to: cfg.draw, data: SEL[s] + a }), g = (s, a = '') => ({ to: cfg.gate, data: SEL[s] + a });
  const es = Array.from({ length: epochs }, (_, i) => terms.epoch - i).filter((e) => e > 0);
  const r = await many(es.flatMap((e) => [d('randOf', word(e)), d('cursor', word(e - 1))]));
  const seeds = es.flatMap((e, i) => { const rand = need(r[2 * i]), n = Number(big(need(r[2 * i + 1]))); return n && !ZERO.test(rand) ? Array.from({ length: Math.min(n, 64) }, (_, k) => seedFor(keccak, cfg, e - 1, k, rand)).reverse() : []; });
  for (const s of more) if (!seeds.includes(s)) seeds.push(s);
  if (!seeds.length) return [];
  const got = await many(seeds.flatMap((s) => [d('lockOf', s.slice(2)), d('membersOf', s.slice(2)), g('outputKeyOf', s.slice(2)), d('eachOf', s.slice(2)), d('tainted', s.slice(2))]));
  const rounds = seeds.map((seed, i) => {
    const [lock, mem, key, each, taint] = got.slice(i * 5, i * 5 + 5).map(need), l = words(lock), m = words(mem), state = STATES[num(l[0])] || 'none';
    if (state === 'none') return null;                       // the asking lapsed: no lock came of it
    const makers = arrayAt(m, 0).map(address), holders = arrayAt(m, 1).map(address), commitments = arrayAt(m, 2).map((x) => `0x${x}`), drawnAt = num(l[2]);
    return { seed, state, askedIn: num(l[1]), drawnAt, asker: address(l[3]), beacon: `0x${l[4]}`, shareBy: drawnAt + terms.shareBlocks, vouchBy: drawnAt + terms.listBlocks, outputKey: ZERO.test(key) ? null : key, tainted: big(taint) === 1n,
      paidEach: big(each), members: makers.map((maker, slot) => ({ slot, maker, holder: holders[slot], commitment: commitments[slot] })) };
  }).filter(Boolean);
  const flat = rounds.flatMap((x) => x.members.map((y) => [x, y]));
  const notes = await many(flat.flatMap(([x, y]) => [d('noteOf', x.seed.slice(2) + word(y.slot)), d('vouchesOf', x.seed.slice(2) + word(y.slot))]));
  flat.forEach(([, y], i) => { const note = need(notes[2 * i]); y.note = ZERO.test(note) ? null : note; y.by = big(need(notes[2 * i + 1])); });
  for (const x of rounds) {
    const n = x.members.length;
    for (const y of x.members) {
      y.vouchedBy = x.members.filter((z) => (y.by >> BigInt(z.slot)) & 1n).map((z) => z.slot);
      y.vouched = x.members.filter((z) => z.slot !== y.slot && (z.by >> BigInt(y.slot)) & 1n).length;     // how many others this maker has vouched for
    }
    x.shares = x.members.filter((y) => y.note).length; x.vouches = x.members.reduce((s, y) => s + y.vouchedBy.length, 0); x.vouchesNeeded = n * (n - 1);
  }
  return rounds;
}

// ---- joining, from the seat's own wallet: stake a seat, send the maker account its gas, name it

export const GAS_WEI = 5n * 10n ** 15n;                       // 0.005 ETH: a round takes a maker about 550,000 gas
const GAS_LOW = 5n * 10n ** 14n, short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`, same = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

// What the chain says of a wallet and of the maker account it means to name (either may be missing).
export async function readJoin({ many, seat = null, maker = null, multicall, cfg = CFG }) {
  const token = address(words(need((await many([{ to: cfg.seats, data: SEL.stakeToken }]))[0]))[0]), to = { token, seat, maker };
  if (seat) {
    const r = (await many([{ to: token, data: SEL.balanceOf + word(seat) }, { to: token, data: SEL.allowance + word(seat) + word(cfg.seats) }, { to: cfg.seats, data: SEL.seatsOf + word(seat) }])).map(need);
    Object.assign(to, { tac: big(r[0]), allowance: big(r[1]), seats: big(r[2]) });
  }
  if (maker) {
    const r = (await many([{ to: cfg.draw, data: SEL.holderOf + word(maker) }, { to: cfg.draw, data: SEL.actsFor + word(maker) }, { to: multicall, data: SEL.getEthBalance + word(maker) }, { to: cfg.draw, data: SEL.armed + word(maker) }])).map(need);
    const who = (x) => (ZERO.test(x) ? null : address(words(x)[0]));
    Object.assign(to, { holder: who(r[0]), actsFor: who(r[1]), gas: big(r[2]), armed: big(r[3]) > big(r[3], 1), inDraws: big(r[3], 2) === 1n });
  }
  return to;
}
// Each step as it stands: what its button does now (`act`, none when there is nothing to press), and what is said beside it.
export function joinSteps({ j, terms: t, seat = null, maker = null }) {
  const stake = tac(t.stake), next = span((t.epoch + 1) * t.span - t.block);
  const seated = !seat ? { act: 'connect', button: 'Connect wallet', text: '' }
    : j.seats > 0n ? { done: true, text: `${short(seat)} holds ${j.seats === 1n ? 'a seat' : `${j.seats} seats`}.` }
      : j.tac < t.stake ? { button: `Stake ${stake} TAC`, short: true, text: `${short(seat)} holds ${tac(j.tac)} TAC. A seat takes ${stake}.` }
        : { act: 'stake', button: `Stake ${stake} TAC`, text: j.allowance >= t.stake ? 'One confirmation in your wallet.' : `Two confirmations in your wallet: allow the ${stake} TAC, then stake it.` };
  const linked = !maker ? { button: 'Name it your maker', text: '' }
    : !seat ? { act: 'connect', button: 'Connect wallet', text: 'Connect the wallet that holds the seat.' }
      : same(j.holder, seat) ? { done: true, text: j.inDraws ? 'Linked, and ready for a draw.' : j.armed ? `Linked. It is in the draws from the next epoch, in ${next}.` : 'Linked. Your machine registers for the draws once it has finished setting itself up.' }
        : j.holder ? { text: `${short(j.holder)} has named this maker, and a maker is one seat’s for good.` }
          : j.actsFor && !same(j.actsFor, seat) ? { text: `This maker was set up for ${short(j.actsFor)}. Connect that wallet, or run the command again in a new folder with ${short(seat)}.` }
            : j.actsFor ? { act: 'name', button: 'Name it your maker', text: 'One confirmation in your wallet.' }
              : j.gas < GAS_LOW ? { act: 'gas', button: 'Send it 0.005 ETH for gas', text: 'Check that the address is the one your machine shows.' }
                : { button: 'Name it your maker', waits: true, text: 'The gas is there. Your machine agrees to work for your seat by itself, in a minute or two.' };
  return { seated, linked, command: `curl -fsSL https://tacit.finance/make-txbtc.sh | bash -s -- ${seat || '0xYourSeat'}` };
}

// ---- what the page says of it

// one maker's step, in words the chain bears out: a share in, and the others' shares it vouched for. Checking shows on chain only as the vouch.
export function makerStep(round, m) {
  const others = round.members.length - 1;
  if (!m.note) return round.state === 'drawn' ? { state: 'active', text: 'Making its share' } : { state: 'pending', text: 'No share sent' };
  if (m.vouched === others) return { state: 'done', text: others === 1 ? 'Share sent, other share checked and vouched' : `Share sent, all ${others} others checked and vouched` };
  return { state: round.state === 'drawn' ? 'active' : 'pending', text: `Share sent, ${m.vouched} of ${others} ${others === 1 ? 'other' : 'others'} vouched` };
}
export const span = (blocks) => { const m = Math.max(0, Math.round((blocks * BLOCK_SECS) / 60)); return m < 60 ? `${m} min` : m < 48 * 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` : `${Math.round(m / 1440)} days`; };
export function roundStatus(round, head) {
  if (round.state === 'listed') return { text: 'Listed', live: false, note: 'Every share is in and every maker vouched for every other.' };
  if (round.state === 'dropped') return { text: 'Dropped', live: false, note: 'It was not finished in time. The deposit went back.' };
  if (round.tainted) return { text: 'Stopped', live: false, note: 'One of its makers was shown to have kept a share.' };
  const n = round.members.length;
  if (round.shares < n) return head > round.shareBy ? { text: 'Out of time', live: false, note: 'A share did not arrive in time, so this lock can only be dropped.' } : { text: 'Shares', live: true, note: `${round.shares} of ${n} shares in. ${span(round.shareBy - head)} left for the rest.` };
  if (round.vouches < round.vouchesNeeded) return head > round.vouchBy ? { text: 'Out of time', live: false, note: 'A vouch did not arrive in time, so this lock can only be dropped.' } : { text: 'Checks', live: true, note: `${round.vouches} of ${round.vouchesNeeded} checks vouched. ${span(round.vouchBy - head)} left.` };
  return { text: 'Complete', live: true, note: 'Every share is in and vouched for. Anyone can list it.' };
}
// wei -> "12.5", cut to `dp` places (after a billionth of a TAC for the wei an even split leaves over: 9.999999999999999999 is 10)
export const tac = (wei, dp = 2) => { const s = (wei + 10n ** 9n).toString().padStart(19, '0'), f = s.slice(-18, -18 + dp).replace(/0+$/, ''); return `${s.slice(0, -18).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${f ? `.${f}` : ''}`; };
// minutes of machine time for one lock of `n` makers: make, prove, check your own, check each of the others (taxis/ops/README.md, measured)
export const workMinutes = (n, m = { make: 107, prove: 56, check: 48 }) => m.make + m.prove + m.check * n;
