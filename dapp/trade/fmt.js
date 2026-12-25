// Numbers as Intl writes them in en-US and dates as it writes them in en-GB, by hand: the first use of each Intl formatter reads the locale's data, which took 30 to 130 ms of a
// phone's first draw of a page. tests/trade-fmt.test.mjs holds every one of these to Intl's own answer.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sept', 'Oct', 'Nov', 'Dec'];
const commas = (s) => { let o = ''; for (let i = s.length; i > 0; i -= 3) o = s.slice(Math.max(0, i - 3), i) + (o && `,${o}`); return o; };
// A number from the shortest digits that name it (0.d1d2d3… × 10^p), cut to `keep(p)` of them and rounded half away from zero, with commas and no trailing zeros
const write = (x, keep) => {
  if (typeof x === 'bigint') return x < 0n ? `-${commas(String(-x))}` : commas(String(x));
  if (!Number.isFinite(x)) return Number.isNaN(x) ? 'NaN' : x < 0 ? '-∞' : '∞';
  const minus = x < 0 || Object.is(x, -0) ? '-' : '', [m, e = '0'] = String(Math.abs(x)).split('e'), [i, f = ''] = m.split('.');
  let d = (i + f).replace(/^0+/, ''), p = d ? i.length + Number(e) - (i.length + f.length - d.length) : 0;
  const k = keep(p);
  if (k < d.length) {
    const up = k >= 0 && d[k] >= '5';
    d = d.slice(0, Math.max(0, k));
    if (up) { const n = String(BigInt(d || '0') + 1n); p += n.length - d.length; d = n; }
  }
  const whole = p > 0 ? d.slice(0, p).padEnd(p, '0') : '0', part = (p > 0 ? d.slice(p) : '0'.repeat(-p) + d).replace(/0+$/, '');
  return `${minus}${commas(whole)}${part && `.${part}`}`;
};
export const group = (n) => write(typeof n === 'bigint' ? n : Number(n), (p) => p + 3);
export const grp = (n, max = 2) => write(Number(n), (p) => p + max);
export const sig = (x, n = 3) => (x >= 1 ? grp(x, x >= 100 ? 0 : 2) : write(Number(x), () => n));
export const satsFmt = (n) => (n >= 100 ? grp(Math.round(n), 0) : grp(n, 1));
export const day = (t) => { const d = new Date(t * 1000); return Number.isNaN(d.getTime()) ? 'Invalid Date' : `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`; };
// The reader's time zone as en-GB names it (CET, BST, GMT-5). Only Intl knows that, so it is asked once and the answer kept, for the zone told by its offsets in January, in July and at the time
const KEPT = 'tacit-zone-v1';
let zones = null, zoneF = null, year = null;
export const zone = (d) => {
  year ||= [0, 6].map((m) => new Date(2026, m, 1).getTimezoneOffset()).join();
  if (!zones) { try { zones = JSON.parse(localStorage.getItem(KEPT)); } catch { } if (!zones || typeof zones !== 'object') zones = {}; }
  const k = `${year},${d.getTimezoneOffset()}`;
  if (typeof zones[k] === 'string' && /^[\w+:−-]{0,12}$/.test(zones[k])) return zones[k];
  try { zones[k] = (zoneF ||= new Intl.DateTimeFormat('en-GB', { timeZoneName: 'short' })).formatToParts(d).find((x) => x.type === 'timeZoneName')?.value || ''; } catch { return ''; }
  try { localStorage.setItem(KEPT, JSON.stringify({ [k]: zones[k] })); } catch { /* asked again on the next visit */ }
  return zones[k];
};
