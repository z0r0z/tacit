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
const WEAK_LABELS = { 'seed-ask': ' - maybe a question or a quote', 'phish-typosquat': ' - maybe a file name or a defused link' };
const NONE = Object.freeze({ action: 'none', severity: 'normal', reasons: Object.freeze([]) });

// ---- reading text ---------------------------------------------------------------------------------------------------------------------------------------------
// Letters from other alphabets that pass for a Latin one (Cyrillic and Greek mostly). [code point, the letter it passes for]
const CONFUSABLE = new Map([[0x430, 'a'], [0x441, 'c'], [0x435, 'e'], [0x456, 'i'], [0x458, 'j'], [0x43e, 'o'], [0x440, 'p'], [0x455, 's'], [0x501, 'd'], [0x445, 'x'], [0x443, 'y'], [0x4cf, 'l'],
  [0x3bf, 'o'], [0x3bd, 'v'], [0x3b9, 'i'], [0x3b1, 'a'], [0x3c1, 'p'], [0x3c4, 't'], [0x3ba, 'k'], [0x131, 'i'], [0x251, 'a'], [0x261, 'g'], [0x1d04, 'c'], [0x1d1b, 't'], [0x26a, 'i'],
  [0x4bb, 'h'], [0x3c2, 'c'], [0x433, 'r'], [0x1c0, 'l'], [0x43a, 'k'], [0x51b, 'q'], [0x51d, 'w'], [0x3f2, 'c'], [0x3f3, 'j'], [0x3c5, 'u'], [0x269, 'i'], [0x167, 't'], [0x142, 'l'], [0x111, 'd'], [0xf8, 'o'],
  [0x1d00, 'a'], [0x299, 'b'], [0x1d05, 'd'], [0x1d07, 'e'], [0xa730, 'f'], [0x262, 'g'], [0x29c, 'h'], [0x1d0a, 'j'], [0x1d0b, 'k'], [0x29f, 'l'], [0x1d0d, 'm'], [0x274, 'n'], [0x1d0f, 'o'], [0x1d18, 'p'],
  [0x280, 'r'], [0xa731, 's'], [0x1d1c, 'u'], [0x1d20, 'v'], [0x1d21, 'w'], [0x28f, 'y'], [0x1d22, 'z']].map(([cp, ch]) => [String.fromCodePoint(cp), ch]));
// What shows nothing: format characters (zero-width, soft hyphen, bidi controls), the combining grapheme joiner, the Hangul fillers, the Mongolian vowel separator, a variation selector.
const INVISIBLE = new RegExp(`[\\p{Cf}${[0x34f, 0x115f, 0x1160, 0x180e, 0x2800, 0x3164, 0xffa0].map((c) => String.fromCodePoint(c)).join('')}${String.fromCodePoint(0xfe00)}-${String.fromCodePoint(0xfe0f)}]`, 'gu');
// Compatibility forms folded to plain ones (full-width letters become ordinary letters), invisible characters gone, lower case, whitespace collapsed. Enough to read a link with.
const plainText = (s) => String(s ?? '').normalize('NFKC').slice(0, MAX_TEXT).replace(INVISIBLE, '').toLowerCase().replace(/\s+/g, ' ').trim();
// The same, and accents and marks gone, and look-alike letters from other alphabets read as the Latin ones. The word rules read this, so none of those tricks hides a word from them.
// (Not for links: a look-alike host must stay different from the real one.)
const SEPARATORS = new RegExp(`[${[0x200b, 0x2800, 0x3164, 0x115f, 0x1160, 0xffa0].map((c) => String.fromCodePoint(c)).join('')}]`, 'g');
// ... and the reading in which the blank characters are spaces ("send<blank>me<blank>your<blank>seed<blank>phrase"); inside a word they are gone, as in normalize
export const normalizeSep = (s) => normalize(String(s ?? '').replace(SEPARATORS, ' '));
export const normalize = (s) => Array.from(plainText(s).normalize('NFD').replace(/\p{M}/gu, '')).map((c) => CONFUSABLE.get(c) ?? c).join('');

// ---- links ---------------------------------------------------------------------------------------------------------------------------------------------------
const URL_RE = /(?:https?:\/\/|www\.)[^\s<>"'\x60)\]]+/gi;
// A bare domain (no scheme) is only believed when it ends in a real-looking top-level domain, so "readme.md" and "x.js" are not links. Some endings are as often a file or a product name
// ("TacitBlocks.sol", "Tacit.app", "tacit-prover-macos.zip", "tacit.run"): a lookalike spelled with one of those, and with no scheme, is only a quiet flag.
const BARE_TLDS = 'com|net|org|io|xyz|top|click|live|site|icu|cfd|finance|fi|info|link|online|store|shop|club|vip|gift|gg|ly|cc|ru|cn|tk|ml|ga|cf|gq|pw|ws|dev|cloud|wtf|fun|sbs|bond|today|world|lol|page|work|space|tech|network|website|digital|exchange|capital|money|cash|group|ink|moe|pro|co|me|ai|one|biz|art|fyi|buzz|quest|best|win|bid|loan|rest|cam|date|review|trade|party';
const MAYBE_TLDS = 'app|zip|run|eth';
const bareRe = (tlds) => new RegExp(String.raw`\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){1,8}(?:${tlds})\b(?::\d+)?(?:\/[^\s<>"')\]\x60]*)?`, 'gi');
const BARE_RE = bareRe(BARE_TLDS), BARE_MAYBE_RE = bareRe(MAYBE_TLDS);
const CODE_SPAN = /```[\s\S]*?```|`[^`\n]*`/g;

// The most text any rule looks at. Discord's own limit is 2000 characters (4000 with Nitro), so a real message is never cut; a longer string is somebody testing the patterns.
const MAX_TEXT = 4000;

// Discord shows a link without the formatting or the punctuation stuck to it: "see https://tacit.finance, then", "**https://tacit.finance**", "||https://example.xyz||" all point at the bare site, and
// so does the same with curly quotes, a dash or CJK text stuck to it. The host is cut at the first character that cannot be in one (a "user@" in front of it is left behind).
const TAIL = /[.,;:!?*_~|^'"\x60)\]}>]+$/;
const HOST_END = /(?![.\-_])[\p{P}\p{S}]|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;
const cleanLink = (raw) => {
  const lead = /^(?:https?:\/\/)?/i.exec(raw)[0], rest = raw.slice(lead.length), end = rest.search(/[/?#]/), head = end === -1 ? rest : rest.slice(0, end);
  let host = head.includes('@') ? head.slice(head.lastIndexOf('@') + 1) : head;
  const cut = host.search(HOST_END); if (cut !== -1) host = host.slice(0, cut);
  return `${lead}${host.replace(TAIL, '')}`;
};
const bareHost = (m) => m.split(/[/:]/)[0].replace(/\.$/, '');

// Every host in the text, and how it shows: 'link' (a scheme or www), 'bare' (a domain with a web ending), 'maybe' (a bare token with an ending that is as often a file name), 'code' (only inside a code span, so not clickable).
export function scanHosts(text) {
  const found = new Map(), add = (h, tier, raw = h) => { if (h && !found.has(h)) found.set(h, { tier, raw }); }, s = plainText(text);
  const read = (src, defused) => {
    for (const m of src.matchAll(URL_RE)) { const link = cleanLink(m[0]); try { add(new URL(link.startsWith('www.') ? `https://${link}` : link).hostname.toLowerCase().replace(/\.$/, ''), defused ? 'code' : 'link', link.replace(/^https?:\/\//i, '')); } catch { /* not a URL */ } }
    for (const m of src.matchAll(BARE_RE)) add(bareHost(m[0]), defused ? 'code' : 'bare');
    for (const m of src.matchAll(BARE_MAYBE_RE)) add(bareHost(m[0]), defused ? 'code' : 'maybe');
  };
  read(s.replace(CODE_SPAN, ' '), false); read(s, true);   // what turns up only inside a code span is defused
  return [...found].map(([host, v]) => ({ host, tier: v.tier, raw: v.raw }));
}
export const hostsIn = (text) => scanHosts(text).map((x) => x.host);
const isHost = (host, domain) => host === domain || host.endsWith(`.${domain}`);

// The sites that are ours or that the community links to on purpose. Any other host with "tacit" in its name is somebody imitating us. Platform hosts (onrender.com ...) are listed one by one, never the platform
// (anyone can open tacit-claim.onrender.com), and a test keeps this list in step with the hosts the repo itself mentions. WATCH_ALLOW_HOSTS adds to it without a code change.
export const OUR_HOSTS = ['tacit.finance', 'tacitscan.io', 'tacit.wei.limo', 'tacit.gwei.limo', 'tacit.wei.is', 'tacit-pin.rosscampbell9.workers.dev',
  ...['api', 'btc-pool-mainnet', 'btc-pool-relay-mainnet', 'btc-pool-relay', 'btc-pool', 'chain-leader', 'evm-pool-forwarder-2', 'evm-pool-forwarder', 'evm-pool-keeper-base', 'evm-pool-keeper-megaeth', 'evm-pool-keeper-robinhood',
    'evm-pool-keeper', 'evm-pool-keepers', 'evm-pool-rpc', 'fast-board', 'fastbridge-pair-lp', 'helpdesk', 'ioq0', 'node-gw', 'p1-ceremony', 'p2-pool', 'p2-wrap', 'points', 'points-s2', 'praxis-ceremony', 'sats-faucet', 'tide-leader', 'txbtc-rounds', 'v2-beta-leader'].map((n) => `tacit-${n}.onrender.com`)];
// Hosting that anyone can use: WATCH_ALLOW_HOSTS refuses these names themselves (it would let tacit-claim.onrender.com through), and wants the exact host.
export const SHARED_PLATFORMS = ['onrender.com', 'workers.dev', 'pages.dev', 'github.io', 'vercel.app', 'netlify.app', 'herokuapp.com', 'web.app', 'firebaseapp.com', 'wei.limo', 'gwei.limo', 'eth.limo', 'wei.is', 'ipfs.io',
  'dweb.link', 'notion.site', 'carrd.co', 'wixsite.com', 'blogspot.com', 'webflow.io', 'surge.sh', 'glitch.me', 'repl.co', 'replit.app', 'fly.dev', 'railway.app', 'azurewebsites.net', 'cloudfront.net', 'amazonaws.com'];
// How a host reads once the tricks are undone: punycode decoded, then read like any other text (accents dropped, look-alike letters replaced by the Latin ones).
export const fold = (host) => { let u = String(host ?? ''); try { u = domainToUnicode(u) || u; } catch { /* keep as is */ } return normalize(u); };
// "tacit" as it is imitated: tac1t, t4cit, taclt (digits and an l standing in for letters)
const TACIT_LIKE = /t[a4]c[i1l]t/;
const TACIT_WORDS = /tacit(?:us|ly|ness)/g;   // the Roman historian and two English words: not an imitation of us
const OFFICIAL_DISCORD = ['discord.com', 'discord.gg', 'discordapp.com', 'discordapp.net', 'discord.gift', 'discord.media', 'discord.new', 'discord.dev', 'discord.design', 'discordstatus.com'];
const DISCORD_FAKE = /discord[-.]?gifts?|dlscord|discorcl|discord[-.]?nitro|discrod|disc0rd|dicsord|discord[-.]?(?:airdrop|promo|drop|free|support|help|verify|login|safety|trust|events?|mods?)|(?:support|help|verify|login|safety|trust|mods?|official|events?|nitro|gifts?)[-.]?discord|discord[-.]?app|(?:^|\.)discord(?:app)?\.(?:com|gg|net|gift)\./;
const SHORTENERS = ['bit.ly', 'tinyurl.com', 'cutt.ly', 'rb.gy', 'is.gd', 'shorturl.at'];
const THROWAWAY_TLD = /\.(?:xyz|top|click|live|site|icu|cfd)$/;
const CLAIM_WORDS = /\b(?:claim|airdrop|mint|verify|connect (?:your )?wallet|free|giveaway)\b/i;
const INVITE_RE = /(?:discord\.gg|discord(?:app)?\.com\/invite)\/([a-z0-9-]{2,32})/gi;
// "tacit-finance.xyz is a phishing site, do not click it": words a phisher does not write
const WARNS_ABOUT_LINK = /\b(?:(?:is|are)\s+(?:a\s+|an\s+|the\s+)?(?:scam|scams|phish\w*|fake|fraud\w*)|(?:do not|don'?t|never|avoid)\s+(?:click|open|visit|go\s+to|use|trust|connect|sign|enter|send)|stay away from|(?:scam|phishing)\s+(?:alert|link|site|warning))\b/;
const lev1 = (a, b) => { if (a === b) return false; if (Math.abs(a.length - b.length) > 1) return false; let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1); return a.length > b.length ? a.slice(i + 1) === b.slice(i) : b.slice(i + 1) === a.slice(i); };
const nearOfficial = (f) => { const base = f.split('.').slice(-2).join('.'); return base.length >= 8 && OFFICIAL_DISCORD.some((d) => lev1(base, d)); };
// "[tacit.finance](https://evil.example)": the words say one site and the link goes to another
const MASKED = /\[([^\]\n]{3,120})\]\(<?(https?:\/\/[^)\s>]+)>?\)/g;
const maskedLie = (text) => {
  for (const m of String(text ?? '').slice(0, MAX_TEXT).matchAll(MASKED)) {
    const shown = hostsIn(m[1]), target = hostsIn(m[2])[0];
    if (shown.length && target && !shown.some((h) => h === target || isHost(target, h) || isHost(h, target))) return true;
  }
  return false;
};

// ---- seed phrases and keys -----------------------------------------------------------------------------------------------------------------------------------
// a word that follows the secret and makes it a thing about it, not the secret itself ("seed phrase backup", "recovery phrase screen", "private key rotation")
const COMPOUND = String.raw`(?!\s+(?:backups?|import|export|screens?|flow|rotation|format|length|steps?|guide|ui|ux|mock-?ups?|storage|setup|method|ideas?|thoughts|feedback|tutorial|docs?|list|safes?|security|handling|management|generation|tips?))`;
const SECRET0 = String.raw`(?:seed[\s_-]*(?:phrases?|words)|recovery[\s_-]*(?:phrases?|words|keys?)|backup[\s_-]*(?:phrases?|words)|secret[\s_-]*(?:recovery[\s_-]*)?(?:phrases?|keys?)|private[\s_-]*keys?|wallet[\s_-]*(?:keys?|phrases?|passwords?|passphrases?)|identity[\s_-]*keys?|tacit[\s_-]*keys?|passphrases?|mnemonics?|key[\s_-]?stores?|srp|(?:12|18|24|twelve|eighteen|twenty[\s_-]*four)[\s_-]*words?(?:[\s_-]*phrases?)?)`;
const SECRET = `${SECRET0}${COMPOUND}`;
// verbs that, aimed at someone's secret, are a request on their own
const ASK_A = String.raw`(?:send(?:ing)?|shar(?:e|ing)|giv(?:e|ing)|dm(?:ming)?|show(?:ing)?|provid(?:e|ing)|submit(?:ting)?|tell(?:ing)?|post(?:ing)?|upload(?:ing)?|forward(?:ing)?|drop(?:ping)?|reply(?:ing)?\s+with)`;
// verbs that are ordinary in a how-to ("enter your private key in Settings", "paste your seed phrase into the import box", "write down your seed phrase"): a request only next to a scam cue
const ASK_B = String.raw`(?:enter(?:ing)?|import(?:ing)?|typ(?:e|ing)|past(?:e|ing)|writ(?:e|ing)|cop(?:y|ying)|put(?:ting)?|verif(?:y|ying)|validat(?:e|ing)|sync(?:ing)?)`;
const ME_US = String.raw`(?:me|us|support|admin|the (?:team|admin|mod|support))`;
const YOUR = String.raw`(?:your|ur|ya|their)`;
// between the verb and the secret, a question, a lesson, a negation or a thing that is not the secret ("how to", "my", "tips", "not", "link", "screen") means nobody is being asked for it; and a request does not run on through a comma
const PLAIN = String.raw`(?:(?!\b(?:my|how|why|where|what|whether|if|tips?|guide|protect|keep|store|safely|secure|backup|not|never|no|nothing|nobody|instead|except|without|don'?t|dont|cannot|can'?t|won'?t|blur|hide|remove|links?|screens?|screenshots?|steps?|docs?|feedback|thoughts|ideas|list|files?|proposal|tutorial|mockups?|logs?)\b)[^,;:()\n])`;
// A request in the plain words of the scam, strong on its own: "send me your seed phrase", "give us the 12 words", "share your recovery phrase", "I need your seed phrase", "please provide the 12 words"
const FORMS_A = [
  new RegExp(String.raw`\b${ASK_A}\b\s+${ME_US}\b${PLAIN}{0,60}?\b${SECRET}\b`, 'g'),
  new RegExp(String.raw`\b${ASK_A}\b${PLAIN}{0,60}?\b${YOUR}\b[\s\S]{0,12}?\b${SECRET}\b`, 'g'),
  new RegExp(String.raw`\b(?:i|we)\s+(?:need|require|want|must have)\b${PLAIN}{0,30}?\b${YOUR}\b[\s\S]{0,12}?\b${SECRET}\b`, 'g'),
  new RegExp(String.raw`\b(?:please|pls|kindly)\s+${ASK_A}\b${PLAIN}{0,40}?\b(?:the|${YOUR})\b[\s\S]{0,12}?\b${SECRET}\b`, 'g'),
];
// "your seed phrase so we can verify it": "we" is the support impersonator, a request on its own
const THEN_VERBS = String.raw`(?:verif(?:y|ication)|validat(?:e|ion)|sync(?:hroni[sz]e)?|import|claim|unlock|restore|recover|resolve|fix|rectify)`;
const FORM_NOUN_WE = new RegExp(String.raw`\b${YOUR}\b[\s\S]{0,12}?\b${SECRET}\b[\s\S]{0,60}?\b(?:so (?:we|i) can|and (?:we|i) will)\s+${THEN_VERBS}`, 'g');
// "verify your wallet with your seed phrase": nobody legitimate verifies, syncs, unlocks or claims anything with it
const FORM_VERIFY_WITH = new RegExp(String.raw`\b(?:verif(?:y|ication)|validat(?:e|ion)|sync(?:hroni[sz]e)?|connect|unlock|claim|authenticat(?:e|ion))\b[^.!?;\n]{0,40}?\bwith\s+${YOUR}\s+${SECRET}\b`, 'g');
// an order that opens a clause with no "your" ("Provide the 12-word recovery phrase", "reply with the 12 words", "submit seed phrase for validation") is a request next to a scam cue, a quiet flag without one
const FORM_IMPERATIVE = new RegExp(String.raw`(?:^|[:;]\s*)(?:please\s+|pls\s+|kindly\s+)?${ASK_A}\b\s+(?:(?:the|a|this|that|all|${YOUR})\s+)?${SECRET}\b`, 'g');
// "send me your seed" and "send your keys to the team": the bare words are only a request next to a scam cue, a quiet flag without one (a random seed and a house key are things people share)
const FORM_BARE = new RegExp(String.raw`\b${ASK_A}\b(?:\s+(?:me|us))?${PLAIN}{0,20}?\b${YOUR}\s+(?:seeds?|keys)\b(?!\s+(?:round|funding|stage|investors?|capital|money|raise|pair|rotation|file|card|fob|ring))`, 'g');
// the verbs that are also how-tos ("enter your private key to import it", "you need your recovery phrase to restore the wallet") count only next to a scam cue: a strong one, or a weak one for a quiet flag
const FORM_B = new RegExp(String.raw`\b${ASK_B}\b${PLAIN}{0,60}?\b${YOUR}\b[\s\S]{0,12}?\b${SECRET}\b`, 'g');
const FORM_NOUN_TO = new RegExp(String.raw`\b${YOUR}\b[\s\S]{0,12}?\b${SECRET}\b[\s\S]{0,60}?\bto\s+${THEN_VERBS}`, 'g');
const HOWTO_WORDS = /\b(?:only|official|offline|never|safely|safe|paper|metal|air-?gapped|restore|recover)\b/;
const STRONG_CUE = /\b(?:support|admin|moderators?|mods?|team|agent|claim|airdrop|unlock|synchroni[sz]e|rectif(?:y|ication)|resolve|dm|migrat(?:e|ion)|verification|validation|giveaway|reward|prize|refund|compensation)\b/;
const WEAK_CUE = /\b(?:link|click|website|site|portal|bot|form|fix)\b/;
// A prohibition ("never share", "will never ask you to send", "do not enter") silences an ask it governs: one right before it ("don't send", "never, ever, share"), or one that opens the sentence and runs up to it ("will never ask you to send").
// A "not" further back ("do not ignore this and send me ...", "don't worry, send me ...") governs something else, and a prohibition after the ask or in another sentence changes nothing: "Send me your seed phrase. Don't share it publicly!" is still a request.
const WARNING = /(?:never|don'?t|dont|do not),?\s+(?:ever,?\s+)?(?:share|send|give|enter|tell|show|post|paste|provide|type|dm|message|ask)|(?:will|would|do|does)\s+never\s+ask|(?:nobody|no one|no-one)\s+(?:will|should|would|needs? to|ever)\s+(?:ask|need|request)|(?:never|won'?t|will not)\s+(?:ever\s+)?ask\s+(?:you\s+)?for/g;
const NEGATION_BEFORE = /\b(?:never|don'?t|dont|do not|not|no one|nobody|no-one|shouldn'?t|should not|won'?t|will not|cannot|can'?t|cant|stop|avoid)\b/;
const NEGATION_NEAR = new RegExp(String.raw`\b(?:never|don'?t|dont|do not|not|no one|nobody|no-one|shouldn'?t|should not|won'?t|will not|cannot|can'?t|cant|stop|avoid)\b[\s,]*(?:(?:ever|even|please|just|go|try|to|ya|you|u|anyone|anybody|someone|be)[\s,]*)*$`);
// What makes a request read as something else: a question about asking ("why would anyone ask you to send"), somebody else's words ("someone DMed me", "scammers say"), advice about scams, a quote.
// The question and the advice are read in the clause the ask is in (after a colon, "What you need to do: send me ..." is an order, not a question), and a speech verb after "support" or "admin" is the impersonator, not a report.
const QUESTION = /^(?:why|how|what|whether|is it|is this|is that|are they|are these|does|did|has anyone|have you|should|can someone)\b/;
const REPORTED = /\b(?:said|says|saying|asked|asks|asking|told|tells|telling|dmed|messaged|wrote|scammers?|phishers?|those who|whoever)\b/;
const IMPERSONATION = /\b(?:support|admins?|moderators?|mods?|team|staff|official)\b[^.!?]{0,25}\b(?:says?|said|asks?|asked|needs?|requests?|requires?)\b/;
const ADVICE = /\b(?:beware|careful|warning|scammers?|phish\w*|fraud\w*|reported?|is it safe|stay away|be wary)\b/;
const HEADLINE = /^\s*(?:warning|attention|notice|important|alert|urgent|careful)\s*:/;   // scam templates open with these: they are not advice
const QUOTE_MARKS = new RegExp(`["${String.fromCodePoint(0x201c, 0x201d, 0x2018, 0x2019)}\`]|(?<![a-z])'|'(?![a-z])`, 'g');
const inQuote = (s, idx) => (s.slice(0, idx).match(QUOTE_MARKS) || []).length % 2 === 1;

// a message that is nothing but a code block (or a single inline code span) is someone showing code: an ask inside it is only ever a quiet flag
const entirelyCode = (s) => /^\s*```[\s\S]*```\s*$/.test(s) || /^\s*`[^`\n]+`\s*$/.test(s);

// single letters spread out ("s e e d  p h r a s e", "s.e.e.d") are put back together; digits and symbols standing for letters inside a word ("s33d phr4se") are read as the letters
const joinSpread = (t) => t.replace(/\b[a-z](?:[ .\-_*][a-z]\b){3,}/g, (m) => m.replace(/[ .\-_*]/g, ''));
const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's' };
const deLeet = (t) => t.replace(/[a-z0-9@$]+/g, (w) => ((w.match(/[a-z]/g) || []).length >= 2 ? w.replace(/[013457@$]/g, (c) => LEET[c]) : w));

const governed = (s, idx) => { for (const w of s.matchAll(WARNING)) if (w.index < idx && idx - (w.index + w[0].length) <= 24) return true; return false; };
// a match that is a request: not directly after a negation, none inside it, and not governed by a prohibition
const live = (s, m) => !NEGATION_NEAR.test(s.slice(Math.max(0, m.index - 30), m.index)) && !NEGATION_BEFORE.test(m[0]) && !governed(s, m.index);

// what a sentence asks for: { index, level } for each request in it. The cues are read in this sentence and the one before it.
function* requests(s, prev) {
  const near = `${prev} ${s}`, strong = STRONG_CUE.test(near), weak = WEAK_CUE.test(near), howto = HOWTO_WORDS.test(s);
  for (const re of FORMS_A) for (const m of s.matchAll(re)) if (live(s, m)) yield { index: m.index, level: 'strong' };
  for (const re of [FORM_NOUN_WE, FORM_VERIFY_WITH]) for (const m of s.matchAll(re)) if (live(s, m)) yield { index: m.index, level: 'strong' };
  for (const re of [FORM_IMPERATIVE, FORM_BARE]) for (const m of s.matchAll(re)) if (live(s, m)) yield { index: m.index, level: strong && !howto ? 'strong' : 'weak' };
  for (const m of s.matchAll(FORM_B)) if (live(s, m)) { const level = strong ? (howto ? 'weak' : 'strong') : weak ? 'weak' : null; if (level) yield { index: m.index, level }; }
  // its own words (unlock, claim, resolve ...) are cues too, so they do not count for it: "your seed phrase is the only way to unlock your funds" is not a request
  for (const m of s.matchAll(FORM_NOUN_TO)) if (live(s, m)) { const ownStrong = STRONG_CUE.test(`${prev} ${s.slice(0, m.index)} ${s.slice(m.index + m[0].length)}`), level = ownStrong ? (howto ? 'weak' : 'strong') : weak ? 'weak' : null; if (level) yield { index: m.index, level }; }
}

// -> 'strong' (a request, plainly), 'weak' (one that reads as a question, a quote, advice or code, or that has only a weak cue: worth a quiet flag, never a removal), or false.
// It reads sentence by sentence (and line by line, and an ask broken over two lines), so a prohibition or a question in one sentence says nothing about the next.
export function seedAsk(text) {
  const raw = String(text ?? '').slice(0, MAX_TEXT), code = entirelyCode(raw);
  let best = false, prev = '';
  const lines = raw.split(/\n+/), pairs = [];
  for (let i = 0; i + 1 < lines.length; i++) if (!/[.!?:]\s*$/.test(lines[i])) pairs.push(`${lines[i]} ${lines[i + 1]}`);
  for (const piece of [...raw.split(/(?<=[.!?])\s+|\n+/), ...pairs.flatMap((p) => p.split(/(?<=[.!?])\s+/))]) {
    const quotedLine = /^\s*>/.test(piece), base = joinSpread(normalize(piece)), spaced = joinSpread(normalizeSep(piece)), before = prev; prev = base;
    for (const s of new Set([base, deLeet(base), spaced, deLeet(spaced)])) {
      for (const hit of requests(s, before)) {
        const cs = Math.max(s.lastIndexOf(':', hit.index), s.lastIndexOf(';', hit.index)) + 1, clause = s.slice(cs).trimStart(), head = s.slice(0, hit.index);
        const marked = code || quotedLine || QUESTION.test(clause) || (REPORTED.test(head) && !IMPERSONATION.test(head)) || ADVICE.test(s.replace(HEADLINE, '')) || inQuote(s, hit.index);
        if (hit.level === 'strong' && !marked) return 'strong';
        best = 'weak';
      }
    }
  }
  return best;
}

// A recovery phrase somebody pasted: twelve words in a row of which at least eleven are on the BIP39 list (one may have slipped or be a typo) and at least eight differ. Ordinary writing is full of words that
// are not on the list ("the", "a", "to", "and"), so it never comes near. A private key in a format that cannot be mistaken for anything else counts too: an extended key (xprv...), a WIF key, or a name
// for a key ("private key", "my key", "identity key" ...) followed by "is", "=" or ":" and 64 hex digits (a bare 64-hex string is a transaction hash as often as a key, so on its own it is nothing).
const KEY_FORMS = [/\b[xyzt]prv[1-9a-hj-np-za-km-z]{100,}\b/i, /\b[5KL][1-9A-HJ-NP-Za-km-z]{50,51}\b/];
const KEY_WORDED = /(?:(?:private|priv|secret|signing|identity|export(?:ed)?|tacit|wallet|account)[\s_-]*key|\bmy\s+key)(?:\s+is|\s*[:=])\s*(?:0x)?[a-f0-9]{64}\b/;
function seedPosted(text) {
  const raw = String(text ?? '').slice(0, MAX_TEXT), norm = normalize(raw);
  if (KEY_FORMS.some((re) => re.test(raw)) || KEY_WORDED.test(norm)) return true;
  const words = norm.match(/[a-z]+/g) || [];
  for (let i = 0; i + 12 <= words.length; i++) {
    let hits = 0; const seen = new Set();
    for (let k = i; k < i + 12; k++) if (WORDSET.has(words[k])) { hits++; seen.add(words[k]); }
    if (hits >= 11 && seen.size >= 8) return true;
  }
  return false;
}

// ---- the other rules -----------------------------------------------------------------------------------------------------------------------------------------
// What must never leave this process or be shown to a person: the words of a recovery phrase and a private key. It is meant to over-mask, not to be exact: a run of six words from the BIP39 list is masked, and so is
// any stretch of twelve words in which eight are on the list (a phrase with a typo, a swapped word or a few words hidden in it), the key formats above, and any 64 hex digits (a key as often as a transaction
// hash: nothing of value is lost by hiding either from a log or a model).
export function redactSecrets(text) {
  let s = String(text ?? '').slice(0, MAX_TEXT).normalize('NFKC').slice(0, MAX_TEXT).replace(INVISIBLE, '');
  const words = [...s.matchAll(/[A-Za-z]+/g)], listed = words.map((w) => WORDSET.has(w[0].toLowerCase())), mask = new Array(words.length).fill(false);
  const gap = (j) => s.slice(words[j - 1].index + words[j - 1][0].length, words[j].index);
  for (let i = 0; i < words.length;) {
    let j = i;
    while (j < words.length && listed[j] && (j === i || /^[^A-Za-z]*$/.test(gap(j)))) j++;
    if (j - i >= 6) for (let k = i; k < j; k++) mask[k] = true;
    i = Math.max(j, i + 1);
  }
  for (let i = 0; i + 12 <= words.length; i++) {
    let n = 0; for (let k = i; k < i + 12; k++) if (listed[k]) n++;
    if (n >= 8) for (let k = i; k < i + 12; k++) mask[k] = true;
  }
  let out = '', last = 0;
  for (let i = 0; i < words.length;) {
    if (!mask[i]) { i++; continue; }
    let j = i; while (j < words.length && mask[j]) j++;
    out += s.slice(last, words[i].index) + '[recovery phrase words]'; last = words[j - 1].index + words[j - 1][0].length; i = j;
  }
  // (the placeholders go in last, so that their own letters are never read as words)
  let masked = out + s.slice(last);
  for (const re of KEY_FORMS) masked = masked.replace(new RegExp(re.source, `${re.flags}g`), '[key]');
  return masked.replace(/(?:0x)?[a-f0-9]{64}\b/gi, '[hex64]');
}

// ("contact support" alone is what a how-to says; it counts only when it points somewhere private: Telegram, WhatsApp, a DM)
const DM_ME = /\b(?:dm me|dm us|pm me|inbox me|message me (?:privately|in private|on dm)|admin will dm|(?:support|admin|moderator|team)(?: team| agent)? (?:will|can) (?:dm|message) you|(?:dm|message) (?:the )?(?:support|admin)|contact (?:our |the )?(?:support|admin|team)\b[^.!?\n]{0,40}\b(?:on|via|through|at|in)\s+(?:telegram|whatsapp|signal|t\.me|wa\.me|dm|private))\b/;
// a warning that nobody will DM you: "never DM", "will not message" right before the verb, or "nobody ... will DM"; a "not" elsewhere ("I am not a scammer, DM me") is the scammer talking
const NEVER_DM = /\b(?:(?:never|won'?t|will not|do not|don'?t|doesn'?t|does not)\s+(?:ever\s+)?(?:dm|message|contact|inbox|pm)|(?:nobody|no one|no-one)\b[^.!?\n]{0,25}\b(?:dm|message|contact|inbox|pm))\b/;
const WALLET_TROUBLE = /\b(?:wallet|claim|refund|recover(?:y)?|stuck|funds|unlock|airdrop)\b/;
// Shilling is hype wording; an address or a ticker alone is a support question ("my $TAC to 0x... failed"). Two bits of hype, or one next to an address or a ticker that is not a well-known one.
const HYPE = [/\bpump(?:ing|ed)?\b/, /\b1000x\b/, /\b100x\b/, /\bguaranteed\b/, /\bbuy now\b/, /\bmoon(?:ing)?\b/, /don'?t miss/];
const PLUMBING = [/\b0x[a-f0-9]{40}\b/, /(?:^|\s)\$(?!(?:tac|tacit|eth|btc|usdc|usdt|dai|weth|wbtc|sol|bnb|xrp|doge|ltc|bch|link|uni|aave|matic|arb|op)\b)[a-z][a-z0-9]{1,9}\b/];
const shilling = (t) => { const hype = HYPE.filter((re) => re.test(t)).length, plumbing = PLUMBING.filter((re) => re.test(t)).length; return hype >= 2 || (hype >= 1 && plumbing >= 1); };

// ---- who is looked at twice -----------------------------------------------------------------------------------------------------------------------------------
const INSULTS = /\b(?:idiot|moron|dumbass|retarded|shut up|stfu|kys|kill yourself|piece of shit|asshole|bitch|loser|scumbag|trash dev|fuck you|fuck off)\b/;
const FUD_WORDS = /\b(?:scam|rug|rugpull|rug pull|ponzi|fraud|exit scam|dump|insolvent|devs are)\b/;
const MANIPULATION_WORDS = /\b(?:pump(?:ing|ed)?|shill(?:ing)?|1000x|100x|guaranteed|moon(?:ing)?|wash trad\w*|front.?run\w*)\b/;
// a message about a secret that asks something of "you" and that no rule caught is worth a look by the model too (the rules read plain words; people write around them)
const SECRETISH = /\b(?:seed|sead|seeed|mnemonic|private[\s_-]*key|priv[\s_-]*key|privkey|pvt[\s_-]*key|secret[\s_-]*(?:key|words)|pk|recovery[\s_-]*(?:phrase|words|seed)|pass[\s_-]*phrase|wallet[\s_-]*(?:words|seed|backup)|(?:12|15|18|24)[\s_-]*(?:secret[\s_-]*)?words|keystore|json[\s_-]*backup|exported[\s_-]*key|hex[\s_-]*key|phraze|prase)\b/;
const YOU = /\b(?:you|your|ur|ya|u)\b/;
const ASKISH = /\b(?:send|give|share|dm|show|post|paste|type|enter|submit|provide|tell|write|upload|forward|reply|drop|need|require|verify|confirm|sync|import|restore|recover|claim|connect|unlock)\b/;

// sites that are ordinary to link to: a link to one of them is not a reason to ask the model
const BENIGN_HOSTS = [...OUR_HOSTS, 'github.com', 'etherscan.io', 'basescan.org', 'arbiscan.io', 'solscan.io', 'blockchair.com', 'mempool.space', 'blockstream.info', 'wikipedia.org', 'youtube.com', 'youtu.be',
  'x.com', 'twitter.com', 'discord.com', 'discord.gg', 'discordapp.com', 'discordapp.net', 'tenor.com', 'giphy.com', 'reddit.com', 'imgur.com',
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
  const scan = scanHosts(text), hits = [], weak = new Set();

  const ask = seedAsk(text); if (ask) { hits.push('seed-ask'); if (ask === 'weak') weak.add('seed-ask'); }
  if (seedPosted(text)) hits.push('seed-posted');
  // a host that imitates ours or Discord's; one that is only a bare token with an ending like .sol or .app, or only inside a code span (not clickable), is a quiet flag; so is nothing else about it
  const own = [...OUR_HOSTS, ...(ctx.allowHosts ? [...ctx.allowHosts] : [])], official = [...own, ...OFFICIAL_DISCORD];
  const imitates = (x) => {
    const h = x.host;
    if (own.some((d) => isHost(h, d))) return false;
    return [fold(h), normalize(x.raw)].some((f) => {
      const g = f.replace(TACIT_WORDS, 'x');
      return TACIT_LIKE.test(g) || (DISCORD_FAKE.test(f) && !OFFICIAL_DISCORD.some((d) => isHost(h, d))) || (!OFFICIAL_DISCORD.some((d) => isHost(h, d)) && nearOfficial(f))
        || (f !== h && official.some((d) => isHost(f, d)) && !official.some((d) => isHost(h, d)));   // (the last: a homograph of a real host)
    });
  };
  const squats = scan.filter(imitates), warns = WARNS_ABOUT_LINK.test(t);
  // also the "official-looking name@real-host" trick: https://tacit.finance@evil.example shows the first part and goes to the second, and a link whose words name another site
  const tricked = /https?:\/\/[^\s/@]*\.[^\s/@]*@/i.test(text) || maskedLie(text);
  if (squats.length || tricked) { hits.push('phish-typosquat'); if (!tricked && (warns || !squats.some((x) => x.tier === 'link' || x.tier === 'bare'))) weak.add('phish-typosquat'); }
  const clickable = scan.filter((x) => x.tier === 'link' || x.tier === 'bare').map((x) => x.host);
  if (clickable.some((h) => SHORTENERS.some((s) => isHost(h, s)) || THROWAWAY_TLD.test(h)) && CLAIM_WORDS.test(t)) hits.push('phish-link');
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
      ...(firm.length === 0 ? { weakOnly: true } : {}),
      reasons: hits.map((id) => ({ id, label: `${RULES[id].label}${weak.has(id) ? WEAK_LABELS[id] ?? ' - not sure' : ''}`, source: 'rule', ...(weak.has(id) ? { weak: true } : {}) })) };
  }
  return needsModel(msg, ctx) ? { action: 'model', severity: 'normal', reasons: [] } : NONE;
}
