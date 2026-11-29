// The fixed rules of the message watcher. Pure functions: they look at ONE message and say whether a moderator should see it, and why. They never touch Discord and never act on anything;
// the watcher reports what they find and the API decides (by default it only flags).
//
//   delete-class (the watcher ASKS for a removal; the API may still only flag):  seed-ask, seed-posted, phish-typosquat
//   flag-class:                                                                  phish-link, invite-spam, mass-mention, repeat-spam, dm-me-scam, shill
//   evaluate() -> { action: 'delete' | 'flag' | 'model' | 'none', severity: 'high' | 'normal', reasons: [{ id, label, source: 'rule' }] }
//   'model' means no rule fired but the message is worth a second look by the model (needsModel).
//
// A rule that is too eager costs a moderator a click, never more: so a doubtful pattern is only ever flagged, and the three delete-class rules are written to stay silent on warnings
// ("never share your seed phrase"), questions ("how do I import my seed phrase") and ordinary writing. A request that reads like a question, a quote, a warning to others or a code block is
// still reported, but as a quiet flag: nothing is asked to be removed for it.
// (No character in this file is typed as a \u escape or as a look-alike: the tables below are built from code points, so a copy of the file cannot quietly turn one into another.)
import { domainToUnicode } from 'node:url';
import { BIP39_WORDS } from './bip39.mjs';

const WORDSET = new Set(BIP39_WORDS);

export const RULES = Object.freeze({
  'seed-ask': { label: 'asks for a seed phrase or private key', action: 'delete', severity: 'high' },
  'seed-posted': { label: 'posted what looks like a recovery phrase or a private key', action: 'delete', severity: 'high' },
  'phish-typosquat': { label: 'links to a lookalike of our site or of Discord', action: 'delete', severity: 'high' },
  'phish-link': { label: 'a shortened or throwaway link with claim or airdrop wording', action: 'flag', severity: 'normal' },
  'invite-spam': { label: 'an invite to another server from a new member', action: 'flag', severity: 'normal' },
  'mass-mention': { label: 'mentions many people or everyone', action: 'flag', severity: 'normal' },
  'repeat-spam': { label: 'the same message in several channels', action: 'flag', severity: 'normal' },
  'dm-me-scam': { label: 'asks people to DM about wallet trouble', action: 'flag', severity: 'normal' },
  'shill': { label: 'looks like token shilling from a new member', action: 'flag', severity: 'normal' },
});
const WEAK_LABEL = ' - maybe a question or a quote';
const NONE = Object.freeze({ action: 'none', severity: 'normal', reasons: Object.freeze([]) });

// ---- reading text ---------------------------------------------------------------------------------------------------------------------------------------------
// Letters from other alphabets that pass for a Latin one (Cyrillic and Greek mostly). [code point, the letter it passes for]
const CONFUSABLE = new Map([[0x430, 'a'], [0x441, 'c'], [0x435, 'e'], [0x456, 'i'], [0x458, 'j'], [0x43e, 'o'], [0x440, 'p'], [0x455, 's'], [0x501, 'd'], [0x445, 'x'], [0x443, 'y'], [0x4cf, 'l'],
  [0x3bf, 'o'], [0x3bd, 'v'], [0x3b9, 'i'], [0x3b1, 'a'], [0x3c1, 'p'], [0x3c4, 't'], [0x3ba, 'k'], [0x131, 'i'], [0x251, 'a'], [0x261, 'g'], [0x1d04, 'c'], [0x1d1b, 't'], [0x26a, 'i']].map(([cp, ch]) => [String.fromCodePoint(cp), ch]));
// What shows nothing: format characters (zero-width, soft hyphen, bidi controls), the combining grapheme joiner, the Hangul fillers, the Mongolian vowel separator, a variation selector.
const INVISIBLE = new RegExp(`[\\p{Cf}${[0x34f, 0x115f, 0x1160, 0x180e, 0x3164, 0xffa0].map((c) => String.fromCodePoint(c)).join('')}${String.fromCodePoint(0xfe00)}-${String.fromCodePoint(0xfe0f)}]`, 'gu');
// Compatibility forms folded to plain ones (full-width letters become ordinary letters), invisible characters gone, lower case, whitespace collapsed. Enough to read a link with.
const plainText = (s) => String(s ?? '').normalize('NFKC').slice(0, MAX_TEXT).replace(INVISIBLE, '').toLowerCase().replace(/\s+/g, ' ').trim();
// The same, and accents and marks gone, and look-alike letters from other alphabets read as the Latin ones. The word rules read this, so none of those tricks hides a word from them.
// (Not for links: a look-alike host must stay different from the real one.)
export const normalize = (s) => Array.from(plainText(s).normalize('NFD').replace(/\p{M}/gu, '')).map((c) => CONFUSABLE.get(c) ?? c).join('');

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
  const hosts = new Set(), s = plainText(String(text ?? '').slice(0, MAX_TEXT));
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
// How a host reads once the tricks are undone: punycode decoded, then read like any other text (accents dropped, look-alike letters replaced by the Latin ones).
export const fold = (host) => { let u = String(host ?? ''); try { u = domainToUnicode(u) || u; } catch { /* keep as is */ } return normalize(u); };
// "tacit" as it is imitated: tac1t, t4cit, taclt (digits and an l standing in for letters)
const TACIT_LIKE = /t[a4]c[i1l]t/;
const OFFICIAL_DISCORD = ['discord.com', 'discord.gg', 'discordapp.com', 'discordapp.net', 'discord.gift', 'discord.media', 'discord.new', 'discord.dev', 'discord.design', 'discordstatus.com'];
const DISCORD_FAKE = /discord[-.]?gifts?|dlscord|discorcl|discord[-.]?nitro|discrod|disc0rd|dicsord|discord[-.]?(?:airdrop|promo|drop|free)/;
const SHORTENERS = ['bit.ly', 'tinyurl.com', 'cutt.ly', 'rb.gy', 'is.gd', 'shorturl.at'];
const THROWAWAY_TLD = /\.(?:xyz|top|click|live|site|icu|cfd)$/;
const CLAIM_WORDS = /\b(?:claim|airdrop|mint|verify|connect (?:your )?wallet|free|giveaway)\b/i;
const INVITE_RE = /(?:discord\.gg|discord(?:app)?\.com\/invite)\/([a-z0-9-]{2,32})/gi;

// ---- seed phrases and keys -----------------------------------------------------------------------------------------------------------------------------------
const SECRET = String.raw`(?:seed[\s-]*phrases?|recovery[\s-]*phrases?|secret[\s-]*(?:recovery[\s-]*)?phrases?|private[\s-]*keys?|secret[\s-]*keys?|wallet[\s-]*(?:keys?|phrases?)|mnemonics?|key[\s-]?stores?|(?:12|24|twelve|twenty[\s-]*four)[\s-]*words?|recovery[\s-]*words?|seed[\s-]*words?)`;
// verbs that, aimed at someone's secret, are a request on their own
const ASK_A = String.raw`(?:send(?:ing)?|shar(?:e|ing)|giv(?:e|ing)|dm(?:ming)?|show(?:ing)?|provid(?:e|ing)|submit(?:ting)?|tell(?:ing)?|verif(?:y|ying)|validat(?:e|ing)|sync(?:ing)?|post(?:ing)?|upload(?:ing)?|forward(?:ing)?|drop(?:ping)?|reply(?:ing)?\s+with)`;
// verbs that are ordinary in a how-to ("enter your private key in Settings", "paste your seed phrase into the import box", "write down your seed phrase"): a request only next to a scam cue
const ASK_B = String.raw`(?:enter(?:ing)?|import(?:ing)?|typ(?:e|ing)|past(?:e|ing)|writ(?:e|ing)|cop(?:y|ying)|put(?:ting)?)`;
const ME_US = String.raw`(?:me|us|support|admin|the (?:team|admin|mod|support))`;
const YOUR = String.raw`(?:your|ur|ya)`;
// between the verb and the secret, a question or a lesson ("how to", "my", "tips", "protect") means nobody is being asked for anything
const PLAIN = String.raw`(?:(?!\b(?:my|how|why|where|what|whether|if|tips?|guide|protect|keep|store|safely|secure|backup)\b)[\s\S])`;
// A request in the plain words of the scam, strong on its own: "send me your seed phrase", "give us the 12 words", "share your recovery phrase", "I need your seed phrase", "please provide the 12 words"
const FORMS_A = [
  new RegExp(String.raw`\b${ASK_A}\b\s+${ME_US}\b${PLAIN}{0,60}?\b${SECRET}\b`, 'g'),
  new RegExp(String.raw`\b${ASK_A}\b${PLAIN}{0,60}?\b${YOUR}\b[\s\S]{0,12}?\b${SECRET}\b`, 'g'),
  new RegExp(String.raw`\b(?:i|we)\s+(?:need|require|want|must have)\b${PLAIN}{0,30}?\b${YOUR}\b[\s\S]{0,12}?\b${SECRET}\b`, 'g'),
  new RegExp(String.raw`\b(?:please|pls|kindly)\s+${ASK_A}\b${PLAIN}{0,40}?\b(?:the|your|ur|ya)\b[\s\S]{0,12}?\b${SECRET}\b`, 'g'),
];
// "your seed phrase so we can verify it": "we" is the support impersonator, a request on its own
const THEN_VERBS = String.raw`(?:verif(?:y|ication)|validat(?:e|ion)|sync(?:hroni[sz]e)?|import|claim|unlock|restore|recover|resolve|fix|rectify)`;
const FORM_NOUN_WE = new RegExp(String.raw`\b${YOUR}\b[\s\S]{0,12}?\b${SECRET}\b[\s\S]{0,60}?\b(?:so (?:we|i) can|and (?:we|i) will)\s+${THEN_VERBS}`, 'g');
// the verbs that are also how-tos ("enter your private key to import it", "you need your recovery phrase to restore the wallet") count only next to a scam cue: a strong one, or a weak one for a quiet flag
const FORM_B = new RegExp(String.raw`\b${ASK_B}\b${PLAIN}{0,60}?\b${YOUR}\b[\s\S]{0,12}?\b${SECRET}\b`, 'g');
const FORM_NOUN_TO = new RegExp(String.raw`\b${YOUR}\b[\s\S]{0,12}?\b${SECRET}\b[\s\S]{0,60}?\bto\s+${THEN_VERBS}`, 'g');
const STRONG_CUE = /\b(?:support|admin|moderators?|mods?|team|agent|claim|airdrop|unlock|synchroni[sz]e|rectif(?:y|ication)|resolve|dm|migrat(?:e|ion)|verification|validation|giveaway|reward|prize|refund|compensation)\b/;
const WEAK_CUE = /\b(?:link|click|website|site|portal|bot|form|fix)\b/;
// A prohibition ("never share", "will never ask you to send", "do not enter") silences an ask it governs: one in the same clause before it, or right up against it ("Never, ever, share ...").
// One that comes after it, or in another sentence, does not: "Send me your seed phrase. Don't share it publicly!" is still a request.
const WARNING = /(?:never|don'?t|dont|do not),?\s+(?:ever,?\s+)?(?:share|send|give|enter|tell|show|post|paste|provide|type|dm|message|ask)|(?:will|would|do|does)\s+never\s+ask|(?:nobody|no one|no-one)\s+(?:will|should|would|needs? to|ever)\s+(?:ask|need|request)|(?:never|won'?t|will not)\s+(?:ever\s+)?ask\s+(?:you\s+)?for/g;
const NEGATION_BEFORE = /\b(?:never|don'?t|dont|do not|not|no one|nobody|no-one|shouldn'?t|should not|won'?t|will not|cannot|can'?t|cant|stop|avoid)\b/;
// What makes a request read as something else: a question about asking ("why would anyone ask you to send"), somebody else's words ("someone DMed me", "scammers say"), advice about scams, a quote
const QUESTION = /^(?:why|how|what|whether|if|is it|is this|is that|are they|are these|does|did|has anyone|have you|should|would|could|can someone)\b/;
const REPORTED = /\b(?:said|says|saying|asked|asks|asking|told|tells|telling|dmed|messaged|wrote|claims?|claiming|scammers?|phishers?|those who|whoever)\b/;
const ADVICE = /\b(?:beware|careful|warning|scams?|scammers?|scammed|phish\w*|fraud\w*|reported?|is it safe|stay away|be wary)\b/;
const QUOTE_MARKS = new RegExp(`["${String.fromCodePoint(0x201c, 0x201d, 0x2018, 0x2019)}\`]|(?<![a-z])'|'(?![a-z])`, 'g');
const inQuote = (s, idx) => (s.slice(0, idx).match(QUOTE_MARKS) || []).length % 2 === 1;

// a message that is nothing but a code block (or a single inline code span) is someone showing code: an ask inside it is only ever a quiet flag
const entirelyCode = (s) => /^\s*```[\s\S]*```\s*$/.test(s) || /^\s*`[^`\n]+`\s*$/.test(s);

// single letters spread out ("s e e d  p h r a s e", "s.e.e.d") are put back together; digits and symbols standing for letters inside a word ("s33d phr4se") are read as the letters
const joinSpread = (t) => t.replace(/\b[a-z](?:[ .\-_*][a-z]\b){3,}/g, (m) => m.replace(/[ .\-_*]/g, ''));
const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's' };
const deLeet = (t) => t.replace(/[a-z0-9@$]+/g, (w) => ((w.match(/[a-z]/g) || []).length >= 2 ? w.replace(/[013457@$]/g, (c) => LEET[c]) : w));

const governed = (s, idx) => { for (const w of s.matchAll(WARNING)) if (w.index < idx && idx - (w.index + w[0].length) <= 24) return true; return false; };
// a match that is a request: not after a negation in its own clause, and not governed by a prohibition
const live = (s, m) => { const before = s.slice(Math.max(0, m.index - 40), m.index).split(/[.,!?;:\n]/).pop(); return !NEGATION_BEFORE.test(before) && !governed(s, m.index); };

function* requests(s, strongCue, weakCue) {
  for (const re of FORMS_A) for (const m of s.matchAll(re)) if (live(s, m)) yield { index: m.index, level: 'strong' };
  for (const m of s.matchAll(FORM_NOUN_WE)) if (live(s, m)) yield { index: m.index, level: 'strong' };
  for (const re of [FORM_B, FORM_NOUN_TO]) for (const m of s.matchAll(re)) if (live(s, m)) { const level = strongCue ? 'strong' : weakCue ? 'weak' : null; if (level) yield { index: m.index, level }; }
}

// -> 'strong' (a request, plainly), 'weak' (one that reads as a question, a quote, advice or code, or that has only a weak cue: worth a quiet flag, never a removal), or false.
// It reads sentence by sentence (and line by line), so a prohibition or a question in one sentence says nothing about the next.
export function seedAsk(text) {
  const raw = String(text ?? '').slice(0, MAX_TEXT), code = entirelyCode(raw), all = normalize(raw), strongCue = STRONG_CUE.test(all), weakCue = WEAK_CUE.test(all);
  let best = false;
  for (const piece of raw.split(/(?<=[.!?])\s+|\n+/)) {
    const quotedLine = /^\s*>/.test(piece), base = joinSpread(normalize(piece)), leet = deLeet(base);
    for (const s of leet === base ? [base] : [base, leet]) {
      for (const hit of requests(s, strongCue, weakCue)) {
        const marked = code || quotedLine || QUESTION.test(s) || REPORTED.test(s.slice(0, hit.index)) || ADVICE.test(s) || inQuote(s, hit.index);
        if (hit.level === 'strong' && !marked) return 'strong';
        best = 'weak';
      }
    }
  }
  return best;
}

// 12 or more words in a row that are all on the BIP39 list (and not one word over and over) is a recovery phrase somebody pasted: ordinary writing is full of words that are not on the list.
// A private key in a format that cannot be mistaken for anything else counts too: an extended key (xprv...), a WIF key, or "private key" next to 64 hex digits (a bare 64 hex string is a
// transaction hash as often as a key, so on its own it is nothing).
const KEY_FORMS = [/\b[xyzt]prv[1-9a-hj-np-za-km-z]{100,}\b/i, /\b[5KL][1-9A-HJ-NP-Za-km-z]{50,51}\b/];
const KEY_WORDED = /(?:private|priv|secret)[\s_-]*key[^\n]{0,16}?(?:0x)?[a-f0-9]{64}\b/;
function seedPosted(text) {
  const raw = String(text ?? '').slice(0, MAX_TEXT);
  if (KEY_FORMS.some((re) => re.test(raw)) || KEY_WORDED.test(normalize(raw))) return true;
  const words = normalize(raw).match(/[a-z]+/g) || [];
  let run = [];
  const done = () => run.length >= 12 && new Set(run).size >= 8;
  for (const w of words) {
    if (WORDSET.has(w)) { run.push(w); if (done()) return true; } else run = [];
  }
  return false;
}

// ---- the other rules -----------------------------------------------------------------------------------------------------------------------------------------
// What must never leave this process or be shown to a person: the words of a recovery phrase and a private key. Six or more words in a row from the BIP39 list are masked (a phrase with a typo
// in it gets past the rules, and would otherwise reach a log or the model), and so are the key formats above.
export function redactSecrets(text) {
  let s = String(text ?? '').slice(0, MAX_TEXT).normalize('NFKC').slice(0, MAX_TEXT).replace(INVISIBLE, '');
  for (const re of KEY_FORMS) s = s.replace(new RegExp(re.source, `${re.flags}g`), '[key]');
  s = s.replace(/((?:private|priv|secret)[\s_-]*key[^\n]{0,16}?)(?:0x)?[a-f0-9]{64}\b/gi, '$1[key]');
  const words = [...s.matchAll(/[A-Za-z]+/g)];
  let out = '', last = 0, i = 0;
  while (i < words.length) {
    let j = i;
    while (j < words.length && WORDSET.has(words[j][0].toLowerCase()) && (j === i || /^[^A-Za-z]*$/.test(s.slice(words[j - 1].index + words[j - 1][0].length, words[j].index)))) j++;
    if (j - i >= 6) { out += s.slice(last, words[i].index) + '[recovery phrase words]'; last = words[j - 1].index + words[j - 1][0].length; i = j; } else i = Math.max(j, i + 1);
  }
  return out + s.slice(last);
}

// ("contact support" alone is what a how-to says; it counts only when it points somewhere private: Telegram, WhatsApp, a DM)
const DM_ME = /\b(?:dm me|dm us|pm me|inbox me|message me (?:privately|in private|on dm)|admin will dm|(?:support|admin|moderator|team)(?: team| agent)? (?:will|can) (?:dm|message) you|(?:dm|message) (?:the )?(?:support|admin)|contact (?:our |the )?(?:support|admin|team)\b[^.!?\n]{0,40}\b(?:on|via|through|at|in)\s+(?:telegram|whatsapp|signal|t\.me|wa\.me|dm|private))\b/;
const NEVER_DM = /\b(?:never|won'?t|will not|do not|don'?t|nobody|no one|not)\b[^.!?\n]{0,25}\b(?:dm|message|contact|inbox|pm)\b/;
const WALLET_TROUBLE = /\b(?:wallet|claim|refund|recover(?:y)?|stuck|funds|unlock|airdrop)\b/;
// Shilling is hype wording; an address or a ticker alone is a support question ("my $TAC to 0x... failed"). Two bits of hype, or one next to an address or a ticker that is not a well-known one.
const HYPE = [/\bpump(?:ing|ed)?\b/, /\b1000x\b/, /\b100x\b/, /\bguaranteed\b/, /\bbuy now\b/, /\bmoon(?:ing)?\b/, /don'?t miss/];
const PLUMBING = [/\b0x[a-f0-9]{40}\b/, /(?:^|\s)\$(?!(?:tac|tacit|eth|btc|usdc|usdt|dai|weth|wbtc|sol|bnb|xrp|doge|ltc|bch|link|uni|aave|matic|arb|op)\b)[a-z][a-z0-9]{1,9}\b/];
const shilling = (t) => { const hype = HYPE.filter((re) => re.test(t)).length, plumbing = PLUMBING.filter((re) => re.test(t)).length; return hype >= 2 || (hype >= 1 && plumbing >= 1); };

// ---- who is looked at twice -----------------------------------------------------------------------------------------------------------------------------------
const INSULTS = /\b(?:idiot|moron|dumbass|retard(?:ed)?|shut up|stfu|kys|kill yourself|piece of shit|asshole|bitch|loser|scumbag|trash dev|fuck you|fuck off)\b/;
const FUD_WORDS = /\b(?:scam|rug|rugpull|rug pull|ponzi|fraud|exit scam|dump|insolvent|devs are)\b/;
const MANIPULATION_WORDS = /\b(?:pump(?:ing|ed)?|shill(?:ing)?|1000x|100x|guaranteed|moon(?:ing)?|wash trad\w*|front.?run\w*)\b/;
// a message about a secret that asks something of "you" and that no rule caught is worth a look by the model too (the rules read plain words; people write around them)
const SECRETISH = /\b(?:seed|mnemonic|private key|secret key|recovery phrase|recovery words|12 words|24 words|keystore|passphrase)\b/;
const YOU = /\b(?:you|your|ur|ya|u)\b/;
const ASKISH = /\b(?:send|give|share|dm|show|post|paste|type|enter|submit|provide|tell|write|upload|forward|reply|drop|need|require|verify|confirm|sync|import|restore|recover|claim|connect|unlock)\b/;

// sites that are ordinary to link to: a link to one of them is not a reason to ask the model
const BENIGN_HOSTS = [...OUR_HOSTS, 'github.com', 'etherscan.io', 'basescan.org', 'arbiscan.io', 'solscan.io', 'blockchair.com', 'mempool.space', 'blockstream.info', 'wikipedia.org', 'youtube.com', 'youtu.be',
  'x.com', 'twitter.com', 'discord.com', 'discord.gg', 'discordapp.com', 'discordapp.net', 'tenor.com', 'giphy.com', 'reddit.com', 'google.com', 'imgur.com', 'medium.com', 'substack.com', 'notion.so',
  'coingecko.com', 'coinmarketcap.com', 'defillama.com', 'dune.com', 'l2beat.com', 'ethereum.org', 'bitcoin.org', 'stackoverflow.com', 'tradingview.com', 'arxiv.org'];

export function needsModel(msg, ctx = {}) {
  const cfg = { modelNewMemberDays: 30, ...(ctx.config || {}) }, text = String(msg.content ?? '').slice(0, MAX_TEXT), t = normalize(text);
  const joined = ctx.joinedDays == null ? null : Number(ctx.joinedDays), newish = joined == null || joined < cfg.modelNewMemberDays;
  const benign = [...BENIGN_HOSTS, ...(ctx.allowHosts ? [...ctx.allowHosts] : [])], odd = hostsIn(text).filter((h) => !benign.some((x) => isHost(h, x)));
  return (odd.length > 0 && newish) || INSULTS.test(t) || (FUD_WORDS.test(t) && newish) || MANIPULATION_WORDS.test(t) || (SECRETISH.test(t) && YOU.test(t) && ASKISH.test(t));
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
      const key = `${authorId}\x00${String(text).slice(0, 200)}`, chans = map.get(key) || new Map();
      chans.set(String(channelId), now); if (chans.size > maxChannels) chans.delete(chans.keys().next().value);
      map.delete(key); map.set(key, chans);                                    // most recent last
      while (map.size > max) map.delete(map.keys().next().value);
      return [...chans.values()].filter((at) => now - at <= windowMs).length;
    },
    get size() { return map.size; },
  };
}

// msg: { content, authorId, channelId, mentionCount, hasEveryone }   ctx: { isStaff, joinedDays, now, recent (a tracker, or null for an edited message), allowInvites (Set), allowHosts (Set), config: { newMemberDays } }
export function evaluate(msg, ctx = {}) {
  const text = String(msg.content ?? '').slice(0, MAX_TEXT);
  if (ctx.isStaff || text.trim().length < 4) return NONE;
  const cfg = { newMemberDays: 7, ...(ctx.config || {}) }, t = normalize(text), now = ctx.now ?? Date.now();
  const joined = ctx.joinedDays == null ? null : Number(ctx.joinedDays), isNew = joined == null || joined < cfg.newMemberDays;
  const hosts = hostsIn(text), hits = [], weak = new Set();

  const ask = seedAsk(text); if (ask) { hits.push('seed-ask'); if (ask === 'weak') weak.add('seed-ask'); }
  if (seedPosted(text)) hits.push('seed-posted');
  // also the "official-looking name@real-host" trick: https://tacit.finance@evil.example shows the first part and goes to the second
  const own = [...OUR_HOSTS, ...(ctx.allowHosts ? [...ctx.allowHosts] : [])];
  const imitates = (h) => { if (own.some((d) => isHost(h, d))) return false; const f = fold(h); return TACIT_LIKE.test(f) || (DISCORD_FAKE.test(f) && !OFFICIAL_DISCORD.some((d) => isHost(h, d))); };
  if (hosts.some(imitates) || /https?:\/\/[^\s/@]*\.[^\s/@]*@/i.test(text)) hits.push('phish-typosquat');
  if (hosts.some((h) => SHORTENERS.some((s) => isHost(h, s)) || THROWAWAY_TLD.test(h)) && CLAIM_WORDS.test(t)) hits.push('phish-link');
  const allow = ctx.allowInvites instanceof Set ? ctx.allowInvites : new Set(ctx.allowInvites || []);
  if (isNew) for (const m of text.matchAll(INVITE_RE)) if (!allow.has(m[1].toLowerCase())) { hits.push('invite-spam'); break; }
  // a new member mentioning five people, or anybody mentioning ten (a thank-you to five regulars is not spam), or @everyone / @here in the text
  const mentions = Number(msg.mentionCount) || 0;
  if ((mentions >= 5 && isNew) || mentions >= 10 || msg.hasEveryone || /@everyone|@here/.test(text)) hits.push('mass-mention');
  if (ctx.recent && t.length >= 20 && ctx.recent.record(msg.authorId, t, msg.channelId, now) >= 3) hits.push('repeat-spam');
  if (DM_ME.test(t) && WALLET_TROUBLE.test(t) && !NEVER_DM.test(t)) hits.push('dm-me-scam');
  if (isNew && shilling(t)) hits.push('shill');

  if (hits.length) {
    const firm = hits.filter((id) => !weak.has(id));   // what a removal or a ping may rest on: a quiet flag never asks for either
    return { action: firm.some((id) => RULES[id].action === 'delete') ? 'delete' : 'flag', severity: firm.some((id) => RULES[id].severity === 'high') ? 'high' : 'normal',
      reasons: hits.map((id) => ({ id, label: `${RULES[id].label}${weak.has(id) ? WEAK_LABEL : ''}`, source: 'rule' })) };
  }
  return needsModel(msg, ctx) ? { action: 'model', severity: 'normal', reasons: [] } : NONE;
}
