#!/usr/bin/env python3
"""Phase 5 mutation campaign: A1 (btc-pool-fold), A2 (btc-pool-scan), Track B (successor-migration-research).

Copies contracts/sp1/confidential into a disposable directory, applies one mutation at a time, runs the crate's tests,
and appends one JSON line per mutant. The source tree is never written. Interrupted runs resume (done mutants skipped)
only when every copied input has the same fingerprint. Earlier raw results are retained.
New result sets live under $PHASE5_MUT_DIR/runs/<input fingerprint>/; --fresh creates a separate result set.

  python3 tools/phase5/mutation.py                       # everything
  python3 tools/phase5/mutation.py --only G              # one family (I/S = A1, G = A2, B = Track B, CONTROL)
  python3 tools/phase5/mutation.py --preflight           # check every mutation site exists, run nothing
Env: PHASE5_MUT_DIR (default ~/.cache/tacit-phase5-mut), CARGO_TARGET_BASE (default $PHASE5_MUT_DIR/target).
"""
import argparse, hashlib, json, os, re, shutil, subprocess, sys, time
from pathlib import Path

HERE = Path(__file__).resolve()
REPO = HERE.parents[2]
CONF = Path("contracts/sp1/confidential")
EXTERNAL = ["dapp/btc-pool/params-k13.bin", "dapp/btc-pool/vk.bin", "dapp/btc-pool/pin.json", "tests/vectors/btc-pool-zk-vectors.json"]
CRATES = {"A1": "btc-pool-fold", "A2": "btc-pool-scan", "B": "successor-migration-research"}

# (name, file under the crate's src/, find, replace, expectation[, extra (find, replace)])
A1 = [
 ("CONTROL-0 unmodified source", None, None, None, "pass"),
 ("CONTROL-1 equivalent: commit a clone", "fold.rs", "    *state = s;\n    Ok(rep)", "    *state = s.clone();\n    Ok(rep)", "survive"),
 ("I1 shield input anchor not verified", "fold.rs", 'let (_, ch) = verify_anchor(&ctx.asset, &s.voa.root, &s.consumed_root, &w.anchor).ok_or("fold: shield input not backed (no VOA note, or already consumed)")?;', 'let ch = commitment_hash_compressed(&w.commitment).unwrap();', "kill"),
 ("I2 anchor not bound to the carrier's input outpoint", "fold.rs", 'if w.anchor.outpoint != key {', 'if false {', "kill"),
 ("I3 input commitment not bound to the anchor", "fold.rs", 'if commitment_hash_compressed(&w.commitment) != Some(ch) {', 'if false {', "kill"),
 ("I4 shield input not consumed", "fold.rs", 'imt_insert(&mut s.consumed_root, &mut s.consumed_slots, &key, &w.consume)?;', '', "kill"),
 ("I5 kernel signature not checked", "fold.rs", 'if !bip340_verify(&sh.kernel_sig, &sha256(&refs), ec[1..].try_into().unwrap()) {', 'if false {', "kill"),
 ("I6 shield proof not checked", "fold.rs", 'if !ctx.verifier.verify(&publics, &sh.proof) {', 'if false {', "kill"),
 ("I7 spend proof not checked", "fold.rs", 'if !ctx.verifier.verify(&publics, &sp.proof) {', 'if false {', "kill"),
 ("I8 spend checked against the current root, not R[h_anchor]", "fold.rs", 'let root = s.root_at(sp.h_anchor, h).ok_or("fold: no root for h_anchor")?;', 'let root = s.tree.root;', "kill"),
 ("I9 anchor window removed", "fold.rs", "h_anchor < height && h_anchor >= height.saturating_sub(ANCHOR_WINDOW)", "true", "kill"),
 ("I9a window floor removed", "fold.rs", "h_anchor < height && h_anchor >= height.saturating_sub(ANCHOR_WINDOW)", "h_anchor < height", "kill"),
 ("I9b window ceiling removed (same-block and future anchors)", "fold.rs", "h_anchor < height && h_anchor >= height.saturating_sub(ANCHOR_WINDOW)", "h_anchor >= height.saturating_sub(ANCHOR_WINDOW)", "kill"),
 ("I9c wrapping ceiling restored (u32::MAX anchor)", "fold.rs", "h_anchor < height && h_anchor >= height.saturating_sub(ANCHOR_WINDOW)", "!(h_anchor < height.saturating_sub(ANCHOR_WINDOW) || h_anchor.wrapping_add(1) > height)", "kill"),
 ("I9d spend-site window check removed (root lookup still bounded)", "fold.rs", "    if !anchor_in_window(sp.h_anchor, h) {", "    if false {", "?"),
 ("I9e root lookup not bounded by the spending block", "fold.rs", "        if h < self.start_height || !anchor_in_window(h, height) {", "        if h < self.start_height {", "kill"),
 ("I10 nullifiers not inserted", "fold.rs", 'imt_insert(&mut s.nf_root, &mut s.nf_slots, nf, w).map_err(|_| "fold: nullifier already spent, or insert witness invalid")?;', '', "kill"),
 ("I11 exit destination not checked", "fold.rs", 'if sha256(&[spk]) != x.dest_spk_hash {', 'if false {', "kill"),
 ("I12 exit recorded at another outpoint", "fold.rs", 'let entry = VoaEntry { outpoint: outpoint_key(&txid, x.vout),', 'let entry = VoaEntry { outpoint: outpoint_key(&txid, x.vout + 1),', "kill"),
 ("I13 equal canonical position accepted", "fold.rs", '        if key <= last {', '        if key < last {', "kill"),
 ("I14 BIP141 witness commitment not checked", "chain.rs", '    bitcoin::verify_tx_witness_committed(&c.tx, c.tx_index, &c.wtxid_siblings, &c.coinbase, &c.coinbase_txid_siblings, &root)?;', '', "kill"),
 ("I15 carrier merkle path not checked", "chain.rs", '    if bitcoin::verify_merkle_path(&txid, &c.merkle_siblings, c.tx_index) != root {', '    if false {', "kill"),
 ("I16 header chain not tied to the anchor", "chain.rs", '        if bitcoin::verify_header_chain(headers)? != *anchor {', '        if bitcoin::verify_header_chain(headers).is_none() {', "?"),
 ("I17 shield asset not checked", "fold.rs", '    if sh.asset != ctx.asset {\n        return Err("fold: shield of another asset");', '    if false {\n        return Err("fold: shield of another asset");', "?"),
 ("I18 spend asset not checked", "fold.rs", '    if sp.asset != ctx.asset {', '    if false {', "?"),
 ("I19 bind not checked", "fold.rs", '        if !tx.inputs.iter().any(|(t, v, _)| *t == bt && *v == bv) {', '        if false {', "?"),
 ("I20 want output not checked", "fold.rs", '        if *value < w.value || sha256(&[spk]) != w.spk_hash {', '        if false {', "?"),
 ("I21 vin0 transparent-op exit rule removed", "fold.rs", '        if vin0_transparent_op(&tx) {', '        if false {', "?"),
 ("I22 exit vout claim check removed", "fold.rs", '        if claims.contains(&x.vout) {', '        if false {', "?"),
 ("I23 kernel infinity check removed", "fold.rs", '    if c_pool == sum {', '    if false {', "?"),
 ("I24 proofless spend accepted for verification", "fold.rs", '    if sp.proof.is_empty() {', '    if false {', "?"),
 ("I25 shield carrier read for a spend", "fold.rs", '    if matches!(input_envelope(&tx, 0), Some(e0) if e0[0] == envelope::T_BTC_SHIELD) {', '    if false {', "?"),
 ("I26 exit VOA insert need not be fresh", "fold.rs", '        if !fold_scan(&mut s.voa, &entry, 0, w)? {', '        if fold_scan(&mut s.voa, &entry, 0, w).is_err() {', "?"),
 ("S1 validate() not called before a batch", "fold.rs", '    check_budget(&sizes, &ctx.budget)?;\n    state.validate()?;', '    check_budget(&sizes, &ctx.budget)?;', "kill"),
 ("S2 carrier_claims not encoded", "fold.rs", '        match &self.carrier_claims {\n            None => b.push(0),', '        match &None::<([u8; 32], Vec<u32>)> {\n            None => b.push(0),', "kill"),
 ("S3 position not encoded", "fold.rs", '        match self.last {\n            None => b.push(0),', '        match None::<(u32, u32, u32)> {\n            None => b.push(0),', "kill"),
 ("S4 root records not encoded", "fold.rs", '        for (h, r) in &self.roots {\n            b.extend_from_slice(&h.to_be_bytes());\n            b.extend_from_slice(r);\n        }', '', "kill"),
 ("S5 both length prefixes dropped", "fold.rs", '        b.extend_from_slice(&(self.tree.left.len() as u32).to_be_bytes());', '', "?"),
 ("S6 resume skips the digest", "fold.rs", '        if self.digest() != *attested {', '        if false {', "kill"),
 ("S7 frontier encoded raw (not canonical)", "fold.rs", '            b.extend_from_slice(if live { l } else { &[0u8; 32] });', '            let _ = live;\n            b.extend_from_slice(l);', "kill"),
 ("S8 claims encoded unsorted", "fold.rs", '                let mut c = claims.clone();\n                c.sort_unstable();\n                b.extend_from_slice(&(c.len() as u32).to_be_bytes());', '                let c = claims.clone();\n                b.extend_from_slice(&(c.len() as u32).to_be_bytes());', "kill"),
 ("S9 validate: duplicate claims allowed", "fold.rs", '                if c.len() != claims.len() {', '                if false {', "kill"),
 ("S10 validate: newest root need not be the tree's", "fold.rs", '        if newest.1 != self.tree.root {', '        if false {', "kill"),
]
A1_EXTRA = {"S5 both length prefixes dropped": ('        b.extend_from_slice(&(self.roots.len() as u32).to_be_bytes());', '')}

A2 = [
 ("CONTROL-A2 unmodified source", None, None, None, "pass"),
 ("G1 block txid merkle root not checked", "lib.rs", "if bitcoin::compute_merkle_root_checked(&txids) != Some(root) {", "if false {", "kill"),
 ("G2 coinbase shape not checked", "lib.rs", "if !bitcoin::is_coinbase(&b.txs[0]) || b.txs[1..].iter().any(|t| bitcoin::is_coinbase(t)) {", "if false {", "kill"),
 ("G3 witness commitment mismatch accepted", "lib.rs", 'Some(false) => Err(Invalid("block: witness commitment mismatch")),', "Some(false) => Ok(true),", "kill"),
 ("G4 blocks need not be contiguous", "lib.rs", "    if b.height != s.next_height {", "    if false {", "kill"),
 ("G5 surplus witnesses allowed", "lib.rs", '        return Err(Invalid("witness: more witnesses than envelopes"));', "", "kill"),
 ("G6 consumed membership not verified", "lib.rs", '                        return Err(Invalid("witness: consumed membership invalid"));', "", "kill"),
 ("G7 VOA membership not verified", "lib.rs", '            member.verify(&s.voa.root, key).ok_or(Invalid("witness: VOA membership invalid"))?;', "", "kill"),
 ("G8 unknown-input absence not verified", "lib.rs", '                return Err(Invalid("witness: absence invalid"));', "", "kill"),
 ("G9 unbacked-exit VOA absence not verified", "lib.rs", '                return Err(Invalid("witness: VOA absence invalid"));', "", "kill"),
 ("G10 other-asset input not refused", "lib.rs", '        return rej("input is not a valid note of the asset");', "", "kill"),
 ("G11 successor rule removed", "lib.rs", "    if s.successor_at(at.0) && !known", "    if false && !known", "kill"),
 ("G11a successor rule refuses only unknown inputs", "lib.rs", "!known.iter().all(|k| matches!(k, Known::Note { eligible: true, .. }))", "known.iter().any(|k| matches!(k, Known::Unknown))", "kill"),
 ("G11b activation height off by one", "lib.rs", "self.activation.is_some_and(|a| height >= a)", "self.activation.is_some_and(|a| height > a)", "kill"),
 ("G12 fresh consumed claims not applied", "lib.rs", "            imt_insert(&mut consumed_root, &mut consumed_slots, key, ins)?;", "", "kill"),
 ("G13 historical unknown input refused instead of halting", "lib.rs", "        return Err(Halt { height: at.0, tx_index: at.1, vin: at.2, reason: \"shield input outside the reflection's knowledge: acceptance undecidable\" });", '        return rej("undecidable");', "kill"),
 ("G14 latch never set", "lib.rs", "        s.latch(&sh.asset);", "", "kill"),
 ("G15 latched exits credited to the VOA", "lib.rs", "let set = if s.is_latched(&sp.asset) { &mut s.unbacked_exits } else { &mut s.voa };", "let set = &mut s.voa;", "kill"),
 ("G16 spent-nullifier membership not verified", "lib.rs", '                return Err(Invalid("witness: nullifier membership invalid"));', "", "kill"),
 ("G17 unresolved historical aggregate refused, not halted", "lib.rs", "if matches!(agg, Some(AggStatus::Unresolved)) && !s.successor_at(b.height) {", "if false {", "kill"),
 ("G18 latch set not encoded", "lib.rs", "        for a in &self.latched {\n            b.extend_from_slice(a);\n        }\n", "", "kill", ("        b.extend_from_slice(&(self.latched.len() as u32).to_be_bytes());\n", "")),
 ("G19 activation height not encoded", "lib.rs", "        match self.activation {\n            None => b.push(0),", "        match None::<u32> {\n            None => b.push(0),", "kill"),
 ("G20 resume skips the digest", "lib.rs", "        if self.digest() != *attested {", "        if false {", "kill"),
 ("G21 state not validated before a batch", "lib.rs", "    state.validate().map_err(Invalid)?;", "", "kill"),
 # Phase 6 (P0.2)
 ("G22 zero-length aggregate proof parsed as canonical", "lib.rs", "if len < 1 || len > AGG_PROOF_MAX || e.len() != 5 + len {", "if len > AGG_PROOF_MAX || e.len() != 5 + len {", "kill"),
 ("G23 aggregate wrap and n not checked", "lib.rs", "if (wrap != AGG_WRAP_PLONK && wrap != AGG_WRAP_GROTH16) || n < 1 {", "if false {", "kill"),
 ("G24 more than one aggregate not refused", "lib.rs", "    if aggs.len() != 1 {", "    if aggs.is_empty() {", "kill"),
 ("G25 aggregate n mismatch not refused", "lib.rs", "    if aggs[0].n as usize != covered.len() {", "    if false {", "kill"),
 ("G26 underivable covered publics not refused", "lib.rs", "    if !covered.iter().all(|sp| derivable(sp)) {", "    if false {", "kill"),
 ("G27 successor activation ignored: unresolved aggregate always halts", "lib.rs", "if matches!(agg, Some(AggStatus::Unresolved)) && !s.successor_at(b.height) {", "if matches!(agg, Some(AggStatus::Unresolved)) {", "kill"),
 ("G28 halted or refused batch commits its partial state", "lib.rs", "            Step::Block(b) => scan_block(&mut s, ctx, b, &mut rep)?,", "            Step::Block(b) => if let Err(e) = scan_block(&mut s, ctx, b, &mut rep) { *state = s; return Err(e); },", "kill"),
]

B = [
 ("CONTROL-B unmodified source", None, None, None, "pass"),
 ("B1 handoff record ignored", "lib.rs", "    if view.handoff.digest != [0u8; 32] && *rebased_from_digest == anchor_of(&view.handoff) {", "    if false {", "kill"),
 ("B2 empty handoff record accepted", "lib.rs", "view.handoff.digest != [0u8; 32] && *rebased_from_digest", "*rebased_from_digest", "?"),
 ("B3 shared consumed set not checked on resume", "lib.rs", "    if !state.shared_ok() {\n        return Err(Error::SharedCommitment);", "    if false {\n        return Err(Error::SharedCommitment);", "kill"),
 ("B4 pool state not validated on resume", "lib.rs", "    state.pool.validate().map_err(Error::PoolState)?;\n    if state.pool.activation", "    if state.pool.activation", "?"),
 ("B5 prior digest not checked", "lib.rs", "    if state.digest() != trusted.digest {", "    if false {", "kill"),
 ("B6 consumed root not checked separately", "lib.rs", "    if state.scan.consumed_outpoints_root != trusted.consumed_outpoints_root {", "    if false {", "?"),
 ("B7 header tip not checked", "lib.rs", "    if claimed_tip != &trusted.header_tip || state.header_tip() != trusted.header_tip {", "    if false {", "kill"),
 ("B8 pinned context not checked", "lib.rs", "    if state.context.bitcoin_network != G::BITCOIN_NETWORK || state.context.generation != G::ID || state.context != trusted.context {", "    if false {", "kill"),
 ("B9 pool consumes not written back to the scan", "lib.rs", "    next.scan.consumed_outpoints_root = next.pool.consumed_root;\n    next.scan.consumed_outpoints_count = next.pool.consumed_slots;\n", "", "kill"),
 ("B10 continuation tip not checked", "lib.rs", "    if tip != m.continues_from {", "    if false {", "kill"),
 ("B11 consumed drain not checked", "lib.rs", "    if folded_consumed != onchain_consumed {", "    if false {", "kill"),
 ("B12 network not in the V1 digest", "lib.rs", "        b.extend_from_slice(&self.context.bitcoin_network);\n", "", "kill"),
 ("B13 pool digest not in the V1 digest", "lib.rs", "        b.extend_from_slice(&self.pool.digest());\n", "", "kill"),
 ("B14 burn facts not bound", "lib.rs", "    if submitted.facts != *canonical_burn {", "    if false {", "kill"),
 ("B15 burn provenance not bound", "lib.rs", "    if submitted.provenance.asset != canonical_burn.asset || submitted.provenance.burned_outpoint != canonical_burn.burned_outpoint {", "    if false {", "kill"),
 ("B16 V1 predecessor shared set not checked", "lib.rs", "            if !s.shared_ok() {\n                return Err(Error::SharedCommitment);", "            if false {\n                return Err(Error::SharedCommitment);", "?"), # Phase 6 (P0.3)
 ("B7a committed tip not compared with the trusted tip (digest still binds it)", "lib.rs", " || state.header_tip() != trusted.header_tip {", " {", "?"),
 ("B17 activation height not pinned on resume", "lib.rs", "    if state.pool.activation != G::ACTIVATION {\n        return Err(Error::Activation);", "    if false {\n        return Err(Error::Activation);", "kill"),
 ("B18 cycle skips prior-state authentication", "lib.rs", "    authenticate_prior::<G>(prior, trusted, &prior.header_tip())?;\n", "", "kill"),
 ("B19 header chain need not continue the committed tip", "lib.rs", "        Some(t) => first_prev == t,", "        Some(_) => true,", "kill"),
 ("B20 header continuity not enforced", "lib.rs", "    if !connected {", "    if false {", "kill"),
 ("B21 derived tip not committed", "lib.rs", "    next.tip = Some(new_tip);", "    next.tip = prior.tip;", "kill"),
 ("B22 blocks of the header chain left unprocessed", "lib.rs", "    if Some(next.pool.next_height) != base.checked_add(n) {", "    if false {", "kill"),
 ("B23 V1 successor need not continue the predecessor's tip", "lib.rs", "            if continues_from != s.header_tip() {", "            if false {", "kill"),
 ("B24 activation may move behind processed blocks", "lib.rs", "if pool.activation.is_some_and(|a| a < done) || G::ACTIVATION.is_some_and(|a| a < done) {", "if false {", "kill"),
]

FAMILIES = [("A1", A1, A1_EXTRA), ("A2", A2, {}), ("B", B, {})]

# Phase 5 definitions whose guarded site no longer exists. Printed by every run; never scored.
SUPERSEDED = {
    "G17a aggregate-covered spend decided, not halted": "P0.2 removed the per-spend aggregate guard. The carrier's aggregate is decided once, "
    "before its envelopes; the historical halt is G17's site and the refusals are G22-G27.",
}


def run(cmd, cwd, env):
    return subprocess.run(cmd, cwd=cwd, env=env, capture_output=True, text=True)


def input_fingerprint(root):
    """Identify all files copied into the disposable source, including fixtures and path dependencies."""
    digest = hashlib.sha256()
    conf = root / CONF
    for directory, dirs, files in os.walk(conf):
        dirs[:] = sorted(d for d in dirs if d not in {"target", "node_modules", ".git"})
        for name in sorted(files):
            path = Path(directory) / name
            rel = path.relative_to(root).as_posix().encode()
            digest.update(len(rel).to_bytes(4, "big"))
            digest.update(rel)
            digest.update(path.stat().st_size.to_bytes(8, "big"))
            with path.open("rb") as source:
                for block in iter(lambda: source.read(1024 * 1024), b""):
                    digest.update(block)
    for name in EXTERNAL:
        path = root / name
        rel = name.encode()
        digest.update(len(rel).to_bytes(4, "big"))
        digest.update(rel)
        digest.update(path.stat().st_size.to_bytes(8, "big"))
        with path.open("rb") as source:
            for block in iter(lambda: source.read(1024 * 1024), b""):
                digest.update(block)
    # A changed mutation definition must never inherit an earlier result.
    digest.update(HERE.read_bytes())
    return digest.hexdigest()


def copy_inputs(work):
    if work.exists():
        shutil.rmtree(work)
    ign = shutil.ignore_patterns("target", "node_modules", ".git")
    shutil.copytree(REPO / CONF, work / CONF, ignore=ign, symlinks=True)
    for name in EXTERNAL:
        dest = work / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(REPO / name, dest)


def classify_result(result):
    output = result.stdout + result.stderr
    failed = sorted({line.split()[1] for line in output.splitlines()
                     if line.startswith("test ") and line.endswith("FAILED")})
    passed = sum(int(line.split("ok. ")[1].split(" passed")[0])
                 for line in output.splitlines() if line.startswith("test result: ok."))
    # With --no-fail-fast, another test target may run even after a compile error.
    # Compilation failure takes priority over any test failures in that case.
    compilation_failed = ("error: could not compile" in output
                          or "error: failed to run custom build command" in output
                          or bool(re.search(r"(?m)^error\[E\d+\]:", output)))
    if compilation_failed:
        status = "COMPILE-ERROR"
    elif failed or "test result: FAILED" in output:
        status = "KILLED"
    elif result.returncode == 0:
        status = "SURVIVED"
    else:
        status = "ERROR"
    return status, failed, passed, output


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default="", help="name prefix filter, e.g. G, B, I, S, CONTROL")
    ap.add_argument("--preflight", action="store_true")
    ap.add_argument("--fresh", action="store_true", help="start a new result set; retain all earlier raw results")
    a = ap.parse_args()

    base = Path(os.environ.get("PHASE5_MUT_DIR", Path.home() / ".cache" / "tacit-phase5-mut")).expanduser().resolve()
    target_base = Path(os.environ.get("CARGO_TARGET_BASE", base / "target")).expanduser()
    if base == REPO or REPO in base.parents:
        sys.exit("PHASE5_MUT_DIR must be outside the worktree")
    fingerprint = input_fingerprint(REPO)
    run_name = fingerprint if not a.fresh else f"{fingerprint}-{time.time_ns()}"
    run_dir = base / "runs" / run_name
    results = run_dir / "results.jsonl"
    work = run_dir / "src"

    plan, missing = [], []
    for fam, table, extra in FAMILIES:
        selected = [m for m in table if m[0].startswith(a.only)]
        if not selected:
            continue
        crate = REPO / CONF / CRATES[fam]
        for m in table:
            name, f, find, repl, expect = m[:5]
            ext = m[5] if len(m) > 5 else extra.get(name)
            if not name.startswith(a.only) and not name.startswith("CONTROL"):
                continue
            if f:
                text = (crate / "src" / f).read_text()
                for x in [find] + ([ext[0]] if ext else []):
                    if text.count(x) != 1:
                        missing.append(f"{name}: site occurs {text.count(x)} times")
            plan.append((fam, name, f, find, repl, expect, ext))
    if not plan:
        sys.exit(f"no mutation matches --only {a.only!r}")
    if missing:
        sys.exit("preflight failed:\n  " + "\n  ".join(missing))
    plan.sort(key=lambda item: not item[1].startswith("CONTROL"))
    for name, why in SUPERSEDED.items():
        print(f"superseded (not run): {name}: {why}")
    if a.preflight:
        print(f"preflight ok: {len(plan)} mutations and controls; input fingerprint {fingerprint}")
        return

    run_dir.mkdir(parents=True, exist_ok=True)
    # Recopy every invocation. This includes integration tests, fixtures, Cargo.lock,
    # path dependencies and the external pinned verifier files.
    copy_inputs(work)
    if input_fingerprint(work) != fingerprint:
        sys.exit("disposable source differs from the worktree; source changed during copy")

    rows = [json.loads(line) for line in results.read_text().splitlines() if line.strip()] if results.exists() else []
    if any(row.get("source_fingerprint") != fingerprint for row in rows):
        sys.exit(f"result set has a different input fingerprint: {results}")
    for row in rows:
        if row["mutation"].startswith("CONTROL") and (row["result"] != "SURVIVED" or row.get("passed", 0) == 0):
            sys.exit(f"unsuccessful previous control: {row['mutation']} ({row['result']}); use --fresh")
    done = {row["mutation"] for row in rows}
    print(f"preflight ok: {len(plan)} mutations and controls ({sum(p[1] in done for p in plan)} already done); results: {results}")

    env = dict(os.environ)
    with results.open("a") as out:
        for fam, name, f, find, repl, expect, ext in plan:
            if name in done:
                continue
            crate = work / CONF / CRATES[fam]
            env["CARGO_TARGET_DIR"] = str(target_base / CRATES[fam])
            path = crate / "src" / f if f else None
            orig = path.read_text() if path else None
            try:
                if path:
                    s = orig.replace(find, repl, 1)
                    if ext:
                        s = s.replace(ext[0], ext[1], 1)
                    path.write_text(s)
                t = time.time()
                r = run(["cargo", "test", "--release", "--locked", "--no-fail-fast"], crate, env)
                status, failed, passed, o = classify_result(r)
                rec = {"family": fam, "mutation": name, "file": f, "expected": expect, "result": status,
                       "failing_tests": failed, "passed": passed, "secs": round(time.time() - t),
                       "source_fingerprint": fingerprint}
                if status in ("COMPILE-ERROR", "ERROR"):
                    rec["tail"] = o[-1500:]
            finally:
                if path:
                    path.write_text(orig)
            out.write(json.dumps(rec) + "\n")
            out.flush()
            print(f"{name}: {status} {failed[:3]}", flush=True)
            if name.startswith("CONTROL") and (status != "SURVIVED" or passed == 0):
                sys.exit(f"unsuccessful control: {name} ({status}, {passed} passed); campaign stopped")
    # Sources restored after every mutant; confirm.
    if input_fingerprint(work) != fingerprint:
        sys.exit("disposable source was not restored after a mutation")
    summarize(results)


def summarize(results):
    rows = [json.loads(l) for l in results.read_text().splitlines() if l.strip()]
    md = ["| Family | Mutation | Expected | Result | Failing tests |", "| --- | --- | --- | --- | --- |"]
    for r in rows:
        md.append(f"| {r['family']} | {r['mutation']} | {r['expected']} | {r['result']} | {len(r['failing_tests'])} |")
    k = sum(r["result"] == "KILLED" for r in rows if not r["mutation"].startswith("CONTROL"))
    n = sum(not r["mutation"].startswith("CONTROL") for r in rows)
    md.append(f"\nDetected {k}/{n} (controls excluded).")
    survivors = [r["mutation"] for r in rows if r["result"] == "SURVIVED" and not r["mutation"].startswith("CONTROL")]
    if survivors:
        md.append("Survivors: " + "; ".join(survivors))
    p = results.with_name("summary.md")
    p.write_text("\n".join(md) + "\n")
    print(f"\nwrote {p}\n" + md[-1] + ("\n" + md[-2] if survivors else ""))


if __name__ == "__main__":
    main()
