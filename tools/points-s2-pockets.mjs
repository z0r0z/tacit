// The bonus pockets of the second points program. 2026-12-19 z decided six at tacit-points' original sizes; 2026-12-22 z cut the V1 confidential-pool ones (tETH, token pools)
// and re-sized for the TAC price (about $1.28): proof mining 12,000, ceremony 1,550, TAC/ETH pool liquidity 19,950 (front-loaded, see its entry; the Starfish bucket, 59,940, is written in the blueprint). Each pays for the
// program's own 90 days. Everything that is written into worker-relay/render.yaml about a pocket's size, schedule and end comes from this file, and the tests
// check the same strings against literals, so a change here is a change of the decision and shows in review.
//
// Pure: no I/O. Amounts are BigInt TAC; the schedule strings are what lib/points-lp.js parseLpSchedule reads (decimals up to 18 places are accepted).

export const FIRST_DAY = 20809;            // 2026-12-22T00:00:00Z
export const DAYS = 90;                    // the program's days, 20809 to 20898
export const LAST_DAY = FIRST_DAY + DAYS - 1;
export const END_SEC = (LAST_DAY + 1) * 86400;   // 1805673600 = 2027-03-22T00:00:00Z, the start of day 20899: the program's end, and the end of every pocket that has no offset (endSecOf)
export const BASE_POT_TAC = 9_000n;   // 2026-12-22: z cut every base-pot activity but `.wei` names (weights 0 from day 20809 for the rest): a pot of 9,000 TAC, 100 TAC a day, for names
export const WAD = 10n ** 18n;

// size in whole TAC, `cap`: the most one unit (a point, a dollar of liquidity a day) may earn, tacit-points' latest. `create` only for the liquidity campaign (0: no opening bonus).
// `endEnv`: the setting that holds the pocket's end; the two tETH campaigns share POINTS_TETHBTC_END_SEC.
// `endOffsetSec` (default 0): seconds added to END_SEC for this pocket's end. Only the liquidity campaign has one: the others ask their end of the START of the day they pay
// (a day is paid if it starts no later than the end), but the liquidity campaign asks it of the TIME a day is paid, and the program's last day is paid about 30 minutes after
// it ends (the settle grace), which is after END_SEC: an end six hours later keeps that day inside it, with 5.5 hours to spare after the first moment it can be settled. The day after
// is paid no sooner than 30 minutes after ITS end, a day later, so it stays outside for any offset under a day.
export const POCKETS = [
  { id: 'mine', name: 'proof mining', env: 'POINTS_MINE', sizeTac: 12_000n, cap: '0.004', endEnv: 'POINTS_MINE_END_SEC', prefix: 'pm', view: 'mine' },
  { id: 'ceremony', name: 'ceremony points', env: 'POINTS_CEREMONY', sizeTac: 1_550n, cap: '0.0333', endEnv: 'POINTS_CEREMONY_END_SEC', prefix: 'pc', view: 'ceremony' },
  // 2026-12-22: z wanted an initial boost and the V1 pool pockets gone, so the TAC/ETH pool's pocket is front-loaded: 333 TAC a day for the first 30 days, 166 for the other 60 (19,950 TAC, nothing left over), cap 0.005 TAC per dollar a day
  { id: 'lp', name: 'liquidity campaign', env: 'POINTS_LP', sizeTac: 19_950n, cap: '0.005', create: '0', steps: [[0, '333'], [30, '166']], endEnv: 'POINTS_LP_END_SEC', endOffsetSec: 21600, prefix: 'lp', view: 'lp' },
];

// size / days in TAC, cut (never rounded up) at cents: 6000 / 90 is 66.66, so 90 days of it is 5,999.40 and nothing can pass the pocket.
export function dailyTac(sizeTac, days = DAYS) {
  const cents = (BigInt(sizeTac) * 100n) / BigInt(days);
  return `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
}
const centsOf = (text) => { const [w, f = ''] = String(text).split('.'); return BigInt(w) * 100n + BigInt((f + '00').slice(0, 2)); };

// a pocket with `steps` ([[days after the first day, daily TAC], ...]) is paid at a different daily amount from each step on; the others at their size over the program's days
const termsOf = (p, daily) => `daily=${daily}${p.create !== undefined ? `,create=${p.create}` : ''},cap=${p.cap}`;
export const scheduleOf = (p) => (p.steps ? p.steps.map(([off, daily]) => `${FIRST_DAY + off}:${termsOf(p, daily)}`).join(';') : `${FIRST_DAY}:${termsOf(p, dailyTac(p.sizeTac))}`);
// the daily amount the pocket starts at (its largest), in TAC text
export const firstDailyTac = (p) => (p.steps ? p.steps[0][1] : dailyTac(p.sizeTac));
export const pocketWeiOf = (p) => String(p.sizeTac * WAD);
// what the pocket can pay over the program's days at its daily amount, in cents of TAC
export const fullProgramCents = (p) => {
  if (!p.steps) return centsOf(dailyTac(p.sizeTac)) * BigInt(DAYS);
  return p.steps.reduce((sum, [off, daily], i) => sum + centsOf(daily) * BigInt((i + 1 < p.steps.length ? p.steps[i + 1][0] : DAYS) - off), 0n);
};

export const totalTac = () => POCKETS.reduce((s, p) => s + p.sizeTac, 0n);
export const dailyTotalCents = () => POCKETS.reduce((s, p) => s + centsOf(firstDailyTac(p)), 0n);
export const centsText = (c) => `${c / 100n}.${String(c % 100n).padStart(2, '0')}`;
// the base pot's day (100,000 TAC over 90 days) in cents, cut like the pockets' dailies
export const baseDayCents = () => (BASE_POT_TAC * 100n) / BigInt(DAYS);

// the end a pocket is given: the program's end, plus the pocket's own offset if it has one (0 for every pocket but the liquidity campaign)
export const endSecOf = (p) => END_SEC + (p.endOffsetSec ?? 0);

// a length of time in hours for a note: 3600 -> '1 hour', 21600 -> '6 hours', 19800 -> '5.5 hours'
export const hoursText = (sec) => { const h = sec / 3600; return `${h} hour${h === 1 ? '' : 's'}`; };

// the settings a pocket sets: [name, value], in the order they are written
export function settingsOf(p) {
  const out = [[`${p.env}_SCHEDULE`, scheduleOf(p)], [`${p.env}_POCKET_WEI`, pocketWeiOf(p)]];
  if (p.id !== 'tethbtc_pool') out.push([p.endEnv, String(endSecOf(p))]);
  return out;
}
