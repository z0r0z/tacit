// The fixed rules of the message watcher. Pure functions: they look at ONE message and say whether a moderator should see it, and why. They never touch Discord and never act on anything;
// the watcher reports what they find and the API decides (by default it only flags).
//
//   delete-class (the watcher ASKS for a removal; the API may still only flag):  seed-ask, seed-posted, phish-typosquat
//   flag-class:                                                                  phish-link, invite-spam, mass-mention, repeat-spam, dm-me-scam, shill
//   evaluate() -> { action: 'delete' | 'flag' | 'model' | 'none', severity: 'high' | 'normal', reasons: [{ id, label, source: 'rule' }] }
//   'model' means no rule fired but the message is worth a second look by the model (needsModel).
//
// A rule that is too eager costs a moderator a click, never more: so a doubtful pattern is only ever flagged, and the three delete-class rules are written to stay silent on warnings
// ("never share your seed phrase"), questions ("how do I import my seed phrase") and ordinary writing.
import { domainToUnicode } from 'node:url';
import { BIP39_WORDS } from './bip39.mjs';

const WORDSET = new Set(BIP39_WORDS);

export const RULES = Object.freeze({
  'seed-ask': { label: 'asks for a seed phrase or private key', action: 'delete', severity: 'high' },
  'seed-posted': { label: 'posted what looks like a recovery phrase', action: 'delete', severity: 'high' },
  'phish-typosquat': { label: 'links to a lookalike of our site or of Discord', action: 'delete', severity: 'high' },
  'phish-link': { label: 'a shortened or throwaway link with claim or airdrop wording', action: 'flag', severity: 'normal' },
  'invite-spam': { label: 'an invite to another server from a new member', action: 'flag', severity: 'normal' },
  'mass-mention': { label: 'mentions many people or everyone', action: 'flag', severity: 'normal' },
  'repeat-spam': { label: 'the same message in several channels', action: 'flag', severity: 'normal' },
  'dm-me-scam': { label: 'asks people to DM about wallet trouble', action: 'flag', severity: 'normal' },
  'shill': { label: 'looks like token shilling from a new member', action: 'flag', severity: 'normal' },
});
const NONE = Object.freeze({ action: 'none', severity: 'normal', reasons: Object.freeze([]) });

// Lower case, compatibility forms folded to plain ones (full-width letters become ordinary letters), invisible characters gone, whitespace collapsed.
export const normalize = (s) => String(s ?? '').normalize('NFKC').replace(/[​-‏⁠﻿]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

// ---- links ---------------------------------------------------------------------------------------------------------------------------------------------------
const URL_RE = /(?:https?:\/\/|www\.)[^\s<>"'`)\]]+/gi;
// a bare domain (no scheme) is only believed when it ends in a real-looking top-level domain, so "readme.md" and "x.js" are not links
const BARE_RE = /\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){1,8}(?:com|net|org|io|xyz|top|click|live|site|icu|cfd|app|finance|fi|info|link|online|store|shop|club|vip|gift|gg|ly|cc|ru|cn|tk|ml|ga|cf|gq|pw|ws|dev|cloud|wtf|fun|sbs|bond|today|world|lol|run|zip|eth|sol|page|work|space|tech|network|website|digital|exchange|capital|money|cash|group|ink|moe|pro|co|me|ai|one|biz|art|fyi|buzz|quest|best|win|bid|loan|rest|cam|date|review|trade|party)\b(?::\d+)?(?:\/[^\s<>"'`)\]]*)?/gi;

// The most text any rule looks at. Discord's own limit is 2000 characters (4000 with Nitro), so a real message is never cut; a longer string is somebody testing the patterns.
const MAX_TEXT = 4000;

// Discord shows a link without the formatting or the punctuation stuck to it: "see https://tacit.finance, then", "**https://tacit.finance**", "||https://example.xyz||" all point at the bare site.
// Only a link that is nothing but a host can have such a tail (once there is a path, the host is already over), so only then is the tail cut.
const TAIL = /[.,;:!?*_~|^'"`)\]}>]+$/;
const cleanLink = (raw) => {
  const lead = /^(?:https?:\/\/)?/i.exec(raw)[0], rest = raw.slice(lead.length);
  return rest.search(/[/?#]/) === -1 ? lead + rest.replace(TAIL, '') : raw;
};

export function hostsIn(text) {
  const hosts = new Set(), s = normalize(String(text ?? '').slice(0, MAX_TEXT));
  for (const m of s.matchAll(URL_RE)) {
    const link = cleanLink(m[0]);
    try { const h = new URL(link.startsWith('www.') ? `https://${link}` : link).hostname.toLowerCase().replace(/\.$/, ''); if (h) hosts.add(h); } catch { /* not a URL */ }
  }
  for (const m of s.matchAll(BARE_RE)) { const h = m[0].split(/[/:]/)[0].replace(/\.$/, ''); if (h) hosts.add(h); }
  return [...hosts];
}
const isHost = (host, domain) => host === domain || host.endsWith(`.${domain}`);

// The sites that are ours or that the community links to on purpose. Any other host with "tacit" in its name is somebody imitating us. WATCH_ALLOW_HOSTS adds to this list without a code change.
const OUR_HOSTS = ['tacit.finance', 'tacitscan.io', 'tacit.wei.limo', 'tacit.gwei.limo'];
// Letters from other alphabets that pass for a Latin one (Cyrillic and Greek mostly): a lookalike site is spelled with them, and its host reaches us as punycode (xn--...).
const CONFUSABLE = { 'а': 'a', 'с': 'c', 'е': 'e', 'і': 'i', 'ј': 'j', 'о': 'o', 'р': 'p', 'ѕ': 's', 'ԁ': 'd', 'х': 'x', 'у': 'y', 'ӏ': 'l',
  'ο': 'o', 'ν': 'v', 'ι': 'i', 'α': 'a', 'ρ': 'p', 'τ': 't', 'κ': 'k', 'ı': 'i', 'ɑ': 'a', 'ɡ': 'g', 'ᴄ': 'c', 'ᴛ': 't', 'ɪ': 'i' };
// How a host reads once the tricks are undone: punycode decoded, accents dropped, look-alike letters replaced by the Latin ones.
export const fold = (host) => {
  let u = String(host ?? ''); try { u = domainToUnicode(u) || u; } catch { /* keep as is */ }
  return Array.from(u.normalize('NFD').replace(/\p{M}/gu, '')).map((c) => CONFUSABLE[c] ?? c).join('');
};
// "tacit" as it is imitated: tac1t, t4cit, taclt (digits and an l standing in for letters)
const TACIT_LIKE = /t[a4]c[i1l]t/;
const OFFICIAL_DISCORD = ['discord.com', 'discord.gg', 'discordapp.com', 'discordapp.net', 'discord.gift', 'discord.media', 'discord.new', 'discord.dev', 'discord.design', 'discordstatus.com'];
const DISCORD_FAKE = /discord[-.]?gifts?|dlscord|discorcl|discord[-.]?nitro|discrod|disc0rd|dicsord|discord[-.]?(?:airdrop|promo|drop|free)/;
const SHORTENERS = ['bit.ly', 'tinyurl.com', 'cutt.ly', 'rb.gy', 'is.gd', 'shorturl.at'];
const THROWAWAY_TLD = /\.(?:xyz|top|click|live|site|icu|cfd)$/;
const CLAIM_WORDS = /\b(?:claim|airdrop|mint|verify|connect (?:your )?wallet|free|giveaway)\b/i;
const INVITE_RE = /(?:discord\.gg|discord(?:app)?\.com\/invite)\/([a-z0-9-]{2,32})/gi;

// ---- seed phrases and keys -----------------------------------------------------------------------------------------------------------------------------------
const SECRET = String.raw`(?:seed[\s-]*phrases?|recovery[\s-]*phrases?|secret[\s-]*(?:recovery[\s-]*)?phrases?|private[\s-]*keys?|mnemonics?|key[\s-]?stores?|(?:12|24|twelve|twenty[\s-]*four)[\s-]*words?|recovery[\s-]*words?|seed[\s-]*words?)`;
// verbs that, aimed at someone's secret, are a request on their own
const ASK_A = String.raw`(?:send(?:ing)?|shar(?:e|ing)|giv(?:e|ing)|dm(?:ming)?|show(?:ing)?|provid(?:e|ing)|submit(?:ting)?|tell(?:ing)?|verif(?:y|ying)|validat(?:e|ing)|sync(?:ing)?)`;
// verbs that are ordinary in a how-to ("enter your private key in Settings", "paste your seed phrase into the import box"): a request only next to a scam cue
const ASK_B = String.raw`(?:enter(?:ing)?|import(?:ing)?|typ(?:e|ing)|past(?:e|ing))`;
const ME_US = String.raw`(?:me|us|support|admin|the (?:team|admin|mod|support))`;
const YOUR = String.raw`(?:your|ur|ya)`;
// between the verb and the secret, a question or a lesson ("how to", "my", "tips", "protect") means nobody is being asked for anything
const PLAIN = String.raw`(?:(?!\b(?:my|how|why|where|what|whether|if|tips?|guide|protect|keep|store|safely|secure|backup)\b)[\s\S])`;
const FORMS_A = [
  new RegExp(String.raw`\b${ASK_A}\b\s+${ME_US}\b${PLAIN}{0,60}?\b${SECRET}\b`, 'g'),                          // "send me your seed phrase", "give us the 12 words"
  new RegExp(String.raw`\b${ASK_A}\b${PLAIN}{0,60}?\b${YOUR}\b[\s\S]{0,12}?\b${SECRET}\b`, 'g'),             // "share your seed phrase", "verify your 12 word recovery phrase"
];
const FORM_B = new RegExp(String.raw`\b${ASK_B}\b${PLAIN}{0,60}?\b${YOUR}\b[\s\S]{0,12}?\b${SECRET}\b`, 'g');
// "your seed phrase so we can verify it": "we" is the support impersonator, a request on its own. "your seed phrase to import it" is as often a how-to ("you need your recovery phrase to restore the wallet"), so it counts only next to a scam cue.
const THEN_VERBS = String.raw`(?:verif(?:y|ication)|validat(?:e|ion)|sync(?:hroni[sz]e)?|import|claim|unlock|restore|recover|resolve|fix|rectify)`;
const FORM_NOUN_WE = new RegExp(String.raw`\b${YOUR}\b[\s\S]{0,12}?\b${SECRET}\b[\s\S]{0,60}?\b(?:so (?:we|i) can|and (?:we|i) will)\s+${THEN_VERBS}`, 'g');
const FORM_NOUN_TO = new RegExp(String.raw`\b${YOUR}\b[\s\S]{0,12}?\b${SECRET}\b[\s\S]{0,60}?\bto\s+${THEN_VERBS}`, 'g');
const SCAM_CUE = /\b(?:support|admin|mod(?:erator)?s?|team|agent|claim|airdrop|unlock|synchroni[sz]e|rectif(?:y|ication)|resolve|fix|dm|link|click|website|site|portal|bot|form|migrat(?:e|ion)|verification|validation)\b/;
// the usual warnings must stay silent, whatever else the message says
const WARNING = /(?:never|don'?t|dont|do not),?\s+(?:ever,?\s+)?(?:share|send|give|enter|tell|show|post|paste|provide|type|dm|message|ask)|(?:will|would|do|does)\s+never\s+ask|(?:nobody|no one|no-one)\s+(?:will|should|would|needs? to|ever)\s+(?:ask|need|request)|(?:never|won'?t|will not)\s+(?:ever\s+)?ask\s+(?:you\s+)?for/;
const NEGATION_BEFORE = /\b(?:never|don'?t|dont|do not|not|no one|nobody|no-one|shouldn'?t|should not|won'?t|will not|cannot|can'?t|cant|stop|avoid)\b/;

// a message that is nothing but a code block (or a single inline code span) is someone showing code, not asking for anything
const entirelyCode = (s) => /^\s*```[\s\S]*```\s*$/.test(s) || /^\s*`[^`\n]+`\s*$/.test(s);

function seedAsk(text) {
  const t = normalize(text);
  if (entirelyCode(String(text ?? '')) || WARNING.test(t)) return false;
  // a negation counts only inside the same clause as the ask ("don't worry, just send me your seed phrase" is still a request)
  const live = (re) => { for (const m of t.matchAll(re)) { const clause = t.slice(Math.max(0, m.index - 40), m.index).split(/[.,!?;:\n]/).pop(); if (!NEGATION_BEFORE.test(clause)) return true; } return false; };
  return FORMS_A.some((re) => live(re)) || live(FORM_NOUN_WE) || (SCAM_CUE.test(t) && (live(FORM_B) || live(FORM_NOUN_TO)));
}

// 12 or more words in a row that are all on the BIP39 list (and not one word over and over) is a recovery phrase somebody pasted: ordinary writing is full of words that are not on the list
function seedPosted(text) {
  const words = String(text ?? '').normalize('NFKC').toLowerCase().match(/[a-z]+/g) || [];
  let run = [];
  const done = () => run.length >= 12 && new Set(run).size >= 8;
  for (const w of words) {
    if (WORDSET.has(w)) { run.push(w); if (done()) return true; } else run = [];
  }
  return false;
}

// ---- the other rules -----------------------------------------------------------------------------------------------------------------------------------------
const DM_ME = /\b(?:dm me|dm us|pm me|inbox me|message me (?:privately|in private|on dm)|contact (?:our |the )?support|admin will dm|(?:support|admin|moderator|team)(?: team| agent)? (?:will|can) (?:dm|message) you|(?:dm|message) (?:the )?(?:support|admin))\b/;
const WALLET_TROUBLE = /\b(?:wallet|claim|refund|recover(?:y)?|stuck|funds|unlock|airdrop)\b/;
const SHILL_HITS = [/\bpump(?:ing|ed)?\b/, /\b1000x\b/, /\b100x\b/, /\bguaranteed\b/, /\bbuy now\b/, /\bmoon(?:ing)?\b/, /don'?t miss/, /\b0x[a-f0-9]{40}\b/, /(?:^|\s)\$[a-z][a-z0-9]{1,9}\b/];

// ---- who is looked at twice -----------------------------------------------------------------------------------------------------------------------------------
const INSULTS = /\b(?:idiot|moron|stupid|dumb(?:ass)?|retard(?:ed)?|shut up|stfu|kys|kill yourself|piece of shit|asshole|bitch|loser|scumbag|trash dev|fuck you|fuck off)\b/;
const FUD_WORDS = /\b(?:scam|rug|rugpull|rug pull|ponzi|fraud|exit scam|dump|insolvent|devs are)\b/;
const MANIPULATION_WORDS = /\b(?:pump(?:ing|ed)?|shill(?:ing)?|1000x|100x|guaranteed|moon(?:ing)?|wash trad\w*|front.?run\w*)\b/;

// sites that are ordinary to link to: a link to one of them is not a reason to ask the model
const BENIGN_HOSTS = [...OUR_HOSTS, 'github.com', 'etherscan.io', 'basescan.org', 'arbiscan.io', 'mempool.space', 'blockstream.info', 'wikipedia.org', 'youtube.com', 'youtu.be', 'x.com', 'twitter.com', 'discord.com', 'discord.gg', 'discordapp.com'];

export function needsModel(msg, ctx = {}) {
  const cfg = { modelNewMemberDays: 30, ...(ctx.config || {}) }, text = String(msg.content ?? '').slice(0, MAX_TEXT), t = normalize(text);
  const joined = ctx.joinedDays == null ? null : Number(ctx.joinedDays), newish = joined == null || joined < cfg.modelNewMemberDays;
  const benign = [...BENIGN_HOSTS, ...(ctx.allowHosts ? [...ctx.allowHosts] : [])], odd = hostsIn(text).filter((h) => !benign.some((x) => isHost(h, x)));
  return (odd.length > 0 && newish) || INSULTS.test(t) || (FUD_WORDS.test(t) && newish) || MANIPULATION_WORDS.test(t);
}

// ---- repeats: the same text from one person in several channels within a short time. Bounded: it forgets what is old and can never grow past `max` entries.
export function makeTracker({ max = 2000, windowMs = 90000, maxChannels = 50 } = {}) {
  const map = new Map(); let lastSweep = 0;
  const sweep = (now) => {
    if (now - lastSweep < 1000) return; lastSweep = now;
    for (const [k, chans] of map) { for (const [c, at] of chans) if (now - at > windowMs) chans.delete(c); if (!chans.size) map.delete(k); }
  };
  return {
    record(authorId, text, channelId, now = Date.now()) {
      sweep(now);
      const key = `${authorId}\u0000${String(text).slice(0, 200)}`, chans = map.get(key) || new Map();
      chans.set(String(channelId), now); if (chans.size > maxChannels) chans.delete(chans.keys().next().value);
      map.delete(key); map.set(key, chans);                                    // most recent last
      while (map.size > max) map.delete(map.keys().next().value);
      return [...chans.values()].filter((at) => now - at <= windowMs).length;
    },
    get size() { return map.size; },
  };
}

// msg: { content, authorId, channelId, mentionCount, hasEveryone }   ctx: { isStaff, joinedDays, now, recent (a tracker, or null for an edited message), allowInvites (Set), config: { newMemberDays } }
export function evaluate(msg, ctx = {}) {
  const text = String(msg.content ?? '').slice(0, MAX_TEXT);
  if (ctx.isStaff || text.trim().length < 4) return NONE;
  const cfg = { newMemberDays: 7, ...(ctx.config || {}) }, t = normalize(text), now = ctx.now ?? Date.now();
  const joined = ctx.joinedDays == null ? null : Number(ctx.joinedDays), isNew = joined == null || joined < cfg.newMemberDays;
  const hosts = hostsIn(text), hits = [];

  if (seedAsk(text)) hits.push('seed-ask');
  if (seedPosted(text)) hits.push('seed-posted');
  // also the "official-looking name@real-host" trick: https://tacit.finance@evil.example shows the first part and goes to the second
  const own = [...OUR_HOSTS, ...(ctx.allowHosts ? [...ctx.allowHosts] : [])];
  const imitates = (h) => { if (own.some((d) => isHost(h, d))) return false; const f = fold(h); return TACIT_LIKE.test(f) || (DISCORD_FAKE.test(f) && !OFFICIAL_DISCORD.some((d) => isHost(h, d))); };
  if (hosts.some(imitates) || /https?:\/\/[^\s/@]*\.[^\s/@]*@/i.test(text)) hits.push('phish-typosquat');
  if (hosts.some((h) => SHORTENERS.some((s) => isHost(h, s)) || THROWAWAY_TLD.test(h)) && CLAIM_WORDS.test(t)) hits.push('phish-link');
  const allow = ctx.allowInvites instanceof Set ? ctx.allowInvites : new Set(ctx.allowInvites || []);
  if (isNew) for (const m of text.matchAll(INVITE_RE)) if (!allow.has(m[1].toLowerCase())) { hits.push('invite-spam'); break; }
  if ((Number(msg.mentionCount) || 0) >= 5 || msg.hasEveryone || /@everyone|@here/.test(text)) hits.push('mass-mention');
  if (ctx.recent && t.length >= 20 && ctx.recent.record(msg.authorId, t, msg.channelId, now) >= 3) hits.push('repeat-spam');
  if (DM_ME.test(t) && WALLET_TROUBLE.test(t)) hits.push('dm-me-scam');
  if (isNew && SHILL_HITS.filter((re) => re.test(t)).length >= 2) hits.push('shill');

  if (hits.length) {
    return { action: hits.some((id) => RULES[id].action === 'delete') ? 'delete' : 'flag', severity: hits.some((id) => RULES[id].severity === 'high') ? 'high' : 'normal',
      reasons: hits.map((id) => ({ id, label: RULES[id].label, source: 'rule' })) };
  }
  return needsModel(msg, ctx) ? { action: 'model', severity: 'normal', reasons: [] } : NONE;
}
