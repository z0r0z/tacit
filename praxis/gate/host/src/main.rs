//! The redeemer's host for the Praxis gate program (`praxis/gate/program`). It fetches everything the program reads,
//! checks it natively first (so nothing is proven that the program would refuse), writes the program's input and
//! runs it.
//!
//!   praxis-gate-host <mode> --elf <gate ELF> --consensus-rpc <url> --execution-rpc <url>
//!       [--pool 0x.. --seed 0x.. --key <file with the redeem key's 32-byte secret, hex>]
//!       [--nonce w0,w1,w2,w3] [--stdin-out <file>] [--other-groth16-key]
//!
//! --nonce: the four nonce words of the lock to open (`cargo run --example poolnonce` prints them from the pool's
//! header). A proof carries its nonce in its fifth public input and opens only the locks encrypted to it, so a proof
//! over a burn needs one; without it SP1 proves with nonce 0.
//! --other-groth16-key: the circuit directory holds another Groth16 key than Succinct's (the Praxis ceremony's): the
//! proof is written, and the SDK's own check, which knows only Succinct's key, is skipped.
//!
//! --stdin-out and the proof file (gate-<mode>.proof.json) are written mode 0600 and never over an existing file.
//!
//! mode: `vkey` (print the program's vkey; --elf only), `inputs` (fetch and check, write --stdin-out), `execute`, `core`,
//! `compressed`, `groth16`.
//! Without --pool the burn is a placeholder: only an `lc-check` build of the program accepts that, and it commits the
//! finalized slot and state root the light client reached, which this host compares with the execution RPC.
use alloy_primitives::{Address, B256, U256};
use anyhow::{anyhow, bail, ensure, Context, Result};
use helios_consensus_core::{
    apply_bootstrap, apply_finality_update, apply_update, calc_sync_period, expected_current_slot,
    types::{LightClientHeader, LightClientStore},
    verify_bootstrap, verify_finality_update, verify_update,
};
use helios_ethereum::rpc::{http_rpc::HttpRpc, ConsensusRpc};
use k256::schnorr::SigningKey;
use praxis_gate_core::{check_burn, open_message, redeem_key_slot, statement, BurnInput};
use serde_json::{json, Value};
use sp1_sdk::{blocking::{ProveRequest, Prover, ProverClient}, Elf, HashableKey, ProvingKey, SP1Stdin};
use std::str::FromStr;
use std::time::{Instant, SystemTime};

#[path = "../../program/src/shared.rs"]
mod shared;
use shared::{chain, GateInputs, S};

/// A file only its owner reads, never overwritten: the program's input holds the redeem key's secret signature and a
/// proof is a bearer proof, so neither may sit world-readable on a shared machine (as `std::fs::write` leaves a new
/// file, mode 0644). `create_new` also refuses a path that is already there, a planted link included.
fn write_private(path: &str, bytes: &[u8]) -> Result<()> {
    use std::io::Write;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path).with_context(|| format!("{path}: a file is never overwritten, remove it first"))?.write_all(bytes)?;
    Ok(())
}

fn arg(name: &str) -> Option<String> {
    let a: Vec<String> = std::env::args().collect();
    a.iter().position(|x| x == &format!("--{name}")).and_then(|i| a.get(i + 1).cloned())
}
fn has(name: &str) -> bool {
    std::env::args().any(|x| x == format!("--{name}"))
}
fn need(name: &str) -> Result<String> {
    arg(name).ok_or_else(|| anyhow!("missing --{name}"))
}

async fn eth(rpc: &str, method: &str, params: Value) -> Result<Value> {
    let r: Value = reqwest::Client::new()
        .post(rpc)
        .json(&json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}))
        .send()
        .await?
        .json()
        .await?;
    r.get("result").cloned().filter(|v| !v.is_null()).ok_or_else(|| anyhow!("{method}: {r}"))
}

/// the finalized header the program will reach, replayed natively from the inputs
fn replay(input: &GateInputs) -> Result<LightClientHeader> {
    let forks = chain::forks();
    verify_bootstrap(&input.bootstrap, chain::ANCHOR, &forks).map_err(|e| anyhow!("bootstrap: {e}"))?;
    let mut store = LightClientStore::<S>::default();
    apply_bootstrap(&mut store, &input.bootstrap);
    for u in &input.updates {
        verify_update(u, input.expected_current_slot, &store, chain::GENESIS_ROOT, &forks).map_err(|e| anyhow!("update: {e}"))?;
        apply_update(&mut store, u);
    }
    verify_finality_update(&input.finality_update, input.expected_current_slot, &store, chain::GENESIS_ROOT, &forks)
        .map_err(|e| anyhow!("finality update: {e}"))?;
    apply_finality_update(&mut store, &input.finality_update);
    ensure!(store.finalized_header.beacon().slot > chain::ANCHOR_SLOT, "the finalized head did not move past the anchor");
    Ok(store.finalized_header)
}

async fn build(consensus: &str, execution: &str) -> Result<(GateInputs, u64, B256)> {
    let rpc = <HttpRpc as ConsensusRpc<S>>::new(consensus);
    let chain_id: u64 = u64::from_str_radix(eth(execution, "eth_chainId", json!([])).await?.as_str().unwrap().trim_start_matches("0x"), 16)?;
    ensure!(chain_id == chain::CHAIN_ID, "the execution RPC is chain {chain_id}, this build is {}", chain::CHAIN_ID);

    let bootstrap = rpc.get_bootstrap(chain::ANCHOR).await.map_err(|e| anyhow!("bootstrap: {e}"))?;
    let now = expected_current_slot(SystemTime::now(), chain::GENESIS_TIME);
    // every handoff from the anchor's period; keep the run that verifies (the last ones may run past the finalized head)
    // a beacon node serves at most 128 updates a request: ask again from where the last answer ended, so an anchor
    // more than 128 periods (about 145 days) back still reaches the head
    let mut period = calc_sync_period::<S>(chain::ANCHOR_SLOT);
    let mut updates = Vec::new();
    for _ in 0..64 {
        let batch = rpc.get_updates(period, 128).await.map_err(|e| anyhow!("updates: {e}"))?;
        let n = batch.len() as u64;
        updates.extend(batch);
        if n < 128 {
            break;
        }
        period += n;
    }
    updates.sort_by_key(|u| *u.signature_slot());
    let finality_update = rpc.get_finality_update().await.map_err(|e| anyhow!("finality update: {e}"))?;
    let forks = chain::forks();
    {
        let mut store = LightClientStore::<S>::default();
        apply_bootstrap(&mut store, &bootstrap);
        let mut keep = 0;
        for u in &updates {
            if verify_update(u, now, &store, chain::GENESIS_ROOT, &forks).is_err() {
                break;
            }
            apply_update(&mut store, u);
            keep += 1;
        }
        updates.truncate(keep);
    }
    let mut input = GateInputs {
        bootstrap,
        updates,
        finality_update,
        expected_current_slot: now,
        execution_header: None,
        burn: placeholder(),
    };
    let head = replay(&input)?;
    let (state_root, number) = match &head {
        LightClientHeader::Gloas(h) => {
            let v = eth(execution, "eth_getBlockByHash", json!([h.execution_block_hash, false])).await?;
            let header: alloy_consensus::Header = serde_json::from_value(v)?;
            ensure!(header.hash_slow() == h.execution_block_hash, "the execution RPC's header does not hash to the finalized block");
            let r = (header.state_root, header.number);
            input.execution_header = Some(header);
            r
        }
        h => {
            let e = h.execution().map_err(|_| anyhow!("no execution payload"))?;
            (*e.state_root(), *e.block_number())
        }
    };
    eprintln!(
        "anchor slot {} -> finalized slot {} with {} handoffs; execution block {number}, state root {state_root}",
        chain::ANCHOR_SLOT,
        head.beacon().slot,
        input.updates.len()
    );
    Ok((input, number, state_root))
}

fn placeholder() -> BurnInput {
    BurnInput {
        pool: Address::ZERO,
        seed: B256::ZERO,
        nonce: 0,
        balance: U256::ZERO,
        storage_root: B256::ZERO,
        code_hash: B256::ZERO,
        account_proof: vec![],
        storage_proof: vec![],
        redeem_key: B256::ZERO,
        signature: vec![0; 64],
    }
}

async fn burn(execution: &str, block: u64, state_root: B256, pool: Address, seed: B256, secret: &str) -> Result<BurnInput> {
    let slot = redeem_key_slot(seed);
    let p = eth(execution, "eth_getProof", json!([pool, [slot], format!("0x{block:x}")])).await?;
    let s = |k: &str| p[k].as_str().map(str::to_string).ok_or_else(|| anyhow!("eth_getProof: no {k}"));
    let list = |v: &Value| -> Result<Vec<alloy_primitives::Bytes>> {
        v.as_array().context("proof list")?.iter().map(|x| Ok(alloy_primitives::Bytes::from_str(x.as_str().unwrap())?)).collect()
    };
    let sp = &p["storageProof"][0];
    let value = U256::from_str(sp["value"].as_str().context("slot value")?)?;
    if value.is_zero() {
        bail!("redeemKeyOf[{seed}] is empty at block {block}: no burn there yet");
    }
    let key = SigningKey::from_bytes(&hex::decode(secret.trim().trim_start_matches("0x"))?).map_err(|e| anyhow!("key: {e}"))?;
    let k = B256::from_slice(&key.verifying_key().to_bytes());
    ensure!(U256::from_be_bytes(k.0) == value, "the burn named {value:#x}, not this key ({k})");
    let s_bytes = statement(chain::CHAIN_ID, pool, seed);
    let aux: [u8; 32] = <sha2::Sha256 as sha2::Digest>::digest(secret.as_bytes()).into();
    let sig = key.sign_prehash_with_aux_rand(&open_message(&s_bytes), &aux).map_err(|e| anyhow!("sign: {e}"))?;
    let input = BurnInput {
        pool,
        seed,
        nonce: u64::from_str_radix(s("nonce")?.trim_start_matches("0x"), 16)?,
        balance: U256::from_str(&s("balance")?)?,
        storage_root: B256::from_str(&s("storageHash")?)?,
        code_hash: B256::from_str(&s("codeHash")?)?,
        account_proof: list(&p["accountProof"])?,
        storage_proof: list(&sp["proof"])?,
        redeem_key: k,
        signature: sig.to_bytes().to_vec(),
    };
    // the program's own check, natively, before anything is proven
    check_burn(state_root, chain::CHAIN_ID, pool, seed, &input.witness().unwrap()).map_err(|e| anyhow!("the burn does not check: {e:?}"))?;
    Ok(input)
}

fn main() -> Result<()> {
    let mode = std::env::args().nth(1).context("mode: vkey | inputs | execute | core | compressed | groth16")?;
    if mode == "vkey" {
        // the program's vkey: the `gateVkey` a pool for this build names
        let elf: &'static [u8] = Box::leak(std::fs::read(need("elf")?)?.into_boxed_slice());
        let pk = ProverClient::builder().cpu().build().setup(Elf::Static(elf)).map_err(|e| anyhow!("setup: {e}"))?;
        println!("VKEY {}", pk.verifying_key().bytes32());
        return Ok(());
    }
    let (consensus, execution) = (need("consensus-rpc")?, need("execution-rpc")?);
    let rt = tokio::runtime::Runtime::new()?;
    let input = rt.block_on(async {
        let (mut input, block, root) = build(&consensus, &execution).await?;
        if let Some(pool) = arg("pool") {
            let secret = std::fs::read_to_string(need("key")?)?;
            input.burn = burn(&execution, block, root, Address::from_str(&pool)?, B256::from_str(&need("seed")?)?, &secret).await?;
            eprintln!("the burn checks natively: S = {}", hex::encode(statement(chain::CHAIN_ID, input.burn.pool, input.burn.seed)));
        }
        anyhow::Ok(input)
    })?;
    drop(rt);
    let bytes = serde_cbor::to_vec(&input)?;
    let mut stdin = SP1Stdin::new();
    stdin.write_vec(bytes);
    if let Some(out) = arg("stdin-out") {
        write_private(&out, &serde_json::to_vec(&stdin)?)?;
        eprintln!("wrote {out}");
    }
    if mode == "inputs" {
        return Ok(());
    }
    let elf: &'static [u8] = Box::leak(std::fs::read(need("elf")?)?.into_boxed_slice());
    let c = ProverClient::builder().cpu().build();
    let t = Instant::now();
    if mode == "execute" {
        let (out, rep) = c.execute(Elf::Static(elf), stdin).run().map_err(|e| anyhow!("execute: {e}"))?;
        println!("EXECUTE cycles={} public=0x{} ({:.1}s)", rep.total_instruction_count(), hex::encode(out.as_slice()), t.elapsed().as_secs_f64());
        return Ok(());
    }
    let nonce: [u32; 4] = match arg("nonce") {
        Some(n) => {
            let w = n.split(',').map(|x| x.trim().parse::<u32>()).collect::<Result<Vec<_>, _>>()?;
            w.try_into().map_err(|_| anyhow!("--nonce takes four words"))?
        }
        None => {
            ensure!(arg("pool").is_none(), "a proof over a burn needs the lock's --nonce, or it opens nothing");
            [0; 4]
        }
    };
    let pk = c.setup(Elf::Static(elf)).map_err(|e| anyhow!("setup: {e}"))?;
    println!("VKEY {}", pk.verifying_key().bytes32());
    let req = c.prove(&pk, stdin).with_proof_nonce(nonce);
    let p = match mode.as_str() {
        "core" => req.core().run(),
        "compressed" => req.compressed().run(),
        "groth16" => req.groth16().run(),
        m => bail!("mode {m}"),
    }
    .map_err(|e| anyhow!("prove: {e}"))?;
    write_private(&format!("gate-{mode}.proof.json"), &serde_json::to_vec(&p)?)?;
    println!("PROVED {mode} nonce={nonce:?} public=0x{} ({:.1}s)", hex::encode(p.public_values.as_slice()), t.elapsed().as_secs_f64());
    match c.verify(&p, pk.verifying_key(), None) {
        Ok(()) => println!("VERIFIED by the SDK"),
        // the SDK checks a Groth16 proof against Succinct's key alone; one made with another key (the Praxis
        // ceremony's, swapped into the circuit directory) is checked by its own verifier, as `praxis open` does
        Err(e) if has("other-groth16-key") => println!("not checked by the SDK (another Groth16 key): {e}"),
        Err(e) => bail!("verify: {e}"),
    }
    Ok(())
}
