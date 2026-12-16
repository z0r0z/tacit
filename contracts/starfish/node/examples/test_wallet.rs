//! A wallet for the leader's anvil test (feature `sham`): the wallet crate's keys, scanning and spends, each spend given the stand-in
//! proof the `checked` relation takes. It reads one request (JSON) on stdin and writes the answer (JSON) on stdout:
//!
//!   { chainId, lander, tac, dai, wsteth, seed, blocks: [the node's GET /blocks entries], pools: [the node's GET /state pools], op }
//!
//! (`tac`, `dai` and `wsteth` are the tokens the landing contract holds, which its spends never pay; no boxes contract here)
//!
//! op is { kind: "address" }, { kind: "balance" }, { kind: "deposit", asset, amount, tip?, refund, slackBps? },
//! { kind: "send", asset, toSeed, value, tip? } or { kind: "exit", asset, to, amount, tip? } (amounts in units, values in shares); and
//! for an exodus { kind: "exodusCommit", to } and { kind: "exodusBind", to, elsewhere, reads } (each { call }; reads [{ chainId,
//! lander, committed, now, frozen }], each deployment's `commits(c)`, block time and `frozen()`), { kind: "exodusCommits", to,
//! elsewhere } (elsewhere [{ chainId, lander }]; { calls: [{ chainId, to, data }] }, one for each deployment), { kind:
//! "exodusNullifiers" } (those of the notes an exodus pays) and { kind: "exodusExits", state, witnesses, bound, to } (the `exit`
//! calls, refused unless `bound`, the chain's `bindings(owner).to`, is `to`; from the frozen state's bytes and the node's packed
//! witnesses). The wallet is rebuilt from the seed and the blocks on every call, as a wallet restored from its seed is.

use serde_json::{json, Value};
use std::io::Read;
use tacit_block_v2::{Pool, MEMO_LEN};
use tacit_node_v2::sham::sham_proof;
use tacit_wallet_v2::exodus::{witness_from_bytes, CommitRead, Elsewhere, Frozen};
use tacit_wallet_v2::{Built, Draft, Keys, Lander, Published, Terms, Wallet};

fn fail(msg: &str) -> ! {
    eprintln!("test_wallet: {msg}");
    std::process::exit(2)
}

fn hx(b: &[u8]) -> String {
    format!("0x{}", hex::encode(b))
}

fn bytes(v: &Value) -> Vec<u8> {
    hex::decode(v.as_str().unwrap_or_else(|| fail("a hex string")).trim_start_matches("0x")).unwrap_or_else(|_| fail("hex"))
}

fn fixed<const N: usize>(v: &Value) -> [u8; N] {
    bytes(v).try_into().unwrap_or_else(|_| fail(&format!("a {N}-byte value")))
}

fn int(v: &Value) -> u64 {
    match v {
        Value::Number(n) => n.as_u64(),
        Value::String(s) => s.parse().ok(),
        _ => None,
    }
    .unwrap_or_else(|| fail("a number"))
}

fn list(v: &Value) -> Vec<Vec<u8>> {
    v.as_array().unwrap_or_else(|| fail("a list")).iter().map(bytes).collect()
}

/// Deployments, [{ chainId, lander }] (none if absent)
fn deployments(v: &Value) -> Vec<Elsewhere> {
    // a deployment names its landing contract and the tokens that contract's `bind` refuses a payout to; one left out is the zero address
    let addr = |d: &Value, k: &str| if d[k].is_null() { [0u8; 20] } else { fixed::<20>(&d[k]) };
    v.as_array()
        .map(|a| {
            a.iter()
                .map(|d| Elsewhere {
                    chain_id: int(&d["chainId"]),
                    lander: fixed::<20>(&d["lander"]),
                    tac: addr(d, "tac"),
                    switched_tac: addr(d, "switchedTac"),
                    dai: addr(d, "dai"),
                    wsteth: addr(d, "wsteth"),
                })
                .collect()
        })
        .unwrap_or_default()
}

/// A draft with the stand-in proof.
fn finish(d: Draft) -> Built {
    d.check().unwrap_or_else(|e| fail(&format!("the witness does not prove the statement: {e}")));
    d.finish(sham_proof(&d.spend.publics()))
}

fn spent(b: &Built, fee: u64, tip: u64) -> Value {
    let deposit = b.deposit.map(|c| json!({ "asset": hx(&c.asset), "shares": c.shares.to_string(), "amount": c.amount.to_string(), "body": hx(&c.body), "refund": hx(&c.refund), "record": hx(&c.record()) }));
    json!({ "payload": hx(&b.payload), "fee": fee.to_string(), "tip": tip.to_string(), "deposit": deposit })
}

fn main() {
    let mut text = String::new();
    std::io::stdin().read_to_string(&mut text).unwrap_or_else(|e| fail(&e.to_string()));
    let r: Value = serde_json::from_str(&text).unwrap_or_else(|_| fail("a JSON request"));
    let lander = fixed::<20>(&r["lander"]);
    let l = Lander {
        chain_id: int(&r["chainId"]),
        lander,
        tac: fixed::<20>(&r["tac"]),
        switched_tac: fixed::<20>(&r["switchedTac"]),
        dai: fixed::<20>(&r["dai"]),
        wsteth: fixed::<20>(&r["wsteth"]),
        boxes: [0; 20],
        box_code_hash: [0; 32],
    };
    let mut w = Wallet::at(&fixed::<32>(&r["seed"]), &l);
    for b in r["blocks"].as_array().unwrap_or_else(|| fail("blocks")) {
        let nullifiers: Vec<[u8; 32]> = list(&b["nullifiers"]).into_iter().map(|n| n.try_into().unwrap_or_else(|_| fail("a nullifier"))).collect();
        let memos = list(&b["memos"]).concat();
        if memos.len() % MEMO_LEN != 0 {
            fail("memos");
        }
        let p = Published::from_lists(&list(&b["leaves"]).concat(), &memos, &nullifiers, &list(&b["deposits"]).concat(), Some(fixed::<32>(&b["noteRoot"]))).unwrap_or_else(|e| fail(e));
        w.scan(&p).unwrap_or_else(|e| fail(&e));
    }
    let pools: Vec<Pool> = r["pools"].as_array().unwrap_or_else(|| fail("pools")).iter().map(|p| Pool { pool: int(&p["pool"]), shares: int(&p["shares"]) }).collect();
    let op = &r["op"];
    let terms = |asset: u32| Terms::new(asset, *pools.get(asset as usize - 1).unwrap_or_else(|| fail("an asset's pool"))).unwrap_or_else(|| fail("an asset of the chain's"));
    let asset = || u32::try_from(int(&op["asset"])).unwrap_or_else(|_| fail("an asset"));
    let tip = int(op.get("tip").unwrap_or(&json!(0)));
    let out = match op["kind"].as_str().unwrap_or_else(|| fail("op.kind")) {
        "address" => json!({ "address": hx(&w.address().to_bytes()), "short": hx(&w.address().fingerprint()) }),
        "balance" => json!({
            "height": w.height(),
            "balances": (1..=4).map(|a| w.balance(a).to_string()).collect::<Vec<_>>(),
            "notes": w.notes().iter().filter(|n| n.spent.is_none() && n.value > 0).count(),
        }),
        "deposit" => {
            let (t, amount) = (terms(asset()), int(&op["amount"]));
            let fee = t.fee_for_tip(tip, false).unwrap_or_else(|| fail("no fee tips that much"));
            let shares = t.bought(amount, int(op.get("slackBps").unwrap_or(&json!(0))));
            let nonce = w.take_nonce(asset(), shares, amount, fee).unwrap_or_else(|e| fail(&e));
            spent(&finish(w.deposit(&t, shares, amount, fee, nonce, fixed::<20>(&op["refund"])).unwrap_or_else(|e| fail(&e))), fee, tip)
        }
        "send" => {
            let t = terms(asset());
            let fee = t.fee_for_tip(tip, true).unwrap_or_else(|| fail("no fee tips that much"));
            let to = Keys::for_chain(&fixed::<32>(&op["toSeed"]), &w.chain).address().clone();
            spent(&finish(w.send(&t, &to, int(&op["value"]), fee).unwrap_or_else(|e| fail(&e))), fee, tip)
        }
        "exit" => {
            let t = terms(asset());
            let fee = t.fee_for_tip(tip, true).unwrap_or_else(|| fail("no fee tips that much"));
            let shares = t.exit_shares(int(&op["amount"])).unwrap_or_else(|| fail("no shares pay that out"));
            spent(&finish(w.exit(&t, fixed::<20>(&op["to"]), shares, fee).unwrap_or_else(|e| fail(&e))), fee, tip)
        }
        "exodusCommit" => json!({ "call": hx(&w.exodus_commit_call(fixed::<20>(&op["to"])).unwrap_or_else(|e| fail(&e))) }),
        "exodusCommits" => {
            let calls = w.exodus_commit_calls(fixed::<20>(&op["to"]), &deployments(&op["elsewhere"])).unwrap_or_else(|e| fail(&e));
            json!({ "calls": calls.iter().map(|((chain, l), c)| json!({ "chainId": chain, "to": hx(l), "data": hx(c) })).collect::<Vec<_>>() })
        }
        "exodusBind" => {
            let reads: Vec<CommitRead> = op["reads"]
                .as_array()
                .unwrap_or_else(|| fail("the readings"))
                .iter()
                .map(|r| CommitRead {
                    chain_id: int(&r["chainId"]),
                    lander: fixed::<20>(&r["lander"]),
                    committed: int(&r["committed"]),
                    now: int(&r["now"]),
                    frozen: r["frozen"].as_bool().unwrap_or_else(|| fail("frozen, a boolean")),
                })
                .collect();
            json!({ "call": hx(&w.exodus_bind_call(fixed::<20>(&op["to"]), &deployments(&op["elsewhere"]), &reads).unwrap_or_else(|e| fail(&e))) })
        }
        "exodusNullifiers" => json!({ "owner": hx(&w.exodus_owner()), "nullifiers": w.exodus_notes().map(|n| hx(&n.nullifier)).collect::<Vec<_>>() }),
        "exodusExits" => {
            let frozen = Frozen::from_state(&bytes(&op["state"])).unwrap_or_else(|| fail("the frozen state's bytes"));
            let by_nf: std::collections::HashMap<_, _> = list(&op["witnesses"]).iter().filter_map(|b| witness_from_bytes(b)).collect();
            let exits = w.exodus_exits(&frozen, |nf| by_nf.get(nf).cloned()).unwrap_or_else(|e| fail(&e));
            let mut paid = [0u64; 4];
            for e in &exits {
                paid[e.asset as usize - 1] += frozen.units(e.asset, e.value);
            }
            let calls = w.exodus_exit_calls(&exits, fixed::<20>(&op["bound"]), fixed::<20>(&op["to"])).unwrap_or_else(|e| fail(&e));
            json!({ "notes": exits.len(), "calls": calls.iter().map(|c| hx(c)).collect::<Vec<_>>(), "paid": paid.map(|p| p.to_string()) })
        }
        k => fail(&format!("no op {k}")),
    };
    println!("{out}");
}
