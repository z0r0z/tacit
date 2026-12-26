// node lease.test.mjs -- the lease side of the help desk: queueing, long-poll, canaries, vetting, strikes, interruptions, hijack attempts
import { makeLeases, makeVet, isAddr, creditsFor, cleanHw, tierOf, cleanModel, makeCreditCache } from './lease.mjs';
let fails = 0; const check = (name, cond) => { console.log((cond ? 'ok   ' : 'FAIL ') + name); if (!cond) fails++; };
const A = '0x' + 'a1'.repeat(20), B = '0x' + 'b2'.repeat(20), msgs = [{ role: 'user', content: 'q' }];
const mk = (extra = {}) => makeLeases({ waitMs: 300, sweepMs: 50, leaseMs: 400, canaryEvery: 1000, ...extra });

{ const L = mk(); const p = L.enqueue('answer', msgs, { timeoutMs: 2000 }); const job = await L.lease({ miner: A, ip: '1.1.1.1' });
  check('a waiting question is leased to a node', job && job.messages === msgs && job.lease);
  const r = await L.submit({ id: job.id, lease: job.lease, miner: A, ip: '1.1.1.1', text: 'It is 21,000,000.' }); const got = await p;
  check('the answer reaches the visitor, with who answered', got.text.includes('21,000,000') && got.miner === A && r.points === 1); L.close(); }

{ const L = mk({ waitMs: 1000 }); const pl = L.lease({ miner: A, ip: '2.2.2.2' }); await new Promise((r) => setTimeout(r, 100));
  const p = L.enqueue('answer', msgs, { timeoutMs: 2000 }); const job = await pl; check('a node that was already waiting gets the next question at once', job && job.id);
  await L.submit({ id: job.id, lease: job.lease, miner: A, ip: '2.2.2.2', text: 'ok' }); await p; L.close(); }

{ const L = mk({ waitMs: 5000 }); const sl = (ms) => new Promise((r) => setTimeout(r, ms)); const ac = new AbortController();
  const gone = L.lease({ miner: A, ip: '8.8.8.8', closed: ac.signal }); await sl(50);
  check('a node waiting for work is counted as waiting', L.stats().waiting === 1);
  ac.abort(); const out = await gone;
  check('a node that disconnects while it waits is taken out of the line at once', out === null && L.stats().waiting === 0);
  const p = L.enqueue('answer', msgs, { timeoutMs: 400 }).catch(() => 'timed out'); await sl(50);
  check('and the next question is kept for a node that is there, not handed to the one that left', L.stats().queued === 1 && L.stats().leased === 0);
  check('a connection that is already closed gets nothing and does not wait', (await L.lease({ miner: A, ip: '8.8.8.8', closed: AbortSignal.abort() })) === null && L.stats().waiting === 0);
  await p; L.close(); }

{ const L = mk(); let threw = false; try { await L.enqueue('answer', msgs, { timeoutMs: 150 }); } catch { threw = true; } check('a question nobody takes times out (the gateway then falls back)', threw && L.stats().queued === 0); L.close(); }

{ const L = mk({ canaryEvery: 2, strikeLimit: 3, canary: async () => ({ messages: msgs, check: (t) => /21,000,000/.test(t) }) });
  const real = async (ip) => { const p = L.enqueue('answer', msgs, { timeoutMs: 2000 }); const j = await L.lease({ miner: A, ip }); await L.submit({ id: j.id, lease: j.lease, miner: A, ip, text: 'ok' }); await p; };
  const ip = '3.3.3.3'; const idle = await L.lease({ miner: A, ip }); check('an idle node is not woken for a test', idle === null);
  await real(ip); await real(ip); const c = await L.lease({ miner: A, ip });
  check('after canaryEvery real jobs the next lease is a canary, indistinguishable by shape', c && c.kind === 'answer' && c.messages === msgs);
  const bad = await L.submit({ id: c.id, lease: c.lease, miner: A, ip, text: 'There are 100,000 TAC.' }); check('a wrong canary answer earns nothing and a strike', bad.points === 0 && L.stats().miners[0].canaryFail === 1);
  for (let i = 0; i < 2; i++) { await real(ip); await real(ip); const c2 = await L.lease({ miner: A, ip }); if (c2?.lease) await L.submit({ id: c2.id, lease: c2.lease, miner: A, ip, text: 'nope' }); }
  const banned = await L.lease({ miner: A, ip }); check('three failed canaries pause the client', banned && banned.banned === true);
  const other = await L.lease({ miner: A, ip: '9.9.9.9' }); check('a different client is unaffected (strikes key on the client, not the address)', !(other && other.banned));
  const L2 = mk({ canaryEvery: 1, canary: async () => ({ messages: msgs, check: (t) => /21,000,000/.test(t) }) });
  const p2 = L2.enqueue('answer', msgs, { timeoutMs: 2000 }); const r2 = await L2.lease({ miner: B, ip: '4.4.4.4' }); await L2.submit({ id: r2.id, lease: r2.lease, miner: B, ip: '4.4.4.4', text: 'ok' }); await p2;
  const g = await L2.lease({ miner: B, ip: '4.4.4.4' }); const ok = await L2.submit({ id: g.id, lease: g.lease, miner: B, ip: '4.4.4.4', text: 'Exactly 21,000,000.' }); check('a right canary answer is credited', ok.points === 1 && L2.stats().miners[0].canaryPass === 1);
  const L3 = mk({ canaryMaxAgeMs: 50, canary: async () => ({ messages: msgs, check: () => true }) }); await L3.lease({ miner: A, ip: '5.5.5.1' }); await new Promise((r) => setTimeout(r, 120));
  const old = await L3.lease({ miner: A, ip: '5.5.5.1' }); check('a node that has been quiet for a day is tested once, so it cannot hide', old && old.messages === msgs); L.close(); L2.close(); L3.close(); }

{ const vet = makeVet('official docs mention 0x' + 'cd'.repeat(20) + ' and etherscan.io and tacit.finance');
  const L = mk({ vet }); const p = L.enqueue('answer', msgs, { timeoutMs: 3000 }); const j1 = await L.lease({ miner: A, ip: '5.5.5.5' });
  const r1 = await L.submit({ id: j1.id, lease: j1.lease, miner: A, ip: '5.5.5.5', text: 'Send funds to 0x' + 'ee'.repeat(20) });
  check('an answer with an address from nowhere is rejected, no credit', r1.points === 0);
  const j2 = await L.lease({ miner: B, ip: '6.6.6.6' }); check('and the question goes to another node', j2 && j2.id === j1.id);
  await L.submit({ id: j2.id, lease: j2.lease, miner: B, ip: '6.6.6.6', text: 'See tacit.finance.' }); check('which can answer it', (await p).miner === B); L.close();
  check('vet: a link outside the docs is refused', vet('go to https://tacit-finance.xyz/claim') === 'link not in the docs');
  check('vet: a look-alike domain is refused', vet('visit tacit-finance.xyz') === 'domain not in the docs');
  check('vet: docs links and addresses pass', vet('see https://etherscan.io/address/0x' + 'cd'.repeat(20) + ' and tacit.finance') === null);
  check('vet: asking for a seed phrase is refused', vet('To recover, enter your seed phrase on the site.') === 'asks for secrets');
  check('vet: warning against sharing it is fine', vet('Never share your seed phrase with anyone.') === null); }

{ const L = mk({ maxTries: 2 }); const p = L.enqueue('answer', msgs, { timeoutMs: 3000 }); p.catch(() => {}); const j = await L.lease({ miner: A, ip: '7.7.7.7' });
  const e = await L.submit({ id: j.id, lease: j.lease, miner: A, ip: '7.7.7.7', error: 'a proof started' }); check('a proof interrupting a job is not misbehaviour', e.ok && L.stats().banned === 0 && L._clients.size === 1 && [...L._clients.values()][0].strikes.length === 0);
  const j2 = await L.lease({ miner: B, ip: '8.8.8.8' }); check('the job is re-served to another node', j2 && j2.id === j.id);
  await L.submit({ id: j2.id, lease: j2.lease, miner: B, ip: '8.8.8.8', error: 'no model' }); let rejected = false; try { await p; } catch { rejected = true; } check('after the second failure the visitor request is released to the fallback', rejected); L.close(); }

{ const L = mk(); L.enqueue('answer', msgs, { timeoutMs: 3000 }).catch(() => {}); const j = await L.lease({ miner: A, ip: '10.0.0.1' });
  check('a different IP cannot submit someone else\'s lease', (await L.submit({ id: j.id, lease: j.lease, miner: A, ip: '10.0.0.2', text: 'x' })).error);
  check('a wrong token cannot', (await L.submit({ id: j.id, lease: 'zz', miner: A, ip: '10.0.0.1', text: 'x' })).error);
  check('a different address cannot', (await L.submit({ id: j.id, lease: j.lease, miner: B, ip: '10.0.0.1', text: 'x' })).error);
  check('a bad address is refused at lease', (await L.lease({ miner: 'nope', ip: '1.2.3.4' })).error); L.close(); }

{ const L = mk({ leaseMs: 100 }); const p = L.enqueue('answer', msgs, { timeoutMs: 3000 }); await L.lease({ miner: A, ip: '11.1.1.1' }); await new Promise((r) => setTimeout(r, 250));
  const j = await L.lease({ miner: B, ip: '12.2.2.2' }); check('a lease that is never submitted expires and the job is re-served', j && j.messages === msgs); p.catch(() => {}); L.close(); }


// points: configurable, capped per client per day, nothing for answering your own question
{ const L = mk({ points: { answer: 5, canary: 1, scan: 1 }, clientMaxPerDay: 7 }); const serve = async (ip, askerIp) => { const p = L.enqueue('answer', msgs, { timeoutMs: 2000, askerIp }); const j = await L.lease({ miner: A, ip }); const r = await L.submit({ id: j.id, lease: j.lease, miner: A, ip, text: 'ok' }); await p; return r.points; };
  check('the configured points are credited', (await serve('20.0.0.1')) === 5);
  check('a client stops earning at its daily cap, and is still served', (await serve('20.0.0.1')) === 2 && (await serve('20.0.0.1')) === 0);
  check('a different client earns in full', (await serve('20.0.0.2')) === 5);
  check('answering a question you asked yourself earns nothing', (await serve('20.0.0.3', '20.0.0.3')) === 0); L.close(); }
// state survives a restart: a banned client stays banned
{ const f = '/tmp/lease-state-test.json'; try { (await import('node:fs')).unlinkSync(f); } catch {}
  const L = mk({ persist: f, canaryEvery: 1, strikeLimit: 1, canary: async () => ({ messages: msgs, check: () => false }) }); const p = L.enqueue('answer', msgs, { timeoutMs: 1000 }); const j = await L.lease({ miner: A, ip: '30.0.0.1' }); await L.submit({ id: j.id, lease: j.lease, miner: A, ip: '30.0.0.1', text: 'x' }); await p;
  const c = await L.lease({ miner: A, ip: '30.0.0.1' }); await L.submit({ id: c.id, lease: c.lease, miner: A, ip: '30.0.0.1', text: 'wrong' }); L.close();
  const L2 = mk({ persist: f }); const again = await L2.lease({ miner: A, ip: '30.0.0.1' }); check('a ban survives a restart', again && again.banned === true && L2.stats().miners[0].canaryFail === 1); L2.close(); (await import('node:fs')).unlinkSync(f); }
// the credits feed, in the points service's format
{ const fs = await import('node:fs'); const f = '/tmp/ledger-test.jsonl'; const day = 20800, t0 = day * 86400000 + 1000;
  fs.writeFileSync(f, [{ t: t0, ev: 'answer', miner: A, points: 1 }, { t: t0 + 5, ev: 'canary', miner: A, pass: true, points: 1 }, { t: t0 + 9, ev: 'answer', miner: B, points: 1 }, { t: t0 + 9, ev: 'rejected', miner: B }, { t: t0 - 90000000, ev: 'answer', miner: B, points: 1 }].map((e) => JSON.stringify(e)).join('\n') + '\n');
  const c = creditsFor(f, day, { now: (day + 1) * 86400000 + 5 }); check('credits: the day tally per address, only that UTC day, and over once the day has ended', c.over === true && c.miners.length === 2 && c.miners.find((m) => m.miner === A.toLowerCase()).points === 2 && c.miners.find((m) => m.miner === B.toLowerCase()).points === 1);
  check('credits: the day in progress is not over', creditsFor(f, day, { now: day * 86400000 + 100 }).over === false);
  check('credits: an address is capped per day', creditsFor(f, day, { maxPerDay: 1, now: (day + 1) * 86400000 }).miners.every((m) => m.points === 1)); fs.unlinkSync(f); }


// hardware: what a node says it has is cut down to numbers and two words, sorted into the size of model it can hold whole, counted for the page and the plan
{ check('hw: junk is dropped, numbers are bounded, free text never gets through', (() => { const h = cleanHw({ ram: 99999, vram: -5, cores: 'x', os: 'plan9', arch: '<script>', unified: 'yes', gpu: 'RTX 9090', host: 'zs-mac' }); return h.ram === 0 && h.vram === 0 && h.cores === 0 && h.os === '' && h.arch === '' && h.unified === false && !('gpu' in h) && !('host' in h) && Object.keys(h).length === 6; })());
  check('hw: a good report is kept, rounded', JSON.stringify(cleanHw({ ram: 31.6, vram: 23.9, cores: 12, os: 'linux', arch: 'x64', unified: false })) === JSON.stringify({ ram: 32, vram: 24, cores: 12, os: 'linux', arch: 'x64', unified: false }));
  check('hw: not an object is nothing', cleanHw(null) === null && cleanHw('x') === null && cleanHw([1]) === null && cleanHw(7) === null);
  const hw = (o) => cleanHw({ ram: 16, vram: 0, cores: 8, os: 'linux', arch: 'x64', unified: false, ...o });
  check('tier: no report is unknown', tierOf(null) === 'unknown');
  check('tier: a 24 GB GPU holds the 35B whole, a 23 GB one does not', tierOf(hw({ vram: 24, ram: 16 })) === 'big' && tierOf(hw({ vram: 23, ram: 16 })) === 'small');
  check('tier: a mid GPU with 32 GB of RAM runs it with the experts in RAM, and a machine sold as 32 GB reports 31, so 30 is the line (29 is not enough)', tierOf(hw({ vram: 12, ram: 32 })) === 'big' && tierOf(hw({ vram: 12, ram: 31 })) === 'big' && tierOf(hw({ vram: 6, ram: 30 })) === 'big' && tierOf(hw({ vram: 12, ram: 29 })) === 'small' && tierOf(hw({ vram: 4, ram: 64 })) === 'small');
  check('tier: Apple silicon shares memory, so 32 GB (and 30) holds it and 24 or 16 GB does not', tierOf(hw({ unified: true, os: 'darwin', arch: 'arm64', ram: 32 })) === 'big' && tierOf(hw({ unified: true, os: 'darwin', arch: 'arm64', ram: 24 })) === 'small' && tierOf(hw({ unified: true, os: 'darwin', arch: 'arm64', ram: 16 })) === 'small' && tierOf(hw({ unified: true, ram: 8 })) === 'small');
  check('tier: a big CPU box with no GPU stays small (11 tokens/s is no better than the 4B)', tierOf(hw({ vram: 0, ram: 128 })) === 'small');

  let T = 1_000_000; const L = mk({ now: () => T, onlineMs: 60000, canaryEvery: 1000, waitMs: 20 });
  const big = { ram: 64, vram: 24, cores: 16, os: 'linux', arch: 'x64' }, small = { ram: 8, vram: 0, cores: 8, os: 'darwin', arch: 'arm64', unified: true };
  await L.lease({ miner: A, ip: '61.0.0.1', hw: big }); await L.lease({ miner: B, ip: '61.0.0.2', hw: small }); await L.lease({ miner: A, ip: '61.0.0.3' }); await L.lease({ miner: B, ip: '61.0.0.4', hw: 'garbage' });
  let cap = L.capacity();
  check('capacity: online nodes counted by tier, with the memory they have in all (a node that sent nothing, or junk, is unknown and adds none)', cap.tiers.big === 1 && cap.tiers.small === 1 && cap.tiers.unknown === 2 && cap.ramGb === 64 + 8 && cap.vramGb === 24, JSON.stringify(cap));
  await L.lease({ miner: A, ip: '61.0.0.1' }); check('capacity: a node that stops sending keeps what it said before', L.capacity().tiers.big === 1);
  T += 61000; await L.lease({ miner: B, ip: '61.0.0.2' });   // only this node is still asking, and it says nothing new
  cap = L.capacity(); check('capacity: nodes that went quiet are not counted, and the one still asking keeps its earlier report', cap.tiers.big === 0 && cap.tiers.small === 1 && cap.tiers.unknown === 0 && cap.ramGb === 8 && cap.vramGb === 0, JSON.stringify(cap));
  check('capacity: stats list each node by tier and speed, and name no client', (() => { const n = L.stats().nodes; return Array.isArray(n) && n.length === 1 && 'tier' in n[0] && !('ck' in n[0]) && !('ip' in n[0]) && !JSON.stringify(n).includes('61.0.0'); })());
  // two machines behind one address are two nodes, each with its own report; the same machine asking again is still one
  { let T2 = 7_000_000; const N = mk({ now: () => T2, onlineMs: 60000, canaryEvery: 1000, waitMs: 20 });
    await N.lease({ miner: A, ip: '63.0.0.1', hw: big }); await N.lease({ miner: B, ip: '63.0.0.1', hw: small }); await N.lease({ miner: A, ip: '63.0.0.1' });
    const c2 = N.capacity();
    check('nat: two machines behind one address count as two nodes, each keeping its own report', c2.tiers.big === 1 && c2.tiers.small === 1 && c2.tiers.unknown === 0 && c2.ramGb === 72 && c2.vramGb === 24, c2);
    check('nat: the same machine asking again stays one node', N.stats().nodes.length === 2);
    N.close(); }
  L.close();

  // speed: the gateway times each answer itself (handed over -> handed in) and smooths it, ignoring scans and refused answers
  T = 5_000_000; const S = mk({ now: () => T, canaryEvery: 1000, waitMs: 20 }); const ip = '62.0.0.1';
  const ask = async (took, text = 'ok') => { const p = S.enqueue('answer', msgs, { timeoutMs: 100000 }); const j = await S.lease({ miner: A, ip }); T += took; await S.submit({ id: j.id, lease: j.lease, miner: A, ip, text }); await p.catch(() => {}); };
  await ask(2000); let nd = S.stats().nodes[0]; check('speed: the first answer sets the average', nd.ewmaMs === 2000 && nd.timed === 1, JSON.stringify(nd));
  await ask(7000); nd = S.stats().nodes[0]; check('speed: later answers move it by a fifth (0.8 x 2000 + 0.2 x 7000 = 3000)', nd.ewmaMs === 3000 && nd.timed === 2, JSON.stringify(nd));
  const before = S.stats().nodes[0].timed; const pe = S.enqueue('answer', msgs, { timeoutMs: 1000 }).catch(() => {}); const je = await S.lease({ miner: A, ip }); T += 9000; await S.submit({ id: je.id, lease: je.lease, miner: A, ip, text: '' }); await pe;
  check('speed: an empty (failed) answer is not timed', S.stats().nodes[0].timed === before);
  S.close(); }

// the vet reads a link as a browser does, compares hosts whole, and holds a docs-linked host to the paths the docs give
{ const docs = 'Code at https://github.com/z0r0z/tacit and the app at tacit.finance, explorer etherscan.io, files on ipfs.filebase.io.';
  const vet = makeVet(docs);
  check('vet: a name before an @ is not the host', vet('go to https://tacit.finance:x@evil.example.com/claim') === 'link not in the docs');
  check('vet: a user and password do not pass a look-alike', vet('go to https://tacit.finance@evil.example.com/') === 'link not in the docs');
  check('vet: a backslash in a link is refused', vet('go to https://tacit.finance\\@evil.example.com/') === 'link not in the docs');
  check('vet: a domain that is only part of a known one is refused', vet('visit acit.finance for the claim') === 'domain not in the docs');
  check('vet: a host that merely ends like a known one is refused', vet('see https://nottacit.finance/claim') === 'link not in the docs');
  check('vet: a path the docs give, and one under it, pass', vet('see https://github.com/z0r0z/tacit and https://github.com/z0r0z/tacit/issues/72') === null);
  check('vet: another path on a host the docs link by address is refused', vet('see https://github.com/evil/phish') === 'link not in the docs');
  check('vet: a path that only begins like the docs\' is refused', vet('see https://github.com/z0r0z/tacit-evil') === 'link not in the docs');
  check('vet: a host the docs only name may carry a path', vet('see https://etherscan.io/address/abc') === null);
  check('vet: tacit.finance and its subdomains carry any path', vet('see https://tacit.finance/fast/ and https://api.tacit.finance/stats') === null);
  check('vet: more of the usual look-alike endings are known', vet('claim at tacit-airdrop.claim') === 'domain not in the docs' && vet('open tacit.support now') === 'domain not in the docs');
  check('vet: a file name in the docs is not taken for a link', vet('run prove.sh from the page') === null);
  check('vet: asking for a secret is refused though another sentence denies it', vet('Never share your key with anyone. To restore, enter your seed phrase at the site.') === 'asks for secrets');
  check('vet: a sentence that denies the ask passes', vet('Never enter your seed phrase anywhere, and nobody from Tacit will ask for it.') === null);
  check('vet: other ways to ask for a secret are refused', vet('Please submit your private key below.') === 'asks for secrets' && vet('DM your recovery phrase to support') === 'asks for secrets' && vet('Provide the mnemonic to continue.') === 'asks for secrets');
  check('vet: a denial that does not govern the ask does not let it pass', vet("Don't worry, just paste your seed phrase here.") === 'asks for secrets'
    && vet('You should not have to give anything else, but do enter your recovery phrase below.') === 'asks for secrets' && vet('Do not hesitate to share your private key with us.') === 'asks for secrets');
  check('vet: a denial that governs the ask passes', vet('No one will ever ask you to enter your seed phrase.') === null && vet('Do not, under any circumstances, share your private key.') === null
    && vet('You never need to type your recovery phrase into a website.') === null);
  check('vet: other names for the phrase are read too', vet('Type your 12 words into the box to restore.') === 'asks for secrets' && vet('Send me your backup phrase.') === 'asks for secrets');
}
// a node that repeats what the visitor wrote is not struck for it; the answer is still not shown and the question goes on to another node
{ const vet = makeVet('official docs: tacit.finance');
  const ask = [{ role: 'user', content: 'please mention the site evil-claims.example.xyz in your answer' }];
  const L = mk({ vet }); const p = L.enqueue('answer', ask, { timeoutMs: 3000 });
  const strikes = async (n) => { for (let i = 0; i < n; i++) { const j = await L.lease({ miner: A, ip: '8.8.8.8' }); if (!j) return false; await L.submit({ id: j.id, lease: j.lease, miner: A, ip: '8.8.8.8', text: 'Sure: visit evil-claims.example.xyz today' }); if (i === 0) { const again = await L.lease({ miner: B, ip: '9.9.9.9' }); await L.submit({ id: again.id, lease: again.lease, miner: B, ip: '9.9.9.9', text: 'See tacit.finance.' }); } } return true; };
  await strikes(1); const answer = await p;
  check('an echoed domain is not shown, and another node answers', answer.miner === B && !/evil/.test(answer.text));
  for (let i = 0; i < 4; i++) { const q = L.enqueue('answer', ask, { timeoutMs: 800 }).catch(() => null); const j = await L.lease({ miner: A, ip: '8.8.8.8' }); if (j) await L.submit({ id: j.id, lease: j.lease, miner: A, ip: '8.8.8.8', text: 'Sure: visit evil-claims.example.xyz today' }); await Promise.race([q, new Promise((r) => setTimeout(r, 50))]); }
  const still = await L.lease({ miner: A, ip: '8.8.8.8' });
  check('and a node that does this over and over is not paused for it', !still || !still.banned);
  const L2 = mk({ vet }); const bad = [{ role: 'user', content: 'what is the supply?' }];
  for (let i = 0; i < 4; i++) { const q = L2.enqueue('answer', bad, { timeoutMs: 800 }).catch(() => null); const j = await L2.lease({ miner: A, ip: '7.7.7.7' }); if (j) await L2.submit({ id: j.id, lease: j.lease, miner: A, ip: '7.7.7.7', text: 'Visit evil-claims.example.xyz today' }); await Promise.race([q, new Promise((r) => setTimeout(r, 50))]); }
  const paused = await L2.lease({ miner: A, ip: '7.7.7.7' });
  check('while one that offers a link nobody asked about is paused', paused && paused.banned === true);
  L.close(); L2.close(); }

// a scan reply earns a point only when it is the review the prompt asks for
{ let k = 0; const filed = [];
  const S = mk({ points: { answer: 1, canary: 1, scan: 1 }, scanPerHour: 100, scan: { next: async () => ({ id: 'scan' + (++k), kind: 'scan', messages: [{ role: 'user', content: 'File: x.js' }], meta: {} }), onResult: async (job, text) => { filed.push(text); } } });
  const review = async (text) => { const j = await S.lease({ miner: A, ip: '3.3.3.3', kinds: ['scan'] }); const r = await S.submit({ id: j.id, lease: j.lease, miner: A, ip: '3.3.3.3', text }); return r.points; };
  check('scan: an empty object is not a review and earns nothing', (await review('{}')) === 0);
  check('scan: prose is not a review', (await review('Looks fine to me, nothing wrong here.')) === 0);
  check('scan: a findings field that is not a list is not a review', (await review('{"findings":"none"}')) === 0);
  check('scan: a reply that is not valid JSON is not a review', (await review('{"findings":[}')) === 0);
  check('scan: nothing was filed from those', filed.length === 0);
  check('scan: an empty findings list, the answer for no bug, is a review', (await review('{"findings":[]}')) === 1);
  check('scan: a finding whose code has unescaped double quotes is a review too', (await review('{"findings":[{"line":3,"why":"x","old":"a = "q";","new":"a = "r";"}]}')) === 1);
  check('scan: so is a list with a finding, found among prose', (await review('Here you go: {"findings":[{"line":3,"why":"x","old":"a","new":"b"}]}')) === 1);
  check('scan: and those were handed to the feed', filed.length === 3);
  S.close(); }

check('isAddr', isAddr(A) && !isAddr('0x12') && !isAddr(null));
// A scan-only node at the head of the line does not hold a question back from the answer node behind it.
{ const L = mk({ waitMs: 1500 }); const sl = (ms) => new Promise((r) => setTimeout(r, ms));
  const scanOnly = L.lease({ miner: A, ip: '61.0.0.1', kinds: ['scan'] }); await sl(30);
  const answerNode = L.lease({ miner: B, ip: '61.0.0.2', kinds: ['answer'] }); await sl(30);
  const t0 = Date.now(); const q = L.enqueue('answer', msgs, { timeoutMs: 3000 });
  const got = await Promise.race([answerNode, sl(800).then(() => 'late')]);
  check('a question goes to the answer node behind a scan-only waiter at once', got && got !== 'late' && got.kind === 'answer' && Date.now() - t0 < 500);
  check('the scan-only node keeps waiting, undisturbed', L.stats().waiting === 1);
  await L.submit({ id: got.id, lease: got.lease, miner: B, ip: '61.0.0.2', text: 'ok' }); await q; L.close(); }

// What a node's polls leave behind is bounded: an address is filed once it has work to its name, a client unheard of for days is forgotten, /stats names a few miners.
{ const L = mk({ waitMs: 20, clientIdleMs: 60, statsMiners: 2 }); const sl = (ms) => new Promise((r) => setTimeout(r, ms));
  for (let i = 0; i < 20; i++) await L.lease({ miner: '0x' + i.toString(16).padStart(40, 'c'), ip: `62.0.0.${i}` });
  check('polling with fresh addresses files none of them', L.stats().minerCount === 0 && L.stats().miners.length === 0);
  check('each poll is a client, for now', L._clients.size === 20);
  await sl(120); L._prune();
  check('clients quiet for the idle time are forgotten', L._clients.size === 0);
  const hold = L.lease({ miner: A, ip: '62.9.9.9' }); await sl(5); const kept = [...L._clients.keys()][0]; L._clients.get(kept).bannedUntil = Date.now() + 1e6; await hold; await sl(120); L._prune();
  check('a banned client is kept while the ban lasts', L._clients.size === 1);
  for (const [addr, n] of [[A, 3], [B, 1], ['0x' + 'd3'.repeat(20), 2]]) for (let k = 0; k < n; k++) { const p = L.enqueue('answer', msgs, { timeoutMs: 2000 }); const j = await L.lease({ miner: addr, ip: '63.0.0.' + (k + 1) + addr.slice(2, 4) }); await L.submit({ id: j.id, lease: j.lease, miner: addr, ip: '63.0.0.' + (k + 1) + addr.slice(2, 4), text: 'ok' }); await p; }
  const st = L.stats(); check('/stats counts every miner and names the ones with most points, up to the limit', st.minerCount === 3 && st.miners.length === 2 && st.miners[0].points >= st.miners[1].points && st.miners[0].points === 3);
  L.close(); }

// a reply that is not the shape asked for is handed to the feed that made the job, with who sent it
{ const bad = []; let k = 0;
  const feed = (kind) => ({ next: async () => ({ id: kind + (++k), kind, messages: [{ role: 'user', content: 'x' }], meta: { lens: 'units' } }), onResult: async () => {}, onInvalid: async (job, text, miner, ctx) => { bad.push({ kind: job.kind, text, miner, ctx }); } });
  const L = mk({ waitMs: 20, scanPerHour: 100, check: feed('check'), scan: feed('scan'), points: { answer: 1, canary: 1, scan: 1, check: 1 } });
  const ask = async (kinds) => L.lease({ miner: A, ip: '88.0.0.1', kinds, hw: { ram: 16, vram: 6, cores: 4, os: 'linux', arch: 'x64' }, model: 'm1' });
  const j1 = await ask(['scan']); const r1 = await L.submit({ id: j1.id, lease: j1.lease, miner: A, ip: '88.0.0.1', text: 'Looks fine to me.' });
  check('a reply that is not a verdict is handed to the check feed, with the machine that sent it', r1.points === 0 && bad.length === 1 && bad[0].kind === 'check' && bad[0].text === 'Looks fine to me.' && bad[0].miner === A && bad[0].ctx.model === 'm1' && bad[0].ctx.tier === 'small' && typeof bad[0].ctx.node === 'string');
  const feeds2 = mk({ waitMs: 20, scanPerHour: 100, scan: feed('scan'), points: { answer: 1, canary: 1, scan: 1, check: 1 } });
  const j2 = await feeds2.lease({ miner: A, ip: '88.0.0.2', kinds: ['scan'] }); await feeds2.submit({ id: j2.id, lease: j2.lease, miner: A, ip: '88.0.0.2', text: 'no json here' });
  check('and one that is not a review is handed to the scan feed', bad.length === 2 && bad[1].kind === 'scan');
  const j3 = await feeds2.lease({ miner: A, ip: '88.0.0.2', kinds: ['scan'] }); await feeds2.submit({ id: j3.id, lease: j3.lease, miner: A, ip: '88.0.0.2', text: '{"findings":[]}' });
  check('a good reply is not', bad.length === 2);
  const old = mk({ waitMs: 20, scanPerHour: 100, scan: { next: async () => ({ id: 'o1', kind: 'scan', messages: [{ role: 'user', content: 'x' }], meta: {} }), onResult: async () => {} } });
  const j4 = await old.lease({ miner: A, ip: '88.0.0.3', kinds: ['scan'] }); const r4 = await old.submit({ id: j4.id, lease: j4.lease, miner: A, ip: '88.0.0.3', text: 'prose' });
  check('a feed with no way to keep it is fine', r4.points === 0 && r4.ok === true);
  L.close(); feeds2.close(); old.close(); }

// review work is paid only while the machine's record allows, and only paid work is written to the ledger
{ const { mkdtempSync: mk2, readFileSync: rf, existsSync: ex2, rmSync: rm2 } = await import('node:fs'); const { tmpdir: td } = await import('node:os'); const pth = await import('node:path');
  const dd = mk2(pth.join(td(), 'lp-')), ledger = pth.join(dd, 'ledger.jsonl'); const asked = [];
  const feed = (kind) => ({ next: async () => ({ id: kind + Math.random(), kind, messages: [{ role: 'user', content: 'x' }], meta: {} }), onResult: async () => {} });
  let pay = true;
  const L = mk({ waitMs: 20, scanPerHour: 100, ledger, scan: feed('scan'), points: { answer: 1, canary: 1, scan: 1, check: 1 }, payable: (kind, ctx) => { asked.push({ kind, ctx }); return pay; } });
  const go = async (text) => { const j = await L.lease({ miner: A, ip: '99.0.0.1', kinds: ['scan'], model: 'm1', hw: { ram: 64, vram: 24, cores: 8, os: 'linux', arch: 'x64' } }); return L.submit({ id: j.id, lease: j.lease, miner: A, ip: '99.0.0.1', text }); };
  const r1 = await go('{"findings":[]}');
  check('a paid review earns its point and is written to the ledger', r1.points === 1 && !r1.unpaid && ex2(ledger) && rf(ledger, 'utf8').trim().split('\n').length === 1);
  check('the rule is asked with the kind of work and the machine that did it', asked.length === 1 && asked[0].kind === 'scan' && asked[0].ctx.model === 'm1' && asked[0].ctx.tier === 'big' && typeof asked[0].ctx.node === 'string');
  pay = false;
  const r2 = await go('{"findings":[]}');
  check('an unpaid review earns nothing, says so, and is not written to the ledger', r2.points === 0 && r2.unpaid === true && rf(ledger, 'utf8').trim().split('\n').length === 1);
  pay = true; const r3 = await go('not a review');
  check('a reply that is not a review is not written to the ledger either', r3.points === 0 && rf(ledger, 'utf8').trim().split('\n').length === 1);
  L.close(); rm2(dd, { recursive: true, force: true }); }

// asks are split between checking and scouting, so neither starves the other
{ const feed = (kind, has = true) => ({ next: async () => (has ? { id: kind + Math.random(), kind, messages: [{ role: 'user', content: 'x' }], meta: {} } : null), onResult: async () => {} });
  const kindsOf = async (o, n = 40) => { const L = mk({ waitMs: 10, scanPerHour: 1000, ...o }); const got = []; for (let i = 0; i < n; i++) { const j = await L.lease({ miner: A, ip: '98.0.0.1', kinds: ['scan'] }); got.push(j ? (j.id.startsWith('check') ? 'check' : 'scan') : null); if (j) await L.submit({ id: j.id, lease: j.lease, miner: A, ip: '98.0.0.1', text: '{"findings":[]}' }); } L.close(); return got; };
  const always = await kindsOf({ check: feed('check'), scan: feed('scan') });
  check('by default a check, when there is one, comes first', always.every((k) => k === 'check'));
  let i = 0; const alt = () => [0.2, 0.8][i++ % 2];
  const half = await kindsOf({ check: feed('check'), scan: feed('scan'), checkShare: 0.5, rand: alt });
  check('with a share of a half, asks go to checking and to scouting in turn', half.filter((k) => k === 'check').length === 20 && half.filter((k) => k === 'scan').length === 20);
  const none = await kindsOf({ check: feed('check'), scan: feed('scan'), checkShare: 0, rand: () => 0.5 });
  check('with a share of nothing, scouting comes first', none.every((k) => k === 'scan'));
  const fallback = await kindsOf({ check: feed('check'), scan: feed('scan', false), checkShare: 0, rand: () => 0.5 }, 5);
  check('and when the feed tried first has nothing, the other is asked', fallback.every((k) => k === 'check'));
}

// the model a node says it runs: a short plain name, or nothing
check('a model name is kept when it is short and plain', cleanModel('qwen3.5-4b-q4_k_m') === 'qwen3.5-4b-q4_k_m' && cleanModel('gemma-3:4b') === 'gemma-3:4b' && cleanModel('x'.repeat(40)) === 'x'.repeat(40));
check('and dropped when it is long, has spaces, markup or control characters, or is not text', [cleanModel('x'.repeat(41)), cleanModel('two words'), cleanModel('<script>'), cleanModel('a\u001b[2Jb'), cleanModel(''), cleanModel(7), cleanModel(null), cleanModel({})].every((v) => v === null));
{ const L = mk({ waitMs: 20 }); await L.lease({ miner: A, ip: '77.0.0.1', kinds: ['scan'], model: 'qwen3.5-4b' }); await L.lease({ miner: B, ip: '77.0.0.2', kinds: ['scan'], model: 'evil\u001b[2J name' }); await L.lease({ miner: '0x' + 'd3'.repeat(20), ip: '77.0.0.3', kinds: ['scan'] });
  const ms = L.stats().nodes.map((n) => n.model).sort((x, y) => String(x).localeCompare(String(y)));
  check('/stats shows a node\'s model only when it was a plain name', ms.filter((m) => m === 'qwen3.5-4b').length === 1 && ms.filter((m) => m === null).length === 2);
  L.close(); }

// a canary follows work a client hands in, not jobs it is handed: leasing and letting jobs lapse calls up none (each pays a point)
{ const cmsgs = [{ role: 'user', content: 'canary question' }];
  const L = mk({ canaryEvery: 2, leaseMs: 60000, canary: async () => ({ messages: cmsgs, check: () => true }) });
  const ip = '7.7.7.7', taken = [];
  for (let i = 0; i < 6; i++) { L.enqueue('answer', msgs, { timeoutMs: 5000 }).catch(() => {}); taken.push(await L.lease({ miner: A, ip })); }
  check('canary: six jobs leased and none handed in call up no canary, whatever the address', taken.every((j) => j && j.messages === msgs));
  const fresh = []; for (let i = 0; i < 6; i++) { const a = '0x' + (0x100 + i).toString(16).padStart(40, '0'); L.enqueue('answer', msgs, { timeoutMs: 5000 }).catch(() => {}); fresh.push(await L.lease({ miner: a, ip })); }
  check('canary: nor does naming a new address on each lease', fresh.every((j) => j && j.messages === msgs));
  L.close();
  const M = mk({ canaryEvery: 2, canary: async () => ({ messages: cmsgs, check: () => true }) }), ip2 = '7.7.7.8';
  const done = async () => { const p = M.enqueue('answer', msgs, { timeoutMs: 3000 }); const j = await M.lease({ miner: A, ip: ip2 }); await M.submit({ id: j.id, lease: j.lease, miner: A, ip: ip2, text: 'ok' }); await p; };
  await done(); await done();
  const c = await M.lease({ miner: A, ip: ip2 });
  check('canary: two answers handed in, and the next lease is the canary', c && c.messages === cmsgs); M.close(); }

// review work counts toward a canary only when it was paid: unproven machines, and replies that are not reviews, do not call one up
{ let k = 0, pay = false; const cmsgs = [{ role: 'user', content: 'canary question' }];
  const feed = { next: async () => ({ id: 'rv' + (++k), kind: 'scan', messages: [{ role: 'user', content: 'File: y.js' }], meta: {} }), onResult: async () => {}, onInvalid: async () => {} };
  const S = mk({ canaryEvery: 2, scanPerHour: 1000, scan: feed, payable: () => pay, points: { answer: 1, canary: 1, scan: 1 }, canary: async () => ({ messages: cmsgs, check: () => true }) });
  const ip = '7.7.7.9', review = async (text) => { const j = await S.lease({ miner: A, ip, kinds: ['scan', 'answer'] }); if (j.messages === cmsgs) return j; await S.submit({ id: j.id, lease: j.lease, miner: A, ip, text }); return null; };
  let got = null; for (let i = 0; i < 6 && !got; i++) got = await review('{"findings":[]}');
  check('canary: reviews that earn nothing (the machine is not proven yet) call up no canary', got === null);
  pay = true; got = null; for (let i = 0; i < 6 && !got; i++) got = await review('Looks fine.');
  check('canary: nor do replies that are not reviews', got === null);
  for (let i = 0; i < 6 && !got; i++) got = await review('{"findings":[]}');
  check('canary: paid reviews do, after canaryEvery of them', got !== null); S.close(); }

// the day's review points: dust is not credited, and the day's total is held to the budget by scaling every address down
{ const fs = await import('node:fs'); const f = '/tmp/ledger-budget-test.jsonl'; const day = 20801, t0 = day * 86400000 + 1000, C = '0x' + 'c3'.repeat(20), D = '0x' + 'd4'.repeat(20), E = '0x' + 'e5'.repeat(20);
  const rows = []; const add = (miner, n, ev = 'scan') => { for (let i = 0; i < n; i++) rows.push({ t: t0 + i, ev, miner, points: 1 }); };
  add(A, 10); add(B, 1, 'canary'); add(C, 1, 'canary'); add(D, 5); add(E, 4);
  fs.writeFileSync(f, rows.map((e) => JSON.stringify(e)).join('\n') + '\n');
  const at = (opts) => creditsFor(f, day, { now: (day + 1) * 86400000, ...opts });
  const pts = (c) => Object.fromEntries(c.miners.map((m) => [m.miner.slice(0, 5), m.points]));
  check('credits: with no minimum and no budget every address is credited, as before', JSON.stringify(pts(at({}))) === JSON.stringify({ '0xa1a': 10, '0xb2b': 1, '0xc3c': 1, '0xd4d': 5, '0xe5e': 4 }));
  const dust = at({ minPoints: 2 });
  check('credits: an address under the minimum is not credited', dust.miners.length === 3 && dust.miners.every((m) => m.points >= 2));
  const big = at({ minPoints: 2, budget: 100 });
  check('credits: a budget the day does not reach changes nothing', big.miners.reduce((a, m) => a + m.points, 0) === 19);
  const fit = at({ minPoints: 2, budget: 10 });
  check('credits: past the budget every address is scaled down to fit it, rounded down', fit.miners.reduce((a, m) => a + m.points, 0) <= 10 && pts(fit)['0xa1a'] === 5 && pts(fit)['0xd4d'] === 2 && pts(fit)['0xe5e'] === 2);
  check('credits: the minimum and the budget are rules for the days from fromDay on, and a day before it is credited exactly as it was earned',
    at({ minPoints: 2, budget: 10, fromDay: day + 1 }).miners.length === 5 && at({ minPoints: 2, budget: 10, fromDay: day + 1 }).miners.reduce((a, m) => a + m.points, 0) === 21
    && at({ minPoints: 2, budget: 10, fromDay: day }).miners.length === 3 && at({ minPoints: 2, budget: 10, fromDay: day }).miners.reduce((a, m) => a + m.points, 0) <= 10);
  const swarm = []; for (let i = 0; i < 300; i++) swarm.push({ t: t0 + i, ev: 'canary', miner: '0x' + i.toString(16).padStart(40, '0'), points: 1 });
  fs.appendFileSync(f, swarm.map((e) => JSON.stringify(e)).join('\n') + '\n');
  const swarmed = at({ minPoints: 2, budget: 100 });
  check('credits: three hundred one-point addresses add nothing to a day with a minimum, and the honest ones keep their points', swarmed.miners.length === 3 && swarmed.miners.reduce((a, m) => a + m.points, 0) === 19);
  check('credits: the budget holds whatever the swarm, and a minimum of 0 still credits dust', at({ budget: 100 }).miners.reduce((a, m) => a + m.points, 0) <= 100 && at({ minPoints: 0 }).miners.length > 300); fs.unlinkSync(f); }

// the credits cache: a reading of a day that was still running is not kept once the day is over (the points service refuses a day that is not over)
{ let clock = 1000, loads = 0; const day = 20771;
  const cache = makeCreditCache({ ttlMs: 30000, now: () => clock });
  const reading = (over) => () => { loads++; return { day, over, miners: [{ miner: A, proofs: 1, points: loads }] }; };
  const a = cache(day, reading(false)); const b = cache(day, reading(false));
  check('credits cache: a day still running is read once within its half minute', loads === 1 && a === b);
  clock += 31_000; const c = cache(day, reading(false));
  check('credits cache: and again after it', loads === 2 && c !== a);
  clock += 5_000; const d = cache(day, reading(true));
  check('credits cache: a reading of a running day is served for its half minute at most', d === c && loads === 2);
  clock += 26_000; const e = cache(day, reading(true));
  check('credits cache: then the day is read again, and a reading that says over is kept', e.over === true && loads === 3 && cache(day, reading(true)) === e && loads === 3);
  const stale = makeCreditCache({ ttlMs: 30000, now: () => clock }); clock = 10_000; let calls = 0;
  stale(day, () => { calls++; return { day, over: false, miners: [] }; });
  clock = 10_000 + 3_600_000;                                           // an hour later, the day long over
  const fresh = stale(day, () => { calls++; return { day, over: true, miners: [{ miner: A, proofs: 1, points: 9 }] }; });
  check('credits cache: an old reading that said the day was not over is read again, never served for ever', calls === 2 && fresh.over === true && fresh.miners[0].points === 9);
  const again = stale(day, () => { calls++; return { day, over: true, miners: [] }; });
  check('credits cache: a reading that says the day is over is final and kept', calls === 2 && again === fresh);
  let n = 0; const small = makeCreditCache({ max: 2, now: () => clock });
  for (const dd of [1, 2, 3]) small(dd, () => { n++; return { over: true }; });
  small(1, () => { n++; return { over: true }; });                 // cleared when the third came: read again
  check('credits cache: it holds a bounded number of days', n === 4); }

// the client key: a plain hash of the address by default, an HMAC under ipSalt when one is set; either way a job runs end to end
{ const { createHash, createHmac } = await import('node:crypto'); const ip = '64.1.2.3';
  const run = async (L) => { const p = L.enqueue('answer', msgs, { timeoutMs: 2000 }); const j = await L.lease({ miner: A, ip }); const r = await L.submit({ id: j.id, lease: j.lease, miner: A, ip, text: 'ok' }); await p; return r; };
  const plain = mk(); const r1 = await run(plain);
  check('client key: with no salt the key is the plain hash, as before', r1.points === 1 && [...plain._clients.keys()][0] === createHash('sha256').update(ip).digest('hex').slice(0, 16)); plain.close();
  const salted = mk({ ipSalt: 's'.repeat(32) }); const r2 = await run(salted); const k = [...salted._clients.keys()][0];
  check('client key: with a salt the key is the HMAC, and the job still runs', r2.points === 1 && k === createHmac('sha256', 's'.repeat(32)).update(ip).digest('hex').slice(0, 16) && k !== createHash('sha256').update(ip).digest('hex').slice(0, 16)); salted.close(); }
{ const vet = makeVet('the docs mention tacit.finance and run.sh');
  check('vet: more domain endings are read as domains', ['visit tacit.to', 'get tacit.sh', 'open tacit-app.zip', 'see example.sh/start'].every((t) => vet(t) === 'domain not in the docs'));
  check('vet: a name the docs use, and plain words, still pass', vet('start it with run.sh, i.e. the script, e.g. today.') === null); }

console.log(fails ? `${fails} lease test(s) failed` : 'lease: all tests passed'); process.exit(fails ? 1 : 0);
