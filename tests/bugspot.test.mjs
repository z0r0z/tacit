// The detector for "this reads like a bug report" (discord-watch/bugspot.mjs): what is a hit and what is not. It is strict on purpose (a missed report costs nothing, a false hit costs a person a warning),
// so it takes a symptom AND a product word AND a first-person cue (or a screenshot), and each case below says which of the three the message lacks. The messages are written for this test, in the shape of real
// chat; none is copied from a member.
// Run: `node tests/bugspot.test.mjs`   (offline, instant)
import { looksLikeBugReport, MIN_CHARS, MIN_CHARS_WITH_PICTURE, MAX_CHARS } from '../discord-watch/bugspot.mjs';

let pass = 0, fail = 0;
const ok = (name, cond, detail) => { if (cond) { pass++; console.log(`  ok  ${name}`); } else { fail++; console.error(`FAIL  ${name}${detail !== undefined ? ` — ${JSON.stringify(detail)}` : ''}`); } };
const hit = (t, o) => looksLikeBugReport(t, o).hit === true;

// ---- what is a report: every kind of symptom, each with a product word and a cue
const REPORTS = {
  'an error when bridging': 'I am trying to bridge my TAC from Bitcoin to Ethereum but I am getting the error shown below',
  'a failed swap and a stuck tx': 'my swap failed and the tx is stuck, my balance is missing',
  'nothing happens': 'when I connect my wallet nothing happens',
  'cannot withdraw': "I can't withdraw from the vault, it says error",
  'cannot even swap': "I can't even swap my TAC, the button does nothing",
  'cannot seem to connect': "I can't seem to connect my wallet, the page looks broken",
  'cannot remove': 'tried to repay my debt but cant remove my collateral, it shows 0',
  'cannot cross-chain': 'I tried the shield feature but now I cannot cross-chain to Ethereum normally',
  'cannot tick the notes': 'i cant tick the notes after i withdrew from the private pool',
  'cannot find my coins': "now I can't find my coins in the wallet after the shield",
  'cannot be bridged (passive)': 'I shielded 1k tac by mistake and it cannot be bridged again to ethereum',
  'did not go through': "my fast bridge didn't go through and the app only says expired",
  'doesn’t show (curly apostrophe)': 'I redeemed my cBTC but the redemption doesn’t show in my activity',
  'would not recognize': "from the wallet link the page would not recognize my NFT in the shop",
  'not working': 'how to repay? I am trying to repay my TACE but it is not working',
  'not showing (balance)': 'my balance is not showing after the deposit, it has been an hour',
  'shows zero': 'the app shows 0 for my TAC balance even though I have some',
  'display as zero': 'when I connect my wallet the assets display as 0 on the page',
  'a missing balance': 'my TAC balance is missing after the bridge',
  'missing my balance (the other way round)': 'I am missing my balance after the bridge, please help',
  'a vanished transfer': 'the transfer I made yesterday vanished from my wallet',
  'something is wrong': 'something was wrong when I tried to bridge, the page said the history has a transaction it does not follow',
  'an issue (noticed)': 'I noticed an issue when I open the shop page on my phone',
  'having a problem': 'I am having a problem with the prover, my proof never finishes',
  'a bug': 'i signed again and now i am rank 5, little bug maybe in the page',
  'stuck (is stuck)': 'my funds are stuck in the bridge since this morning',
  'stuck at': 'my TAC is stuck at the relay, nothing moved for two days',
  'frozen app': 'the app froze when I pressed shield on my laptop',
  'blank screen': 'I get a blank screen after I click the swap button',
  'getting this error (no first person)': 'anyone else getting this error when swapping on the bridge?',
  'a transaction hash is a cue': `the swap failed, see 0x${'ab'.repeat(32)}`,
  'a quoted error is a cue': 'the bridge says "transaction failed: reverted" every time',
};
for (const [name, text] of Object.entries(REPORTS)) { const r = looksLikeBugReport(text); ok(`a report: ${name}`, r.hit === true && Array.isArray(r.matched) && r.matched.length === 3, [text, r]); }

// ---- what is not: each is missing a part, or reads the same words another way
const NOT = {
  'a question about the airdrop': 'I started farming yesterday so does this mean I lost out on the airdrop points',
  'a how-to question': 'how do I bridge ETH to TAC? new here',
  "can't believe": "I can't believe the TAC price today lol",
  "can't see why": "I can't see why anyone would sell TAC now",
  "can't understand": "I can't understand how to bridge my ETH, is there a guide",
  'a bug bounty': 'I read about the bug bounty on the vault, is it open to anyone',
  'a price remark (zero)': 'I think TAC will go to zero if nobody buys it',
  'a price crash': 'TAC crashed 20% today, I am out of the pool',
  'stuck holding': "I'm stuck holding TAC at a loss, haha",
  'failed to understand': 'I failed to understand the bridge fees at first',
  'chatter': 'gm everyone, what a day for the community',
  'no cue (a status question)': 'Is the bridge down for everyone? it is not working',
  'no symptom': 'I swapped my TAC through the bridge yesterday and it was fine',
  'no product word': 'my laptop is broken and I cannot do anything today',
  'a design question (the message that was flagged, reworded)': "is there a reason that we dont show addresses next to .wei names in the app? not sure if it is on purpose, to keep them private",
  'a question about why we do not show': "why dont we show the full address on the page? i guess it is by design but i wonder",
  'a suggestion': "should we show balances in the app by default? i think it would help me and others",
  'we do not show (a rule, not a break)': "we dont show addresses in the app, i know, so i copy mine from my wallet",
  'a how-it-works question with soft words (the second flagged message, reworded)': "I sent two payments the same way. The first showed up as a claim, the second seems to have gone straight into my balance with no claim. Why the difference? I see no record of it arriving in the app, is there a list of incoming payments?",
  'a soft symptom inside a question': "my activity page doesn't show the swap I made, is that normal?",
  'a transfer that went straight to the balance is not a vanished one': "the transfer seems to have gone straight into my balance with no claim, which is fine by me",
  'with the exception of': 'with the exception of the vault, I think my plan is fine for the pool',
  'balance gone up': 'the TAC in my wallet has gone up and my balance is great',
};
for (const [name, text] of Object.entries(NOT)) ok(`not a report: ${name}`, !hit(text), [text, looksLikeBugReport(text)]);

// ---- the limits of what is read
const BODY = 'my swap is not working on the TAC page';
ok('the same words from the other end of the length range: a report under the minimum is not read', hit(BODY) && !hit('my swap is broken') && 'my swap is broken'.length < MIN_CHARS);
ok('but with a screenshot a few words are enough', hit('my swap is broken', { images: 1 }) && looksLikeBugReport('my swap is broken', { images: 1 }).matched[2] === 'my' && MIN_CHARS_WITH_PICTURE < MIN_CHARS);
ok('a screenshot is itself the cue: "swap error" with a picture and no first person is a hit, without the picture it is not (too short anyway)', hit('the swap shows an error', { images: 2 }) && looksLikeBugReport('the swap shows an error', { images: 2 }).matched[2] === 'a screenshot' && !hit('the swap shows an error'));
ok('but a picture alone says nothing: no symptom and no product word is no hit', !hit('look at this picture, so nice', { images: 3 }) && !hit('hi all', { images: 1 }) && !hit('', { images: 1 }));
ok('the number of pictures is read as a number: none, undefined, a string zero, a negative and NaN are no pictures', [undefined, 0, '0', -1, NaN].every((n) => !hit('the swap shows an error', { images: n })) && hit('the swap shows an error', { images: '2' }));
const LONG = `${BODY}, ${'and then I tried again and again '.repeat(40)}`;
ok('a long message is a discussion or an essay, not a report: over the maximum it is not read, even with every part in it', LONG.length > MAX_CHARS && !hit(LONG) && hit(`${BODY}, ${'again '.repeat(20)}`) && MAX_CHARS >= 600);
ok('a link is never read as words: a message that is only a link, or whose symptom is in the link, is not a hit', !hit('https://example.org/my-swap-is-not-working-error-wallet') && !hit('look at this https://example.org/swap/error/broken/my-wallet-bug please'));
ok('a mention is not words either, and what is left is read: the tag is the watcher\'s business, not the detector\'s', hit('<@1507785038266110002> my swap is not working on the TAC page') && !hit('<@1507785038266110002> <#1507785038266110003> <@&1507785038266110004>'));
ok('a mention is not counted in the length: "<mention> my swap is broken" is as short as "my swap is broken"', !hit('<@1507785038266110002> my swap is broken') && !hit('<@1507785038266110002> <@1507785038266110003> my swap is broken'));
ok('a quoted error is a cue only when the quote is short: a long quoted passage that happens to hold the word is not', hit('the bridge says "transaction failed: reverted" every time') && !hit(`the bridge docs say "${'lorem '.repeat(30)}error${' ipsum'.repeat(30)}" and that is that`));
const longMatch = looksLikeBugReport('the balance of my wallet on the page is missing');
ok('a long matched phrase is cut to 40 characters', longMatch.hit && longMatch.matched[0].length === 40, longMatch);
ok('anything that is not text is no hit, and nothing throws', [undefined, null, 0, 7, {}, [], true].every((x) => looksLikeBugReport(x).hit === false) && looksLikeBugReport().hit === false);

// ---- what comes back
const full = looksLikeBugReport("I can't withdraw from the vault, it says error"), more = looksLikeBugReport('my swap is not working on the TAC page and I keep getting this error in the app after the bridge');
ok('the words that made it a hit come back, three of them: the symptom, the first product word in the text, the cue', full.hit && full.matched.length === 3 && /can't withdraw/i.test(full.matched[0]) && /^withdraw$/i.test(full.matched[1]) && /^i$/i.test(full.matched[2]), full);
ok('each is short (at most 40 characters) and a plain string, even from a long run of words', more.matched.every((w) => typeof w === 'string' && w.length > 0 && w.length <= 40) && looksLikeBugReport(`I can't ${'even '.repeat(1)}swap my TAC ${'x'.repeat(30)} error`).matched.every((w) => w.length <= 40));
ok('a miss carries nothing else: { hit: false }', JSON.stringify(looksLikeBugReport('gm everyone, what a day')) === '{"hit":false}');
ok('the answer is the same every time for the same message (no model, no randomness, no state)', JSON.stringify(looksLikeBugReport(BODY)) === JSON.stringify(looksLikeBugReport(BODY)) && [1, 2, 3].every(() => hit(BODY)) && ![1, 2, 3].some(() => hit('gm everyone, what a day')));
ok('a person as the subject of "don\'t show" is a rule, the product as the subject is a break: "the app doesn\'t show my balance" and "it doesn\'t show" are reports', hit("the app doesn't show my balance after the bridge") && hit("my activity page doesn't show the swap I made") && !hit("you don't show a balance until the bridge is done, i think"));
ok('a question that asks whether a break is intentional is a discussion even with the symptom in it', !hit("my balance shows 0 on the page, is that intentional?") && hit("my balance shows 0 on the page after the bridge, please help"));
ok('a question with an obvious break in it is still a report: an error, "not working", "can\'t swap", stuck', hit("I can't withdraw from the vault, it says error. What should I do?") && hit('my swap failed with an error, how do I fix it?') && hit('is the bridge broken? my tx is stuck since this morning') && hit('how to repay? I am trying to repay my TACE but it is not working'));
ok('the same soft symptom without a question is a report, with one it is not', hit("the app doesn't show my balance after the bridge") && !hit("the app doesn't show my balance after the bridge, is that normal?") && hit('my balance is gone after the bridge') && !hit('where did my balance go? my tac seems to be gone'));
ok('letter case does not matter, whichever pattern reads it', hit(BODY.toUpperCase()) && hit(BODY.toLowerCase()) && hit('MY SWAP SAYS ERROR EVERY TIME I TRY IT') && hit("I CAN'T WITHDRAW FROM THE VAULT") && !hit(NOT['a how-to question'].toUpperCase()));
ok('a line break or a run of spaces is a space', hit('my swap\nis   not\tworking on the TAC page') && hit('I  can\'t \n withdraw   from the vault, it says error'));

console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
