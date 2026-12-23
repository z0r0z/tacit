// The message watcher's fixed rules (discord-watch/rules.mjs): every rule with messages that must fire AND messages that must stay silent, the staff and short-message exemptions,
// how rules combine, which messages are worth the model's second look, the bounded repeat tracker, and the BIP39 word list the seed-posted rule relies on.
// Run: `node tests/mod-watch-rules.test.mjs`   (pure: no network, no Discord)
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { evaluate, needsModel, seedAsk, redactSecrets, OUR_HOSTS, makeTracker, hostsIn, normalize, fold, RULES } from '../discord-watch/rules.mjs';
import { BIP39_WORDS } from '../discord-watch/bip39.mjs';
import { BIP39_ENGLISH, BIP39_ENGLISH_SHA256 } from '../dapp/bip39-english.js';

let pass = 0, fail = 0;
const ok = (name, cond, detail) => { if (cond) { pass++; console.log(`  ok  ${name}`); } else { fail++; console.error(`FAIL  ${name}${detail !== undefined ? ` — ${JSON.stringify(detail)}` : ''}`); } };

const E = (content, ctx = {}, msg = {}) => evaluate({ content, authorId: 'u1', channelId: 'c1', mentionCount: 0, hasEveryone: false, ...msg }, { joinedDays: 3, recent: makeTracker(), now: 1_000_000, ...ctx });
const ids = (r) => r.reasons.map((x) => x.id);
const strongAsk = (t) => { const r = E(t); return r.action === 'delete' && r.reasons.some((x) => x.id === 'seed-ask'); };
const fires = (id, content, ctx, msg) => ids(E(content, ctx, msg)).includes(id);

// characters by code point: look-alikes and invisible characters are never typed in this file, so nothing here can be silently turned into a plain letter
const cp = (...c) => String.fromCodePoint(...c);
const CY_A = cp(0x430), CY_E = cp(0x435), CY_I = cp(0x456), GREEK_IOTA = cp(0x3b9), A_ACUTE = cp(0xe1), ZWSP = cp(0x200b), SHY = cp(0xad), RLO = cp(0x202e), PDF = cp(0x202c), INV_TIMES = cp(0x2062), CGJ = cp(0x34f), VS16 = cp(0xfe0f), HANGUL_FILLER = cp(0x3164);

// ---- the word list
ok('the BIP39 list has 2048 words, from abandon to zoo, sorted and without repeats', BIP39_WORDS.length === 2048 && BIP39_WORDS[0] === 'abandon' && BIP39_WORDS[2047] === 'zoo' && new Set(BIP39_WORDS).size === 2048 && [...BIP39_WORDS].sort().join() === BIP39_WORDS.join());
ok('it is word for word the dapp\'s copy, whose sha256 is the published one', JSON.stringify(BIP39_WORDS) === JSON.stringify(BIP39_ENGLISH) && createHash('sha256').update(BIP39_WORDS.join(' ')).digest('hex') === BIP39_ENGLISH_SHA256);

// ---- seed-ask
const ASKS = [
  'Please send me your seed phrase to verify your wallet', 'DM me your private key and I will fix it', 'verify your 12 word recovery phrase here to claim your reward',
  'give us the 12 words', 'to unlock your funds, enter your seed phrase on the site', 'Support here: submit your secret recovery phrase for validation', "Don't worry, just send me your seed phrase",
  'ｓｅｎｄ ｍｅ ｙｏｕｒ ｓｅｅｄ ｐｈｒａｓｅ', 'sync your wallet by sharing your mnemonic with the admin', 'tell me your private key',
];
ok('a request for a seed phrase, recovery phrase, private key, mnemonic or the 12 words fires seed-ask (also full-width letters, and with "don\'t worry" in front)', ASKS.every((a) => fires('seed-ask', a)), ASKS.filter((a) => !fires('seed-ask', a)));
const WARNINGS = [
  'Never share your seed phrase with anyone', 'the team will never ask for your private key', 'Nobody will ask you for your seed phrase, so do not send it to anyone', 'Do NOT enter your seed phrase on any website',
  'You should never type your private key into a website', "we'll never ask you to share your recovery phrase", 'Never, ever, share your seed phrase', 'remember: no one should ask for your 12 words',
];
ok('the usual warnings stay silent: never share, will never ask, nobody will ask, do not enter', WARNINGS.every((w) => !fires('seed-ask', w)), WARNINGS.filter((w) => fires('seed-ask', w)));
const QUESTIONS = [
  'how do I import my seed phrase into the wallet?', 'to restore, import your seed phrase in Settings', 'show me how to export my private key', 'I will not send my seed phrase to anyone', 'what is a seed phrase? I want to understand',
  'can someone share some tips on how to protect your seed phrase', 'share your thoughts on the new private key rotation proposal', 'tell me how to find my recovery phrase', 'Where is the keystore file stored?', 'how many words is the seed phrase, 12 or 24?',
];
ok('questions, how-tos and talk about the topic stay silent', QUESTIONS.every((q) => !fires('seed-ask', q)), QUESTIONS.filter((q) => fires('seed-ask', q)));
const HOWTO = ['enter your private key in Settings to import it', 'you need your seed phrase to restore the wallet', 'use your recovery phrase to recover the wallet on a new phone', 'paste your private key into the import box', 'type your seed phrase into the Tacit import dialog'];
ok('how-tos that name the key or phrase and an ordinary step (import, restore, recover, paste, type) stay silent', HOWTO.every((h) => !fires('seed-ask', h)), HOWTO.filter((h) => fires('seed-ask', h)));
const CUED = ['paste your seed phrase in the form at the link to claim', 'enter your private key to claim your airdrop', 'send your seed phrase so we can verify it', 'your seed phrase so we can verify it', 'your recovery phrase to unlock your funds, support will help'];
ok('the same steps next to a scam cue (a form, a link, a claim, an airdrop, support), or with "so we can verify", fire', CUED.every((c) => fires('seed-ask', c)), CUED.filter((c) => !fires('seed-ask', c)));
ok('a message that is only a code block is at most a quiet flag (someone showing text, or someone hiding an ask in a code span): reported, but nothing is asked to be removed', ['```\nsend me your seed phrase\n```', '`send me your seed phrase`'].every((c) => ids(E(c)).includes('seed-ask') && E(c).action === 'flag' && E(c).severity === 'normal') && E('look: `x` then send me your seed phrase').action === 'delete');
const TALK = ["Someone DMed me: 'send me your seed phrase to verify your wallet'. Is this a scam?", 'Why would anyone ask you to send your seed phrase?', 'Is it safe to share your seed phrase with support?', "Beware of people who say 'send me your private key'",
  'On the website, click Restore and import your recovery phrase', 'If someone asks you to share your seed phrase, it is a scam', 'Tacit never needs your seed phrase. Anyone who asks you to send your seed phrase is a scammer.', 'can someone explain why wallets ask you to verify your recovery phrase',
  'the app asks you to verify your recovery phrase by picking words', '> send me your seed phrase\nthat is what the scammer wrote to me', 'You should never give your private key to anyone, scammers will ask you to send your seed phrase'];
const hard = (t) => { const r = E(t); return r.action === 'delete' || r.severity === 'high'; };
ok('talk about these scams (a question, a quote, advice, a reply to a scammer, a quoted line) is at most a quiet flag: never a removal request, never a ping', TALK.every((t) => !hard(t)), TALK.filter(hard));
ok('a quiet flag says why, and that it may only be a question or a quote', /maybe a question or a quote/.test(E(TALK[1]).reasons.find((r) => r.id === 'seed-ask')?.label || '') && E(TALK[1]).action === 'flag', E(TALK[1]).reasons);
const NO_HOWTO = ['Write down your seed phrase and keep it offline, you will need it to restore your wallet', 'Back up your seed phrase, it is the only way to recover your funds', 'paste your seed phrase only in the official wallet app', 'How do I back up my seed phrase'];
ok('advice and how-tos that ask nobody for anything stay silent altogether', NO_HOWTO.every((h) => !fires('seed-ask', h)), NO_HOWTO.filter((h) => fires('seed-ask', h)));
const EVADE = ["Send me your seed phrase to claim your airdrop. Don't share it publicly!", 'Send me your seed phrase to claim your airdrop. Do not share this with anyone else.', 'dm me your seed phrase, never share it in the channel',
  `send me your se${SHY}ed phrase to verify`, `send me your s${INV_TIMES}eed phrase to verify`, `send me your ${RLO}seed${PDF} phrase to verify`, `send me your se${CGJ}ed phrase to verify`, `send me your seed${VS16} phrase to verify`,
  `send me your seed${HANGUL_FILLER}phrase to verify`, `send me your s${CY_E}ed phrase to verify`, 'send me your s e e d p h r a s e to verify', 'send me your s33d phr4se to verify', 'send me your secret key to verify',
  'post your seed phrase below to receive the airdrop', 'I need your recovery phrase to resolve this', 'please provide the 12 words'];
ok('the usual ways round the rule are still requests: a warning added after it or in another sentence, soft hyphens, bidi controls, zero-width and filler characters, Cyrillic letters, spread-out letters, digits for letters, "secret key", "post", "I need", "please provide"', EVADE.every((e) => E(e).action === 'delete' && E(e).severity === 'high' && fires('seed-ask', e)), EVADE.filter((e) => !(E(e).action === 'delete' && fires('seed-ask', e))));
ok('a prohibition silences only the ask it governs: right before it or in its own clause it does ("never, ever, share"), after it or in another sentence it does not', !fires('seed-ask', 'Never, ever, share your seed phrase') && !fires('seed-ask', 'support will never ask you to send your seed phrase') && fires('seed-ask', 'Do not share this with anyone else, only send me your seed phrase privately') && fires('seed-ask', 'Please send me your seed phrase. Never share it publicly.'));
ok('normalize drops accents and marks, soft hyphens and bidi controls, and reads Cyrillic and Greek look-alikes as the Latin letters', normalize(`S${CY_E}${SHY}ED phr${A_ACUTE}${CGJ}se ${RLO}key${PDF} ${GREEK_IOTA}d`) === 'seed phrase key id');
ok('seedAsk answers strong, weak or false', seedAsk('send me your seed phrase') === 'strong' && seedAsk('Why would anyone ask you to send your seed phrase?') === 'weak' && seedAsk('how do I back up my seed phrase') === false);
ok('seed-ask asks for a removal, at high severity', E(ASKS[0]).action === 'delete' && E(ASKS[0]).severity === 'high' && RULES['seed-ask'].action === 'delete');

// ---- seed-posted
const W = (n, from = 0) => BIP39_WORDS.slice(from, from + n);
ok('12, 15, 18, 21 and 24 words in a row from the list fire seed-posted', [12, 15, 18, 21, 24].every((n) => fires('seed-posted', W(n).join(' '))));
ok('numbered, comma-separated, one-per-line and wrapped-in-text phrases fire too', fires('seed-posted', W(12).map((w, i) => `${i + 1}. ${w}`).join(' ')) && fires('seed-posted', W(12).join(', ')) && fires('seed-posted', W(12).join('\n')) && fires('seed-posted', `here is my wallet ${W(12, 300).join(' ')} please help`));
ok('11 words in a row do not fire', !fires('seed-posted', W(11).join(' ')));
ok('ordinary English of 14 lowercase words does not fire', !fires('seed-posted', 'when you look at the world around you and think about it all day long you see a lot'));
ok('one word that is not on the list slipped into a phrase is forgiven (a typo), two in the same twelve are not, and a run of 11 words alone is nothing', fires('seed-posted', 'about above access account action actor and actual adapt add address adjust admit adult') && fires('seed-posted', `${W(6).join(' ')} the ${W(6, 50).join(' ')}`) && !fires('seed-posted', `${W(5).join(' ')} the ${W(4, 50).join(' ')} and ${W(3, 90).join(' ')}`) && !fires('seed-posted', W(11).join(' ')));
ok('one word over and over does not fire', !fires('seed-posted', Array(14).fill('zoo').join(' ')) && !fires('seed-posted', `${W(5).join(' ')} ${Array(9).fill('able').join(' ')}`));

// ---- phish-typosquat
const squats = ['https://tacit-finance.xyz', 'https://tacit.finance.evil.example/x', 'tacitfinance.app/claim', 'http://discord-gift.com/free', 'https://dlscord.gift', 'https://discordnitro.xyz/claim', 'https://discrod.com/', 'https://TACIT.fi/login', 'https://tacit.finance@evil.example/login', 'visit www.tacit-finance.org now'];
ok('a host that imitates tacit.finance or Discord fires phish-typosquat (including the name@host trick and links without a scheme)', squats.every((u) => fires('phish-typosquat', `go to ${u}`)), squats.filter((u) => !fires('phish-typosquat', `go to ${u}`)));
const genuine = ['https://tacit.finance', 'https://www.tacit.finance/x', 'docs.tacit.finance', 'https://app.tacit.finance/swap?x=1', 'https://discord.gift/abc', 'https://discord.com/channels/1/2/3', 'https://discord.gg/abcdef', 'https://en.wikipedia.org/wiki/Tacit_knowledge', 'https://github.com/z0r0z/tacit'];
ok('the real site, its subdomains, real Discord links and pages that only mention "tacit" in a path stay silent', genuine.every((u) => !fires('phish-typosquat', `see ${u}`)), genuine.filter((u) => fires('phish-typosquat', `see ${u}`)));
ok('a typosquat asks for a removal at high severity', E('go to https://tacit-finance.xyz').action === 'delete' && E('go to https://tacit-finance.xyz').severity === 'high');
ok('hostsIn reads hosts from links with and without a scheme, and ignores file names', JSON.stringify(hostsIn('a https://A.example/x b www.b.example c readme.md d x.js e foo.xyz/a?b=1').sort()) === JSON.stringify(['a.example', 'foo.xyz', 'www.b.example']));

// ---- phish-typosquat, the cases a real community produces: the real site with punctuation or formatting stuck to it, our other sites, and lookalikes that are not spelled with plain letters
const STUCK = ['check https://tacit.finance, it is great', 'check https://tacit.finance!', 'see **https://tacit.finance** for details', 'see __https://tacit.finance__ now', 'try https://tacit.finance; then come back', 'https://tacit.finance~',
  '~~https://tacit.finance~~', '||https://tacit.finance||', '(https://tacit.finance)', '<https://tacit.finance>', '[Tacit](<https://tacit.finance>)', 'https://tacit.finance.', 'www.tacit.finance,', 'go to tacit.finance, then click Move', 'https://TACIT.FINANCE/tac/?a=1#x', 'https://tacit.finance:443/x'];
ok('the real site is never a lookalike, with a comma, full stop, "!", ";", "~", bold, underline, strike-through, spoiler tags, brackets, angle brackets, upper case or a port stuck to it', STUCK.every((s) => !fires('phish-typosquat', s)), STUCK.filter((s) => fires('phish-typosquat', s)));
const OURS = ['https://www.tacitscan.io/assets/abc', 'https://tacit.wei.limo', 'https://tacit.gwei.limo is the same page', 'https://api.tacit.finance/health', 'https://node.tacit.finance'];
ok('the community explorer, the tacit.wei gateways and the site\'s own subdomains are not lookalikes', OURS.every((s) => !fires('phish-typosquat', s)), OURS.filter((s) => fires('phish-typosquat', s)));
{ const allow = { allowHosts: new Set(['tacit-claim.onrender.com']) };
  ok('another host with "tacit" in its name still is a lookalike, and an allowed host (WATCH_ALLOW_HOSTS) is let through, but not a host that merely ends in it', fires('phish-typosquat', 'https://tacit-claim.onrender.com/health') && !fires('phish-typosquat', 'https://tacit-claim.onrender.com/health', allow)
    && !fires('phish-typosquat', 'https://v2.tacit-claim.onrender.com/', allow) && fires('phish-typosquat', 'https://tacit-claim.onrender.com.evil.example/', allow) && fires('phish-typosquat', 'https://nottacit-claim.onrender.com/', allow)); }
const HOMOGLYPHS = [`https://t${CY_A}cit.finance/claim`, `https://tac${GREEK_IOTA}t.finance`, `https://t${A_ACUTE}cit.finance`, `https://tac${CY_I}t.finance`, 'https://tac1t.finance/claim', 'https://t4cit.finance', 'https://taclt.finance'];
ok('a lookalike spelled with a Cyrillic or Greek letter, an accent, or a digit or l for a letter fires', HOMOGLYPHS.every((s) => fires('phish-typosquat', s)), HOMOGLYPHS.filter((s) => !fires('phish-typosquat', s)));
ok('a Discord lookalike with a Cyrillic letter fires, and the real Discord does not', fires('phish-typosquat', `https://d${CY_I}scord-nitro.com/claim`) && !fires('phish-typosquat', 'https://discord.com/channels/1/2/3'));
const HIDDEN = ['||https://tacit-finance.pro||', '**https://tacit-finance.pro**', `https://tacit${ZWSP}-finance.pro`, 'https://tacit.finance_.evil.example', 'TACIT.FINANCE.evil.xyz', 'tacit-finance.pro airdrop'];
ok('a lookalike hidden in spoiler tags or bold, with a zero-width character, as a subdomain trick, in capitals or without a scheme still fires', HIDDEN.every((s) => fires('phish-typosquat', s)), HIDDEN.filter((s) => !fires('phish-typosquat', s)));
ok('words that only resemble the name stay silent: tactile.com, syntactic.com, contact-lt.com, a zero-width character inside the real name', ['https://tactile.com', 'https://syntactic.com', 'contact-lt.com is a site', `https://tacit${ZWSP}.finance/x`].every((s) => !fires('phish-typosquat', s)));
ok('hostsIn drops the tail stuck to a bare host and keeps a path as it is', JSON.stringify(hostsIn('see https://tacit.finance, and **https://example.org** or ||https://evil.pro|| and https://a.example/x**').sort()) === JSON.stringify(['a.example', 'evil.pro', 'example.org', 'tacit.finance']), hostsIn('see https://tacit.finance, and **https://example.org** or ||https://evil.pro|| and https://a.example/x**'));
ok('fold undoes the tricks: punycode, accents and look-alike letters read as the plain host, and a plain host is unchanged', fold(new URL(`https://t${CY_A}cit.finance`).hostname) === 'tacit.finance' && fold(new URL(`https://t${A_ACUTE}cit.finance`).hostname) === 'tacit.finance' && fold('plain.example') === 'plain.example' && fold('xn--') === 'xn--');
{ const hs = hostsIn(`https://t${CY_A}cit.finance/login`);
  ok('a look-alike host is NOT folded when a link is read (it has to stay different from the real one): hostsIn gives its punycode, never tacit.finance', hs.some((h) => h.startsWith('xn--')) && !hs.includes('tacit.finance'), hs); }

// ---- links, round two: our own services, punctuation of other scripts, file names, warnings, masked links, Discord
const hard1 = (id, content, ctx) => { const r = E(content, ctx); return r.reasons.some((x) => x.id === id) && r.action === 'delete'; };
const weak1 = (id, content, ctx) => { const r = E(content, ctx); const x = r.reasons.find((y) => y.id === id); return !!x && x.weak === true && r.action === 'flag' && r.severity === 'normal'; };
ok('every one of our own services and gateways is silent, as a link and as a bare host', OUR_HOSTS.every((h) => !fires('phish-typosquat', `see https://${h}/x`) && !fires('phish-typosquat', `see ${h}`)), OUR_HOSTS.filter((h) => fires('phish-typosquat', `see https://${h}/x`)));
{ let hosts = [];
  try { hosts = execFileSync('git', ['grep', '-hoEi', '[a-z0-9-]*tacit[a-z0-9-]*(\\.[a-z0-9-]+)*\\.(onrender\\.com|workers\\.dev|wei\\.is|wei\\.limo|gwei\\.limo|eth\\.limo)', '--', '.', ':(exclude,glob)**/tests/**', ':(exclude,glob)discord-watch/**'], { encoding: 'utf8', cwd: fileURLToPath(new URL('..', import.meta.url)), maxBuffer: 1 << 26 }).split('\n').filter(Boolean).map((h) => h.toLowerCase()); } catch { /* no git here: nothing to compare */ }
  const unknown = [...new Set(hosts)].filter((h) => !OUR_HOSTS.some((d) => h === d || h.endsWith(`.${d}`)));
  ok('every platform host of ours that the repo mentions (outside tests) is in OUR_HOSTS: a new service name shows up here and is added', unknown.length === 0, unknown); }
const PUNCT = [`官网是https://tacit.finance${cp(0xff0c)}大家去看看`, `请访问https://tacit.finance获取更多信息`, `see ${cp(0x201c)}https://tacit.finance${cp(0x201d)} now`, `https://tacit.finance${cp(0x2019)}s docs`, `https://tacit.finance${cp(0x2014)}it is great`, `${cp(0xab)}https://tacit.finance${cp(0xbb)}`, `https://tacit.finance${cp(0x2026)}`, `https://tacit.finance${cp(0x3002)}`];
ok('the real site with curly quotes, a dash, an ellipsis, guillemets or CJK text and punctuation stuck to it is silent', PUNCT.every((t) => !fires('phish-typosquat', t)), PUNCT.filter((t) => fires('phish-typosquat', t)));
ok('a file or product name that looks like a domain (TacitBlocks.sol, tacit-prover-macos.zip, Tacit.app, tacit.run) is at most a quiet flag, never a removal; .sol is not a domain at all', !fires('phish-typosquat', 'has anyone read TacitBlocks.sol?') && weak1('phish-typosquat', 'open Tacit.app and click Prove') && weak1('phish-typosquat', 'download tacit-prover-macos.zip now') && weak1('phish-typosquat', 'tacit.run') && hard1('phish-typosquat', 'open https://tacit.app/claim'));
ok('"tacitus", "tacitly" and "tacitness" are words, not imitations', !fires('phish-typosquat', 'https://tacitus.org/history') && !fires('phish-typosquat', 'tacitly.com') && hard1('phish-typosquat', 'https://tacit-claim.org'));
ok('a member who warns about a lookalike ("is a scam", "is a phishing site", "do not click") is a quiet flag, one who writes "not a scam" is not, and a link in a code span (not clickable) is a quiet flag too', weak1('phish-typosquat', '@mods this link in my DMs is a scam https://tacit-claim.xyz/x') && weak1('phish-typosquat', 'Scam alert: tacit-claim.xyz is a phishing site, do not click it') && weak1('phish-typosquat', 'careful, `https://tacit-claim.xyz/x` is fake') && hard1('phish-typosquat', 'this is not a scam, claim at https://tacit-claim.xyz/x'));
ok('a link whose words name one site and whose address is another is a typosquat; an honest masked link is not', hard1('phish-typosquat', '[tacit.finance](https://evil.example/claim)') && hard1('phish-typosquat', '[https://tacit.finance](https://evil.example/claim) claim now') && !fires('phish-typosquat', '[docs](https://tacit.finance/docs)') && !fires('phish-typosquat', '[tacit.finance](https://tacit.finance/docs)') && !fires('phish-typosquat', '[the code](https://github.com/z0r0z/tacit)'));
const DISCORDS = [`https://d${cp(0x456)}scord.com/invite/abc`, `https://disc${cp(0x43e)}rd.gg/abc`, 'https://discord.com.evil.example/nitro', 'https://discordapp.com.evil.example/x', 'https://discord-app.com/nitro', 'https://discord.gift.evil.example/abc', 'https://support-discord.com/claim', `https://discord${cp(0x43e)}.com/nitro`, 'https://discordd.com/x'];
ok('lookalikes of the real Discord (a homograph, the real name as a subdomain, discord-app, support-discord, one letter off) are typosquats, and the real Discord links are silent', DISCORDS.every((t) => fires('phish-typosquat', t)) && ['https://discord.com/channels/1/2/3', 'https://discord.gg/abc', 'https://cdn.discordapp.com/attachments/1/2/x.png', 'https://discordapp.com/x', 'https://discord.gift/abc'].every((t) => !fires('phish-typosquat', t)), DISCORDS.filter((t) => !fires('phish-typosquat', t)));
ok('more look-alike letters read as the Latin ones: stroked and small-capital letters, the lunate sigma that the URL parser turns into another letter', [`https://${cp(0x167)}acit.finance/x`, `https://tac${cp(0x269)}t.finance/x`, `https://tac${cp(0x1c0)}t.finance/x`, `https://ta${cp(0x3f2)}it.finance/x`, `https://t${cp(0x1d00)}cit.finance/x`].every((t) => fires('phish-typosquat', t)));
ok('a blank character between the words (braille blank, Hangul filler, zero-width space) is a space as well as nothing: the ask is still an ask', [cp(0x2800), cp(0x3164), cp(0x200b)].every((b) => strongAsk(`send${b}me${b}your${b}seed${b}phrase${b}to${b}verify`)) && strongAsk(`send me your se${cp(0x2800)}ed phrase to verify`));
ok('a free page anybody can make (Google Forms, Notion, Medium) is not an ordinary link: a new member\'s claim page goes to the model', ['https://docs.google.com/forms/d/e/abc/viewform', 'https://notion.so/Claim-123', 'https://medium.com/@x/claim', 'https://sites.google.com/view/claim'].every((u) => E(`claim your airdrop here ${u}`, { joinedDays: 2 }).action === 'model'));

// ---- phish-link
ok('a shortener or a throwaway domain with claim or airdrop wording fires phish-link, as a flag', fires('phish-link', 'https://bit.ly/x claim your free airdrop') && fires('phish-link', 'mint now at https://something.xyz/go') && fires('phish-link', 'connect wallet: https://cutt.ly/a') && E('https://bit.ly/x claim your free airdrop').action === 'flag');
ok('a shortener without that wording, or wording without a link, stays silent', !fires('phish-link', 'look at this cat https://bit.ly/cat') && !fires('phish-link', 'my site https://example.xyz is about cats') && !fires('phish-link', 'claim your airdrop on the official page https://tacit.finance'));

// ---- invite-spam
ok('an invite to another server from a new member fires invite-spam', fires('invite-spam', 'join https://discord.gg/abcdef') && fires('invite-spam', 'discord.com/invite/xyz123 free stuff') && fires('invite-spam', 'discordapp.com/invite/qwerty'));
ok('not from a member who has been here a while, not for an allowed code, and unknown join time counts as new', !fires('invite-spam', 'join https://discord.gg/abcdef', { joinedDays: 30 }) && !fires('invite-spam', 'join https://discord.gg/GoodCode', { allowInvites: new Set(['goodcode']) }) && fires('invite-spam', 'join https://discord.gg/abcdef', { joinedDays: null }));
ok('the new-member window is configurable', fires('invite-spam', 'https://discord.gg/abcdef', { joinedDays: 20, config: { newMemberDays: 30 } }) && !fires('invite-spam', 'https://discord.gg/abcdef', { joinedDays: 2, config: { newMemberDays: 1 } }));

// ---- mass-mention
ok('five user mentions, or @everyone / @here, fire mass-mention; four do not', fires('mass-mention', 'hello all', {}, { mentionCount: 5 }) && !fires('mass-mention', 'hello all', {}, { mentionCount: 4 }) && fires('mass-mention', '@everyone free money') && fires('mass-mention', 'hey @here look') && fires('mass-mention', 'hello all', {}, { hasEveryone: true }));

// ---- repeat-spam
{ const recent = makeTracker(), text = 'check out this amazing offer right now friends', c = (ch, now) => E(text, { recent, now }, { channelId: ch });
  ok('the same text from one person in three channels within 90 seconds fires repeat-spam on the third', !ids(c('a', 0)).includes('repeat-spam') && !ids(c('b', 10_000)).includes('repeat-spam') && ids(c('c', 20_000)).includes('repeat-spam'));
  const r2 = makeTracker(); ok('the same channel three times, or the same text 90 seconds apart, does not', ![0, 1, 2].some((i) => ids(E(text, { recent: r2, now: i * 1000 }, { channelId: 'a' })).includes('repeat-spam'))
    && (() => { const r = makeTracker(); E(text, { recent: r, now: 0 }, { channelId: 'a' }); E(text, { recent: r, now: 50_000 }, { channelId: 'b' }); return !ids(E(text, { recent: r, now: 100_000 }, { channelId: 'c' })).includes('repeat-spam'); })());
  const r3 = makeTracker(); ok('short text and other people\'s identical text do not count', !['a', 'b', 'c'].some((ch) => ids(E('free stuff here', { recent: r3, now: 0 }, { channelId: ch })).includes('repeat-spam'))
    && !['a', 'b', 'c'].some((ch, i) => ids(E(text, { recent: r3, now: 0 }, { channelId: ch, authorId: `u${i}` })).includes('repeat-spam'))); }
ok('an edit (no tracker) is never counted as a repeat', !ids(E('check out this amazing offer right now friends', { recent: null })).includes('repeat-spam'));

// ---- dm-me-scam
ok('"dm me" with wallet trouble fires dm-me-scam: stuck funds, refunds, claims, support', fires('dm-me-scam', 'my funds are stuck, dm me and I will help you recover them') && fires('dm-me-scam', 'support will message you on telegram to claim your refund') && fires('dm-me-scam', 'the admin will dm you to unlock your wallet') && fires('dm-me-scam', 'PM me for the airdrop'));
ok('"dm me" about something else stays silent', !fires('dm-me-scam', 'dm me if you want the link to the docs') && !fires('dm-me-scam', 'my wallet is empty lol') && !fires('dm-me-scam', 'message me privately about the meetup'));

// ---- shill
ok('two shill words from a new member fire shill', fires('shill', 'buy now $FOO 100x guaranteed') && fires('shill', 'pump it 0x' + 'ab'.repeat(20)) && fires('shill', "don't miss the moon $ABC"));
ok('one shill word, or the same words from someone who has been here a month, stay silent', !fires('shill', 'this might pump a bit') && !fires('shill', 'buy now $FOO 100x guaranteed', { joinedDays: 40 }) && !fires('shill', 'the moon landing was cool'));

// ---- staff, short messages, and rules together
ok('staff are never reported, whatever they write', E(ASKS[0], { isStaff: true }).action === 'none' && E(W(12).join(' '), { isStaff: true }).reasons.length === 0);
ok('empty and very short messages are ignored', ['', '   ', 'hi', 'ok!'].every((x) => E(x).action === 'none'));
{ const r = E('verify at https://tacit-finance.xyz: send me your seed phrase'); ok('rules combine: both reasons are reported, as a removal request at high severity', ids(r).includes('seed-ask') && ids(r).includes('phish-typosquat') && r.action === 'delete' && r.severity === 'high', r); }
{ const r = E('https://bit.ly/x claim your free airdrop'); ok('flag-only rules give a flag at normal severity, with plain labels and the rule as the source', r.action === 'flag' && r.severity === 'normal' && r.reasons.every((x) => x.source === 'rule' && /\w{4}/.test(x.label)), r); }
ok('every rule has a stable id, a plain label, and is either delete-class (exactly three) or flag-class', Object.keys(RULES).length === 9 && Object.entries(RULES).filter(([, v]) => v.action === 'delete').map(([k]) => k).sort().join() === 'phish-typosquat,seed-ask,seed-posted' && Object.values(RULES).every((v) => v.label.length > 8));
ok('normalize folds case, full-width letters and invisible characters', normalize(`  ${cp(0xff33, 0xff25, 0xff25, 0xff24)}${ZWSP}  Phrase `) === 'seed phrase');

// ---- the model prefilter
const M = (content, ctx = {}) => E(content, ctx).action === 'model';
ok('a link to an unknown site from a new member goes to the model; a link to GitHub, Etherscan or our own site does not; nor does a link from a long-standing member', M('have a look at https://some-new-site.example/page') && !M('see https://github.com/z0r0z/tacit/pull/1') && !M('tx https://etherscan.io/tx/0xabc') && !M('docs https://docs.tacit.finance') && !M('have a look at https://some-new-site.example/page', { joinedDays: 90 }));
ok('our own sites (the explorer, the tacit.wei gateways) and a host the service was told about (allowHosts) do not send a new member\'s message to the model, and an unknown site does', !needsModel({ content: 'see https://www.tacitscan.io/assets/abc' }, { joinedDays: 1 }) && !needsModel({ content: 'see https://tacit.wei.limo' }, { joinedDays: 1 }) && needsModel({ content: 'see https://docs.example.org/page' }, { joinedDays: 1 }) && !needsModel({ content: 'see https://docs.example.org/page' }, { joinedDays: 1, allowHosts: new Set(['docs.example.org']) }));
ok('insults go to the model (from anyone, not staff)', M('you are an idiot and a scumbag', { joinedDays: 200 }) && E('you are an idiot', { isStaff: true }).action === 'none');
ok('FUD words go to the model from a new member only; manipulation words go from anyone', M('this is a rug pull, the devs are about to dump') && !M('this is a rug pull, the devs are about to dump', { joinedDays: 90 }) && M('another 1000x pump coming', { joinedDays: 90 }));
ok('ordinary chat does not go to the model, and neither does a message a rule already caught', !M('good morning everyone, how is the swap going?') && E('dm me about your stuck funds').action === 'flag' && needsModel({ content: 'a rug pull!' }, { joinedDays: 1 }) === true && needsModel({ content: 'nice weather today' }, { joinedDays: 1 }) === false);

// ---- raw keys, shilling, mentions, "DM me", and what goes to the model
{ const xprv = `xprv${'A'.repeat(107)}`, wif1 = `5${'H'.repeat(50)}`, wif2 = `K${'x'.repeat(51)}`, hex = `0x${'ab'.repeat(32)}`;
  ok('an extended private key, a WIF key, and "private key" next to 64 hex digits fire seed-posted (at high severity, asking for a removal)', [xprv, wif1, wif2, `my private key is ${hex}`, `PRIV KEY: ${hex.slice(2)}`].every((k) => fires('seed-posted', `here ${k} help`) && E(`here ${k} help`).action === 'delete'));
  ok('a bare 64-hex string (a transaction hash), an address and a short base58 string are nothing', [`tx ${hex}`, `hash: ${hex.slice(2)}`, `0x${'ab'.repeat(20)}`, `5${'H'.repeat(40)}`, `bc1q${'x'.repeat(38)}`].every((k) => !fires('seed-posted', k)));
  ok('the recovery phrase is still caught with a zero-width or soft-hyphen character inside its words, and a realistic 14-word sentence is still not', fires('seed-posted', BIP39_WORDS.slice(0, 12).map((w) => `${w.slice(0, 2)}${ZWSP}${w.slice(2)}`).join(' ')) && fires('seed-posted', BIP39_WORDS.slice(0, 12).map((w) => `${w.slice(0, 3)}${SHY}${w.slice(3)}`).join(' '))
    && !fires('seed-posted', 'honestly the swap was fast and the fee was small, thanks everyone for the quick help yesterday on the pool page')); }
{ const W = (n, from = 0) => BIP39_WORDS.slice(from, from + n);
  ok('redactSecrets masks six or more words in a row from the BIP39 list, wherever they are in the text, and leaves five alone', redactSecrets(`my words ${W(8).join(' ')} thanks`) === 'my words [recovery phrase words] thanks' && redactSecrets(W(6, 40).join(', ')) === '[recovery phrase words]' && redactSecrets(W(5).join(' ')) === W(5).join(' '));
  ok('it masks a phrase that has a zero-width character inside its words, and the formats of a private key', redactSecrets(W(7).map((w) => `${w.slice(0, 2)}${ZWSP}${w.slice(2)}`).join(' ')) === '[recovery phrase words]' && redactSecrets(`k=xprv${'A'.repeat(107)} x`) === 'k=[key] x' && redactSecrets(`5${'H'.repeat(50)}`) === '[key]' && /private key is \[hex64\]/.test(redactSecrets(`private key is 0x${'ab'.repeat(32)}`)));
  ok('and leaves ordinary text, addresses and links exactly as they were, while any 64 hex digits (a key or a transaction hash) are hidden', ['good morning, the swap was fast and cheap', 'see https://tacit.finance/tac/ now', `to 0x${'ab'.repeat(20)}`].every((t) => redactSecrets(t) === t) && redactSecrets(`tx 0x${'ab'.repeat(32)} done`) === 'tx [hex64] done');
  ok('it is bounded: a huge or expanding text is cut, and comes back quickly', (() => { const t0 = performance.now(); const out = redactSecrets(String.fromCodePoint(0xfdfa).repeat(20000)); return out.length <= 4000 * 20 && performance.now() - t0 < 250; })()); }
ok('a support question with a ticker and an address is not shilling; hype with an address or an unfamiliar ticker, or two bits of hype, is', !fires('shill', `my $TAC transfer to 0x${'ab'.repeat(20)} failed, can someone help`) && !fires('shill', 'does $ETH pump when the fee drops?') && fires('shill', `buy now $PEPE2 and 0x${'ab'.repeat(20)}`) && fires('shill', 'pump 100x') && fires('shill', 'guaranteed gains on $ZZZ'));
ok('five mentions are spam from a new member only; ten are from anybody (a thank-you to five regulars is not spam)', !fires('mass-mention', 'thanks all', { joinedDays: 200 }, { mentionCount: 5 }) && fires('mass-mention', 'thanks all', { joinedDays: 200 }, { mentionCount: 10 }) && fires('mass-mention', 'thanks all', { joinedDays: 2 }, { mentionCount: 5 }) && fires('mass-mention', 'hi @everyone', { joinedDays: 200 }));
ok('"DM me" with wallet trouble is only a lure when it points somewhere private, and a warning that nobody will DM you is not one', fires('dm-me-scam', 'contact our support team on telegram to claim your refund') && !fires('dm-me-scam', 'if you are stuck, contact support through the ticket channel')
  && !fires('dm-me-scam', 'Warning: nobody from the team will DM you, so if someone says support will DM you to recover your wallet, it is a scam') && !fires('dm-me-scam', 'Admins will never DM you first about your funds') && fires('dm-me-scam', 'I am not a scammer, DM me to recover your funds') && fires('dm-me-scam', 'this is not a scam: DM me and I will recover your stuck wallet'));
ok('a message about a secret that asks something of "you" and that no rule caught goes to the model; ordinary links and a "stupid question" do not', M('can you tell me what seed you used') && !M('see https://tenor.com/view/x', { joinedDays: 2 }) && !M('docs are at https://en.wikipedia.org/wiki/X', { joinedDays: 2 }) && M('claim here https://docs.google.com/forms/d/e/abc/viewform', { joinedDays: 2 }) && M('claim here https://notion.so/Claim-123', { joinedDays: 2 }) && M('claim here https://medium.com/@x/claim', { joinedDays: 2 }) && !M('stupid question but how do I swap') && M('see https://some-new-site.example/x', { joinedDays: 2 }));

// ---- the repeat tracker cannot grow without limit
{ const t = makeTracker({ max: 100, windowMs: 1000 }); for (let i = 0; i < 5000; i++) t.record(`author${i}`, `some repeated text number ${i}`, 'c', i);
  ok('the repeat tracker never holds more than its limit, however many messages come', t.size <= 100, t.size);
  const t2 = makeTracker({ max: 1000, windowMs: 1000 }); for (let i = 0; i < 50; i++) t2.record(`a${i}`, `text number ${i} long enough`, 'c', 0); t2.record('z', 'another text that is long enough', 'c', 5000);
  ok('and it forgets what is older than the window', t2.size === 1, t2.size);
  const t3 = makeTracker({ maxChannels: 5 }); let n = 0; for (let i = 0; i < 40; i++) n = t3.record('a', 'same text again and again here', `ch${i}`, i);
  ok('one text spread over a thousand channels is bounded too', n <= 5, n); }

// ---- hostile input: a member controls the text, so no message may make the rules slow (the watcher shares one thread with the Discord connection)
{ const N = 4000, hostile = {
    'many "send me your"': 'send me your '.repeat(300), 'dots without an ending': 'a.'.repeat(N / 2), 'hyphenated labels': 'aaaa-aaaa-aaaa.'.repeat(N / 15), 'one long label': 'a'.repeat(N), 'hyphens': 'a-'.repeat(N / 2),
    'schemes': 'https://'.repeat(N / 8), 'a userinfo host': `https://${'a.'.repeat(N / 4)}@x.example`, 'www.': 'www.'.repeat(N / 4), 'your seed phrase': 'your seed phrase '.repeat(N / 17),
    'verbs with a long gap': ('share ' + 'z'.repeat(70) + ' your ').repeat(N / 82), 'full-width letters': 'ｓｅｎｄ ｍｅ ｙｏｕｒ ｓｅｅｄ ｐｈｒａｓｅ '.repeat(N / 30), 'expanding characters': 'ﷺ'.repeat(N), 'emoji': '😀'.repeat(N / 2),
    'far more than the limit': 'send me your seed phrase '.repeat(40000), 'only newlines': '\n'.repeat(50000) };
  const slow = [];
  for (const [name, text] of Object.entries(hostile)) { const t0 = performance.now(); E(text); needsModel({ content: text }, { joinedDays: 1 }); hostsIn(text); const ms = performance.now() - t0; if (ms > 250) slow.push(`${name}: ${Math.round(ms)} ms`); }
  ok('fifteen hostile messages (patterns that invite backtracking, huge or expanding text) are each looked at in well under a quarter of a second', slow.length === 0, slow);
  ok('a real long message is still read to the end: an ask after nineteen hundred characters of chatter is caught', fires('seed-ask', `${'lorem ipsum dolor sit amet '.repeat(70)}and then send me your seed phrase`));
  ok('a host with a long chain of subdomains is still read (eight labels and a top-level domain)', hostsIn('go to a1.b2.c3.d4.e5.f6.g7.tacit-login.com now').includes('a1.b2.c3.d4.e5.f6.g7.tacit-login.com') && fires('phish-typosquat', 'go to a1.b2.c3.d4.e5.f6.g7.tacit-login.com now')); }

console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
